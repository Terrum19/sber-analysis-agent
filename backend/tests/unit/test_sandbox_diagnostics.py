"""Unit tests for Sandbox diagnostics and runtime compatibility.

Covers:
- WASMSandbox parameter compatibility (both mem_mb and memory_mb).
- POST /api/system/test-sandbox endpoint when WASM is available (success, error, exception).
- POST /api/system/test-sandbox endpoint in-process fallback mode.
"""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import system
from app.config import settings
from app.core.sandbox.wasm_runtime import WASMSandbox


@pytest.fixture
def sandbox_client():
    app = FastAPI()
    app.include_router(system.router, prefix="/api/system")
    return TestClient(app)


def test_wasm_sandbox_init_compatibility():
    """Verify WASMSandbox accepts both mem_mb and memory_mb for backward compatibility."""
    sb1 = WASMSandbox(mem_mb=256)
    assert sb1.mem_mb == 256

    sb2 = WASMSandbox(memory_mb=512)
    assert sb2.mem_mb == 512

    sb3 = WASMSandbox(mem_mb=128, memory_mb=256)
    assert sb3.mem_mb == 128


def test_wasm_sandbox_run_python_method():
    """Verify WASMSandbox has run_python method that sets up workspace and delegates to run."""
    sb = WASMSandbox()
    assert hasattr(sb, "run_python")
    with patch.object(sb, "run", return_value={"ok": True}) as mock_run:
        res = sb.run_python("result = 1 + 1")
        assert res == {"ok": True}
        assert mock_run.called


def test_sandbox_diagnostic_pyodide_success(sandbox_client):
    """When WASM is available and runs successfully."""
    mock_sandbox = MagicMock()
    mock_sandbox.run_python = AsyncMock(return_value={"status": "ok", "result": 2})

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = sandbox_client.post("/api/system/test-sandbox")

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["runtime"] == "pyodide"
    assert data["execution_time_ms"] is not None
    assert data["execution_time_ms"] >= 1
    assert data["memory_mb"] == settings.wasm_mem_mb
    assert data["error"] is None


def test_sandbox_diagnostic_pyodide_sync_run_python(sandbox_client):
    """When WASM is available and run_python is synchronous."""
    mock_sandbox = MagicMock()
    mock_sandbox.run_python = MagicMock(return_value={"ok": True, "result": 2})

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = sandbox_client.post("/api/system/test-sandbox")

    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"
    assert resp.json()["runtime"] == "pyodide"


def test_sandbox_diagnostic_pyodide_sandbox_error(sandbox_client):
    """When WASM is available but python execution returns error status."""
    mock_sandbox = MagicMock()
    mock_sandbox.run_python = AsyncMock(
        return_value={"status": "error", "error": "OutOfMemory: abort"}
    )

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = sandbox_client.post("/api/system/test-sandbox")

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "error"
    assert data["runtime"] == "pyodide"
    assert data["execution_time_ms"] is None
    assert "OutOfMemory" in data["error"]


def test_sandbox_diagnostic_pyodide_exception(sandbox_client):
    """When WASM runtime crashes or raises exception during execution."""
    mock_sandbox = MagicMock()
    mock_sandbox.run_python = AsyncMock(
        side_effect=RuntimeError("Subprocess failed to launch Node.js")
    )

    with (
        patch("app.api.routes.system.sandbox_available", return_value=True),
        patch("app.core.sandbox.wasm_runtime.WASMSandbox", return_value=mock_sandbox),
    ):
        resp = sandbox_client.post("/api/system/test-sandbox")

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "error"
    assert data["runtime"] == "pyodide"
    assert "Subprocess failed" in data["error"]


def test_sandbox_diagnostic_fallback_mode(sandbox_client):
    """When WASM is not available, in-process fallback is used."""
    with patch("app.api.routes.system.sandbox_available", return_value=False):
        resp = sandbox_client.post("/api/system/test-sandbox")

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["runtime"] == "in_process_fallback"
    assert data["execution_time_ms"] is not None
    assert data["execution_time_ms"] >= 1
    assert data["error"] is None


def test_sandbox_diagnostic_fallback_exception(sandbox_client):
    """When in-process fallback raises exception."""
    with (
        patch("app.api.routes.system.sandbox_available", return_value=False),
        patch("pandas.DataFrame", side_effect=RuntimeError("Pandas import broken")),
    ):
        resp = sandbox_client.post("/api/system/test-sandbox")

    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "error"
    assert data["runtime"] == "in_process_fallback"
    assert "Pandas import broken" in data["error"]
