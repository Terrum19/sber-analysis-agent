import asyncio
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import duckdb
import httpx
import openai
import pytest
from fastapi import BackgroundTasks
from fastapi.testclient import TestClient

from app import main
from app.api.deps import get_db
from app.api.routes import datasources
from app.api.schemas.datasource import DatasourceCreate
from app.config import settings
from app.core.data import ingest, overview, schema_enrichment
from app.core.data.connectors.base import BaseConnector
from app.core.data.duckdb_manager import DuckDBManager
from app.core.data.profiling import profile_table
from app.core.memory.profile_memory import ProfileMemory
from app.main import app
from app.models.enrichment import ColumnEnrichment, EnrichmentBatch

# Настоящий summarize: фикстура ниже подменяет его на заглушку.
REAL_SUMMARIZE = ingest.summarize


@pytest.fixture(autouse=True)
def summarized(monkeypatch: pytest.MonkeyPatch) -> list[list[str]]:
    """Описание «что передо мной» без LLM: какие таблицы описывались.

    Заглушка не снимает отметку «описание строится»: сводка видит описание
    недостроенным, как пока идёт фоновая задача.
    """
    calls: list[list[str]] = []
    monkeypatch.setattr(ingest, "_summarizing", set())
    monkeypatch.setattr(ingest, "_progress", {})
    monkeypatch.setattr(ingest, "_sources", {})

    async def summarize(db, tables, llm=None, job=None) -> None:
        calls.append(list(tables))

    monkeypatch.setattr(ingest, "summarize", summarize)
    return calls


@pytest.fixture
def client():
    db = DuckDBManager(":memory:")
    app.dependency_overrides[get_db] = lambda: db
    yield TestClient(app)
    app.dependency_overrides.clear()
    db.close()


def test_lifespan_opens_shared_db(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    path = tmp_path / "storage" / "duckdb" / "main.duckdb"
    monkeypatch.setattr(settings, "duckdb_path", str(path))
    with TestClient(app) as client:
        assert client.get("/health").status_code == 200
        assert isinstance(app.state.db, DuckDBManager)
        assert app.state.db.query("SELECT 1 AS one") == [{"one": 1}]
    assert path.exists()


class RecordingConnector(BaseConnector):
    identity = "pg_recorded"

    def __init__(self) -> None:
        self.guard = threading.Lock()
        self.active = 0
        self.peak = 0
        self.databases: list = []

    def connect(self, db) -> list[str]:
        with self.guard:
            self.active += 1
            self.peak = max(self.peak, self.active)
            self.databases.append(db)
        time.sleep(0.05)
        db.execute("CREATE OR REPLACE TABLE orders AS SELECT 1 AS id")
        with self.guard:
            self.active -= 1
        return ["orders"]


def test_endpoint_uses_shared_db_from_lifespan(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "duckdb_path", str(tmp_path / "main.duckdb"))
    connector = RecordingConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)
    with TestClient(app) as client:
        response = client.post(
            "/api/datasources/db", json={"kind": "postgres", "dsn": "host=x", "schema": "s"}
        )
        assert connector.databases == [app.state.db]
    assert response.status_code == 200
    assert response.json()["datasource_id"] == "pg_recorded"
    assert response.json()["tables"] == ["orders"]


def test_concurrent_attach_requests_are_serialised(monkeypatch: pytest.MonkeyPatch) -> None:
    connector = RecordingConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)
    db = DuckDBManager(":memory:")
    payload = DatasourceCreate(kind="postgres", dsn="host=x")
    try:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(
                pool.map(lambda _: datasources.attach_db(payload, db, BackgroundTasks()), range(4))
            )
    finally:
        db.close()
    assert [result.tables for result in results] == [["orders"]] * 4
    assert connector.peak == 1


def test_invalid_dsn_is_400(client: TestClient) -> None:
    response = client.post(
        "/api/datasources/db", json={"kind": "postgres", "dsn": "postgres://user:TopSecret@/db"}
    )
    assert response.status_code == 400
    assert "хост" in response.json()["detail"]
    assert "TopSecret" not in response.text


def test_unknown_kind_is_422(client: TestClient) -> None:
    response = client.post("/api/datasources/db", json={"kind": "mysql", "dsn": "x"})
    assert response.status_code == 422


