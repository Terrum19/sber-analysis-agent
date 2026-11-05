"""Схемы запросов и ответов для панели системных настроек и диагностики."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class StorageStatusOut(BaseModel):
    """Информация о хранилище данных."""

    duckdb_path: str
    duckdb_size_bytes: int
    duckdb_size_formatted: str
    sqlite_path: str
    sqlite_size_bytes: int
    sqlite_size_formatted: str
    active_tables_count: int
    temp_tables_count: int


class LLMSystemStatusOut(BaseModel):
    """Параметры сервиса LLM."""

    model: str
    base_url: str
    num_ctx: int


class EmbeddingsStatusOut(BaseModel):
    """Параметры модели эмбеддингов; пустая модель — эмбеддинги выключены."""

    model: str
    base_url: str


class SandboxStatusOut(BaseModel):
    """Статус песочницы Python/WASM."""

    installed: bool
    runtime: str
    memory_limit_mb: int
    timeout_s: int


class PlannerConfigOut(BaseModel):
    """Параметры планировщика."""

    max_steps: int
    disabled_builtin_tools: list[str]


class SystemStatusOut(BaseModel):
    """Общий статус системы и окружения."""

    storage: StorageStatusOut
    llm: LLMSystemStatusOut
    embeddings: EmbeddingsStatusOut
    sandbox: SandboxStatusOut
    planner: PlannerConfigOut


class PingLLMResponse(BaseModel):
    """Результат замера задержки до LLM."""

    status: Literal["ok", "unreachable"]
    latency_ms: int | None = None
    model: str
    error: str | None = None


class SandboxTestResponse(BaseModel):
    """Результат пробного запуска песочницы Python."""

    status: Literal["ok", "error"]
    execution_time_ms: int | None = None
    runtime: str
    memory_mb: int
    error: str | None = None


class CleanTempResponse(BaseModel):
    """Результат очистки временных таблиц."""

    dropped_count: int
    message: str


class RuntimeConfigUpdate(BaseModel):
    """Обновление параметров планировщика и LLM."""

    max_steps: int | None = Field(default=None, ge=3, le=25)
    llm_base_url: str | None = None
    llm_model: str | None = None
    llm_num_ctx: int | None = Field(default=None, ge=1024, le=262144)
    embed_model: str | None = None
    embed_base_url: str | None = None


class RuntimeConfigOut(BaseModel):
    """Текущие параметры рантайма."""

    max_steps: int
    llm_base_url: str
    llm_model: str
    llm_num_ctx: int
    embed_model: str
    embed_base_url: str
