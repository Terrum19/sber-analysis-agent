"""Подключение источника: таблицы в DuckDB, профиль и описание таблиц в паспорт.

Один порядок для API датасорсов, скриптов загрузки и CLI-прогона:
1. attach() — коннектор создаёт таблицы, сразу за ним каждая таблица
   профилируется и профиль сохраняется в паспорт. Синхронно: без профиля
   планировщик не отберёт колонки к первому вопросу. Таблицу, которую
   нельзя прочитать (нет прав), коннектор может пропустить (skip). Затем
   ищутся связи с остальными таблицами (core/data/relations.py): внешние
   ключи из схемы источника, у CSV — проверенные по данным.
2. describe() — если у таблицы есть описание (комментарии колонок в
   источнике или документ-описание), SchemaEnricher переносит из него в
   паспорт названия и описания колонок. Описания нет — ничего не делается,
   LLM не вызывается.
3. summarize() — описание таблицы «что передо мной» (core/data/overview.py)
   в паспорт, после describe(): так оно видит названия колонок из документа.
   Пока описание строится, summarizing() отвечает True: фронт перезапрашивает
   сводку таблицы только в это время, а не ждёт описания, которого не будет.

Ход describe() и summarize() по каждой таблице — в DescribeProgress (progress()):
этап, сколько колонок уже обработано, токены LLM по этапам и что не удалось.
Его показывает карточка таблицы (#285). Источник и документ последнего
подключения таблицы запоминаются (source()): по ним «Повторить» запускает
перенос заново. Всё это — в памяти процесса, после перезапуска пусто.
"""

import logging
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from uuid import uuid4

import duckdb
import openai

from app.config import settings
from app.core.data import overview, relations
from app.core.data.connectors.base import BaseConnector
from app.core.data.profiling import TableProfile, profile_table
from app.core.data.schema_enrichment import SchemaEnricher, Superseded
from app.core.llm.client import LLMClient
from app.core.llm.usage import llm_scope
from app.core.memory.profile_memory import ProfileMemory
from app.models.enrichment import ColumnEnrichment

logger = logging.getLogger(__name__)

# Таблицы, чьё описание «что передо мной» строится сейчас в фоне этого процесса.
# После перезапуска пусто: прерванное описание построится при первом вопросе.
_summarizing: set[str] = set()


def summarizing(table: str) -> bool:
    """Строится ли сейчас описание таблицы (от подключения до конца summarize)."""
    return table in _summarizing


@dataclass
class DescribeProgress:
    """Ход фонового описания одной таблицы.

    stage: queued — ждёт, пока опишутся таблицы перед ней; columns — перенос
    названий колонок из документа или комментариев; summary — описание «что
    передо мной»; done — всё закончилось (удачно или нет). columns_done из
    columns_total — колонки, которые уже обработаны, включая не требовавшие
    LLM. tokens — токены LLM по этапам: промпт, ответ (пока вызов идёт —
    оценка по кускам стрима) и идёт ли вызов. stage_ms — сколько длились
    законченные этапы. error — первый этап, который не удался: (этап,
    причина, сколько колонок не разобрано). Причины: unavailable — LLM
    недоступна, unparsed — LLM не разобрала документ по части колонок,
    error — иной сбой.
    """

    stage: str = "queued"
    created: float = field(default_factory=time.monotonic)
    started: float = field(default_factory=time.monotonic)
    ended: float | None = None
    columns_done: int = 0
    columns_total: int = 0
    tokens: dict[str, tuple[int, int, bool]] = field(default_factory=dict)
    stage_ms: dict[str, int] = field(default_factory=dict)
    error: tuple[str, str, int | None] | None = None

    def begin(self, stage: str) -> None:
        self.close_stage()
        self.stage = stage
        self.started = time.monotonic()

    def close_stage(self) -> None:
        if self.stage in ("columns", "summary"):
            self.stage_ms[self.stage] = self.elapsed_ms()

    def columns(self, done: int, total: int) -> None:
        self.columns_done, self.columns_total = done, total

    def fail(self, stage: str, reason: str, columns: int | None = None) -> None:
        if self.error is None:
            self.error = (stage, reason, columns)

    def finish(self) -> None:
        self.close_stage()
        self.stage = "done"
        self.ended = time.monotonic()

    def elapsed_ms(self) -> int:
        return int((time.monotonic() - self.started) * 1000)

    def total_ms(self) -> int:
        """От подключения (или повтора) до конца описания; пока идёт — до сейчас."""
        return int(((self.ended or time.monotonic()) - self.created) * 1000)


