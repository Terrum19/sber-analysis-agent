"""Близость вопроса к таблицам по смыслу (эмбеддинги, EMBED_MODEL).

Слова вопроса не находят синонимов: «погода» не совпадает с таблицей
«Температура по дням» ни именем, ни колонками. Эмбеддинг вопроса сравнивается
с эмбеддингом описания каждой таблицы: имя, название (#211), описание и колонки.

Векторы таблиц считаются, когда понадобились, одним запросом на все новые и
хранятся в _meta.table_vector по отпечатку текста: таблица с новым названием
или описанием пересчитывается, остальные — нет. На вопрос — один запрос.
EMBED_MODEL не задана или сервер не ответил — пустой словарь, и выбор таблицы
идёт только по словам (relations).

Так же по смыслу вопроса отбираются колонки (#108, column_similarity): вектор
колонки — по имени, названию, описанию и частым значениям, хранится в
_meta.column_vector по отпечатку текста. Вектор вопроса запоминается на ход:
выбор таблицы и колонок спрашивают его один раз.
"""

import asyncio
import hashlib
import logging
import math
import re
import threading
import time

from openai import AsyncOpenAI

from app.config import settings
from app.core.data.profiling import TableProfile
from app.core.data.semantic_select import PROMPT_TOP_VALUES
from app.core.memory.profile_memory import ProfileMemory

logger = logging.getLogger(__name__)

SCHEMA = (
    "CREATE SCHEMA IF NOT EXISTS _meta",
    """CREATE TABLE IF NOT EXISTS _meta.table_vector (
        table_name   VARCHAR PRIMARY KEY,
        model        VARCHAR NOT NULL,
        fingerprint  VARCHAR NOT NULL,
        vector       DOUBLE[] NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS _meta.column_vector (
        table_name   VARCHAR NOT NULL,
        column_name  VARCHAR NOT NULL,
        model        VARCHAR NOT NULL,
        fingerprint  VARCHAR NOT NULL,
        vector       DOUBLE[] NOT NULL,
        PRIMARY KEY (table_name, column_name)
    )""",
)
# Описание таблицы в тексте для эмбеддинга — первый абзац, без подробностей.
SUMMARY_CHARS = 600
# Сервер эмбеддингов не ответил — столько секунд не спрашиваем, выбор по словам.
RETRY_S = 600
# Колонок в одном запросе эмбеддингов: целая широкая таблица на CPU не уложилась бы
# в embed_timeout_s, и сбой отключил бы на RETRY_S ещё и выбор таблицы.
COLUMN_BATCH = 32
# Таблицы шире не считаем: отбор колонок остаётся по словам.
COLUMN_VECTORS_MAX = 300
# Сколько частых значений категории идёт в текст колонки и до какой длины их резать.
COLUMN_VALUES = 5
VALUE_CHARS = 40
# «Слово» в имени колонки: часть между «_» из одних букв, от трёх. У Q1A и VCL3 слов нет.
NAME_WORD = re.compile(r"[^\W\d_]{3,}")

# Вектор вопроса для отбора колонок ждём не дольше: ход не стоит, отбор — по словам.
ASK_TIMEOUT_S = 3.0
# Сбой на колонках: столько секунд их не считаем. Выбор таблицы (_down_until) не затронут.
COLUMN_RETRY_S = 60

_down_until = 0.0
_columns_down_until = 0.0
_too_wide: set[str] = set()
# Таблицы, чьи векторы колонок считаются сейчас (фоном при подключении и из хода).
_preparing: set[tuple[str, str]] = set()
_preparing_lock = threading.Lock()
# Фоновые задачи держим, пока идут: loop хранит на них только слабую ссылку.
_background: set[asyncio.Task] = set()


def reset_failures() -> None:
    """Забыть сбой сервера эмбеддингов: после смены модели или адреса спрашиваем снова."""
    global _down_until, _columns_down_until
    _down_until = 0.0
    _columns_down_until = 0.0


def table_text(db, table: str) -> str:
    """Чем таблица является для поиска по смыслу: имя, название, описание, колонки."""
    memory = ProfileMemory(db)
    title = memory.load_display_name(table)
    saved = memory.load_summary(table)
    summary = saved[0].split("\n\n")[0][:SUMMARY_CHARS] if saved else ""
    titles = {row.column: row.title for row in memory.load_enrichment(table) if row.title}
    columns = ", ".join(
        f"{name} ({titles[name]})" if name in titles else name for name in db.columns(table)
    )
    parts = [table.replace("_", " "), title or "", summary, f"Колонки: {columns}"]
    return "\n".join(part for part in parts if part)


