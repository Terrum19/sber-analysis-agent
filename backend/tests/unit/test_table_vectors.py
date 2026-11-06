"""Близость вопроса к таблицам по смыслу (эмбеддинги): кэш векторов, сбои, переход к данным."""

import asyncio
from types import SimpleNamespace

import pytest

from app.config import settings
from app.core.data import ingest, relations, table_vectors
from app.core.data.connectors.csv import CSVConnector
from app.core.data.duckdb_manager import DuckDBManager
from app.core.data.relations import TableChoice
from app.core.data.table_vectors import TableVectors, cosine, table_text
from app.core.memory.profile_memory import ProfileMemory

# Оси смысла: погода, покупки, прочее.
TOPICS = {"погод": 0, "температур": 0, "холодно": 0, "заказ": 1, "покуп": 1, "выручк": 1}


class FakeEmbeddings:
    """Вектор текста — сколько слов каждой темы в нём; запоминает запросы."""

    def __init__(self, failing: bool = False) -> None:
        self.calls: list[list[str]] = []
        self.failing = failing
        self.embeddings = self

    async def create(self, model: str, input: list[str]) -> SimpleNamespace:
        self.calls.append(input)
        if self.failing:
            raise RuntimeError("сервер эмбеддингов недоступен")
        data = [
            SimpleNamespace(index=index, embedding=_vector(text))
            for index, text in reversed(list(enumerate(input)))
        ]
        return SimpleNamespace(data=data)


def _vector(text: str) -> list[float]:
    vector = [0.0, 0.0, 0.1]
    for stem, axis in TOPICS.items():
        vector[axis] += text.lower().count(stem)
    return vector


@pytest.fixture(autouse=True)
def embed_model(monkeypatch):
    monkeypatch.setattr(settings, "embed_model", "bge-m3")
    monkeypatch.setattr(table_vectors, "_down_until", 0.0)
    monkeypatch.setattr(table_vectors, "_columns_down_until", 0.0)
    table_vectors._too_wide.clear()
    table_vectors._preparing.clear()


@pytest.fixture
def db(tmp_path):
    orders = tmp_path / "orders.csv"
    orders.write_text("order_id,total,created\n1,10,2024-01-01\n2,20,2024-01-02\n")
    weather = tmp_path / "weather.csv"
    weather.write_text("day,temp_c\n2024-01-01,-5\n2024-01-02,3\n")
    manager = DuckDBManager(":memory:")
    with manager.lock:
        ingest.attach(CSVConnector({"orders": str(orders), "weather": str(weather)}), manager)
    memory = ProfileMemory(manager)
    memory.save_display_name("orders", "Заказы покупателей")
    memory.save_display_name("weather", "Температура по дням")
    yield manager
    manager.close()


def test_table_text_names_the_data(db) -> None:
    ProfileMemory(db).save_summary("weather", "Погода за квартал.\n\nПодробности.", "x")
    text = table_text(db, "weather")
    assert text.splitlines()[:3] == ["weather", "Температура по дням", "Погода за квартал."]
    assert "Подробности" not in text
    assert text.endswith("Колонки: day, temp_c")


def test_vectors_are_cached_until_the_table_changes(db) -> None:
    client = FakeEmbeddings()
    vectors = TableVectors(db, client)
    first = asyncio.run(vectors.similarity("А погода?"))
    assert first["weather"] > first["orders"]
    assert client.calls[0] == [table_text(db, "orders"), table_text(db, "weather")]

    asyncio.run(vectors.similarity("А заказы?"))
    assert client.calls[2] == ["А заказы?"]

    # Новое название — новый вектор только этой таблицы.
    ProfileMemory(db).save_display_name("weather", "Погода")
    asyncio.run(vectors.similarity("А погода?"))
    assert client.calls[3] == [table_text(db, "weather")]