def test_unreachable_clickhouse_is_502(client: TestClient) -> None:
    response = client.post(
        "/api/datasources/db",
        json={"kind": "clickhouse", "dsn": "clickhouse://user:TopSecret@127.0.0.1:1/db"},
    )
    assert response.status_code == 502
    assert "TopSecret" not in response.text


def test_invalid_clickhouse_dsn_is_400(client: TestClient) -> None:
    response = client.post(
        "/api/datasources/db", json={"kind": "clickhouse", "dsn": "clickhouse://user:TopSecret@/db"}
    )
    assert response.status_code == 400
    assert "хост" in response.json()["detail"]
    assert "TopSecret" not in response.text


def test_unreachable_postgres_is_502(client: TestClient) -> None:
    response = client.post(
        "/api/datasources/db",
        json={"kind": "postgres", "dsn": "postgresql://user:TopSecret@127.0.0.1:1/db"},
    )
    assert response.status_code in (502, 503)
    assert "TopSecret" not in response.text


def test_missing_extension_is_503(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    def offline(self, sql: str, params: dict | None = None) -> None:
        raise duckdb.IOException("offline")

    monkeypatch.setattr(DuckDBManager, "execute", offline)
    response = client.post(
        "/api/datasources/db", json={"kind": "postgres", "dsn": "postgresql://u@localhost/db"}
    )
    assert response.status_code == 503
    assert "postgres_scanner" in response.json()["detail"]


@pytest.fixture
def storage(tmp_path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(settings, "storage_dir", str(tmp_path))
    return tmp_path / "uploads"


def test_csv_upload_attaches_every_file(client, storage) -> None:
    export = "Дата;Сумма\n01.02.2024;1 234,56\n02.02.2024;7,5\n".encode("cp1251")
    response = client.post(
        "/api/datasources/csv",
        files=[
            ("files", ("Продажи.csv", export, "text/csv")),
            ("files", ("users.csv", b"id,name\n1,Ann\n", "text/csv")),
            ("files", ("users.csv", b"id,name\n2,Bob\n", "text/csv")),
        ],
    )
    assert response.status_code == 200
    body = response.json()
    assert body["kind"] == "csv"
    assert body["tables"] == ["prodazhi", "users", "users_2"]
    folder = storage / body["datasource_id"]
    assert (folder / "prodazhi.csv").read_bytes() == export
    db = app.dependency_overrides[get_db]()
    assert db.query('SELECT sum("Сумма") AS total FROM prodazhi') == [{"total": 1242.06}]
    assert db.query("SELECT name FROM users_2") == [{"name": "Bob"}]


def test_csv_upload_rejects_empty_file_and_cleans_up(client, storage) -> None:
    response = client.post(
        "/api/datasources/csv",
        files=[
            ("files", ("good.csv", b"a\n1\n", "text/csv")),
            ("files", ("empty.csv", b"", "text/csv")),
        ],
    )
    assert response.status_code == 400
    assert "пуст" in response.json()["detail"]
    assert list(storage.iterdir()) == []
    db = app.dependency_overrides[get_db]()
    assert db.query("SELECT table_name FROM duckdb_tables()") == []
    assert db.query("SELECT view_name FROM duckdb_views() WHERE NOT internal") == []


def test_csv_upload_enforces_size_limit(client, storage, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "csv_max_upload_mb", 1)
    monkeypatch.setattr(datasources, "UPLOAD_CHUNK", 1024)
    payload = b"a\n" + b"1\n" * (1024 * 1024)
    response = client.post(
        "/api/datasources/csv", files=[("files", ("big.csv", payload, "text/csv"))]
    )
    assert response.status_code == 413
    assert "CSV_MAX_UPLOAD_MB" in response.json()["detail"]
    assert list(storage.iterdir()) == []


def test_csv_upload_without_files_is_rejected(client, storage) -> None:
    assert client.post("/api/datasources/csv").status_code == 422


def test_csv_upload_profiles_tables_at_once(client, storage, monkeypatch) -> None:
    calls = []

    async def describe(connector, db, tables, document=None, llm=None, job=None):
        calls.append((tables, document, ProfileMemory(db).load_profile(tables[0]).row_count))
        return {}

    monkeypatch.setattr(ingest, "describe", describe)
    response = client.post(
        "/api/datasources/csv", files=[("files", ("orders.csv", b"id,amount\n1,10\n2,20\n"))]
    )
    assert response.status_code == 200
    assert calls == [(["orders"], None, 2)]


def test_csv_description_reaches_enricher(client, storage, monkeypatch) -> None:
    calls = []

    async def describe(connector, db, tables, document=None, llm=None, job=None):
        calls.append((tables, document))
        return {}

    monkeypatch.setattr(ingest, "describe", describe)
    response = client.post(
        "/api/datasources/csv",
        files=[
            ("files", ("orders.csv", b"id,amount\n1,10\n")),
            ("description", ("README.md", "- amount — сумма заказа".encode(), "text/markdown")),
        ],
    )
    assert response.status_code == 200
    assert calls == [(["orders"], "- amount — сумма заказа")]


def test_csv_without_description_does_not_build_enricher(client, storage, monkeypatch) -> None:
    def forbidden(*args, **kwargs):
        raise AssertionError("энричер без описания не нужен")

    monkeypatch.setattr(ingest, "SchemaEnricher", forbidden)
    response = client.post("/api/datasources/csv", files=[("files", ("orders.csv", b"id\n1\n"))])
    assert response.status_code == 200


def test_failed_description_does_not_fail_attach(
    client, storage, monkeypatch, caplog, summarized
) -> None:
    async def broken(connector, db, tables, document=None, llm=None, job=None):
        raise RuntimeError("LLM упала")

    monkeypatch.setattr(ingest, "describe", broken)
    response = client.post(
        "/api/datasources/csv",
        files=[("files", ("orders.csv", b"id\n1\n")), ("description", ("d.md", b"doc"))],
    )
    assert response.status_code == 200
    assert "не перенесено в паспорт" in caplog.text
    assert summarized == [["orders"]]


def test_summary_is_built_after_description(client, storage, monkeypatch) -> None:
    order = []

    async def describe(connector, db, tables, document=None, llm=None, job=None):
        order.append(("describe", tables))
        return {}

    async def summarize(db, tables, llm=None, job=None) -> None:
        order.append(("summarize", tables))

    monkeypatch.setattr(ingest, "describe", describe)
    monkeypatch.setattr(ingest, "summarize", summarize)
    response = client.post("/api/datasources/csv", files=[("files", ("orders.csv", b"id\n1\n"))])
    assert response.status_code == 200
    assert order == [("describe", ["orders"]), ("summarize", ["orders"])]


def test_failed_summary_does_not_fail_attach(client, storage, monkeypatch, caplog) -> None:
    async def broken(db, tables, llm=None, job=None) -> None:
        raise RuntimeError("LLM упала")

    monkeypatch.setattr(ingest, "summarize", broken)
    response = client.post("/api/datasources/csv", files=[("files", ("orders.csv", b"id\n1\n"))])
    assert response.status_code == 200
    assert "«что передо мной» для таблиц ['orders'] не построено" in caplog.text


def test_too_large_description_is_413(client, storage) -> None:
    response = client.post(
        "/api/datasources/csv",
        files=[
            ("files", ("orders.csv", b"id\n1\n")),
            ("description", ("d.md", b"x" * (datasources.DESCRIPTION_MAX_BYTES + 1))),
        ],
    )
    assert response.status_code == 413


def test_db_description_reaches_enricher(monkeypatch) -> None:
    connector = RecordingConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)
    db = DuckDBManager(":memory:")
    background = BackgroundTasks()
    payload = DatasourceCreate(kind="postgres", dsn="host=x", description="orders — заказы")
    try:
        datasources.attach_db(payload, db, background)
        assert ProfileMemory(db).load_profile("orders").row_count == 1
    finally:
        db.close()
    [task] = background.tasks
    assert task.args[:4] == (connector, db, ["orders"], "orders — заказы")


class UnreadableConnector(RecordingConnector):
    """Подключение удалось, а профиль упал — как SELECT по таблице без прав."""

    def __init__(self) -> None:
        super().__init__()
        self.rolled_back = False

    def connect(self, db) -> list[str]:
        db.execute("CREATE OR REPLACE TEMP VIEW orders AS SELECT 1 AS id")
        return ["orders"]

    def rollback(self, db) -> None:
        self.rolled_back = True
        db.execute("DROP VIEW IF EXISTS temp.main.orders")

    def scrub(self, text: str) -> str:
        return text.replace("TopSecret", "***")


def test_db_profile_failure_rolls_back_and_is_422(client, monkeypatch) -> None:
    connector = UnreadableConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)

    def broken(db, table, **kwargs):
        raise duckdb.IOException("Out of Memory near TopSecret")

    monkeypatch.setattr(ingest, "profile_table", broken)
    response = client.post("/api/datasources/db", json={"kind": "postgres", "dsn": "host=x"})
    assert response.status_code == 422
    assert "Не удалось прочитать таблицы источника" in response.json()["detail"]
    assert "TopSecret" not in response.text
    assert connector.rolled_back
    assert client.get("/api/datasources/tables").json() == []


