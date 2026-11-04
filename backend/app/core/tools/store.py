"""SQLite-хранилище пользовательских инструментов.

Хранит инструменты в SQLite рядом с дашбордами и сессиями (settings.sqlite_path).
При старте приложения инструменты регистрируются в ToolRegistry.
"""

from __future__ import annotations

import json
import logging
import sqlite3
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field

from app.config import settings
from app.core.tools.custom import ArgumentDef, CustomTool, validate_code_syntax
from app.core.tools.registry import BUILTIN_TOOL_NAMES, tool_registry

logger = logging.getLogger(__name__)

SCHEMA = """
CREATE TABLE IF NOT EXISTS custom_tools (
  id TEXT PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  description TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'transform',
  arguments_json TEXT NOT NULL DEFAULT '[]',
  return_type TEXT NOT NULL DEFAULT 'table',
  implementation_type TEXT NOT NULL,
  code TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at REAL NOT NULL,
  updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_custom_tools_name ON custom_tools(name);
"""

_custom_tool_load_errors: dict[str, str] = {}


def get_tool_load_error(name: str) -> str | None:
    """Получить текст ошибки загрузки инструмента при старте."""
    return _custom_tool_load_errors.get(name)


def set_tool_load_error(name: str, error: str | None) -> None:
    """Зарегистрировать или сбросить ошибку загрузки инструмента."""
    if error is None:
        _custom_tool_load_errors.pop(name, None)
    else:
        _custom_tool_load_errors[name] = error


class ToolAlreadyExistsError(ValueError):
    """Инструмент с таким именем уже существует."""


class CustomToolRecord(BaseModel):
    """Модель записи пользовательского инструмента в БД."""

    id: str = Field(default_factory=lambda: f"tool-{uuid.uuid4().hex[:12]}")
    name: str
    description: str
    kind: Literal["transform", "analysis", "lookup"] = "transform"
    arguments: list[ArgumentDef] = Field(default_factory=list)
    return_type: str = "table"
    implementation_type: Literal["sql", "python"]
    code: str
    enabled: bool = True
    created_at: float = Field(default_factory=time.time)
    updated_at: float = Field(default_factory=time.time)
    load_error: str | None = None

    def to_tool(self) -> CustomTool:
        """Сконвертировать запись в исполняемый CustomTool."""
        return CustomTool(
            name=self.name,
            description=self.description,
            code=self.code,
            implementation_type=self.implementation_type,
            kind=self.kind,
            return_type=self.return_type,
            arguments=self.arguments,
            enabled=self.enabled,
        )