def test_no_model_or_failure_means_words_only(db, monkeypatch) -> None:
    assert asyncio.run(TableVectors(db, FakeEmbeddings(failing=True)).similarity("погода")) == {}
    # Сервер не ответил — RETRY_S его не спрашиваем, а не падаем на каждом вопросе.
    client = FakeEmbeddings()
    assert asyncio.run(TableVectors(db, client).similarity("погода")) == {}
    assert client.calls == []
    monkeypatch.setattr(table_vectors, "_down_until", 0.0)
    empty = DuckDBManager(":memory:")
    assert asyncio.run(TableVectors(empty, FakeEmbeddings()).similarity("погода")) == {}
    monkeypatch.setattr(settings, "embed_model", "")
    client = FakeEmbeddings()
    assert asyncio.run(TableVectors(db, client).similarity("погода")) == {}
    assert client.calls == []


def test_real_client_takes_llm_server_by_default(db, monkeypatch) -> None:
    monkeypatch.setattr(settings, "embed_base_url", "")
    client = TableVectors(db).client
    assert str(client.base_url).rstrip("/") == settings.llm_base_url.rstrip("/")
    assert client.api_key == settings.llm_api_key.get_secret_value()


def test_cosine() -> None:
    assert cosine([1.0, 0.0], [1.0, 0.0]) == 1.0
    assert cosine([0.0, 0.0], [1.0, 0.0]) == 0.0


def similarity(db, question: str) -> dict[str, float]:
    return asyncio.run(TableVectors(db, FakeEmbeddings()).similarity(question))


def test_synonym_switches_by_meaning(db) -> None:
    """«Холодно» не совпадает словами ни с «Температура по дням», ни с day, temp_c."""
    question = "Было ли холодно в январе?"
    assert relations.switch_table(db, "orders", question) is None
    assert relations.switch_table(db, "orders", question, similarity(db, question)) == (
        TableChoice(table="weather")
    )


def test_meaning_needs_a_clear_margin(db) -> None:
    close = {"orders": 0.50, "weather": 0.50 + relations.MEANING_MARGIN / 2}
    assert relations.switch_table(db, "orders", "А в процентах?", close) is None
    far = {"orders": 0.40, "weather": 0.41 + relations.MEANING_MARGIN}
    assert relations.switch_table(db, "orders", "А в процентах?", far) == TableChoice(
        table="weather"
    )
    assert relations.switch_table(db, "orders", "А в процентах?", {"orders": 0.5}) is None


def test_meaning_breaks_a_tie_of_words_without_a_table(db) -> None:
    question = "Было ли холодно в январе?"
    assert relations.choose_table(db, question).table != "weather"
    assert relations.choose_table(db, question, similarity(db, question)) == TableChoice(
        table="weather"
    )
    # Близко по смыслу к обеим — как раньше, по словам и названиям.
    even = {"orders": 0.5, "weather": 0.5}
    assert relations.choose_table(db, question, even).options == {
        "Заказы покупателей": "orders",
        "Температура по дням": "weather",
    }


# --- вектора колонок (#108)


def _stats(name: str, **fields):
    from app.core.data.profiling import ColumnStats

    return ColumnStats(name=name, dtype="", kind=fields.pop("kind", "text"), **fields)


def test_column_text_skips_codes_without_a_name_or_description() -> None:
    assert table_vectors.column_text("Q1A") is None
    assert table_vectors.column_text("VCL3") is None
    assert table_vectors.column_text("Q1A", title="Тревожность") == "Q1A\nТревожность"
    assert table_vectors.column_text("Q1A", description="Я часто нервничаю") is not None
    assert table_vectors.column_text("order_date") == "order date"


def test_column_text_takes_frequent_values_of_categories_only() -> None:
    values = [{"value": "Электроника", "count": 3}, {"value": "Одежда", "count": 2}]
    category = _stats("category", top_values=values)
    assert table_vectors.column_text("category", stats=category) == (
        "category\nЭлектроника, Одежда"
    )
    # Уникальные строки с множеством значений — ключи или свободный текст.
    free = _stats("comment", top_values=values, is_unique=True, distinct=500)
    assert table_vectors.column_text("comment", stats=free) == "comment"
    numeric = _stats("amount", kind="numeric", top_values=values)
    assert table_vectors.column_text("amount", stats=numeric) == "amount"