def test_db_too_large_description_is_413(client, monkeypatch) -> None:
    connector = RecordingConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)
    response = client.post(
        "/api/datasources/db",
        json={"kind": "postgres", "dsn": "host=x", "description": "я" * (1 << 20)},
    )
    assert response.status_code == 413
    assert connector.databases == []


SALES = "Дата;Сумма\n2024-02-01;1 234,56\n2024-03-15;7,5\n".encode("cp1251")


def test_csv_response_has_table_briefs(client, storage) -> None:
    response = client.post("/api/datasources/csv", files=[("files", ("Продажи.csv", SALES))])
    assert response.status_code == 200
    [brief] = response.json()["profiles"]
    assert brief["table"] == "prodazhi"
    assert brief["rows"] == 2
    assert brief["columns"] == 2
    assert brief["period_from"] == "2024-02-01"
    assert brief["period_to"] == "2024-03-15"
    assert brief["description_status"] == "none"
    assert brief["summary"] is None
    assert brief["warnings"] == [
        "Файл в кодировке cp1251 перекодирован в UTF-8.",
        "Числа, записанные текстом, приведены к числам в колонках «Сумма».",
    ]


def test_csv_brief_without_dates_has_no_period(client, storage) -> None:
    response = client.post("/api/datasources/csv", files=[("files", ("users.csv", b"id\n1\n"))])
    [brief] = response.json()["profiles"]
    assert (brief["period_from"], brief["period_to"], brief["warnings"]) == (None, None, [])


