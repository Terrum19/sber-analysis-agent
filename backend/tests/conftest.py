import logging
import os

os.environ.setdefault("NO_PROXY", "*")
os.environ.setdefault("no_proxy", "*")

import pytest

from app.config import settings
from app.core import logging_setup


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    for item in items:
        if "integration" in item.path.parts:
            item.add_marker(pytest.mark.integration)
        if "benchmark" in item.path.parts:
            item.add_marker(pytest.mark.benchmark)


@pytest.fixture(autouse=True)
def _isolated_storage(request: pytest.FixtureRequest, tmp_path_factory, monkeypatch):
    """Хранилище каждого теста — во временной папке.

    Пути по умолчанию относительные (backend/storage/...) и считаются от cwd:
    из backend/ тесты писали дашборды, DuckDB и сессии в backend/backend/storage.
    Тесты дефолтов конфигурации проверяют сами значения — их не трогаем.
    """
    if request.module.__name__.endswith("test_config_env"):
        return
    root = tmp_path_factory.mktemp("storage")
    monkeypatch.setattr(settings, "storage_dir", str(root))
    monkeypatch.setattr(settings, "duckdb_path", str(root / "duckdb" / "main.duckdb"))
    monkeypatch.setattr(settings, "sqlite_path", str(root / "sessions" / "sessions.sqlite"))


@pytest.fixture(autouse=True)
def _restore_root_logging():
    root = logging.getLogger()
    saved_handlers = list(root.handlers)
    saved_level = root.level
    yield root
    for handler in logging_setup._installed_handlers:
        root.removeHandler(handler)
        handler.close()
    logging_setup._installed_handlers.clear()
    root.handlers[:] = saved_handlers
    root.setLevel(saved_level)


@pytest.fixture(autouse=True)
def _restore_global_state():
    """Изоляция глобального состояния (реестр инструментов и настройки).

    Предотвращает утечку отключённых встроенных инструментов, кастомных инструментов
    и мутированных системных настроек между тестами.
    """
    saved_agent_max_steps = settings.agent_max_steps
    saved_llm_base_url = settings.llm_base_url
    saved_llm_model = settings.llm_model
    saved_llm_num_ctx = settings.llm_num_ctx
    saved_allow_unsafe = settings.allow_unsafe_python_fallback

    yield

    settings.agent_max_steps = saved_agent_max_steps
    settings.llm_base_url = saved_llm_base_url
    settings.llm_model = saved_llm_model
    settings.llm_num_ctx = saved_llm_num_ctx
    settings.allow_unsafe_python_fallback = saved_allow_unsafe

    from app.core.tools.registry import tool_registry
    from app.core.tools.store import BUILTIN_TOOL_NAMES

    for name in BUILTIN_TOOL_NAMES:
        tool = tool_registry.get_tool(name)
        if tool is not None:
            tool.set_enabled(True)

    for name, tool in list(tool_registry.all_tools().items()):
        if name not in BUILTIN_TOOL_NAMES and getattr(tool, "is_custom", False):
            tool_registry.unregister(name)


@pytest.fixture
def codegen_available(monkeypatch):
    """Тул run_python виден, даже если node/Pyodide на машине не установлены."""
    monkeypatch.setattr(settings, "codegen_enabled", True)
    monkeypatch.setattr("app.core.tools.codegen.sandbox_available", lambda: True)
