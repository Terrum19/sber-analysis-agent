import duckdb
import httpx
import openai
import pytest

from app.core.data import ingest
from app.core.data.connectors.base import BaseConnector
from app.core.data.connectors.csv import CSVConnector
from app.core.data.duckdb_manager import DuckDBManager
from app.core.llm import usage
from app.core.llm.usage import llm_scope, record_usage, start_call, track_usage
from app.core.memory.profile_memory import ProfileMemory


class CommentedConnector(BaseConnector):
    """Источник с комментариями колонок, как PostgreSQL с COMMENT ON COLUMN."""

    def __init__(self, comments: dict[str, dict[str, str]]) -> None:
        self.comments = comments

    def connect(self, db) -> list[str]:
        for table in self.comments:
            db.execute(f"CREATE TABLE {table} AS SELECT 1 AS id, 2.5 AS amount")
        return list(self.comments)

    def column_comments(self, db, table: str) -> dict[str, str]:
        return self.comments[table]


class FakeLLM:
    def __init__(self) -> None:
        self.calls = 0

    async def complete_structured(self, system: str, user: str, schema):
        self.calls += 1
        return schema.model_validate(
            {
                "columns": [
                    {"column": "id", "title": "Номер"},
                    {"column": "amount", "title": "Сумма"},
                ]
            }
        )


@pytest.fixture(autouse=True)
def fresh_progress(monkeypatch):
    """Ход описания с чистого листа; счётчик токенов теста не остаётся следующим."""
    monkeypatch.setattr(ingest, "_progress", {})
    monkeypatch.setattr(ingest, "_sources", {})
    monkeypatch.setattr(ingest, "_summarizing", set())
    yield
    usage._usage.set(None)
    usage._scope.set(None)


@pytest.fixture
def db():
    manager = DuckDBManager(":memory:")
    yield manager
    manager.close()


@pytest.fixture
def csv_files(tmp_path):
    first = tmp_path / "orders.csv"
    first.write_text("id,amount\n1,10\n2,20\n")
    second = tmp_path / "users.csv"
    second.write_text("id,name\n1,Ann\n")
    return {"orders": str(first), "users": str(second)}


def test_attach_profiles_every_table_right_after_connect(db, csv_files) -> None:
    with db.lock:
        profiles = ingest.attach(CSVConnector(csv_files), db)
    assert list(profiles) == ["orders", "users"]
    memory = ProfileMemory(db)
    assert memory.load_profile("orders") == profiles["orders"]
    assert memory.load_profile("users").row_count == 1


def test_attach_rolls_back_when_profiling_fails(db, csv_files, monkeypatch) -> None:
    real = ingest.profile_table

    def flaky(db, table, **kwargs):
        if table == "users":
            raise RuntimeError("профиль упал")
        return real(db, table, **kwargs)

    monkeypatch.setattr(ingest, "profile_table", flaky)
    with pytest.raises(RuntimeError), db.lock:
        ingest.attach(CSVConnector(csv_files), db)
    tables = db.query(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'"
    )
    assert tables == []
    assert ProfileMemory(db).load_profile("orders") is None


async def test_describe_skips_tables_without_description(db) -> None:
    connector = CommentedConnector({"orders": {"amount": "Сумма заказа"}, "users": {}})
    with db.lock:
        ingest.attach(connector, db)
    llm = FakeLLM()
    described = await ingest.describe(connector, db, ["orders", "users"], llm=llm)
    assert list(described) == ["orders"]
    assert llm.calls == 0
    amount = described["orders"][1]
    assert (amount.description, amount.description_source) == ("Сумма заказа", "source")


async def test_describe_sends_document_for_every_table(db) -> None:
    connector = CommentedConnector({"orders": {}, "users": {}})
    with db.lock:
        ingest.attach(connector, db)
    llm = FakeLLM()
    described = await ingest.describe(connector, db, ["orders", "users"], " doc ", llm)
    assert llm.calls == 2
    assert [row.title for row in described["users"]] == ["Номер", "Сумма"]
    assert await ingest.describe(connector, db, ["orders"], "   ", llm) == {}


class GuardedConnector(BaseConnector):
    """Источник, у которого таблицу users нельзя прочитать, как PostgreSQL без GRANT."""

    def __init__(self, skippable: bool) -> None:
        self.skippable = skippable
        self.skipped: list[str] = []
        self.rolled_back = False

    def connect(self, db) -> list[str]:
        db.execute("CREATE TABLE orders AS SELECT 1 AS id")
        db.execute("CREATE TABLE users AS SELECT 1 AS id")
        return ["orders", "users"]

    def skip(self, db, table: str, error: Exception) -> bool:
        if not self.skippable:
            return False
        self.skipped.append(table)
        db.execute(f"DROP TABLE {table}")
        return True

    def rollback(self, db) -> None:
        self.rolled_back = True
        db.execute("DROP TABLE IF EXISTS orders")
        db.execute("DROP TABLE IF EXISTS users")