def columns(vectors: TableVectors, *args, **kwargs) -> dict[str, float]:
    """column_similarity с ожиданием расчёта: ход в боевом режиме его не ждёт."""
    return asyncio.run(vectors.column_similarity(*args, wait=True, **kwargs))


def test_column_vectors_are_cached_per_column(db) -> None:
    client = FakeEmbeddings()
    vectors = TableVectors(db, client)
    names = ["order_id", "total", "created"]
    ask = ("orders", "сколько заказов", names, None)
    first = columns(vectors, *ask, {"total": "Выручка"})
    assert set(first) == {"order_id", "total", "created"}
    assert first["total"] > first["created"]
    assert len(client.calls[0]) == 3

    # Тот же вопрос и те же колонки: ни одного нового запроса.
    columns(vectors, *ask, {"total": "Выручка"})
    assert len(client.calls) == 2

    # Новое название одной колонки — новый вектор только у неё.
    columns(vectors, *ask, {"total": "Сумма"})
    assert client.calls[2] == ["total\nСумма"]


def test_column_vectors_are_recomputed_for_a_new_model(db, monkeypatch) -> None:
    client = FakeEmbeddings()
    ask = ("orders", "заказы", ["order_id", "total"], None, None)
    columns(TableVectors(db, client), *ask)
    monkeypatch.setattr(settings, "embed_model", "other-model")
    columns(TableVectors(db, client), *ask)
    assert client.calls[2] == ["order id", "total"]


def test_column_vectors_go_in_batches(db) -> None:
    client = FakeEmbeddings()
    names = [f"metric_{index}" for index in range(100)]
    found = columns(TableVectors(db, client), "orders", "выручка", names, None, None)
    assert len(found) == 100
    assert [len(call) for call in client.calls] == [32, 32, 32, 4, 1]


def test_columns_without_text_are_not_embedded(db) -> None:
    client = FakeEmbeddings()
    vectors = TableVectors(db, client)
    found = columns(
        vectors, "orders", "выручка", ["Q1A", "revenue", "VCL3"], None, {"VCL3": "Выручка"}
    )
    assert set(found) == {"revenue", "VCL3"}
    assert client.calls[0] == ["revenue", "VCL3\nВыручка"]
    assert columns(vectors, "orders", "выручка", ["Q1A"], None, None) == {}


def test_too_wide_table_is_left_to_words(db, caplog) -> None:
    client = FakeEmbeddings()
    names = [f"metric_{index}" for index in range(table_vectors.COLUMN_VECTORS_MAX + 1)]
    for _ in range(2):
        assert columns(TableVectors(db, client), "orders", "выручка", names, None, None) == {}
    assert client.calls == []
    assert len([r for r in caplog.records if "колонок (больше" in r.message]) == 1


def test_column_embedding_failure_is_not_raised(db) -> None:
    failing = TableVectors(db, FakeEmbeddings(failing=True))
    assert columns(failing, "orders", "заказы", ["total"], None, None) == {}
    # Сбой колонок не отключает выбор таблицы: тот же сервер для неё жив.
    assert asyncio.run(TableVectors(db, FakeEmbeddings()).similarity("погода"))
    # А сами колонки COLUMN_RETRY_S не спрашиваем.
    client = FakeEmbeddings()
    assert columns(TableVectors(db, client), "orders", "заказы", ["total"], None, None) == {}
    assert client.calls == []


def test_question_is_embedded_once_for_tables_and_columns(db) -> None:
    client = FakeEmbeddings()
    vectors = TableVectors(db, client)
    asyncio.run(vectors.similarity("А погода?"))
    columns(vectors, "weather", "А погода?", ["temp_c"], None, None)
    assert len([call for call in client.calls if call == ["А погода?"]]) == 1