def usage_sink(job: "DescribeJob") -> Callable[[dict], None]:
    """Приёмник событий usage (track_usage) для хода описания.

    Вызовы LLM идут в месте llm_scope(phase=таблица, stage=этап): событие
    места несёт токены этапа таблицы — пока вызов идёт, с оценкой по кускам
    стрима, в конце — точные.
    """

    def sink(event: dict) -> None:
        data = event["data"]
        current = job.progress.get(data.get("phase"))
        if current is not None and data.get("stage") in ("columns", "summary"):
            current.tokens[data["stage"]] = (
                data["prompt_tokens"],
                data["completion_tokens"],
                data["live"],
            )

    return sink


# Ход описания и источник последнего подключения по таблицам (progress(), source()).
_progress: dict[str, DescribeProgress] = {}
_sources: dict[str, tuple[BaseConnector, str | None]] = {}


def progress(table: str) -> DescribeProgress | None:
    """Ход описания таблицы с последнего подключения или повтора; None — его не было."""
    return _progress.get(table)


def describing(table: str) -> bool:
    """Идёт ли описание таблицы: от подключения до конца summarize."""
    current = _progress.get(table)
    return current is not None and current.stage != "done"


def keep_source(connector: BaseConnector, tables: list[str], document: str | None) -> None:
    """Запомнить, откуда таблицы и с каким документом подключены: для повтора описания."""
    for table in tables:
        _sources[table] = (connector, document)


def source(table: str) -> tuple[BaseConnector, str | None] | None:
    """Коннектор и документ последнего подключения таблицы в этом процессе."""
    return _sources.get(table)


def replace_document(connector: BaseConnector, document: str | None) -> None:
    """Новый документ-описание источника: у всех его таблиц, запомненных с этим коннектором."""
    for table, (known, _) in list(_sources.items()):
        if known is connector:
            _sources[table] = (connector, document)


def attach(connector: BaseConnector, db) -> dict[str, TableProfile]:
    """Подключить источник и профилировать его таблицы. Вызывать под db.lock.

    Профилирование упало — подключённые таблицы откатываются
    (connector.rollback), чтобы в DuckDB не осталось таблиц без паспорта.
    Возвращает профили подключённых таблиц без пропущенных.
    """
    tables = connector.connect(db)
    memory = ProfileMemory(db)
    profiles: dict[str, TableProfile] = {}
    try:
        for table in tables:
            try:
                profile = profile_table(db, table, approx=settings.profile_approx_quantile)
            except duckdb.Error as error:
                if connector.skip(db, table, error):
                    continue
                raise
            memory.save_profile(profile)
            profiles[table] = profile
    except BaseException:
        for table in profiles:
            memory.delete(table)
        connector.rollback(db)
        raise
    relations.discover(db, connector, list(profiles))
    return profiles


def restore(connector: BaseConnector, db) -> list[str]:
    """Переподключить сохранённый источник после рестарта. Вызывать под db.lock.

    Таблица с паспортом не профилируется заново, если колонки представления
    совпадают с колонками паспорта; иначе (схема в источнике изменилась или
    паспорта нет) профиль пересчитывается. Нечитаемую таблицу коннектор может
    пропустить (skip), её устаревший паспорт удаляется; иной сбой профиля
    откатывает подключение (connector.rollback), как в attach().
    Возвращает подключённые таблицы без пропущенных.
    """
    tables = connector.connect(db)
    memory = ProfileMemory(db)
    restored = []
    try:
        for table in tables:
            profile = memory.load_profile(table)
            if profile is None or [column.name for column in profile.columns] != db.columns(table):
                try:
                    profile = profile_table(db, table, approx=settings.profile_approx_quantile)
                except duckdb.Error as error:
                    if connector.skip(db, table, error):
                        memory.delete(table)
                        continue
                    raise
                memory.save_profile(profile)
            restored.append(table)
    except BaseException:
        connector.rollback(db)
        raise
    relations.discover(db, connector, restored)
    return restored


@dataclass
class DescribeJob:
    """Перенос описания, запущенный подключением (mark_pending).

    run отличает его от переноса после повторного подключения тех же таблиц,
    comments — комментарии колонок, уже прочитанные mark_pending, progress —
    ход описания каждой таблицы: перенос, который заменило новое подключение,
    пишет в свой объект, а не в ход нового. force — «Описать заново»: колонки
    и описание таблицы строятся заново, даже если не изменились.
    """

    run: str
    comments: dict[str, dict[str, str]]
    progress: dict[str, DescribeProgress] = field(default_factory=dict)
    force: bool = False


