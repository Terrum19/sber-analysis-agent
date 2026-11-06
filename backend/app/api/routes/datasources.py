"""Подключение источников данных: CSV / PostgreSQL / ClickHouse.

Ключевое требование: подключение БЕЗ предобработки — сырые данные
грузятся в DuckDB, вся трансформация внутри платформы (см. core/data/).
Сразу после подключения таблицы профилируются (ingest.attach); если к
источнику есть описание — комментарии колонок или приложенный документ, —
названия и описания колонок переносятся в паспорт в фоне (ingest.describe),
затем там же строится описание «что передо мной» и название таблицы
(ingest.summarize). Готовое описание, название, итог переноса и ход
фоновой работы (progress) отдаёт GET /tables/{table}; PATCH /tables/{table}
сохраняет название, которое задал пользователь. Имя таблицы в DuckDB при
этом не меняется. POST /tables/{table}/describe повторяет фоновое описание
таблицы («Повторить», с force — «Описать заново»), POST /tables/{table}/description
принимает документ-описание к уже подключённой таблице. Документ-описание CSV хранится рядом с
файлами источника (DESCRIPTION_FILE): по нему повтор работает и после
перезапуска.
Источник БД запоминается и переподключается после рестарта (core/data/restore.py).
CSV-источник — это файлы в storage/uploads/<id> и постоянные таблицы DuckDB,
помеченные комментарием «csv:<id>/<файл>»; DELETE удаляет и то и другое.
"""

import asyncio
import logging
import re
import shutil
from dataclasses import replace
from pathlib import Path
from typing import Annotated
from uuid import uuid4

import duckdb
from fastapi import APIRouter, BackgroundTasks, Depends, File, HTTPException, UploadFile

from app.api.deps import get_db
from app.api.schemas.datasource import (
    DatasourceCreate,
    DatasourceOut,
    DescribeProgressOut,
    TableBrief,
    TableRename,
)
from app.config import settings
from app.core.dashboards.store import DashboardStore
from app.core.data import ingest, overview, relations, restore, table_origin
from app.core.data.connectors.base import BaseConnector
from app.core.data.connectors.clickhouse import (
    ClickHouseConnectionError,
    ClickHouseExtensionUnavailableError,
)
from app.core.data.connectors.csv import (
    CSVConnector,
    CSVLoadError,
    datasource_tables,
    table_name,
)
from app.core.data.connectors.factory import build_connector
from app.core.data.connectors.postgres import (
    PostgresConnectionError,
    PostgresExtensionUnavailableError,
    quote_identifier,
)
from app.core.data.duckdb_manager import DuckDBManager
from app.core.data.profiling import TableProfile
from app.core.data.table_vectors import prepare_tables
from app.core.llm.usage import track_usage
from app.core.memory.datasource_store import DatasourceStore
from app.core.memory.profile_memory import ProfileMemory
from app.core.memory.session_memory import SessionMemory

logger = logging.getLogger(__name__)
router = APIRouter()

UPLOAD_CHUNK = 1 << 20
DESCRIPTION_MAX_BYTES = 1 << 20
CSV_DATASOURCE = re.compile(r"csv_[0-9a-f]+")
DESCRIPTION_FILE = "description.txt"


def uploads_dir() -> Path:
    return Path(settings.storage_dir, "uploads").resolve()


def store_upload(upload: UploadFile, target: Path, limit: int) -> None:
    written = 0
    with target.open("wb") as output:
        while chunk := upload.file.read(UPLOAD_CHUNK):
            written += len(chunk)
            if written > limit:
                raise HTTPException(
                    status_code=413,
                    detail=f"Файл «{upload.filename}» больше {settings.csv_max_upload_mb} МБ (CSV_MAX_UPLOAD_MB).",
                )
            output.write(chunk)


@router.get("/tables", response_model=list[str])
def list_tables(db: Annotated[DuckDBManager, Depends(get_db)]) -> list[str]:
    """Таблицы и представления пользователя без temp_result_vN и служебных схем."""
    return db.user_tables()


@router.get("/tables/{table}", response_model=TableBrief)
def table_brief(table: str, db: Annotated[DuckDBManager, Depends(get_db)]) -> TableBrief:
    """Сводка паспорта таблицы: итог фонового переноса описания и описание «что передо мной».

    Предупреждения загрузчика (warnings) есть только в ответе подключения:
    в паспорте они не хранятся.
    """
    profile = ProfileMemory(db).load_profile(table)
    if profile is None:
        raise HTTPException(status_code=404, detail=f"Паспорта таблицы «{table}» нет.")
    return brief(db, profile, [])


