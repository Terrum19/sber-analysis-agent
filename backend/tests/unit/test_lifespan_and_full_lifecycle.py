"""End-to-end integration tests for FastAPI lifespan, startup resilience, and full tool lifecycle.

Covers:
- Lifespan startup loading custom tools and applying system settings.
- Graceful handling of corrupted/broken custom tools on startup without crashing the app.
- Full custom tool lifecycle: create -> test -> planner visibility -> execution -> disable -> planner hiding -> restart persistence.
"""

from __future__ import annotations

import tempfile
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_db
from app.api.routes import system, tools
from app.config import settings
from app.core.data.duckdb_manager import DuckDBManager
from app.core.system.store import SystemSettingsStore, get_system_store
from app.core.tools.registry import tool_registry
from app.core.tools.store import (
    BUILTIN_TOOL_NAMES,
    CustomToolRecord,
    CustomToolStore,
    get_tool_load_error,
    load_custom_tools_into_registry,
)
from app.main import lifespan


@pytest.fixture
def lifecycle_env():
    """Isolated environment with temporary databases and DuckDB."""
    with tempfile.TemporaryDirectory() as tmpdir:
        sqlite_file = Path(tmpdir) / "app.sqlite"
        store = CustomToolStore(str(sqlite_file))
        sys_store = SystemSettingsStore(str(sqlite_file))
        db = DuckDBManager(":memory:")

        # Create demo table in duckdb
        db.execute("CREATE TABLE products (id INT, title VARCHAR, price DOUBLE, cost DOUBLE)")
        db.execute(
            "INSERT INTO products VALUES (1, 'Widget', 100.0, 60.0), (2, 'Gadget', 200.0, 150.0)"
        )

        app = FastAPI(lifespan=lifespan)
        app.include_router(tools.router, prefix="/api/tools")
        app.include_router(system.router, prefix="/api/system")

        app.dependency_overrides[tools._get_store] = lambda: store
        app.dependency_overrides[get_system_store] = lambda: sys_store
        app.dependency_overrides[get_db] = lambda: db

        with (
            patch(
                "app.main.load_custom_tools_into_registry",
                side_effect=lambda: load_custom_tools_into_registry(store),
            ),
            patch("app.main.get_system_store", return_value=sys_store),
            patch("app.main.DuckDBManager", return_value=db),
            patch("app.main.cleanup_forever"),
            patch("app.main.restore_saved_sources"),
            patch("app.core.llm.ollama_setup.prepare_forever"),
            patch("app.core.llm.client.LLMClient.warm_up"),
        ):
            yield app, store, sys_store, db

        # Cleanup registry of custom tools and restore builtin tools & settings
        for tool_name in list(tool_registry.all_tools().keys()):
            if tool_name not in BUILTIN_TOOL_NAMES:
                tool_registry.unregister(tool_name)
        for name in BUILTIN_TOOL_NAMES:
            tool = tool_registry.get_tool(name)
            if tool is not None:
                tool.set_enabled(True)
        settings.agent_max_steps = 12


def test_lifespan_startup_resilience_with_broken_tool(lifecycle_env):
    """Verifies that an invalid tool stored in DB doesn't crash app startup."""
    _app, store, sys_store, _ = lifecycle_env

    # 1. Seed store with one good tool and one broken tool
    good_rec = CustomToolRecord(
        name="good_tool",
        description="A good tool",
        kind="transform",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    broken_rec = CustomToolRecord(
        name="broken_tool",
        description="A broken tool with syntax error",
        kind="transform",
        implementation_type="python",
        code="def syntax_error(:\n    pass",
    )
    store.create(good_rec)
    store.create(broken_rec)

    # 2. Disable a builtin tool and set max steps
    sys_store.set_builtin_tool_enabled("aggregate", False)
    sys_store.set_agent_max_steps(8)

    # 3. Simulate startup via load_custom_tools_into_registry and apply_to_runtime
    loaded = load_custom_tools_into_registry(store)
    sys_store.apply_to_runtime()

    assert len(loaded) == 1
    assert loaded[0].name == "good_tool"
    assert "good_tool" in tool_registry.all_tools()
    assert "broken_tool" not in tool_registry.all_tools()
    assert get_tool_load_error("broken_tool") is not None
    assert "Синтаксическая ошибка" in get_tool_load_error("broken_tool")

    # Disabled builtin tool is not in planner_tools
    planner_names = [t.name for t in tool_registry.planner_tools()]
    assert "aggregate" not in planner_names
    assert "good_tool" in planner_names
    assert settings.agent_max_steps == 8


def test_full_tool_lifecycle_e2e(lifecycle_env):
    """Full lifecycle: create -> test -> planner visibility -> toggle disable -> persistence restart."""
    app, store, sys_store, db = lifecycle_env
    client = TestClient(app)

    # 1. Test code before creating
    test_req = {
        "implementation_type": "sql",
        "code": "SELECT id, title, price - cost AS profit FROM {input_table}",
        "table_name": "products",
        "arguments": [],
        "test_arguments": {},
    }
    test_resp = client.post("/api/tools/test", json=test_req)
    assert test_resp.status_code == 200
    assert test_resp.json()["success"] is True
    assert "profit" in test_resp.json()["columns"]

    # 2. Create custom tool
    create_req = {
        "name": "calc_profit",
        "description": "Calculate item profit",
        "kind": "transform",
        "implementation_type": "sql",
        "code": "SELECT id, title, price - cost AS profit FROM {input_table}",
        "arguments": [],
        "test_first": True,
        "test_table": "products",
        "risk_confirmed": True,
    }
    create_resp = client.post("/api/tools", json=create_req)
    assert create_resp.status_code == 201

    # 3. Planner immediately sees the new tool
    planner_names = [t.name for t in tool_registry.planner_tools()]
    assert "calc_profit" in planner_names
    assert "- calc_profit [" in tool_registry.describe()

    # 4. Execute tool directly
    calc_tool = tool_registry.get("calc_profit")
    out_table = calc_tool.run(db, "products")
    rows = db.query(f"SELECT profit FROM {out_table} WHERE title = 'Widget'")
    assert rows[0]["profit"] == 40.0

    # 5. Disable the custom tool via PATCH
    patch_resp = client.patch("/api/tools/calc_profit", json={"enabled": False})
    assert patch_resp.status_code == 200
    assert patch_resp.json()["enabled"] is False

    # 6. Planner no longer sees the disabled tool
    planner_names_after = [t.name for t in tool_registry.planner_tools()]
    assert "calc_profit" not in planner_names_after
    assert "- calc_profit [" not in tool_registry.describe()

    # 7. Simulate server restart: unregister from memory, re-run startup loader
    tool_registry.unregister("calc_profit")
    assert "calc_profit" not in tool_registry.all_tools()

    # Reload from persistent SQLite
    load_custom_tools_into_registry(store)
    sys_store.apply_to_runtime()

    # Tool is restored in registry with enabled=False
    assert "calc_profit" in tool_registry.all_tools()
    assert tool_registry.all_tools()["calc_profit"].enabled() is False
    assert "calc_profit" not in [t.name for t in tool_registry.planner_tools()]

    # 8. Re-enable tool
    patch_resp2 = client.patch("/api/tools/calc_profit", json={"enabled": True})
    assert patch_resp2.status_code == 200
    assert tool_registry.get("calc_profit").enabled() is True
    assert "calc_profit" in [t.name for t in tool_registry.planner_tools()]
