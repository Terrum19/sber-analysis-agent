"""Unit-тесты для API системных настроек и диагностики (/api/system)."""

from __future__ import annotations

import tempfile
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from app.api.routes import system, tools
from app.core.data.duckdb_manager import DuckDBManager
from app.core.system.store import SystemSettingsStore
from app.core.tools.registry import tool_registry
from app.core.tools.store import CustomToolStore
from app.main import app


@pytest.fixture
def test_system_client():
    with tempfile.TemporaryDirectory() as tmpdir:
        sqlite_path = str(Path(tmpdir) / "test_system_sessions.sqlite")
        duckdb_path = str(Path(tmpdir) / "test_system_main.duckdb")

        test_store = SystemSettingsStore(sqlite_path=sqlite_path)
        test_custom_store = CustomToolStore(sqlite_path)
        test_db = DuckDBManager(duckdb_path)

        app.state.db = test_db
        app.dependency_overrides[system._get_db] = lambda: test_db
        app.dependency_overrides[system.get_system_store] = lambda: test_store
        app.dependency_overrides[tools._get_store] = lambda: test_custom_store
        app.dependency_overrides[tools.get_db] = lambda: test_db
        app.dependency_overrides[tools.get_system_store] = lambda: test_store

        client = TestClient(app)
        yield client, test_store, test_db

        app.dependency_overrides.clear()
        test_store.reset_all_builtin_tools()
        test_db.close()


def test_get_system_status(test_system_client):
    client, _store, db = test_system_client

    # Create dummy user table and temp table
    db.execute("CREATE TABLE products (id INT, title VARCHAR)")
    db.execute("CREATE TABLE temp_result_v1 AS SELECT * FROM products")

    resp = client.get("/api/system/status")
    assert resp.status_code == 200
    data = resp.json()

    assert "storage" in data
    assert data["storage"]["active_tables_count"] >= 1
    assert data["storage"]["temp_tables_count"] >= 1
    assert "llm" in data
    assert "sandbox" in data
    assert "planner" in data
    assert data["planner"]["max_steps"] == 12


def test_ping_llm_ollama_success(test_system_client):
    client, _, _ = test_system_client

    mock_resp = AsyncMock()
    mock_resp.status_code = 200

    with patch("httpx.AsyncClient.get", new_callable=AsyncMock) as mock_get:
        mock_get.return_value = mock_resp
        resp = client.post("/api/system/ping-llm")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "ok"
        assert data["latency_ms"] >= 1


def test_ping_llm_openai_fallback_success(test_system_client):
    client, _, _ = test_system_client

    async def side_effect(url, **kwargs):
        if "version" in url:
            raise ConnectionError("Ollama not running")
        mock = AsyncMock()
        mock.status_code = 200
        return mock

    with patch("httpx.AsyncClient.get", side_effect=side_effect):
        resp = client.post("/api/system/ping-llm")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "ok"
        assert data["latency_ms"] >= 1


def test_ping_llm_failure(test_system_client):
    client, _, _ = test_system_client

    with patch("httpx.AsyncClient.get", side_effect=ConnectionError("Cannot connect")):
        resp = client.post("/api/system/ping-llm")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "unreachable"
        assert "Cannot connect" in data["error"]


def test_test_sandbox_fallback(test_system_client):
    client, _, _ = test_system_client

    with patch("app.api.routes.system.sandbox_available", return_value=False):
        resp = client.post("/api/system/test-sandbox")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "ok"
        assert data["runtime"] == "in_process_fallback"
        assert data["execution_time_ms"] >= 1


def test_test_sandbox_pyodide_success(test_system_client):
    client, _, _ = test_system_client

    mock_sandbox = AsyncMock()
    mock_sandbox.run_python.return_value = {"status": "ok"}

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = client.post("/api/system/test-sandbox")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "ok"
        assert data["runtime"] == "pyodide"


def test_test_sandbox_pyodide_error(test_system_client):
    client, _, _ = test_system_client

    mock_sandbox = AsyncMock()
    mock_sandbox.run_python.return_value = {"status": "error", "error": "Pyodide crashed"}

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = client.post("/api/system/test-sandbox")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "error"
        assert "Pyodide crashed" in data["error"]


def test_clean_temp_tables(test_system_client):
    client, _, db = test_system_client

    db.execute("CREATE TABLE deals (id INT)")
    db.execute("CREATE TABLE temp_result_v1 AS SELECT * FROM deals")
    db.execute("CREATE TABLE _temp_cache AS SELECT * FROM deals")

    # Clean
    resp = client.post("/api/system/clean-temp-tables")
    assert resp.status_code == 200
    data = resp.json()
    assert data["dropped_count"] == 2
    assert "2" in data["message"]

    # Clean again when empty
    resp2 = client.post("/api/system/clean-temp-tables")
    assert resp2.status_code == 200
    assert resp2.json()["dropped_count"] == 0


