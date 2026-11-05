"""Маршруты API для системных настроек, диагностики окружения и обслуживания."""

from __future__ import annotations

import asyncio
import logging
import time
from pathlib import Path
from typing import Annotated

import httpx
from fastapi import APIRouter, Depends, HTTPException, status

from app.api.schemas.system import (
    CleanTempResponse,
    EmbeddingsStatusOut,
    LLMSystemStatusOut,
    PingLLMResponse,
    PlannerConfigOut,
    RuntimeConfigOut,
    RuntimeConfigUpdate,
    SandboxStatusOut,
    SandboxTestResponse,
    StorageStatusOut,
    SystemStatusOut,
)
from app.config import settings
from app.core.data.duckdb_manager import DuckDBManager
from app.core.data.result_retention import collect_keep
from app.core.llm import ollama_setup
from app.core.system.store import SystemSettingsStore, get_system_store
from app.core.tools.codegen import sandbox_available

logger = logging.getLogger(__name__)

router = APIRouter()


def _get_db() -> DuckDBManager:
    from app.main import app

    return app.state.db


def _format_size(size_bytes: int) -> str:
    """Форматировать размер в байтах в человекочитаемый вид."""
    if size_bytes < 1024:
        return f"{size_bytes} B"
    elif size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.1f} KB"
    elif size_bytes < 1024 * 1024 * 1024:
        return f"{size_bytes / (1024 * 1024):.1f} MB"
    return f"{size_bytes / (1024 * 1024 * 1024):.1f} GB"


def _get_file_size(path_str: str) -> int:
    """Безопасно получить размер файла на диске."""
    p = Path(path_str)
    if p.is_file():
        try:
            return p.stat().st_size
        except OSError:
            return 0
    return 0


@router.get("/status", response_model=SystemStatusOut)
async def get_system_status(
    db: Annotated[DuckDBManager, Depends(_get_db)],
    system_store: Annotated[SystemSettingsStore, Depends(get_system_store)],
) -> SystemStatusOut:
    """Получить общий статус окружения: хранилища, LLM, песочницы и планировщика."""
    duckdb_size = _get_file_size(settings.duckdb_path)
    sqlite_size = _get_file_size(settings.sqlite_path)

    # Подсчёт таблиц в DuckDB
    with db.lock:
        active_tables_rows = db.query(
            "SELECT count(*) as cnt FROM information_schema.tables "
            "WHERE table_schema = 'main' AND NOT starts_with(table_name, 'temp_') AND NOT starts_with(table_name, '_temp_')"
        )
        active_tables_count = active_tables_rows[0]["cnt"] if active_tables_rows else 0

        temp_tables_rows = db.query(
            "SELECT count(*) as cnt FROM information_schema.tables "
            "WHERE table_schema = 'main' AND (starts_with(table_name, 'temp_') OR starts_with(table_name, '_temp_'))"
        )
        temp_tables_count = temp_tables_rows[0]["cnt"] if temp_tables_rows else 0

    sandbox_inst = sandbox_available()
    disabled_builtin = sorted(system_store.get_disabled_builtin_tools())
    max_steps = system_store.get_agent_max_steps()

    return SystemStatusOut(
        storage=StorageStatusOut(
            duckdb_path=settings.duckdb_path,
            duckdb_size_bytes=duckdb_size,
            duckdb_size_formatted=_format_size(duckdb_size),
            sqlite_path=settings.sqlite_path,
            sqlite_size_bytes=sqlite_size,
            sqlite_size_formatted=_format_size(sqlite_size),
            active_tables_count=active_tables_count,
            temp_tables_count=temp_tables_count,
        ),
        llm=LLMSystemStatusOut(
            model=settings.llm_model,
            base_url=settings.llm_base_url,
            num_ctx=settings.llm_num_ctx,
        ),
        embeddings=EmbeddingsStatusOut(
            model=settings.embed_model,
            base_url=settings.embed_base_url,
        ),
        sandbox=SandboxStatusOut(
            installed=sandbox_inst,
            runtime="pyodide" if sandbox_inst else "in_process_fallback",
            memory_limit_mb=settings.wasm_mem_mb,
            timeout_s=settings.wasm_timeout_s,
        ),
        planner=PlannerConfigOut(
            max_steps=max_steps,
            disabled_builtin_tools=disabled_builtin,
        ),
    )


@router.post("/ping-llm", response_model=PingLLMResponse)
async def ping_llm() -> PingLLMResponse:
    """Замерить сетевую задержку и доступность сервера LLM."""
    server_url = ollama_setup.server_root(settings.llm_base_url)
    target_url = f"{server_url}/api/version"
    start = time.perf_counter()

    async with httpx.AsyncClient(timeout=3.0) as client:
        # 1. Попытка быстрого пинга Ollama
        try:
            resp = await client.get(target_url)
            if resp.status_code == 200:
                latency = int((time.perf_counter() - start) * 1000)
                return PingLLMResponse(
                    status="ok",
                    latency_ms=max(1, latency),
                    model=settings.llm_model,
                )
        except Exception as exc:  # noqa: BLE001
            logger.debug("Пинг Ollama не удался, пробуем /models: %s", exc)

        # 2. Попытка запроса /models (OpenAI / vLLM / OpenRouter)
        try:
            headers: dict[str, str] = {}
            api_key = settings.llm_api_key.get_secret_value()
            if api_key != "not-needed":
                headers["Authorization"] = f"Bearer {api_key}"

            models_url = f"{settings.llm_base_url.rstrip('/')}/models"
            resp = await client.get(models_url, headers=headers)
            latency = int((time.perf_counter() - start) * 1000)
            if 200 <= resp.status_code < 300:
                return PingLLMResponse(
                    status="ok",
                    latency_ms=max(1, latency),
                    model=settings.llm_model,
                )
            return PingLLMResponse(
                status="unreachable",
                model=settings.llm_model,
                error=f"Сервер вернул статус HTTP {resp.status_code}",
            )
        except Exception as exc:  # noqa: BLE001
            logger.info("Пинг LLM завершился ошибкой: %s", exc)
            return PingLLMResponse(
                status="unreachable",
                model=settings.llm_model,
                error=str(exc),
            )