@router.patch("/tables/{table}", response_model=TableBrief)
def rename_table(
    table: str, payload: TableRename, db: Annotated[DuckDBManager, Depends(get_db)]
) -> TableBrief:
    """Название таблицы от пользователя: LLM его больше не перезаписывает."""
    with db.lock:
        memory = ProfileMemory(db)
        if not memory.save_display_name(table, payload.display_name):
            raise HTTPException(status_code=404, detail=f"Паспорта таблицы «{table}» нет.")
        profile = memory.load_profile(table)
    return brief(db, profile, [])


def brief(db: DuckDBManager, profile: TableProfile, warnings: list[str]) -> TableBrief:
    memory = ProfileMemory(db)
    table = profile.table
    summary = overview.cached_summary(db, table)
    return TableBrief.from_profile(
        profile,
        memory.load_description_status(table),
        warnings,
        summary,
        memory.load_display_name(table),
        memory.load_enrichment(table),
    ).model_copy(
        update={
            "summary_pending": summary is None and ingest.summarizing(table),
            "progress": DescribeProgressOut.from_progress(ingest.progress(table)),
        }
    )


def too_large(name: str) -> HTTPException:
    return HTTPException(
        status_code=413, detail=f"Описание «{name}» больше {DESCRIPTION_MAX_BYTES >> 20} МБ."
    )


def read_description(upload: UploadFile | None) -> str | None:
    """Текст документа-описания (README, словарь колонок) или None."""
    if upload is None:
        return None
    data = upload.file.read(DESCRIPTION_MAX_BYTES + 1)
    if len(data) > DESCRIPTION_MAX_BYTES:
        raise too_large(upload.filename)
    return data.decode("utf-8-sig", errors="replace")


def describe_tables(
    connector: BaseConnector,
    db: DuckDBManager,
    tables: list[str],
    document: str | None,
    job: ingest.DescribeJob,
) -> None:
    """Фоновый перенос описания в паспорт, затем описание «что передо мной».

    Сбой не затрагивает подключение; описание таблицы строится и после
    сбоя переноса — без названий колонок из документа. Идёт в потоке пула
    со своим loop (#189): ожидание db.lock не останавливает loop сервера.
    """
    asyncio.run(_describe_tables(connector, db, tables, document, job))


async def _describe_tables(
    connector: BaseConnector,
    db: DuckDBManager,
    tables: list[str],
    document: str | None,
    job: ingest.DescribeJob,
) -> None:
    track_usage(ingest.usage_sink(job))
    try:
        await ingest.describe(connector, db, tables, document, job=job)
    except Exception:
        logger.exception("Описание таблиц %s не перенесено в паспорт", tables)
        with db.lock:
            failed = ProfileMemory(db).fail_pending(job.run)
        for table in failed:
            if table in job.progress:
                job.progress[table].fail("columns", "error")
    try:
        await ingest.summarize(db, tables, job=job)
    except Exception:
        logger.exception("Описание «что передо мной» для таблиц %s не построено", tables)
    # Векторы колонок для отбора по смыслу (#108): названия и описания уже в паспорте.
    await prepare_tables(db, tables)


def briefs(
    connector: BaseConnector, db: DuckDBManager, profiles: dict[str, TableProfile]
) -> list[TableBrief]:
    """Сводки паспортов подключённых таблиц. Под db.lock, после ingest.mark_pending.

    summary — описание, сохранённое по тем же данным (повторное подключение);
    новое строится в фоне, его и название таблицы отдаёт GET /tables/{table}.
    """
    return [brief(db, profile, connector.warnings(table)) for table, profile in profiles.items()]