def test_csv_brief_has_profile_warnings(client, storage) -> None:
    # Загрузчик удаляет повторный заголовок и заменяет NULL в числовых колонках;
    # NULL в текстовой city остаётся, о нём (один раз) говорит профайлер.
    survey = b"Q1A,Q1I,city\n1,2,Omsk\n5,NULL,NULL\nQ1A,Q1I,city\n3,4,Kazan\n,,\n"
    response = client.post("/api/datasources/csv", files=[("files", ("survey.csv", survey))])
    [brief] = response.json()["profiles"]
    assert brief["warnings"] == [
        "Удалено строк с повторным заголовком: 1.",
        "Литералы пропусков заменены на NULL: «NULL» (1).",
        "Числа, записанные текстом, приведены к числам в колонках «Q1A», «Q1I».",
        "Литералы пропусков (NULL, N/A и т. п.) в колонках «city» (1).",
        "Пустых строк (все колонки пустые): 1.",
    ]


class DocumentLLM:
    def __init__(self, fail: bool = False) -> None:
        self.fail = fail

    async def complete_structured(self, system: str, user: str, schema):
        if self.fail:
            raise ValueError("невалидный JSON")
        return EnrichmentBatch(
            columns=[
                ColumnEnrichment(column="day", title="День", description="дата заказа"),
                ColumnEnrichment(column="amount", title="Сумма", description="сумма заказа"),
            ]
        )


def attach_described(client, monkeypatch, llm: DocumentLLM):
    monkeypatch.setattr(schema_enrichment, "LLMClient", lambda: llm)
    return client.post(
        "/api/datasources/csv",
        files=[
            ("files", ("orders.csv", b"day,amount\n2024-01-01,10\n")),
            ("description", ("README.md", "amount — сумма заказа".encode())),
        ],
    )