def test_clean_temp_tables_preserves_keep(test_system_client, monkeypatch):
    client, _, db = test_system_client

    db.execute("CREATE TABLE deals (id INT)")
    db.execute("CREATE TABLE temp_result_v1 AS SELECT * FROM deals")
    db.execute("CREATE TABLE temp_result_v2 AS SELECT * FROM deals")

    # Mock collect_keep to protect temp_result_v1
    monkeypatch.setattr("app.api.routes.system.collect_keep", lambda: {"temp_result_v1"})

    resp = client.post("/api/system/clean-temp-tables")
    assert resp.status_code == 200
    assert resp.json()["dropped_count"] == 1

    tables = [row["name"] for row in db.query("SHOW TABLES")]
    assert "temp_result_v1" in tables
    assert "temp_result_v2" not in tables


def test_runtime_config_get_and_patch(test_system_client):
    client, store, _ = test_system_client

    # GET
    resp = client.get("/api/system/runtime-config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["max_steps"] == 12
    assert "llm_base_url" in data
    assert "llm_model" in data
    assert "llm_num_ctx" in data

    # PATCH valid max_steps & LLM
    resp_patch = client.patch(
        "/api/system/runtime-config",
        json={
            "max_steps": 18,
            "llm_base_url": "http://127.0.0.1:8000/v1",
            "llm_model": "qwen2.5-coder:32b",
            "llm_num_ctx": 65536,
        },
    )
    assert resp_patch.status_code == 200
    res_data = resp_patch.json()
    assert res_data["max_steps"] == 18
    assert res_data["llm_base_url"] == "http://127.0.0.1:8000/v1"
    assert res_data["llm_model"] == "qwen2.5-coder:32b"
    assert res_data["llm_num_ctx"] == 65536
    assert store.get_agent_max_steps() == 18

    # PATCH invalid bounds
    resp_inv1 = client.patch("/api/system/runtime-config", json={"max_steps": 2})
    assert resp_inv1.status_code == 422

    resp_inv2 = client.patch("/api/system/runtime-config", json={"max_steps": 26})
    assert resp_inv2.status_code == 422

    # PATCH invalid LLM url
    resp_inv_url = client.patch("/api/system/runtime-config", json={"llm_base_url": "bad://url"})
    assert resp_inv_url.status_code == 400


@pytest.fixture
def embed_settings(monkeypatch):
    from app.config import settings

    monkeypatch.setattr(settings, "embed_model", "bge-m3")
    monkeypatch.setattr(settings, "embed_base_url", "")
    return settings


def test_runtime_config_embeddings(test_system_client, embed_settings):
    client, store, _ = test_system_client

    data = client.get("/api/system/runtime-config").json()
    assert data["embed_model"] == "bge-m3"
    assert data["embed_base_url"] == ""
    status = client.get("/api/system/status").json()
    assert status["embeddings"] == {"model": "bge-m3", "base_url": ""}

    resp = client.patch(
        "/api/system/runtime-config",
        json={"embed_model": " baai/bge-m3 ", "embed_base_url": "https://openrouter.ai/api/v1/"},
    )
    assert resp.status_code == 200
    assert resp.json()["embed_model"] == "baai/bge-m3"
    assert resp.json()["embed_base_url"] == "https://openrouter.ai/api/v1"
    assert embed_settings.embed_model == "baai/bge-m3"
    assert embed_settings.embed_base_url == "https://openrouter.ai/api/v1"
    assert client.get("/api/system/status").json()["embeddings"]["model"] == "baai/bge-m3"

    # Пустая модель выключает эмбеддинги, пустой адрес — тот же сервер, что у LLM.
    resp = client.patch(
        "/api/system/runtime-config", json={"embed_model": "", "embed_base_url": ""}
    )
    assert resp.status_code == 200
    assert resp.json()["embed_model"] == ""
    assert embed_settings.embed_model == ""
    assert embed_settings.embed_base_url == ""

    # Остальные поля не трогают эмбеддинги.
    client.patch("/api/system/runtime-config", json={"embed_model": "bge-m3"})
    client.patch("/api/system/runtime-config", json={"max_steps": 15})
    assert store.get_embed_settings()["model"] == "bge-m3"

    bad = client.patch("/api/system/runtime-config", json={"embed_base_url": "ftp://host"})
    assert bad.status_code == 400
    assert embed_settings.embed_base_url == ""


def test_wasm_sandbox_init_compatibility():
    from app.core.sandbox.wasm_runtime import WASMSandbox

    # Both mem_mb and memory_mb are accepted
    sb1 = WASMSandbox(mem_mb=512)
    assert sb1.mem_mb == 512

    sb2 = WASMSandbox(memory_mb=768)
    assert sb2.mem_mb == 768


def test_disable_and_reset_builtin_tools_api(test_system_client):
    client, _store, _ = test_system_client

    # Disable built-in tool aggregate
    patch_resp = client.patch("/api/tools/aggregate", json={"enabled": False})
    assert patch_resp.status_code == 200
    data = patch_resp.json()
    assert data["name"] == "aggregate"
    assert data["enabled"] is False
    assert data["is_custom"] is False
    assert tool_registry._tools["aggregate"].enabled() is False

    # Attempt to change code of built-in tool
    inv_resp = client.patch("/api/tools/aggregate", json={"code": "SELECT 1"})
    assert inv_resp.status_code == 400

    # Reset all built-in tools
    reset_resp = client.post("/api/tools/reset-builtin")
    assert reset_resp.status_code == 200
    re_enabled = reset_resp.json()
    assert "aggregate" in re_enabled
    assert tool_registry._tools["aggregate"].enabled() is True


def test_system_helpers_and_edge_cases():
    from app.api.routes.system import _format_size, _get_db, _get_file_size

    # _get_db
    assert _get_db() is not None

    # _format_size
    assert _format_size(500) == "500 B"
    assert _format_size(2048) == "2.0 KB"
    assert _format_size(3 * 1024 * 1024) == "3.0 MB"
    assert _format_size(4 * 1024 * 1024 * 1024) == "4.0 GB"

    # _get_file_size
    assert _get_file_size("/non/existent/path/xyz.db") == 0
    with (
        patch("pathlib.Path.is_file", return_value=True),
        patch("pathlib.Path.stat", side_effect=OSError("Mock OS error")),
    ):
        assert _get_file_size("/fake/path.db") == 0


def test_ping_llm_server_500_error(test_system_client):
    client, _, _ = test_system_client

    async def side_effect(url, **kwargs):
        if "version" in url:
            raise ConnectionError("Ollama down")
        mock = AsyncMock()
        mock.status_code = 502
        return mock

    with patch("httpx.AsyncClient.get", side_effect=side_effect):
        resp = client.post("/api/system/ping-llm")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "unreachable"
        assert "HTTP 502" in data["error"]


def test_test_sandbox_pyodide_exception(test_system_client):
    client, _, _ = test_system_client

    mock_sandbox = AsyncMock()
    mock_sandbox.run_python.side_effect = RuntimeError("Fatal WASM sandbox error")

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = client.post("/api/system/test-sandbox")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "error"
        assert "Fatal WASM sandbox error" in data["error"]


def test_test_sandbox_fallback_exception(test_system_client):
    client, _, _ = test_system_client

    with (
        patch("app.api.routes.system.sandbox_available", return_value=False),
        patch("pandas.DataFrame", side_effect=RuntimeError("Pandas fatal error")),
    ):
        resp = client.post("/api/system/test-sandbox")
        assert resp.status_code == 200
        data = resp.json()
        assert data["status"] == "error"
        assert "Pandas fatal error" in data["error"]


def test_patch_runtime_config_only_max_steps(test_system_client):
    """Update only max_steps without any LLM settings to hit branch 287->300."""
    client, store, _ = test_system_client
    resp = client.patch("/api/system/runtime-config", json={"max_steps": 15})
    assert resp.status_code == 200
    assert resp.json()["max_steps"] == 15
    assert store.get_agent_max_steps() == 15


@pytest.mark.asyncio
async def test_ping_llm_models_fallback_with_and_without_api_key(monkeypatch):
    """When /api/version returns != 200, test fallback with api_key and with not-needed."""
    from pydantic import SecretStr

    from app.api.routes.system import ping_llm
    from app.config import settings

    class FakeResp:
        def __init__(self, code):
            self.status_code = code

    class FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def get(self, url, headers=None):
            if "/api/version" in url:
                return FakeResp(404)
            if "/models" in url:
                return FakeResp(200)
            return FakeResp(500)

    monkeypatch.setattr("httpx.AsyncClient", FakeClient)

    # 1. With custom api_key (line 148 executed)
    monkeypatch.setattr(settings, "llm_api_key", SecretStr("secret-token-xyz"))
    res1 = await ping_llm()
    assert res1.status == "ok"

    # 2. Without api_key (api_key == 'not-needed', line 147->150 taken)
    monkeypatch.setattr(settings, "llm_api_key", SecretStr("not-needed"))
    res2 = await ping_llm()
    assert res2.status == "ok"


def test_ping_llm_auth_error_is_not_ok(test_system_client):
    client, _, _ = test_system_client

    async def side_effect(url, **kwargs):
        if "version" in url:
            raise ConnectionError("Ollama down")
        mock = AsyncMock()
        mock.status_code = 401
        return mock

    with patch("httpx.AsyncClient.get", side_effect=side_effect):
        data = client.post("/api/system/ping-llm").json()
        assert data["status"] == "unreachable"
        assert "HTTP 401" in data["error"]


def test_app_branding_and_system_prompt():
    from app.core.llm.prompts.system_analyst import SYSTEM_ANALYST

    assert app.title == "Quaestor - Analytical Agent"
    assert "Quaestor - Analytical Agent" in SYSTEM_ANALYST
