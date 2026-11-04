"""Regression tests for tool alias resolution and identity.

Covers:
- Tool aliases (e.g. 'funnel-drop-off' -> 'funnel_drop_off') canonical resolution.
- Disabling/enabling by alias updates canonical state consistently.
- Prevention of duplicate/split state in SQLite settings.
- Disabled aliases raise KeyError on access and are excluded from planner.
- API endpoints correctly handle aliases for PATCH and DELETE operations.
"""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import tools
from app.core.system.store import SystemSettingsStore, get_system_store
from app.core.tools.registry import tool_registry


@pytest.fixture
def alias_test_app():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = str(Path(tmpdir) / "test_alias.sqlite")
        sys_store = SystemSettingsStore(db_path)

        app = FastAPI()
        app.include_router(tools.router, prefix="/api/tools")
        app.dependency_overrides[tools._get_system_store] = lambda: sys_store
        app.dependency_overrides[get_system_store] = lambda: sys_store

        client = TestClient(app)
        yield client, sys_store

        # Ensure tools are reset back to enabled
        sys_store.reset_all_builtin_tools()


def test_alias_resolution_in_registry():
    """Verify alias mapping and canonical resolution."""
    assert "funnel-drop-off" in tool_registry._aliases
    assert tool_registry.resolve_canonical_name("funnel-drop-off") == "funnel_drop_off"
    assert tool_registry.resolve_canonical_name("funnel_drop_off") == "funnel_drop_off"
    assert tool_registry.resolve_canonical_name("select_columns") == "select_columns"
    assert tool_registry.resolve_canonical_name("nonexistent") == "nonexistent"


def test_disable_and_enable_via_alias(alias_test_app):
    """Disabling via alias disables canonical tool and persists canonical name only."""
    _, sys_store = alias_test_app

    # Disable using alias name
    sys_store.set_builtin_tool_enabled("funnel-drop-off", False)

    disabled = sys_store.get_disabled_builtin_tools()
    assert "funnel_drop_off" in disabled
    assert "funnel-drop-off" not in disabled

    # Both alias and canonical tool in registry are disabled
    assert tool_registry.get_tool("funnel_drop_off").enabled() is False
    assert tool_registry.get_tool("funnel-drop-off").enabled() is False

    with pytest.raises(KeyError):
        tool_registry.get("funnel_drop_off")
    with pytest.raises(KeyError):
        tool_registry.get("funnel-drop-off")

    planner_names = [t.name for t in tool_registry.planner_tools()]
    assert "funnel_drop_off" not in planner_names
    assert "funnel-drop-off" not in planner_names

    # Re-enable using canonical name
    sys_store.set_builtin_tool_enabled("funnel_drop_off", True)
    assert "funnel_drop_off" not in sys_store.get_disabled_builtin_tools()
    assert tool_registry.get_tool("funnel_drop_off").enabled() is True
    assert tool_registry.get_tool("funnel-drop-off").enabled() is True
    assert tool_registry.get("funnel_drop_off") is not None
    assert tool_registry.get("funnel-drop-off") is not None


def test_alias_api_patch_and_delete(alias_test_app):
    """API endpoints correctly resolve aliases when disabling, enabling, and deleting."""
    client, sys_store = alias_test_app

    # 1. PATCH disable via alias
    resp_disable = client.patch("/api/tools/funnel-drop-off", json={"enabled": False})
    if resp_disable.status_code != 200:
        print("422 DETAIL:", resp_disable.json())
    assert resp_disable.status_code == 200
    assert resp_disable.json()["name"] == "funnel_drop_off"
    assert resp_disable.json()["enabled"] is False
    assert "funnel_drop_off" in sys_store.get_disabled_builtin_tools()

    # 2. PATCH enable via alias
    resp_enable = client.patch("/api/tools/funnel-drop-off", json={"enabled": True})
    assert resp_enable.status_code == 200
    assert resp_enable.json()["name"] == "funnel_drop_off"
    assert resp_enable.json()["enabled"] is True
    assert "funnel_drop_off" not in sys_store.get_disabled_builtin_tools()

    # 3. DELETE via alias should be rejected because it's a builtin tool
    resp_del = client.delete("/api/tools/funnel-drop-off")
    assert resp_del.status_code == 400
    assert "не может быть удалён" in resp_del.json()["detail"]