def test_described_csv_is_pending_then_ready(client, storage, monkeypatch) -> None:
    response = attach_described(client, monkeypatch, DocumentLLM())
    assert response.status_code == 200
    assert response.json()["profiles"][0]["description_status"] == "pending"
    db = app.dependency_overrides[get_db]()
    assert ProfileMemory(db).load_description_status("orders") == "ready"


def test_reattach_without_description_resets_status(client, storage, monkeypatch) -> None:
    attach_described(client, monkeypatch, DocumentLLM())
    response = client.post(
        "/api/datasources/csv", files=[("files", ("orders.csv", b"day,amount\n2024-01-01,10\n"))]
    )
    assert response.json()["profiles"][0]["description_status"] == "none"


def test_failed_llm_marks_description_failed(client, storage, monkeypatch) -> None:
    response = attach_described(client, monkeypatch, DocumentLLM(fail=True))
    assert response.status_code == 200
    assert response.json()["profiles"][0]["description_status"] == "pending"
    db = app.dependency_overrides[get_db]()
    assert ProfileMemory(db).load_description_status("orders") == "failed"


def test_crashed_describe_marks_pending_tables_failed(client, storage, monkeypatch) -> None:
    async def broken(connector, db, tables, document=None, llm=None, job=None):
        raise RuntimeError("LLM упала")

    monkeypatch.setattr(ingest, "describe", broken)
    response = client.post(
        "/api/datasources/csv",
        files=[("files", ("orders.csv", b"id\n1\n")), ("description", ("d.md", b"doc"))],
    )
    assert response.status_code == 200
    db = app.dependency_overrides[get_db]()
    assert ProfileMemory(db).load_description_status("orders") == "failed"


async def test_describe_marks_table_failed_when_enricher_raises(monkeypatch) -> None:
    class Exploding:
        def __init__(self, db, llm) -> None:
            pass

        async def enrich(self, table, comments=None, document=None, run=None, **_):
            raise LookupError(table)

    connector = RecordingConnector()
    db = DuckDBManager(":memory:")
    try:
        ingest.attach(connector, db)
        monkeypatch.setattr(ingest, "SchemaEnricher", Exploding)
        with pytest.raises(LookupError):
            await ingest.describe(connector, db, ["orders"], "doc")
        assert ProfileMemory(db).load_description_status("orders") == "failed"
    finally:
        db.close()


def test_db_response_marks_described_tables_pending(monkeypatch) -> None:
    connector = RecordingConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)
    db = DuckDBManager(":memory:")
    payload = DatasourceCreate(kind="postgres", dsn="host=x", description="orders — заказы")
    try:
        result = datasources.attach_db(payload, db, BackgroundTasks())
    finally:
        db.close()
    [brief] = result.profiles
    assert (brief.table, brief.rows, brief.description_status) == ("orders", 1, "pending")


class SurveyConnector(RecordingConnector):
    """Источник БД без очистки: числа и литерал NULL в текстовой колонке."""

    def connect(self, db) -> list[str]:
        db.execute(
            "CREATE OR REPLACE TABLE survey AS SELECT * FROM (VALUES ('1'), ('2'), ('NULL')) t(score)"
        )
        return ["survey"]


def test_db_brief_has_profile_warnings(monkeypatch) -> None:
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: SurveyConnector())
    db = DuckDBManager(":memory:")
    payload = DatasourceCreate(kind="postgres", dsn="host=x")
    try:
        result = datasources.attach_db(payload, db, BackgroundTasks())
    finally:
        db.close()
    assert result.profiles[0].warnings == [
        "Числа записаны текстом в колонках «score».",
        "Литералы пропусков (NULL, N/A и т. п.) в колонках «score» (1).",
    ]


def test_unknown_description_status_is_rejected() -> None:
    db = DuckDBManager(":memory:")
    try:
        with pytest.raises(ValueError, match="статус"):
            ProfileMemory(db).set_description_status("orders", "done")
        assert ProfileMemory(db).load_description_status("orders") == "none"
    finally:
        db.close()