@router.post("/csv", response_model=DatasourceOut)
def attach_csv(
    files: Annotated[list[UploadFile], File()],
    db: Annotated[DuckDBManager, Depends(get_db)],
    background: BackgroundTasks,
    description: Annotated[UploadFile | None, File()] = None,
) -> DatasourceOut:
    document = read_description(description)
    datasource_id = f"csv_{uuid4().hex[:10]}"
    folder = uploads_dir() / datasource_id
    folder.mkdir(parents=True, exist_ok=True)
    limit = settings.csv_max_upload_mb * 1024 * 1024
    paths: dict[str, str] = {}
    try:
        for upload in files:
            wanted = table_name(upload.filename or "")
            name = wanted
            suffix = 2
            while name in paths:
                name = f"{wanted}_{suffix}"
                suffix += 1
            target = folder / f"{name}.csv"
            store_upload(upload, target, limit)
            paths[name] = str(target)
        if document is not None and document.strip():
            (folder / DESCRIPTION_FILE).write_text(document, encoding="utf-8")
        connector = CSVConnector(paths, datasource_id)
        with db.lock:
            profiles = ingest.attach(connector, db)
            tables = list(profiles)
            job = ingest.mark_pending(connector, db, tables, document)
            summaries = briefs(connector, db, profiles)
    except CSVLoadError as error:
        shutil.rmtree(folder, ignore_errors=True)
        raise HTTPException(status_code=400, detail=str(error)) from None
    except BaseException:
        shutil.rmtree(folder, ignore_errors=True)
        raise
    background.add_task(describe_tables, connector, db, tables, document, job)
    return DatasourceOut(datasource_id=datasource_id, kind="csv", tables=tables, profiles=summaries)


@router.post("/db", response_model=DatasourceOut)
def attach_db(
    payload: DatasourceCreate,
    db: Annotated[DuckDBManager, Depends(get_db)],
    background: BackgroundTasks,
) -> DatasourceOut:
    if payload.description and len(payload.description.encode()) > DESCRIPTION_MAX_BYTES:
        raise too_large("description")
    try:
        connector = build_connector(payload.kind, payload.dsn, payload.db_schema)
        with db.lock:
            profiles = ingest.attach(connector, db)
            tables = list(profiles)
            job = ingest.mark_pending(connector, db, tables, payload.description)
            summaries = briefs(connector, db, profiles)
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from None
    except (PostgresConnectionError, ClickHouseConnectionError) as error:
        raise HTTPException(status_code=502, detail=str(error)) from None
    except (PostgresExtensionUnavailableError, ClickHouseExtensionUnavailableError) as error:
        raise HTTPException(status_code=503, detail=str(error)) from None
    except duckdb.Error as error:
        # Сбой профиля: ingest.attach уже откатил подключение.
        raise HTTPException(
            status_code=422,
            detail=f"Не удалось прочитать таблицы источника: {connector.scrub(str(error))}",
        ) from None
    except NotImplementedError:
        raise HTTPException(
            status_code=501, detail=f"Коннектор «{payload.kind}» пока не реализован."
        ) from None
    restore.remember(connector, payload.description)
    background.add_task(describe_tables, connector, db, tables, payload.description, job)
    datasource_id = getattr(connector, "identity", f"{payload.kind}_{uuid4().hex[:10]}")
    return DatasourceOut(
        datasource_id=datasource_id, kind=payload.kind, tables=tables, profiles=summaries
    )


def csv_source(db: DuckDBManager, table: str) -> tuple[BaseConnector, str | None] | None:
    """Коннектор и документ CSV-таблицы по её комментарию: для повтора после перезапуска.

    Комментарии колонок CSV-коннектор читает из DuckDB, файлы ему не нужны.
    Не CSV-таблица — None.
    """
    origin = table_origin.origin(db, table)
    if origin is None or origin.kind != "csv":
        return None
    datasource = origin.datasource_id
    if datasource is None or not CSV_DATASOURCE.fullmatch(datasource):
        return CSVConnector({}, datasource), None
    path = uploads_dir() / datasource / DESCRIPTION_FILE
    document = path.read_text(encoding="utf-8") if path.is_file() else None
    return CSVConnector({}, datasource), document


def table_source(db: DuckDBManager, table: str) -> tuple[TableProfile, BaseConnector, str | None]:
    """Профиль, коннектор и документ таблицы для нового описания. Под db.lock.

    404 — паспорта нет; 409 — описание ещё идёт или источник таблицы неизвестен
    (БД, не восстановленная после перезапуска).
    """
    profile = ProfileMemory(db).load_profile(table)
    if profile is None:
        raise HTTPException(status_code=404, detail=f"Паспорта таблицы «{table}» нет.")
    if ingest.describing(table):
        raise HTTPException(status_code=409, detail="Описание таблицы ещё идёт.")
    found = ingest.source(table) or csv_source(db, table)
    if found is None:
        raise HTTPException(
            status_code=409, detail="Источник таблицы не найден: подключите его заново."
        )
    return profile, *found