# --- чат не ждёт расчёта векторов колонок (#108)


async def drain_background() -> None:
    await asyncio.gather(*list(table_vectors._background))


def test_turn_does_not_wait_for_column_vectors(db) -> None:
    client = FakeEmbeddings()
    ask = ("orders", "сколько заказов", ["order_id", "total"], None, {"total": "Выручка"})

    async def scenario() -> tuple[dict, list, dict]:
        vectors = TableVectors(db, client)
        first = await vectors.column_similarity(*ask)
        before = list(client.calls)
        await drain_background()
        return first, before, await vectors.column_similarity(*ask)

    first, before, second = asyncio.run(scenario())
    # Вектора ещё не готовы: ход идёт по словам и ничего не спрашивает у сервера.
    assert first == {}
    assert before == []
    # Фон их посчитал: следующий ход получает близость.
    assert set(second) == {"order_id", "total"}
    assert client.calls[0] == ["order id", "total\nВыручка"]


def test_turn_uses_ready_columns_and_refreshes_the_changed_one(db) -> None:
    client = FakeEmbeddings()
    names = ["order_id", "total"]
    columns(TableVectors(db, client), "orders", "заказы", names, None, None)
    client.calls.clear()

    async def scenario() -> dict:
        vectors = TableVectors(db, client)
        found = await vectors.column_similarity("orders", "заказы", names, None, {"total": "Сумма"})
        await drain_background()
        return found

    found = asyncio.run(scenario())
    # Готовая колонка отвечает сразу, изменившаяся досчитывается фоном.
    assert set(found) == {"order_id"}
    assert ["total\nСумма"] in client.calls


def test_one_task_prepares_a_table_at_a_time(db) -> None:
    client = FakeEmbeddings()
    vectors = TableVectors(db, client)

    async def scenario() -> None:
        await asyncio.gather(
            *(vectors.prepare_columns("orders", ["order_id", "total"]) for _ in range(3))
        )

    asyncio.run(scenario())
    assert client.calls == [["order id", "total"]]


def test_failed_preparation_is_only_logged(db) -> None:
    vectors = TableVectors(db, FakeEmbeddings(failing=True))
    asyncio.run(vectors.prepare_columns("orders", ["total"]))
    assert table_vectors._columns_down_until > 0
    assert table_vectors._preparing == set()
    assert asyncio.run(TableVectors(db, FakeEmbeddings()).similarity("погода"))


def test_slow_question_vector_falls_back_to_words(db, monkeypatch) -> None:
    names = ["order_id", "total"]
    columns(TableVectors(db, FakeEmbeddings()), "orders", "заказы", names, None, None)

    class Slow(FakeEmbeddings):
        async def create(self, model, input):
            await asyncio.sleep(1)
            return await super().create(model, input)

    monkeypatch.setattr(table_vectors, "ASK_TIMEOUT_S", 0.01)
    vectors = TableVectors(db, Slow())
    assert asyncio.run(vectors.column_similarity("orders", "заказы", names)) == {}


def test_prepare_tables_counts_vectors_ahead_of_the_first_question(db, monkeypatch) -> None:
    client = FakeEmbeddings()
    monkeypatch.setattr(table_vectors, "AsyncOpenAI", lambda **_: client)
    monkeypatch.setattr(settings, "semantic_column_embeddings", True)
    asyncio.run(table_vectors.prepare_tables(db, ["orders", "weather"]))
    rows = db.query("SELECT table_name, count(*) AS n FROM _meta.column_vector GROUP BY 1")
    assert {row["table_name"]: row["n"] for row in rows} == {"orders": 3, "weather": 2}


def test_prepare_tables_respects_the_switch(db, monkeypatch) -> None:
    client = FakeEmbeddings()
    monkeypatch.setattr(table_vectors, "AsyncOpenAI", lambda **_: client)
    monkeypatch.setattr(settings, "semantic_column_embeddings", False)
    asyncio.run(table_vectors.prepare_tables(db, ["orders"]))
    assert client.calls == []
