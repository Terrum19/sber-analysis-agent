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


def test_wasm_runtime_helpers_coverage(monkeypatch, tmp_path):
    import io
    import subprocess
    from unittest.mock import MagicMock

    from app.core.sandbox.wasm_runtime import (
        SandboxError,
        _netns_prefix,
        _nice_prefix,
        _permission_flag,
        _rss_mb,
        available_mb,
    )

    # 1. _permission_flag
    def fake_run(cmd, **kwargs):
        class Res:
            stdout = "v22.1.0\n"

        return Res()

    monkeypatch.setattr(subprocess, "run", fake_run)
    _permission_flag.cache_clear()
    assert _permission_flag("node") == "--permission"

    def fake_run_v20(cmd, **kwargs):
        class Res:
            stdout = "v20.10.0\n"

        return Res()

    monkeypatch.setattr(subprocess, "run", fake_run_v20)
    _permission_flag.cache_clear()
    assert _permission_flag("node") == "--experimental-permission"

    def fake_run_v18(cmd, **kwargs):
        class Res:
            stdout = "v18.0.0\n"

        return Res()

    monkeypatch.setattr(subprocess, "run", fake_run_v18)
    _permission_flag.cache_clear()
    with pytest.raises(SandboxError, match="Node.js >= 20 is required"):
        _permission_flag("node")

    # 2. _netns_prefix
    monkeypatch.setattr(
        "shutil.which", lambda bin: "/usr/bin/unshare" if bin == "unshare" else None
    )
    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: MagicMock(returncode=0))
    _netns_prefix.cache_clear()
    assert _netns_prefix() == ("/usr/bin/unshare", "-rn")

    monkeypatch.setattr(subprocess, "run", lambda *args, **kwargs: MagicMock(returncode=1))
    _netns_prefix.cache_clear()
    assert _netns_prefix() == ()

    monkeypatch.setattr("shutil.which", lambda bin: None)
    _netns_prefix.cache_clear()
    assert _netns_prefix() == ()

    # 3. _nice_prefix
    monkeypatch.setattr("shutil.which", lambda bin: "/usr/bin/nice" if bin == "nice" else None)
    _nice_prefix.cache_clear()
    assert _nice_prefix() == ("/usr/bin/nice", "-n", "10")

    monkeypatch.setattr("shutil.which", lambda bin: None)
    _nice_prefix.cache_clear()
    assert _nice_prefix() == ()

    # 4. available_mb
    mock_meminfo = "MemTotal: 16000000 kB\nMemAvailable: 8000000 kB\n"
    orig_open = open

    def fake_open_mem(f, *args, **kwargs):
        if "/proc/meminfo" in str(f):
            return io.StringIO(mock_meminfo)
        return orig_open(f, *args, **kwargs)

    monkeypatch.setattr("builtins.open", fake_open_mem)
    assert available_mb() == 8000000 // 1024

    # meminfo without MemAvailable (branch 72->77)
    mock_meminfo_no_avail = "MemTotal: 16000000 kB\n"
    monkeypatch.setattr(
        "builtins.open",
        lambda f, *args, **kwargs: (
            io.StringIO(mock_meminfo_no_avail)
            if "/proc/meminfo" in str(f)
            else orig_open(f, *args, **kwargs)
        ),
    )
    assert available_mb() > 0

    # 5. _rss_mb
    mock_status = "Name: node\nVmRSS: 102400 kB\n"

    def fake_open_rss(f, *args, **kwargs):
        if "/proc/" in str(f):
            return io.StringIO(mock_status)
        return orig_open(f, *args, **kwargs)

    monkeypatch.setattr("builtins.open", fake_open_rss)
    assert _rss_mb(1234) == 100

    # status without VmRSS (branch 87->92)
    mock_status_no_rss = "Name: node\n"
    monkeypatch.setattr(
        "builtins.open",
        lambda f, *args, **kwargs: (
            io.StringIO(mock_status_no_rss) if "/proc/" in str(f) else orig_open(f, *args, **kwargs)
        ),
    )
    assert _rss_mb(1234) == 0


