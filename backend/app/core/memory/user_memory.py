"""Воспоминания пользователя (F-13): записи для всех сессий.

Пользователь добавляет их кнопкой «Воспоминания» в сайдбаре: «объясняй
выводы как пятилетнему», «выручка — без НДС». Включённые идут в контекст
каждого хода любой сессии вместе с воспоминаниями самой сессии
(``SessionMemory.context_memories``): общие первыми. Выключенная запись
остаётся в списке, удалённая — нет.

Просьба «запомни …» в чате пишет запись в сессию, а не сюда (#197).
В бандл сессии (#249) общие записи не попадают: это настройки автора, а не
данные сессии.

Таблица ``user_memories`` — в том же SQLite, что и сессии
(``settings.sqlite_path``). Каждое чтение идёт в SQLite: запись из API видна
уже на следующем ходу.
"""

import sqlite3
import uuid
from datetime import UTC, datetime
from pathlib import Path

from app.config import settings

COLUMNS = "memory_id, text, source, created_at, enabled"


class DuplicateMemory(ValueError):
    """Такой текст уже есть в другой записи."""


def _connect() -> sqlite3.Connection:
    """Открыть SQLite, создав таблицу при первом обращении."""
    path = Path(settings.sqlite_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path))
    conn.row_factory = sqlite3.Row
    # text_key — текст без регистра и лишних пробелов: тот же текст не дублируется.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS user_memories (
            memory_id TEXT PRIMARY KEY,
            text TEXT NOT NULL,
            text_key TEXT NOT NULL UNIQUE,
            source TEXT NOT NULL,
            created_at TEXT NOT NULL,
            enabled INTEGER NOT NULL
        )
        """
    )
    return conn


def _normalize(text: str) -> str:
    return " ".join(text.split())


def _row(row: sqlite3.Row | None) -> dict | None:
    return None if row is None else {**dict(row), "enabled": bool(row["enabled"])}


def memories(include_disabled: bool = False) -> list[dict]:
    """Воспоминания пользователя, старые первыми: включённые или все."""
    query = f"SELECT {COLUMNS} FROM user_memories"
    if not include_disabled:
        query += " WHERE enabled"
    conn = _connect()
    try:
        rows = conn.execute(query + " ORDER BY rowid").fetchall()
    finally:
        conn.close()
    return [_row(row) for row in rows]


def get(memory_id: str) -> dict | None:
    conn = _connect()
    try:
        row = conn.execute(
            f"SELECT {COLUMNS} FROM user_memories WHERE memory_id = ?", (memory_id,)
        ).fetchone()
    finally:
        conn.close()
    return _row(row)


def remember(text: str, source: str = "user") -> dict | None:
    """Добавить запись и вернуть её; пустой текст — None.

    Уже записанный текст (без учёта регистра и пробелов) не дублируется:
    возвращается прежняя запись, выключенная — снова включается.
    """
    text = _normalize(text)
    if not text:
        return None
    conn = _connect()
    try:
        conn.execute(
            """
            INSERT INTO user_memories (memory_id, text, text_key, source, created_at, enabled)
            VALUES (?, ?, ?, ?, ?, 1)
            ON CONFLICT (text_key) DO UPDATE SET enabled = 1
            """,
            (uuid.uuid4().hex, text, text.casefold(), source, datetime.now(UTC).isoformat()),
        )
        conn.commit()
        row = conn.execute(
            f"SELECT {COLUMNS} FROM user_memories WHERE text_key = ?", (text.casefold(),)
        ).fetchone()
    finally:
        conn.close()
    return _row(row)


def update(memory_id: str, text: str | None = None, enabled: bool | None = None) -> dict | None:
    """Изменить текст и/или флаг записи; None — такой записи нет.

    Новый текст, который уже есть у другой записи, — ``DuplicateMemory``.
    """
    conn = _connect()
    try:
        if text is not None:
            text = _normalize(text)
            try:
                conn.execute(
                    "UPDATE user_memories SET text = ?, text_key = ? WHERE memory_id = ?",
                    (text, text.casefold(), memory_id),
                )
            except sqlite3.IntegrityError as exc:
                raise DuplicateMemory(text) from exc
        if enabled is not None:
            conn.execute(
                "UPDATE user_memories SET enabled = ? WHERE memory_id = ?",
                (int(enabled), memory_id),
            )
        conn.commit()
    finally:
        conn.close()
    return get(memory_id)


def delete(memory_id: str) -> bool:
    """Удалить запись; False — такой записи нет."""
    conn = _connect()
    try:
        deleted = conn.execute(
            "DELETE FROM user_memories WHERE memory_id = ?", (memory_id,)
        ).rowcount
        conn.commit()
    finally:
        conn.close()
    return bool(deleted)