async def describe(
    connector: BaseConnector,
    db,
    tables: list[str],
    document: str | None = None,
    llm: LLMClient | None = None,
    job: DescribeJob | None = None,
) -> dict[str, list[ColumnEnrichment]]:
    """Перенести описание таблиц в паспорт; таблицы без описания пропускаются.

    document — один документ на весь источник (может описывать несколько
    таблиц). Возвращает записи паспорта по описанным таблицам. Статус описания
    таблицы — ready, если перенесены все колонки, и failed, если LLM не
    разобрала документ хотя бы по одной колонке (у неё нет fingerprint) или
    перенос упал. С job таблица, которую с тех пор подключили заново,
    пропускается: ни описания, ни статус не пишутся.
    """
    document = (document or "").strip() or None
    run = None if job is None else job.run
    enricher = None
    described = {}
    memory = ProfileMemory(db)
    for table in tables:
        comments = None if job is None else job.comments.get(table)
        if comments is None:
            with db.lock:
                comments = connector.column_comments(db, table)
        if not comments and document is None:
            continue
        current = None if job is None else job.progress.get(table)
        if current is not None:
            current.begin("columns")
        enricher = enricher or SchemaEnricher(db, llm)
        try:
            with llm_scope(phase=table, stage="columns"):
                rows = await enricher.enrich(
                    table,
                    comments=comments,
                    document=document,
                    run=run,
                    on_progress=None if current is None else current.columns,
                    force=job is not None and job.force,
                )
        except Superseded:
            continue
        except BaseException:
            with db.lock:
                memory.set_description_status(table, "failed", run)
            if current is not None:
                current.fail("columns", "error")
            raise
        described[table] = rows
        unparsed = sum(row.fingerprint is None for row in rows)
        if unparsed and current is not None:
            current.fail(
                "columns", "unparsed" if enricher.llm_available else "unavailable", unparsed
            )
        with db.lock:
            memory.set_description_status(table, "failed" if unparsed else "ready", run)
    return described


def mark_pending(
    connector: BaseConnector, db, tables: list[str], document: str | None, force: bool = False
) -> DescribeJob:
    """Начать перенос описания до запуска describe() в фоне. Вызывать под db.lock.

    Таблицы с описанием — pending (ответ подключения уже показывает, что
    перенос идёт), остальные — none: describe() их пропустит. Перенос от
    прошлого подключения тех же таблиц ничего больше не запишет. Комментарии
    колонок читаются только без документа и передаются describe() в job.
    force — «Описать заново» (DescribeJob.force).
    """
    document = (document or "").strip() or None
    job = DescribeJob(run=uuid4().hex, comments={}, force=force)
    # Описание строится в фоне после ответа подключения: сводка уже должна
    # показывать, что его стоит подождать.
    _summarizing.update(tables)
    keep_source(connector, tables, document)
    memory = ProfileMemory(db)
    for table in tables:
        job.progress[table] = _progress[table] = DescribeProgress()
        if document is None:
            job.comments[table] = connector.column_comments(db, table)
        described = document is not None or bool(job.comments[table])
        memory.begin_description(table, job.run, described)
    return job


async def summarize(
    db, tables: list[str], llm: LLMClient | None = None, job: DescribeJob | None = None
) -> None:
    """Описание «что передо мной» для каждой таблицы в паспорт (overview.describe_dataset).

    Сбой одной таблицы пишется в лог и в её ход описания, остальные
    описываются. LLM недоступна (таймаут, нет соединения) — остальные таблицы
    не ждут её по очереди: описание построится при первом вопросе. С job
    каждая таблица в конце получает этап done, в том числе не описанные.
    """
    llm = llm or LLMClient()
    pending = {} if job is None else {table: job.progress.get(table) for table in tables}
    try:
        for table in tables:
            current = pending.pop(table, None)
            if current is not None:
                current.begin("summary")
            try:
                with llm_scope(phase=table, stage="summary"):
                    await overview.describe_dataset(
                        db, table, llm, force=job is not None and job.force
                    )
            except openai.APIConnectionError:
                logger.warning("LLM недоступна, описание таблиц %s отложено до вопроса", tables)
                for skipped in [current, *pending.values()]:
                    if skipped is not None:
                        skipped.fail("summary", "unavailable")
                return
            except Exception:
                logger.exception("Описание таблицы %s не построено", table)
                if current is not None:
                    current.fail("summary", "error")
            finally:
                _summarizing.discard(table)
                if current is not None:
                    current.finish()
    finally:
        _summarizing.difference_update(tables)
        for left in pending.values():
            if left is not None:
                left.finish()