def column_text(
    name: str,
    title: str | None = None,
    description: str | None = None,
    stats=None,
) -> str | None:
    """Чем колонка является для поиска по смыслу; None — вектор не нужен.

    Кодовое имя без названия и описания (Q1A, VCL3) эмбеддинги отдают шумом
    в топ: такие колонки ищутся по словам и именам.
    """
    words = [part for part in name.split("_") if NAME_WORD.fullmatch(part)]
    if not (title or description or words):
        return None
    parts = [name.replace("_", " "), title or "", description or ""]
    # Уникальные строки с множеством значений — ключи или свободный текст, не категории.
    free_text = stats is not None and stats.is_unique and (stats.distinct or 0) > PROMPT_TOP_VALUES
    if stats is not None and stats.kind == "text" and stats.top_values and not free_text:
        values = (str(entry["value"])[:VALUE_CHARS] for entry in stats.top_values[:COLUMN_VALUES])
        parts.append(", ".join(values))
    return "\n".join(part for part in parts if part)


def cosine(left: list[float], right: list[float]) -> float:
    norm = math.sqrt(sum(x * x for x in left) * sum(y * y for y in right))
    return sum(x * y for x, y in zip(left, right, strict=True)) / norm if norm else 0.0


class TableVectors:
    """Эмбеддинги таблиц и вопроса; client — для тестов (AsyncOpenAI.embeddings)."""

    def __init__(self, db, client=None) -> None:
        self.db = db
        self.model = settings.embed_model
        self._client = client
        # Последний вопрос и его вектор: выбор таблицы и колонок идут по одному запросу.
        self._asked: tuple[str, list[float]] | None = None

    @property
    def client(self):
        if self._client is None:
            key = settings.embed_api_key or settings.llm_api_key
            self._client = AsyncOpenAI(
                base_url=settings.embed_base_url or settings.llm_base_url,
                api_key=key.get_secret_value(),
                timeout=settings.embed_timeout_s,
                max_retries=1,
            )
        return self._client

    async def similarity(self, question: str) -> dict[str, float]:
        """Близость вопроса к каждой таблице; без модели или при сбое — пусто."""
        global _down_until
        if not self.model or time.monotonic() < _down_until:
            return {}
        try:
            vectors = await self._tables()
            if not vectors:
                return {}
            asked = await self._ask(question)
        except Exception:
            logger.warning(
                "эмбеддинги не получены, %d с выбор таблицы только по словам",
                RETRY_S,
                exc_info=True,
            )
            _down_until = time.monotonic() + RETRY_S
            return {}
        return {table: cosine(asked, vector) for table, vector in vectors.items()}

    async def column_similarity(
        self,
        table: str,
        question: str,
        columns: list[str],
        profile: TableProfile | None = None,
        titles: dict[str, str] | None = None,
        descriptions: dict[str, str] | None = None,
        wait: bool = False,
    ) -> dict[str, float]:
        """Близость вопроса к колонкам таблицы; без модели, при сбое и для колонок без текста — пусто.

        Ход не ждёт расчёта векторов колонок: берутся готовые, недостающие
        считаются фоном (prepare_columns), а пока их нет — отбор по словам.
        Вектор вопроса тоже не дольше ASK_TIMEOUT_S. wait=True считает всё
        сразу и ждёт: для eval и замеров, где результат не должен зависеть от тайминга.
        """
        global _columns_down_until
        texts = self._texts(table, columns, profile, titles, descriptions)
        if not texts:
            return {}
        try:
            if wait:
                vectors = await self._columns(table, texts)
                asked = await self._ask(question)
            else:
                vectors, missing = self._stored(table, texts)
                if missing:
                    self._prepare_later(table, columns, profile, titles, descriptions)
                if not vectors:
                    return {}
                asked = await asyncio.wait_for(self._ask(question), ASK_TIMEOUT_S)
        except Exception:
            logger.warning(
                "эмбеддинги колонок не получены, %d с отбор только по словам",
                COLUMN_RETRY_S,
                exc_info=True,
            )
            _columns_down_until = time.monotonic() + COLUMN_RETRY_S
            return {}
        return {name: cosine(asked, vector) for name, vector in vectors.items()}

    async def prepare_columns(
        self,
        table: str,
        columns: list[str],
        profile: TableProfile | None = None,
        titles: dict[str, str] | None = None,
        descriptions: dict[str, str] | None = None,
    ) -> None:
        """Посчитать недостающие векторы колонок заранее. Не бросает: сбой — в лог.

        Вызывается фоном после подключения и описания таблицы и из хода, который
        не нашёл готовых векторов. Одну таблицу считает один вызов за раз.
        """
        global _columns_down_until
        texts = self._texts(table, columns, profile, titles, descriptions)
        key = (table, self.model)
        if not texts:
            return
        with _preparing_lock:
            if key in _preparing:
                return
            _preparing.add(key)
        try:
            await self._columns(table, texts)
        except Exception:
            logger.warning(
                "эмбеддинги колонок %s не посчитаны, %d с не пробуем",
                table,
                COLUMN_RETRY_S,
                exc_info=True,
            )
            _columns_down_until = time.monotonic() + COLUMN_RETRY_S
        finally:
            with _preparing_lock:
                _preparing.discard(key)

    def _prepare_later(self, table, columns, profile, titles, descriptions) -> None:
        task = asyncio.get_running_loop().create_task(
            self.prepare_columns(table, columns, profile, titles, descriptions)
        )
        _background.add(task)
        task.add_done_callback(_background.discard)

    def _texts(self, table, columns, profile, titles, descriptions) -> dict[str, str]:
        """Тексты колонок для эмбеддинга; пусто — векторы не нужны или не сейчас."""
        if not self.model or not columns or time.monotonic() < _columns_down_until:
            return {}
        if len(columns) > COLUMN_VECTORS_MAX:
            if table not in _too_wide:
                _too_wide.add(table)
                logger.warning(
                    "в таблице %s %d колонок (больше %d): отбор колонок только по словам",
                    table,
                    len(columns),
                    COLUMN_VECTORS_MAX,
                )
            return {}
        stats = {column.name: column for column in profile.columns} if profile else {}
        texts = {}
        for name in columns:
            text = column_text(
                name, (titles or {}).get(name), (descriptions or {}).get(name), stats.get(name)
            )
            if text:
                texts[name] = text
        return texts

    def _stored(
        self, table: str, texts: dict[str, str]
    ) -> tuple[dict[str, list[float]], list[str]]:
        """Готовые векторы колонок (отпечаток совпал) и колонки без них."""
        prints = {name: _fingerprint(text) for name, text in texts.items()}
        for statement in SCHEMA:
            self.db.execute(statement)
        rows = self.db.query(
            "SELECT column_name, fingerprint, vector FROM _meta.column_vector "
            "WHERE table_name = $table AND model = $model",
            {"table": table, "model": self.model},
        )
        vectors = {
            row["column_name"]: row["vector"]
            for row in rows
            if prints.get(row["column_name"]) == row["fingerprint"]
        }
        return vectors, [name for name in texts if name not in vectors]

    async def _columns(self, table: str, texts: dict[str, str]) -> dict[str, list[float]]:
        """Векторы колонок; недостающие считает здесь же, батчами."""
        vectors, missing = self._stored(table, texts)
        if missing:
            logger.info("эмбеддинги колонок %s: %d", table, len(missing))
        for start in range(0, len(missing), COLUMN_BATCH):
            batch = missing[start : start + COLUMN_BATCH]
            for name, vector in zip(
                batch, await self._embed([texts[name] for name in batch]), strict=True
            ):
                vectors[name] = vector
                self.db.execute(
                    "INSERT OR REPLACE INTO _meta.column_vector "
                    "VALUES ($table, $name, $model, $print, $vector)",
                    {
                        "table": table,
                        "name": name,
                        "model": self.model,
                        "print": _fingerprint(texts[name]),
                        "vector": vector,
                    },
                )
        return vectors

    async def _ask(self, question: str) -> list[float]:
        if self._asked is None or self._asked[0] != question:
            [vector] = await self._embed([question])
            self._asked = (question, vector)
        return self._asked[1]

    async def _tables(self) -> dict[str, list[float]]:
        tables = self.db.user_tables()
        texts = {table: table_text(self.db, table) for table in tables}
        prints = {table: _fingerprint(text) for table, text in texts.items()}
        for statement in SCHEMA:
            self.db.execute(statement)
        rows = self.db.query(
            "SELECT table_name, fingerprint, vector FROM _meta.table_vector WHERE model = $model",
            {"model": self.model},
        )
        vectors = {
            row["table_name"]: row["vector"]
            for row in rows
            if prints.get(row["table_name"]) == row["fingerprint"]
        }
        missing = [table for table in tables if table not in vectors]
        if missing:
            logger.info("эмбеддинги таблиц: %s", missing)
            for table, vector in zip(
                missing, await self._embed([texts[t] for t in missing]), strict=True
            ):
                vectors[table] = vector
                self.db.execute(
                    "INSERT OR REPLACE INTO _meta.table_vector VALUES ($table, $model, $print, $vector)",
                    {"table": table, "model": self.model, "print": prints[table], "vector": vector},
                )
        return vectors

    async def _embed(self, texts: list[str]) -> list[list[float]]:
        answer = await self.client.embeddings.create(model=self.model, input=texts)
        return [item.embedding for item in sorted(answer.data, key=lambda item: item.index)]


def _fingerprint(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


async def prepare_tables(db, tables: list[str]) -> None:
    """Посчитать векторы колонок таблиц заранее, пока пользователь не задал вопрос.

    Вызывается фоном после подключения и описания таблиц (названия и описания
    колонок входят в текст колонки). Не бросает: чат работает и без векторов.
    """
    if not (settings.embed_model and settings.semantic_column_embeddings):
        return
    vectors = TableVectors(db)
    memory = ProfileMemory(db)
    for table in tables:
        try:
            with db.lock:
                profile = memory.load_profile(table)
                enrichment = memory.load_enrichment(table)
            if profile is None:
                continue
            await vectors.prepare_columns(
                table,
                [column.name for column in profile.columns],
                profile,
                {row.column: row.title for row in enrichment if row.title},
                {row.column: row.description for row in enrichment if row.description},
            )
        except Exception:
            logger.warning("векторы колонок %s не подготовлены", table, exc_info=True)
