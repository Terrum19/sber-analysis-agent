"""Tests for multi-worker synchronization and concurrency safety.

Covers:
- Cache invalidation and sync across multiple processes/workers via version timestamp.
- Custom tool creation, modification, deletion sync across worker registries.
- Builtin tool disable/enable sync across worker registries.
- Concurrent insertion race conditions (threading) handled safely by SQLite constraints.
"""

from __future__ import annotations

import concurrent.futures
import tempfile
from pathlib import Path

import pytest

from app.core.system.store import SystemSettingsStore
from app.core.tools.registry import ToolRegistry
from app.core.tools.store import (
    CustomToolRecord,
    CustomToolStore,
    ToolAlreadyExistsError,
)


@pytest.fixture
def multi_worker_setup():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = str(Path(tmpdir) / "shared_cluster.sqlite")
        store_a = CustomToolStore(db_path)
        store_b = CustomToolStore(db_path)
        sys_a = SystemSettingsStore(db_path)
        sys_b = SystemSettingsStore(db_path)

        reg_a = ToolRegistry()
        reg_b = ToolRegistry()

        # Seed builtin tools in both registries
        from app.core.tools.registry import AggregateTool, FilterRowsTool, SelectColumnsTool

        for reg in (reg_a, reg_b):
            reg.register(SelectColumnsTool())
            reg.register(FilterRowsTool())
            reg.register(AggregateTool())

        yield {
            "db_path": db_path,
            "store_a": store_a,
            "store_b": store_b,
            "sys_a": sys_a,
            "sys_b": sys_b,
            "reg_a": reg_a,
            "reg_b": reg_b,
        }


def test_multi_worker_custom_tool_sync(multi_worker_setup):
    """When Worker A creates a tool, Worker B sees it upon sync_if_needed()."""
    env = multi_worker_setup
    store_a, store_b = env["store_a"], env["store_b"]
    sys_a, sys_b = env["sys_a"], env["sys_b"]
    reg_a, reg_b = env["reg_a"], env["reg_b"]

    # Initial sync
    reg_a.sync_if_needed(store_a, sys_a)
    reg_b.sync_if_needed(store_b, sys_b)

    assert "shared_analysis" not in reg_a.all_tools()
    assert "shared_analysis" not in reg_b.all_tools()

    # Worker A creates a custom tool
    rec = CustomToolRecord(
        name="shared_analysis",
        description="Analysis tool created by Worker A",
        kind="transform",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    store_a.create(rec)
    reg_a.register(rec.to_tool())
    sys_a.touch_tools_version()

    # Worker A has the tool; Worker B does not yet have it
    assert "shared_analysis" in reg_a.all_tools()
    assert "shared_analysis" not in reg_b.all_tools()

    # Worker B performs sync_if_needed (triggered on incoming request)
    reg_b.sync_if_needed(store_b, sys_b)

    # Now Worker B has the tool loaded without restart
    assert "shared_analysis" in reg_b.all_tools()
    assert reg_b.get("shared_analysis").name == "shared_analysis"


def test_multi_worker_builtin_disable_and_reset_sync(multi_worker_setup):
    """When Worker A disables/resets a tool, Worker B updates its registry on sync."""
    env = multi_worker_setup
    store_b = env["store_b"]
    sys_a, sys_b = env["sys_a"], env["sys_b"]
    reg_a, reg_b = env["reg_a"], env["reg_b"]

    # Initial state
    reg_a.sync_if_needed(env["store_a"], sys_a)
    reg_b.sync_if_needed(store_b, sys_b)

    assert reg_b.get_tool("aggregate").enabled() is True

    # Worker A disables aggregate
    sys_a.set_builtin_tool_enabled("aggregate", False)

    # Worker B syncs
    reg_b.sync_if_needed(store_b, sys_b)
    assert reg_b.get_tool("aggregate").enabled() is False
    assert "aggregate" not in [t.name for t in reg_b.planner_tools()]

    # Worker A resets all builtin tools
    sys_a.reset_all_builtin_tools()

    # Worker B syncs
    reg_b.sync_if_needed(store_b, sys_b)
    assert reg_b.get_tool("aggregate").enabled() is True
    assert "aggregate" in [t.name for t in reg_b.planner_tools()]


def test_multi_worker_tool_deletion_sync(multi_worker_setup):
    """When Worker A deletes a custom tool, Worker B unregisters it on sync."""
    env = multi_worker_setup
    store_a, store_b = env["store_a"], env["store_b"]
    sys_a, sys_b = env["sys_a"], env["sys_b"]
    reg_a, reg_b = env["reg_a"], env["reg_b"]

    rec = CustomToolRecord(
        name="to_be_deleted",
        description="Tool to delete",
        kind="transform",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    store_a.create(rec)
    reg_a.register(rec.to_tool())
    sys_a.touch_tools_version()

    reg_b.sync_if_needed(store_b, sys_b)
    assert "to_be_deleted" in reg_b.all_tools()

    # Worker A deletes tool
    store_a.delete("to_be_deleted")
    reg_a.unregister("to_be_deleted")
    sys_a.touch_tools_version()

    # Worker B syncs
    reg_b.sync_if_needed(store_b, sys_b)
    assert "to_be_deleted" not in reg_b.all_tools()


def test_concurrent_tool_creation_race_condition(multi_worker_setup):
    """Multiple threads attempting to create a tool with the same name simultaneously."""
    env = multi_worker_setup
    db_path = env["db_path"]

    def try_create(idx: int):
        worker_store = CustomToolStore(db_path)
        rec = CustomToolRecord(
            name="race_winner_tool",
            description=f"Creation attempt from thread {idx}",
            kind="transform",
            implementation_type="sql",
            code="SELECT * FROM {input_table}",
        )
        try:
            worker_store.create(rec)
            return "SUCCESS"
        except ToolAlreadyExistsError:
            return "ALREADY_EXISTS"

    threads = 8
    with concurrent.futures.ThreadPoolExecutor(max_workers=threads) as executor:
        futures = [executor.submit(try_create, i) for i in range(threads)]
        results = [f.result() for f in futures]

    # Exactly one thread should succeed, and all others should catch ToolAlreadyExistsError
    assert results.count("SUCCESS") == 1
    assert results.count("ALREADY_EXISTS") == threads - 1

    # Verify only 1 tool exists in DB
    final_store = CustomToolStore(db_path)
    tools_list = final_store.list()
    assert len(tools_list) == 1
    assert tools_list[0].name == "race_winner_tool"