def test_fail_pending_marks_interrupted_descriptions_failed() -> None:
    db = DuckDBManager(":memory:")
    try:
        ingest.attach(RecordingConnector(), db)
        memory = ProfileMemory(db)
        memory.set_description_status("orders", "pending")
        assert memory.fail_pending() == ["orders"]
        assert memory.load_description_status("orders") == "failed"
        assert memory.fail_pending() == []
    finally:
        db.close()


def test_startup_fails_pending_descriptions(tmp_path, monkeypatch) -> None:
    path = tmp_path / "main.duckdb"
    db = DuckDBManager(str(path))
    try:
        ingest.attach(RecordingConnector(), db)
        ProfileMemory(db).set_description_status("orders", "pending")
    finally:
        db.close()
    monkeypatch.setattr(settings, "duckdb_path", str(path))

    async def nothing(db):
        return []

    monkeypatch.setattr(main, "restore_saved_sources", nothing)
    with TestClient(app):
        assert ProfileMemory(app.state.db).load_description_status("orders") == "failed"


class IdLLM:
    """Описание колонки id; reattach — подключить таблицу заново, пока LLM «думает»."""

    def __init__(self, reattach=None) -> None:
        self.reattach = reattach
        self.calls = 0

    async def complete_structured(self, system: str, user: str, schema):
        self.calls += 1
        if self.reattach:
            self.reattach()
        return EnrichmentBatch(
            columns=[ColumnEnrichment(column="id", title="Номер", description="номер заказа")]
        )


def reattach(connector, db) -> None:
    with db.lock:
        ingest.attach(connector, db)
        ingest.mark_pending(connector, db, ["orders"], None)


async def test_describe_after_reattach_writes_nothing() -> None:
    connector = RecordingConnector()
    db = DuckDBManager(":memory:")
    llm = IdLLM()
    try:
        ingest.attach(connector, db)
        first = ingest.mark_pending(connector, db, ["orders"], "doc")
        reattach(connector, db)
        assert await ingest.describe(connector, db, ["orders"], "doc", llm, job=first) == {}
        assert llm.calls == 0
        assert ProfileMemory(db).load_description_status("orders") == "none"
    finally:
        db.close()


async def test_reattach_during_describe_discards_its_result() -> None:
    connector = RecordingConnector()
    db = DuckDBManager(":memory:")
    llm = IdLLM(lambda: reattach(connector, db))
    try:
        ingest.attach(connector, db)
        first = ingest.mark_pending(connector, db, ["orders"], "doc")
        assert await ingest.describe(connector, db, ["orders"], "doc", llm, job=first) == {}
        assert llm.calls == 1
        memory = ProfileMemory(db)
        assert memory.load_description_status("orders") == "none"
        assert memory.load_enrichment("orders")[0].title is None
    finally:
        db.close()


class CommentedConnector(RecordingConnector):
    def __init__(self) -> None:
        super().__init__()
        self.comment_reads = 0

    def column_comments(self, db, table: str) -> dict[str, str]:
        self.comment_reads += 1
        return {"id": "номер заказа"}


def test_db_attach_reads_column_comments_once(client, storage, monkeypatch) -> None:
    connector = CommentedConnector()
    monkeypatch.setattr(datasources, "build_connector", lambda kind, dsn, schema: connector)
    monkeypatch.setattr(schema_enrichment, "LLMClient", lambda: None)
    response = client.post(
        "/api/datasources/db", json={"kind": "postgres", "dsn": "host=x", "schema": "s"}
    )
    assert response.json()["profiles"][0]["description_status"] == "pending"
    assert connector.comment_reads == 1
    db = app.dependency_overrides[get_db]()
    assert ProfileMemory(db).load_description_status("orders") == "ready"
    assert ProfileMemory(db).load_enrichment("orders")[0].description == "номер заказа"


class SummaryLLM:
    async def complete_structured(self, system: str, user: str, schema: type) -> object:
        return schema(display_name="Заказы по дням", summary="Передо мной заказы.")


ORDERS_CSV = [("files", ("orders.csv", b"day,amount\n2024-01-01,10\n2024-02-01,20\n"))]


