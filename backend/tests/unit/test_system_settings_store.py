"""Unit-тесты для SystemSettingsStore и управления системными настройками."""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

from app.core.system.store import SystemSettingsStore
from app.core.tools.registry import tool_registry


@pytest.fixture
def temp_system_store():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = str(Path(tmpdir) / "test_settings.sqlite")
        store = SystemSettingsStore(sqlite_path=db_path)
        yield store
        store.reset_all_builtin_tools()
        from app.config import settings

        settings.agent_max_steps = 12


def test_system_settings_get_set(temp_system_store: SystemSettingsStore):
    assert temp_system_store.get("custom_key") is None
    assert temp_system_store.get("custom_key", "default_val") == "default_val"

    temp_system_store.set("custom_key", "hello_world")
    assert temp_system_store.get("custom_key") == "hello_world"

    # Update value
    temp_system_store.set("custom_key", "updated_val")
    assert temp_system_store.get("custom_key") == "updated_val"


def test_agent_max_steps(temp_system_store: SystemSettingsStore):
    # Default is 12
    assert temp_system_store.get_agent_max_steps() == 12

    # Set valid values
    assert temp_system_store.set_agent_max_steps(5) == 5
    assert temp_system_store.get_agent_max_steps() == 5

    assert temp_system_store.set_agent_max_steps(20) == 20
    assert temp_system_store.get_agent_max_steps() == 20

    # Bounds check: < 3 or > 25
    with pytest.raises(ValueError, match="от 3 до 25"):
        temp_system_store.set_agent_max_steps(2)

    with pytest.raises(ValueError, match="от 3 до 25"):
        temp_system_store.set_agent_max_steps(26)

    # Corrupted / invalid string in DB falls back to default
    temp_system_store.set("agent_max_steps", "not_a_number")
    assert temp_system_store.get_agent_max_steps() == 12


def test_disabled_builtin_tools(temp_system_store: SystemSettingsStore):
    assert temp_system_store.get_disabled_builtin_tools() == set()

    # Disable aggregate
    temp_system_store.set_builtin_tool_enabled("aggregate", False)
    disabled = temp_system_store.get_disabled_builtin_tools()
    assert "aggregate" in disabled
    assert tool_registry._tools["aggregate"].enabled() is False

    # Corrupted JSON handling
    temp_system_store.set("disabled_builtin_tools", "{invalid_json")
    assert temp_system_store.get_disabled_builtin_tools() == set()

    # Re-enable aggregate
    temp_system_store.set_builtin_tool_enabled("aggregate", True)
    assert "aggregate" not in temp_system_store.get_disabled_builtin_tools()
    assert tool_registry._tools["aggregate"].enabled() is True

    # Invalid tool name check
    with pytest.raises(ValueError, match="не является встроенным"):
        temp_system_store.set_builtin_tool_enabled("non_existent_tool_xyz", False)


def test_reset_all_builtin_tools(temp_system_store: SystemSettingsStore):
    temp_system_store.set_builtin_tool_enabled("aggregate", False)
    temp_system_store.set_builtin_tool_enabled("filter_rows", False)

    assert "aggregate" in temp_system_store.get_disabled_builtin_tools()
    assert "filter_rows" in temp_system_store.get_disabled_builtin_tools()

    re_enabled = temp_system_store.reset_all_builtin_tools()
    assert "aggregate" in re_enabled
    assert "filter_rows" in re_enabled

    assert temp_system_store.get_disabled_builtin_tools() == set()
    assert tool_registry._tools["aggregate"].enabled() is True
    assert tool_registry._tools["filter_rows"].enabled() is True


