"""SQLite-хранилище системных настроек и переопределений инструментов."""

from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from app.config import settings
from app.core.tools.registry import BUILTIN_TOOL_NAMES, tool_registry

SCHEMA = """
CREATE TABLE IF NOT EXISTS system_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at REAL NOT NULL
);
"""


class SystemSettingsStore:
    """Хранилище системных параметров рантайма и отключённых встроенных инструментов."""

    def __init__(self, sqlite_path: str | None = None) -> None:
        self._path = sqlite_path or settings.sqlite_path
        self._mem_conn: sqlite3.Connection | None = None
        if self._path == ":memory:":
            self._mem_conn = sqlite3.connect(":memory:")
            self._mem_conn.row_factory = sqlite3.Row
        self._init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        if self._mem_conn is not None:
            try:
                yield self._mem_conn
                self._mem_conn.commit()
            except Exception:
                self._mem_conn.rollback()
                raise
            return

        conn = sqlite3.connect(self._path)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        if self._path != ":memory:":
            Path(self._path).parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as conn:
            conn.executescript(SCHEMA)

    def get(self, key: str, default: str | None = None) -> str | None:
        """Получить строковое значение настройки по ключу."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT value FROM system_settings WHERE key = ?",
                (key,),
            ).fetchone()
            if row is None:
                return default
            return str(row["value"])

    def set(self, key: str, value: str) -> None:
        """Сохранить или обновить настройку."""
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO system_settings (key, value, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                  value = excluded.value,
                  updated_at = excluded.updated_at
                """,
                (key, value, now),
            )

    def get_agent_max_steps(self) -> int:
        """Получить максимальное число шагов плана (3..25)."""
        val = self.get("agent_max_steps")
        if val is None:
            return settings.agent_max_steps
        try:
            parsed = int(val)
            return max(3, min(25, parsed))
        except ValueError:
            return settings.agent_max_steps

    def set_agent_max_steps(self, steps: int) -> int:
        """Установить максимальное число шагов плана (3..25)."""
        if steps < 3 or steps > 25:
            raise ValueError(f"Максимальное число шагов должно быть от 3 до 25 (получено {steps}).")
        self.set("agent_max_steps", str(steps))
        return steps

    def get_disabled_builtin_tools(self) -> set[str]:
        """Получить множество отключённых встроенных инструментов."""
        raw = self.get("disabled_builtin_tools")
        if not raw:
            return set()
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return {str(item) for item in parsed if item in BUILTIN_TOOL_NAMES}
        except (json.JSONDecodeError, TypeError):
            pass
        return set()

    def set_builtin_tool_enabled(self, name: str, enabled: bool) -> None:
        """Включить или выключить встроенный инструмент платформы."""
        canonical = tool_registry.resolve_canonical_name(name)
        if (
            canonical not in tool_registry.canonical_builtin_names()
            and name not in BUILTIN_TOOL_NAMES
        ):
            raise ValueError(f"Инструмент '{name}' не является встроенным инструментом платформы.")

        disabled = self.get_disabled_builtin_tools()
        if enabled:
            disabled.discard(canonical)
            disabled.discard(name)
        else:
            disabled.add(canonical)

        self.set("disabled_builtin_tools", json.dumps(sorted(disabled)))

        # Применяем в реестре рантайма к каноническому объекту инструмента
        tool = tool_registry.get_tool(canonical)
        if tool is not None:
            tool.set_enabled(enabled)
        self.touch_tools_version()

    def get_tools_version(self) -> float:
        """Получить временную метку последней модификации инструментов."""
        val = self.get("custom_tools_updated_at")
        if val is None:
            return 0.0
        try:
            return float(val)
        except ValueError:
            return 0.0

    def touch_tools_version(self) -> float:
        """Обновить временную метку модификации инструментов."""
        now = time.time()
        self.set("custom_tools_updated_at", str(now))
        return now

    def get_llm_settings(self) -> dict[str, Any]:
        """Получить текущие параметры LLM (base_url, model, num_ctx)."""
        base_url = self.get("llm_base_url") or settings.llm_base_url
        model = self.get("llm_model") or settings.llm_model
        raw_num_ctx = self.get("llm_num_ctx")
        num_ctx = settings.llm_num_ctx
        if raw_num_ctx is not None:
            try:
                num_ctx = int(raw_num_ctx)
            except ValueError:
                pass
        return {
            "base_url": base_url,
            "model": model,
            "num_ctx": num_ctx,
        }

    def set_llm_settings(
        self,
        base_url: str | None = None,
        model: str | None = None,
        num_ctx: int | None = None,
    ) -> dict[str, Any]:
        """Сохранить и применить параметры LLM в рантайме."""
        if base_url is not None:
            cleaned_url = base_url.strip().rstrip("/")
            if not cleaned_url.startswith(("http://", "https://")):
                raise ValueError("URL LLM должен начинаться с http:// или https://")
            self.set("llm_base_url", cleaned_url)
            settings.llm_base_url = cleaned_url

        if model is not None:
            cleaned_model = model.strip()
            if not cleaned_model:
                raise ValueError("Имя модели LLM не может быть пустым")
            self.set("llm_model", cleaned_model)
            settings.llm_model = cleaned_model
            # Сбрасываем закешированную активную модель Ollama и runtime-клиенты
            from app.core.llm import ollama_setup
            from app.core.llm.client import LLMClient

            ollama_setup._active_model = None
            LLMClient.reset_runtime_clients()

        if num_ctx is not None:
            if num_ctx < 1024 or num_ctx > 262144:
                raise ValueError(
                    f"Размер контекста должен быть от 1024 до 262144 (получено {num_ctx})"
                )
            self.set("llm_num_ctx", str(num_ctx))
            settings.llm_num_ctx = num_ctx

        return self.get_llm_settings()

    def get_embed_settings(self) -> dict[str, str]:
        """Получить параметры модели эмбеддингов: имя модели и адрес сервера.

        Пустая строка в хранилище — осознанный выбор (модель пуста: эмбеддинги
        выключены; адрес пуст: сервер LLM), поэтому отличаем её от «не задано».
        """
        model = self.get("embed_model")
        base_url = self.get("embed_base_url")
        return {
            "model": settings.embed_model if model is None else model,
            "base_url": settings.embed_base_url if base_url is None else base_url,
        }

    def set_embed_settings(
        self, model: str | None = None, base_url: str | None = None
    ) -> dict[str, str]:
        """Сохранить и применить модель эмбеддингов и адрес её сервера в рантайме.

        model пустая — эмбеддинги выключены (выбор таблицы и колонок только по
        словам); base_url пустой — тот же сервер, что у LLM.
        """
        if base_url is not None:
            cleaned_url = base_url.strip().rstrip("/")
            if cleaned_url and not cleaned_url.startswith(("http://", "https://")):
                raise ValueError("URL эмбеддингов должен начинаться с http:// или https://")
            self.set("embed_base_url", cleaned_url)
        if model is not None:
            self.set("embed_model", model.strip())
        self._apply_embed_settings()
        return self.get_embed_settings()

    def _apply_embed_settings(self) -> None:
        cfg = self.get_embed_settings()
        settings.embed_model = cfg["model"]
        settings.embed_base_url = cfg["base_url"]
        # Новая модель или адрес — старый сбой сервера больше не причина молчать.
        from app.core.data import table_vectors

        table_vectors.reset_failures()

    def reset_all_builtin_tools(self) -> list[str]:
        """Включить все встроенные инструменты обратно."""
        re_enabled: list[str] = sorted(self.get_disabled_builtin_tools())
        self.set("disabled_builtin_tools", "[]")

        for name in BUILTIN_TOOL_NAMES:
            tool = tool_registry.get_tool(name)
            if tool is not None:
                tool.set_enabled(True)

        self.touch_tools_version()
        return re_enabled

    def apply_to_runtime(self, registry: Any = None) -> None:
        """Применить сохранённые настройки к рантайму при старте приложения."""
        target_reg = registry if registry is not None else tool_registry
        disabled = self.get_disabled_builtin_tools()
        for name, tool in target_reg.all_tools().items():
            if not getattr(tool, "is_custom", False):
                canonical = target_reg.resolve_canonical_name(name)
                tool.set_enabled(canonical not in disabled)

        # Применяем лимит шагов агента к settings
        settings.agent_max_steps = self.get_agent_max_steps()

        # Применяем настройки LLM к settings
        llm_cfg = self.get_llm_settings()
        settings.llm_base_url = llm_cfg["base_url"]
        settings.llm_model = llm_cfg["model"]
        settings.llm_num_ctx = llm_cfg["num_ctx"]
        self._apply_embed_settings()
        from app.core.llm import ollama_setup
        from app.core.llm.client import LLMClient

        ollama_setup._active_model = None
        LLMClient.reset_runtime_clients()


_system_store_instance: SystemSettingsStore | None = None


def get_system_store() -> SystemSettingsStore:
    """Получить глобальный экземпляр хранилища системных настроек."""
    global _system_store_instance
    if _system_store_instance is None:
        _system_store_instance = SystemSettingsStore()
    return _system_store_instance