def test_table_brief_shows_summary_built_in_background(client, storage) -> None:
    assert client.post("/api/datasources/csv", files=ORDERS_CSV).status_code == 200
    brief = client.get("/api/datasources/tables/orders").json()
    assert brief.pop("progress")["stage"] == "queued"
    assert brief == {
        "table": "orders",
        "display_name": None,
        "rows": 2,
        "columns": 2,
        "period_from": "2024-01-01",
        "period_to": "2024-02-01",
        "description_status": "none",
        "summary": None,
        "summary_pending": True,
        "warnings": [],
        "entities": [],
        "metrics": ["amount"],
        "suggested_questions": ["Что передо мной?", "Как менялась «amount» по месяцам?"],
        "column_kinds": {"numeric": 1, "temporal": 1},
        "column_notes": [],
    }
    db = app.dependency_overrides[get_db]()
    asyncio.run(overview.describe_dataset(db, "orders", SummaryLLM()))
    brief = client.get("/api/datasources/tables/orders").json()
    assert brief["summary"] == "Передо мной заказы."
    assert brief["display_name"] == "Заказы по дням"
    assert brief["summary_pending"] is False


class DownLLM:
    async def complete_structured(self, *_: object) -> object:
        raise openai.APIConnectionError(request=httpx.Request("POST", "http://llm"))


@pytest.mark.parametrize("llm", [SummaryLLM(), DownLLM()])
def test_summary_is_not_pending_once_summarize_ends(client, storage, llm) -> None:
    """Описание готово или LLM недоступна — фронту больше нечего ждать."""
    assert client.post("/api/datasources/csv", files=ORDERS_CSV).status_code == 200
    assert client.get("/api/datasources/tables/orders").json()["summary_pending"] is True
    db = app.dependency_overrides[get_db]()
    asyncio.run(REAL_SUMMARIZE(db, ["orders"], llm))
    assert client.get("/api/datasources/tables/orders").json()["summary_pending"] is False


def test_table_without_summary_job_is_not_pending(client, storage) -> None:
    """Таблица подключена до перезапуска: описание не строится, опрашивать нечего."""
    assert client.post("/api/datasources/csv", files=ORDERS_CSV).status_code == 200
    ingest._summarizing.clear()
    brief = client.get("/api/datasources/tables/orders").json()
    assert brief["summary"] is None
    assert brief["summary_pending"] is False


def test_renamed_table_keeps_its_sql_name(client, storage) -> None:
    assert client.post("/api/datasources/csv", files=ORDERS_CSV).status_code == 200
    response = client.patch("/api/datasources/tables/orders", json={"display_name": " Мои заказы "})
    assert response.status_code == 200
    assert response.json()["display_name"] == "Мои заказы"
    assert response.json()["table"] == "orders"
    db = app.dependency_overrides[get_db]()
    asyncio.run(overview.describe_dataset(db, "orders", SummaryLLM()))
    assert client.get("/api/datasources/tables/orders").json()["display_name"] == "Мои заказы"
    assert db.query("SELECT count(*) AS n FROM orders")[0]["n"] == 2


def test_rename_validates_name_and_table(client, storage) -> None:
    assert client.post("/api/datasources/csv", files=ORDERS_CSV).status_code == 200
    assert (
        client.patch("/api/datasources/tables/orders", json={"display_name": "  "}).status_code
        == 422
    )
    too_long = {"display_name": "а" * 61}
    assert client.patch("/api/datasources/tables/orders", json=too_long).status_code == 422
    missing = client.patch("/api/datasources/tables/missing", json={"display_name": "Имя"})
    assert missing.status_code == 404


def test_reattach_returns_saved_summary(client, storage) -> None:
    first = client.post("/api/datasources/csv", files=ORDERS_CSV).json()
    assert "profile_summary" not in first
    assert first["profiles"][0]["summary"] is None
    db = app.dependency_overrides[get_db]()
    asyncio.run(overview.describe_dataset(db, "orders", SummaryLLM()))
    second = client.post("/api/datasources/csv", files=ORDERS_CSV).json()
    assert second["profiles"][0]["summary"] == "Передо мной заказы."
    assert second["profiles"][0]["display_name"] == "Заказы по дням"


def test_table_brief_of_unknown_table(client) -> None:
    assert client.get("/api/datasources/tables/missing").status_code == 404


def finished(table: str) -> None:
    """Фоновое описание закончилось: заглушка summarize этапы не двигает."""
    ingest.progress(table).finish()