def test_apply_to_runtime(temp_system_store: SystemSettingsStore):
    # Disable via store directly
    temp_system_store.set("disabled_builtin_tools", '["aggregate", "rename_column"]')
    temp_system_store.apply_to_runtime()

    assert tool_registry._tools["aggregate"].enabled() is False
    assert tool_registry._tools["rename_column"].enabled() is False

    # Cleanup
    temp_system_store.reset_all_builtin_tools()
    assert tool_registry._tools["aggregate"].enabled() is True
    assert tool_registry._tools["rename_column"].enabled() is True


def test_system_store_rollback_on_error(temp_system_store: SystemSettingsStore):
    with pytest.raises(RuntimeError), temp_system_store._connect() as conn:
        conn.execute(
            "INSERT INTO system_settings (key, value, updated_at) VALUES ('rollback_key', 'val', 1)"
        )
        raise RuntimeError("Force rollback")

    assert temp_system_store.get("rollback_key") is None


def test_get_system_store_singleton():
    from app.core.system.store import get_system_store

    store1 = get_system_store()
    store2 = get_system_store()
    assert store1 is store2


def test_system_store_llm_settings(temp_system_store: SystemSettingsStore):
    # Default settings
    cfg = temp_system_store.get_llm_settings()
    assert "base_url" in cfg
    assert "model" in cfg
    assert "num_ctx" in cfg

    # Update valid settings
    updated = temp_system_store.set_llm_settings(
        base_url="http://remote-host:11434/v1",
        model="deepseek-coder:6.7b",
        num_ctx=32768,
    )
    assert updated["base_url"] == "http://remote-host:11434/v1"
    assert updated["model"] == "deepseek-coder:6.7b"
    assert updated["num_ctx"] == 32768

    # Check persistence
    cfg2 = temp_system_store.get_llm_settings()
    assert cfg2["base_url"] == "http://remote-host:11434/v1"
    assert cfg2["model"] == "deepseek-coder:6.7b"
    assert cfg2["num_ctx"] == 32768

    # Invalid URL error
    with pytest.raises(ValueError, match="должен начинаться с http:// или https://"):
        temp_system_store.set_llm_settings(base_url="ftp://invalid-url")

    # Empty model error
    with pytest.raises(ValueError, match="не может быть пустым"):
        temp_system_store.set_llm_settings(model="   ")

    # Invalid context window bounds
    with pytest.raises(ValueError, match="Размер контекста должен быть"):
        temp_system_store.set_llm_settings(num_ctx=500)

    with pytest.raises(ValueError, match="Размер контекста должен быть"):
        temp_system_store.set_llm_settings(num_ctx=300000)

    # Invalid num_ctx in DB falls back
    temp_system_store.set("llm_num_ctx", "invalid_num")
    assert isinstance(temp_system_store.get_llm_settings()["num_ctx"], int)

    # apply_to_runtime sets settings
    temp_system_store.apply_to_runtime()
    from app.config import settings

    assert settings.llm_base_url == "http://remote-host:11434/v1"
    assert settings.llm_model == "deepseek-coder:6.7b"
    assert settings.llm_num_ctx == 32768


def test_tools_versioning(temp_system_store):
    # Initial version is 0.0 if not set
    assert temp_system_store.get_tools_version() == 0.0

    # Touch version updates timestamp
    v1 = temp_system_store.touch_tools_version()
    assert v1 > 0
    assert temp_system_store.get_tools_version() == v1

    # Corrupted version falls back to 0.0
    temp_system_store.set("custom_tools_updated_at", "not_a_float")
    assert temp_system_store.get_tools_version() == 0.0


def test_system_settings_memory_store():
    from app.core.system.store import SystemSettingsStore

    mem_store = SystemSettingsStore(":memory:")
    mem_store.set("foo", "bar")
    assert mem_store.get("foo") == "bar"

    mem_store.set_agent_max_steps(15)
    assert mem_store.get_agent_max_steps() == 15