def test_wasm_sandbox_spawn_and_watch_coverage(monkeypatch, tmp_path):
    import subprocess
    from unittest.mock import MagicMock

    from app.core.sandbox.wasm_runtime import SandboxError, WASMSandbox

    sb = WASMSandbox()

    # 1. run when not available raises SandboxError
    monkeypatch.setattr(sb, "available", lambda: False)
    with pytest.raises(SandboxError, match="Pyodide runtime is not installed"):
        sb.run("1+1", tmp_path)

    # 2. _watch cases
    proc_done = MagicMock()
    proc_done.poll.return_value = 0
    assert sb._watch(proc_done, limit=1000) is None

    # Normal loop iteration through else (lines 216-217)
    proc_loop = MagicMock()
    proc_loop.poll.side_effect = [None, 0]
    proc_loop.pid = 9997
    monkeypatch.setattr("time.sleep", lambda s: None)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime._rss_mb", lambda pid: 10)
    sb_normal = WASMSandbox(timeout_s=100)
    assert sb_normal._watch(proc_loop, limit=1000) is None

    # Timeout in _watch
    sb_timeout = WASMSandbox(timeout_s=-1)
    proc_timeout = MagicMock()
    proc_timeout.poll.return_value = None
    proc_timeout.pid = 9999
    monkeypatch.setattr("os.killpg", MagicMock())
    assert "timed out after" in sb_timeout._watch(proc_timeout, limit=1000)

    # Memory limit in _watch
    sb_mem = WASMSandbox(timeout_s=100)
    proc_mem = MagicMock()
    proc_mem.poll.return_value = None
    proc_mem.pid = 9998
    monkeypatch.setattr("app.core.sandbox.wasm_runtime._rss_mb", lambda pid: 2000)
    monkeypatch.setattr("os.killpg", MagicMock(side_effect=ProcessLookupError))
    assert "exceeded the memory limit" in sb_mem._watch(proc_mem, limit=1000)

    # 3. _spawn reply cases
    class FakeProcess:
        def __init__(self, reply_text, returncode=0):
            self.stdin = MagicMock()
            self.returncode = returncode
            self.pid = 1234
            self._reply_text = reply_text

        def poll(self):
            return self.returncode

        def wait(self):
            pass

    # Normal success
    monkeypatch.setattr(sb, "command", lambda w: ["node"])
    monkeypatch.setattr(sb, "_watch", lambda p, limit: None)

    def fake_popen_ok(*args, **kwargs):
        stdout = kwargs["stdout"]
        stdout.write(b'{"ok": true, "stdout": "hello"}\n')
        return FakeProcess('{"ok": true}')

    monkeypatch.setattr(subprocess, "Popen", fake_popen_ok)
    res = sb._spawn("print(1)", tmp_path)
    assert res["ok"] is True

    # Error reply from runner
    def fake_popen_err(*args, **kwargs):
        stdout = kwargs["stdout"]
        stdout.write(b'{"ok": false, "error": "Pyodide syntax error"}\n')
        return FakeProcess('{"ok": false}')

    monkeypatch.setattr(subprocess, "Popen", fake_popen_err)
    with pytest.raises(SandboxError, match="Pyodide syntax error"):
        sb._spawn("broken code", tmp_path)

    # Corrupted / invalid output
    def fake_popen_corrupt(*args, **kwargs):
        stdout = kwargs["stdout"]
        stderr = kwargs["stderr"]
        stdout.write(b"NOT A JSON\n")
        stderr.write(b"Process crashed\n")
        return FakeProcess("not json", returncode=1)

    monkeypatch.setattr(subprocess, "Popen", fake_popen_corrupt)
    with pytest.raises(SandboxError, match="sandbox exited with code 1"):
        sb._spawn("code", tmp_path)

    # Watch killed reason
    monkeypatch.setattr(sb, "_watch", lambda p, limit: "Process killed by memory limit")
    with pytest.raises(SandboxError, match="Process killed by memory limit"):
        sb._spawn("code", tmp_path)


def test_wasm_sandbox_command_and_available(monkeypatch, tmp_path):
    import subprocess
    from unittest.mock import MagicMock

    from app.core.sandbox.wasm_runtime import WASMSandbox, _permission_flag, _rss_mb, available_mb

    sb = WASMSandbox(runtime_dir=str(tmp_path))

    # 1. available() True and False
    pyodide_file = tmp_path / "node_modules" / "pyodide" / "pyodide.mjs"
    pyodide_file.parent.mkdir(parents=True, exist_ok=True)
    pyodide_file.write_text("// mock pyodide")

    monkeypatch.setattr("shutil.which", lambda bin: "/usr/bin/node")
    assert sb.available() is True

    monkeypatch.setattr("shutil.which", lambda bin: None)
    assert sb.available() is False

    # 2. command()
    monkeypatch.setattr("shutil.which", lambda bin: "/usr/bin/node")
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda *args, **kwargs: MagicMock(stdout="v22.0.0", returncode=0),
    )
    _permission_flag.cache_clear()
    cmd = sb.command(tmp_path / "work")
    assert any("runner.mjs" in arg for arg in cmd)

    # 3. run_python with mock spawn
    monkeypatch.setattr(sb, "available", lambda: True)
    monkeypatch.setattr(sb, "_spawn", lambda code, work: {"ok": True, "res": 123})
    res = sb.run_python("result = 123")
    assert res == {"ok": True, "res": 123}

    # 4. OSError fallbacks in available_mb and _rss_mb
    def raise_oserror(f, *args, **kwargs):
        raise OSError("File not found")

    monkeypatch.setattr("builtins.open", raise_oserror)
    assert available_mb() > 0
    assert _rss_mb(99999) == 0