def test_attach_response_shows_queued_progress(client, storage) -> None:
    [brief] = client.post("/api/datasources/csv", files=ORDERS_CSV).json()["profiles"]
    assert brief["progress"]["stage"] == "queued"
    assert brief["progress"]["error"] is None


def test_csv_description_is_kept_with_files(client, storage, monkeypatch) -> None:
    attach_described(client, monkeypatch, DocumentLLM())
    [folder] = storage.iterdir()
    assert (folder / datasources.DESCRIPTION_FILE).read_text() == "amount — сумма заказа"


def test_retry_is_refused_while_describing(client, storage) -> None:
    client.post("/api/datasources/csv", files=ORDERS_CSV)
    response = client.post("/api/datasources/tables/orders/describe")
    assert response.status_code == 409


def test_retry_unknown_table_is_404(client, storage) -> None:
    assert client.post("/api/datasources/tables/missing/describe").status_code == 404


def test_retry_reruns_description_with_kept_document(
    client, storage, monkeypatch, summarized
) -> None:
    attach_described(client, monkeypatch, DocumentLLM(fail=True))
    finished("orders")
    documents = []

    async def describe(connector, db, tables, document=None, llm=None, job=None):
        documents.append(document)
        return {}

    monkeypatch.setattr(ingest, "describe", describe)
    ingest._sources.clear()
    response = client.post("/api/datasources/tables/orders/describe")
    assert response.status_code == 200
    assert response.json()["progress"]["stage"] == "queued"
    assert response.json()["description_status"] == "pending"
    assert documents == ["amount — сумма заказа"]
    assert summarized[-1] == ["orders"]


def test_retry_without_known_source_is_409(client, storage) -> None:
    db = app.dependency_overrides[get_db]()
    db.execute("CREATE TABLE loose AS SELECT 1 AS id")
    ProfileMemory(db).save_profile(profile_table(db, "loose"))
    assert client.post("/api/datasources/tables/loose/describe").status_code == 409


def test_brief_lists_column_kinds_and_notes(client, storage, monkeypatch) -> None:
    attach_described(client, monkeypatch, DocumentLLM())
    brief = client.get("/api/datasources/tables/orders").json()
    assert brief["column_kinds"] == {"numeric": 1, "temporal": 1}
    assert brief["column_notes"] == [
        {"column": "day", "title": "День", "description": "дата заказа"},
        {"column": "amount", "title": "Сумма", "description": "сумма заказа"},
    ]


def recorded_jobs(monkeypatch) -> list[tuple[str | None, bool]]:
    """Документ и force переносов, которые запустил запрос."""
    jobs = []

    async def describe(connector, db, tables, document=None, llm=None, job=None):
        jobs.append((document, job.force))
        return {}

    monkeypatch.setattr(ingest, "describe", describe)
    return jobs


def test_describe_again_forces_rebuild(client, storage, monkeypatch) -> None:
    client.post("/api/datasources/csv", files=ORDERS_CSV)
    finished("orders")
    jobs = recorded_jobs(monkeypatch)
    assert client.post("/api/datasources/tables/orders/describe?force=true").status_code == 200
    assert jobs == [(None, True)]


def test_uploaded_description_is_kept_and_described(client, storage, monkeypatch) -> None:
    client.post("/api/datasources/csv", files=ORDERS_CSV)
    finished("orders")
    jobs = recorded_jobs(monkeypatch)
    response = client.post(
        "/api/datasources/tables/orders/description",
        files=[("description", ("README.md", "amount — сумма".encode()))],
    )
    assert response.status_code == 200
    assert response.json()["description_status"] == "pending"
    assert jobs == [("amount — сумма", False)]
    [folder] = storage.iterdir()
    assert (folder / datasources.DESCRIPTION_FILE).read_text() == "amount — сумма"
    finished("orders")
    ingest._sources.clear()
    client.post("/api/datasources/tables/orders/describe")
    assert jobs[-1] == ("amount — сумма", False)


def test_empty_uploaded_description_is_400(client, storage) -> None:
    client.post("/api/datasources/csv", files=ORDERS_CSV)
    response = client.post(
        "/api/datasources/tables/orders/description", files=[("description", ("d.md", b"  "))]
    )
    assert response.status_code == 400