def test_alias_canonical_resolution_and_sync(temp_system_store):
    from app.core.tools.registry import tool_registry

    # 1. Disabling via alias resolves to canonical tool
    temp_system_store.set_builtin_tool_enabled("funnel-drop-off", False)
    disabled = temp_system_store.get_disabled_builtin_tools()
    assert "funnel_drop_off" in disabled
    assert "funnel-drop-off" not in disabled
    assert tool_registry.get_tool("funnel_drop_off").enabled() is False

    # 2. Enabling canonical tool re-enables it cleanly
    temp_system_store.set_builtin_tool_enabled("funnel_drop_off", True)
    assert "funnel_drop_off" not in temp_system_store.get_disabled_builtin_tools()
    assert tool_registry.get_tool("funnel_drop_off").enabled() is True

    # 3. sync_if_needed
    tool_registry._synced_version = 0.0
    tool_registry.sync_if_needed(system_store=temp_system_store)
    assert tool_registry._synced_version == temp_system_store.get_tools_version()


def test_system_settings_memory_store_rollback():
    mem_store = SystemSettingsStore(":memory:")
    with pytest.raises(RuntimeError, match="simulated failure"), mem_store._connect() as conn:
        conn.execute("CREATE TABLE dummy (id INT)")
        raise RuntimeError("simulated failure")


def test_system_settings_branches_coverage(temp_system_store: SystemSettingsStore):
    from unittest.mock import patch

    # 1. disabled_builtin_tools JSON is valid JSON but not a list (branch 115->119)
    temp_system_store.set("disabled_builtin_tools", '{"not": "a_list"}')
    assert temp_system_store.get_disabled_builtin_tools() == set()

    # 2. set_llm_settings without num_ctx (branch 205->213)
    res = temp_system_store.set_llm_settings(model="llama3-branch-test")
    assert res["model"] == "llama3-branch-test"

    # 3. reset_all_builtin_tools when get_tool returns None (branch 222->220)
    with patch.object(tool_registry, "get_tool", return_value=None):
        re_enabled = temp_system_store.reset_all_builtin_tools()
        assert isinstance(re_enabled, list)


def test_system_store_embed_settings(temp_system_store: SystemSettingsStore, monkeypatch):
    from app.config import settings
    from app.core.data import table_vectors

    monkeypatch.setattr(settings, "embed_model", "bge-m3")
    monkeypatch.setattr(settings, "embed_base_url", "")

    # Ничего не сохранено: значения из окружения.
    assert temp_system_store.get_embed_settings() == {"model": "bge-m3", "base_url": ""}

    monkeypatch.setattr(table_vectors, "_down_until", 123.0)
    monkeypatch.setattr(table_vectors, "_columns_down_until", 456.0)
    updated = temp_system_store.set_embed_settings(
        model="baai/bge-m3", base_url=" http://embed-host:8000/v1/ "
    )
    assert updated == {"model": "baai/bge-m3", "base_url": "http://embed-host:8000/v1"}
    assert settings.embed_model == "baai/bge-m3"
    assert settings.embed_base_url == "http://embed-host:8000/v1"
    # Новая модель или адрес — прежний сбой сервера забыт.
    assert table_vectors._down_until == 0.0
    assert table_vectors._columns_down_until == 0.0

    # Пустая модель сохраняется как «выключено», а не как «не задано».
    temp_system_store.set_embed_settings(model="", base_url="")
    assert temp_system_store.get_embed_settings() == {"model": "", "base_url": ""}
    assert settings.embed_model == ""

    with pytest.raises(ValueError, match="должен начинаться с http:// или https://"):
        temp_system_store.set_embed_settings(base_url="ftp://invalid")
    # Одно поле не затирает другое.
    temp_system_store.set_embed_settings(model="bge-m3")
    assert temp_system_store.get_embed_settings() == {"model": "bge-m3", "base_url": ""}

    # Сохранённое применяется при старте.
    monkeypatch.setattr(settings, "embed_model", "other")
    temp_system_store.apply_to_runtime()
    assert settings.embed_model == "bge-m3"