@router.post("/tables/{table}/describe", response_model=TableBrief)
def redescribe(
    table: str,
    db: Annotated[DuckDBManager, Depends(get_db)],
    background: BackgroundTasks,
    force: bool = False,
) -> TableBrief:
    """Описать таблицу заново: перенос описания колонок, затем описание таблицы.

    Без force («Повторить» после сбоя) LLM не разбирает колонки, перенесённые в
    прошлый раз, и не строит заново готовое описание таблицы: повторяется
    только то, что не удалось. С force («Описать заново») всё строится заново;
    название, которое задал пользователь, остаётся.
    """
    with db.lock:
        profile, connector, document = table_source(db, table)
        job = ingest.mark_pending(connector, db, [table], document, force=force)
        summary = brief(db, profile, [])
    background.add_task(describe_tables, connector, db, [table], document, job)
    return summary


@router.post("/tables/{table}/description", response_model=TableBrief)
def upload_description(
    table: str,
    description: Annotated[UploadFile, File()],
    db: Annotated[DuckDBManager, Depends(get_db)],
    background: BackgroundTasks,
) -> TableBrief:
    """Документ-описание к уже подключённой таблице, затем её описание заново.

    Документ становится описанием всего источника: у CSV — description.txt
    рядом с файлами, у БД — в сохранённом источнике; другие таблицы источника
    увидят его при своём «Описать заново». Колонки, которых документ касается,
    LLM разбирает заново: их fingerprint зависит от документа.
    """
    document = read_description(description)
    if not document or not document.strip():
        raise HTTPException(status_code=400, detail="Документ-описание пуст.")
    with db.lock:
        profile, connector, _ = table_source(db, table)
        origin = table_origin.origin(db, table)
        if origin is not None and origin.kind == "csv" and origin.datasource_id:
            if CSV_DATASOURCE.fullmatch(origin.datasource_id):
                folder = uploads_dir() / origin.datasource_id
                folder.mkdir(parents=True, exist_ok=True)
                (folder / DESCRIPTION_FILE).write_text(document, encoding="utf-8")
        elif origin is not None and origin.record is not None:
            DatasourceStore().save(replace(origin.record, description=document))
        ingest.replace_document(connector, document)
        job = ingest.mark_pending(connector, db, [table], document)
        summary = brief(db, profile, [])
    background.add_task(describe_tables, connector, db, [table], document, job)
    return summary


def legacy_files(folder: Path) -> list[str]:
    """Файлы источника, таблицы которых могли загрузиться без id в комментарии.

    Имя файла, которое есть и в другом источнике, пропускается: по комментарию
    «csv:<файл>» не понять, чья это таблица.
    """
    others = {
        path.name
        for path in folder.parent.glob("*/*.csv")
        if path.parent != folder and not path.name.endswith(".utf8.csv")
    }
    return sorted(
        path.name
        for path in folder.glob("*.csv")
        if not path.name.endswith(".utf8.csv") and path.name not in others
    )


def forget_csv(db: DuckDBManager, datasource_id: str) -> list[str] | None:
    """Удалить CSV-источник: таблицы, их паспорта и загруженные файлы.

    Возвращает удалённые таблицы; None — такого источника нет.
    """
    if not CSV_DATASOURCE.fullmatch(datasource_id):
        return None
    folder = uploads_dir() / datasource_id
    with db.lock:
        tables = datasource_tables(
            db, datasource_id, legacy_files(folder) if folder.is_dir() else []
        )
        if not tables and not folder.is_dir():
            return None
        memory = ProfileMemory(db)
        for table in tables:
            db.execute(f"DROP TABLE IF EXISTS {quote_identifier(table)}")
            memory.delete(table)
            relations.delete(db, table)
    shutil.rmtree(folder, ignore_errors=True)
    return tables


@router.delete("/{datasource_id}", status_code=204)
def detach(datasource_id: str, db: Annotated[DuckDBManager, Depends(get_db)]) -> None:
    """Удалить источник: БД отключить и забыть, CSV — удалить таблицы и файлы.

    После рестарта удалённый источник не возвращается.
    """
    detached = False
    if restore.forget(db, datasource_id) is not None or forget_csv(db, datasource_id) is not None:
        detached = True

    if not detached:
        raise HTTPException(status_code=404, detail=f"Источник «{datasource_id}» не найден.")

    # Удалить все сессии источника и их дашборды
    for sid in SessionMemory.find_by_datasource(datasource_id):
        SessionMemory.delete(sid)
    DashboardStore().prune_orphaned()