class CustomToolStore:
    """Хранилище пользовательских инструментов в SQLite."""

    def __init__(self, path: str | None = None) -> None:
        self._db_path = Path(path or settings.sqlite_path)

    def _connect(self) -> sqlite3.Connection:
        self._db_path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(str(self._db_path))
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.executescript(SCHEMA)
        return connection

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        connection = self._connect()
        try:
            with connection:
                yield connection
        finally:
            connection.close()

    def create(self, record: CustomToolRecord) -> CustomToolRecord:
        """Сохранить новый инструмент."""
        now = time.time()
        record.created_at = now
        record.updated_at = now
        args_json = json.dumps([arg.model_dump() for arg in record.arguments], ensure_ascii=False)

        with self._transaction() as connection:
            try:
                connection.execute(
                    """
                    INSERT INTO custom_tools (
                        id, name, description, kind, arguments_json,
                        return_type, implementation_type, code, enabled,
                        created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        record.id,
                        record.name,
                        record.description,
                        record.kind,
                        args_json,
                        record.return_type,
                        record.implementation_type,
                        record.code,
                        1 if record.enabled else 0,
                        record.created_at,
                        record.updated_at,
                    ),
                )
            except sqlite3.IntegrityError as exc:
                raise ToolAlreadyExistsError(
                    f"Пользовательский инструмент с именем '{record.name}' уже существует в базе данных."
                ) from exc
        return record

    def get(self, id_or_name: str) -> CustomToolRecord | None:
        """Получить инструмент по id или name."""
        with self._transaction() as connection:
            row = connection.execute(
                "SELECT * FROM custom_tools WHERE id = ? OR name = ?", (id_or_name, id_or_name)
            ).fetchone()
            if row is None:
                return None
            return self._row_to_record(row)

    def list(self) -> list[CustomToolRecord]:
        """Получить список всех пользовательских инструментов."""
        with self._transaction() as connection:
            rows = connection.execute(
                "SELECT * FROM custom_tools ORDER BY created_at DESC"
            ).fetchall()
            return [self._row_to_record(row) for row in rows]

    def update(self, id_or_name: str, updates: dict[str, Any]) -> CustomToolRecord | None:
        """Обновить поля инструмента."""
        record = self.get(id_or_name)
        if record is None:
            return None

        allowed = {
            "description",
            "kind",
            "arguments",
            "return_type",
            "implementation_type",
            "code",
            "enabled",
        }
        set_clauses = []
        values = []

        for key, val in updates.items():
            if key in allowed:
                if key == "arguments":
                    set_clauses.append("arguments_json = ?")
                    arg_defs = [
                        ArgumentDef.model_validate(item)
                        if not isinstance(item, ArgumentDef)
                        else item
                        for item in val
                    ]
                    values.append(
                        json.dumps([a.model_dump() for a in arg_defs], ensure_ascii=False)
                    )
                elif key == "enabled":
                    set_clauses.append("enabled = ?")
                    values.append(1 if val else 0)
                else:
                    set_clauses.append(f"{key} = ?")
                    values.append(val)

        if not set_clauses:
            return record

        now = time.time()
        set_clauses.append("updated_at = ?")
        values.append(now)
        values.append(record.id)

        sql = f"UPDATE custom_tools SET {', '.join(set_clauses)} WHERE id = ?"
        with self._transaction() as connection:
            connection.execute(sql, values)

        return self.get(record.id)

    def delete(self, id_or_name: str) -> bool:
        """Удалить инструмент."""
        with self._transaction() as connection:
            cursor = connection.execute(
                "DELETE FROM custom_tools WHERE id = ? OR name = ?", (id_or_name, id_or_name)
            )
            return cursor.rowcount > 0

    @staticmethod
    def _row_to_record(row: sqlite3.Row) -> CustomToolRecord:
        try:
            args_list = json.loads(row["arguments_json"])
            arguments = [ArgumentDef.model_validate(item) for item in args_list]
        except (json.JSONDecodeError, TypeError, ValueError):
            arguments = []

        return CustomToolRecord(
            id=row["id"],
            name=row["name"],
            description=row["description"],
            kind=row["kind"],
            arguments=arguments,
            return_type=row["return_type"],
            implementation_type=row["implementation_type"],
            code=row["code"],
            enabled=bool(row["enabled"]),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )


def load_custom_tools_into_registry(
    store: CustomToolStore | None = None,
    registry: Any = None,
) -> list[CustomTool]:
    """Загрузить все сохранённые пользовательские инструменты в реестр."""
    target_registry = registry if registry is not None else tool_registry
    tool_store = store or CustomToolStore()
    records = tool_store.list()
    active_names = {rec.name for rec in records}

    # Снимаем с регистрации пользовательские инструменты, удалённые из БД в других воркерах
    for name, tool in list(target_registry.all_tools().items()):
        if getattr(tool, "is_custom", False) and name not in active_names:
            target_registry.unregister(name)

    loaded_tools: list[CustomTool] = []
    for record in records:
        if record.name in BUILTIN_TOOL_NAMES:
            logger.error(
                "Пользовательский инструмент '%s' совпадает со встроенным инструментом платформы. Пропуск регистрации.",
                record.name,
            )
            set_tool_load_error(record.name, "Имя совпадает со встроенным инструментом платформы")
            continue
        try:
            validate_code_syntax(record.implementation_type, record.code, record.arguments)
            tool = record.to_tool()
            target_registry.register(tool)
            loaded_tools.append(tool)
            set_tool_load_error(record.name, None)
        except Exception as exc:  # noqa: BLE001
            logger.error(
                "Ошибка инициализации пользовательского инструмента '%s' из БД: %s",
                record.name,
                exc,
            )
            set_tool_load_error(record.name, str(exc))
    return loaded_tools