@router.post("/test-sandbox", response_model=SandboxTestResponse)
async def test_sandbox() -> SandboxTestResponse:
    """Пробный запуск изолированного кода в песочнице Python."""
    start = time.perf_counter()

    if sandbox_available():
        try:
            from app.core.sandbox.wasm_runtime import WASMSandbox

            sandbox = WASMSandbox(timeout_s=5, mem_mb=settings.wasm_mem_mb)
            test_code = "import pandas as pd\nresult = pd.DataFrame({'status': ['ok']})"
            if asyncio.iscoroutinefunction(sandbox.run_python):
                res = await sandbox.run_python(test_code)
            else:
                res = await asyncio.to_thread(sandbox.run_python, test_code)
            latency = int((time.perf_counter() - start) * 1000)
            if res.get("ok") or res.get("status") == "ok":
                return SandboxTestResponse(
                    status="ok",
                    execution_time_ms=max(1, latency),
                    runtime="pyodide",
                    memory_mb=settings.wasm_mem_mb,
                )
            return SandboxTestResponse(
                status="error",
                execution_time_ms=None,
                runtime="pyodide",
                memory_mb=settings.wasm_mem_mb,
                error=str(res.get("error", "Sandbox execution failed")),
            )
        except Exception as exc:  # noqa: BLE001
            return SandboxTestResponse(
                status="error",
                execution_time_ms=None,
                runtime="pyodide",
                memory_mb=settings.wasm_mem_mb,
                error=str(exc),
            )
    else:
        # Fallback для окружений без Node/Pyodide
        try:
            import pandas as pd

            df = pd.DataFrame({"x": [1, 2, 3]})
            _ = int(df["x"].sum())
            latency = int((time.perf_counter() - start) * 1000)
            return SandboxTestResponse(
                status="ok",
                execution_time_ms=max(1, latency),
                runtime="in_process_fallback",
                memory_mb=settings.wasm_mem_mb,
            )
        except Exception as exc:  # noqa: BLE001
            return SandboxTestResponse(
                status="error",
                execution_time_ms=None,
                runtime="in_process_fallback",
                memory_mb=settings.wasm_mem_mb,
                error=str(exc),
            )


@router.post("/clean-temp-tables", response_model=CleanTempResponse)
async def clean_temp_tables(
    db: Annotated[DuckDBManager, Depends(_get_db)],
) -> CleanTempResponse:
    """Удалить временные неиспользуемые промежуточные таблицы шагов из аналитической базы DuckDB."""
    keep = collect_keep()
    with db.lock:
        rows = db.query(
            "SELECT table_name FROM information_schema.tables "
            "WHERE table_schema = 'main' AND (starts_with(table_name, 'temp_') OR starts_with(table_name, '_temp_'))"
        )
        dropped_count = 0
        for r in rows:
            tname = r["table_name"]
            if tname in keep:
                continue
            db.execute(f'DROP TABLE IF EXISTS "{tname}"')
            dropped_count += 1

        db.execute("CHECKPOINT")

    msg = (
        f"Успешно удалено {dropped_count} временных таблиц"
        if dropped_count > 0
        else "Временные таблицы отсутствуют"
    )
    return CleanTempResponse(dropped_count=dropped_count, message=msg)


@router.get("/runtime-config", response_model=RuntimeConfigOut)
async def get_runtime_config(
    system_store: Annotated[SystemSettingsStore, Depends(get_system_store)],
) -> RuntimeConfigOut:
    """Получить параметры конфигурации планировщика, LLM и модели эмбеддингов."""
    return _runtime_config(system_store)


def _runtime_config(system_store: SystemSettingsStore) -> RuntimeConfigOut:
    llm_cfg = system_store.get_llm_settings()
    embed_cfg = system_store.get_embed_settings()
    return RuntimeConfigOut(
        max_steps=system_store.get_agent_max_steps(),
        llm_base_url=llm_cfg["base_url"],
        llm_model=llm_cfg["model"],
        llm_num_ctx=llm_cfg["num_ctx"],
        embed_model=embed_cfg["model"],
        embed_base_url=embed_cfg["base_url"],
    )


@router.patch("/runtime-config", response_model=RuntimeConfigOut)
async def update_runtime_config(
    req: RuntimeConfigUpdate,
    system_store: Annotated[SystemSettingsStore, Depends(get_system_store)],
) -> RuntimeConfigOut:
    """Обновить параметры конфигурации планировщика, LLM и модели эмбеддингов."""
    if req.max_steps is not None:
        system_store.set_agent_max_steps(req.max_steps)

    if req.llm_base_url is not None or req.llm_model is not None or req.llm_num_ctx is not None:
        try:
            system_store.set_llm_settings(
                base_url=req.llm_base_url,
                model=req.llm_model,
                num_ctx=req.llm_num_ctx,
            )
        except ValueError as err:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(err),
            ) from err

    if req.embed_model is not None or req.embed_base_url is not None:
        try:
            system_store.set_embed_settings(model=req.embed_model, base_url=req.embed_base_url)
        except ValueError as err:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=str(err),
            ) from err

    return _runtime_config(system_store)