def denied(real):
    def profile(db, table, **kwargs):
        if table == "users":
            raise duckdb.PermissionException("permission denied for table users")
        return real(db, table, **kwargs)

    return profile


def test_attach_skips_unreadable_table(db, monkeypatch) -> None:
    monkeypatch.setattr(ingest, "profile_table", denied(ingest.profile_table))
    connector = GuardedConnector(skippable=True)
    with db.lock:
        profiles = ingest.attach(connector, db)
    assert list(profiles) == ["orders"]
    assert connector.skipped == ["users"]
    assert not connector.rolled_back
    assert ProfileMemory(db).load_profile("users") is None


def test_attach_rolls_back_connector_on_read_error(db, monkeypatch) -> None:
    monkeypatch.setattr(ingest, "profile_table", denied(ingest.profile_table))
    connector = GuardedConnector(skippable=False)
    with pytest.raises(duckdb.Error), db.lock:
        ingest.attach(connector, db)
    assert connector.rolled_back
    assert db.user_tables() == []
    assert ProfileMemory(db).load_profile("orders") is None


class SummaryLLM:
    """Описание таблицы: тратит 10 токенов промпта и 5 ответа или недоступна."""

    def __init__(self, down: bool = False) -> None:
        self.down = down

    async def complete_structured(self, system: str, user: str, schema):
        if self.down:
            raise openai.APIConnectionError(request=httpx.Request("POST", "http://llm"))
        record_usage({"prompt_tokens": 10, "completion_tokens": 5})
        return schema(display_name="Заказы", summary="Передо мной заказы.")


def started(db, connector) -> ingest.DescribeJob:
    with db.lock:
        tables = list(ingest.attach(connector, db))
        return ingest.mark_pending(connector, db, tables, None)


async def test_progress_goes_through_stages_with_tokens(db) -> None:
    connector = CommentedConnector({"orders": {"id": "Номер"}, "users": {}})
    job = started(db, connector)
    assert [ingest.progress(table).stage for table in ("orders", "users")] == ["queued", "queued"]
    assert ingest.describing("orders")
    track_usage(ingest.usage_sink(job))
    await ingest.describe(connector, db, ["orders", "users"], job=job)
    orders = ingest.progress("orders")
    assert (orders.stage, orders.columns_done, orders.columns_total) == ("columns", 2, 2)
    assert ingest.progress("users").stage == "queued"
    await ingest.summarize(db, ["orders", "users"], SummaryLLM(), job=job)
    assert [ingest.progress(table).stage for table in ("orders", "users")] == ["done", "done"]
    assert orders.tokens == {"summary": (10, 5, False)}
    assert set(orders.stage_ms) == {"columns", "summary"}
    assert orders.total_ms() >= orders.stage_ms["summary"]
    assert orders.error is None
    assert not ingest.describing("orders")
    assert ingest.source("orders") == (connector, None)


async def test_unavailable_llm_fails_summary_of_every_table(db) -> None:
    job = started(db, CommentedConnector({"orders": {}, "users": {}}))
    await ingest.summarize(db, ["orders", "users"], SummaryLLM(down=True), job=job)
    for table in ("orders", "users"):
        assert ingest.progress(table).stage == "done"
        assert ingest.progress(table).error == ("summary", "unavailable", None)


class SilentLLM:
    async def complete_structured(self, system: str, user: str, schema):
        return schema.model_validate({"columns": []})


async def test_unparsed_columns_are_reported(db) -> None:
    connector = CommentedConnector({"orders": {}})
    with db.lock:
        ingest.attach(connector, db)
        job = ingest.mark_pending(connector, db, ["orders"], "orders — заказы")
    await ingest.describe(connector, db, ["orders"], "orders — заказы", SilentLLM(), job=job)
    assert ingest.progress("orders").error == ("columns", "unparsed", 2)
    assert ProfileMemory(db).load_description_status("orders") == "failed"


async def test_reattach_starts_new_progress(db) -> None:
    connector = CommentedConnector({"orders": {}})
    first = started(db, connector)
    with db.lock:
        second = ingest.mark_pending(connector, db, ["orders"], None)
    await ingest.summarize(db, ["orders"], SummaryLLM(), job=first)
    assert first.progress["orders"].stage == "done"
    assert ingest.progress("orders") is second.progress["orders"]
    assert ingest.progress("orders").stage == "queued"


def test_stage_tokens_are_live_while_llm_writes(db) -> None:
    job = started(db, CommentedConnector({"orders": {}}))
    track_usage(ingest.usage_sink(job))
    with llm_scope(phase="orders", stage="summary"):
        call = start_call()
    call.tick()
    assert ingest.progress("orders").tokens["summary"] == (0, 1, True)
    call.finish({"prompt_tokens": 7, "completion_tokens": 3})
    assert ingest.progress("orders").tokens["summary"] == (7, 3, False)
