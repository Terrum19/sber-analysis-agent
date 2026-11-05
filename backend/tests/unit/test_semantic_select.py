"""Unit-тесты семантического отбора колонок."""

from app.core.data.profiling import ColumnStats, TableProfile
from app.core.data.semantic_select import describe_other_columns, rank_columns, select_columns


def test_select_columns_top_k() -> None:
    cols = ["user_id", "amount", "region", "created_at"]
    picked = select_columns("средний amount по region", cols, top_k=2)
    assert len(picked) == 2
    assert "amount" in picked


def make_profile(kinds: dict[str, str]) -> TableProfile:
    columns = [ColumnStats(name=name, dtype="", kind=kind) for name, kind in kinds.items()]
    return TableProfile(
        table="t", row_count=1, column_count=len(columns), columns=columns, profiled_at=""
    )


PROFILE = make_profile(
    {"region": "text", "comment": "text", "created_at": "temporal", "amount": "numeric"}
)
NAMES = [column.name for column in PROFILE.columns]


def test_numeric_columns_first_for_aggregations() -> None:
    picked = select_columns("Какая средняя выручка?", NAMES, 1, PROFILE)
    assert picked == ["amount"]


def test_temporal_columns_first_for_trends() -> None:
    picked = select_columns("Покажи динамику продаж", NAMES, 1, PROFILE)
    assert picked == ["created_at"]


def test_name_match_beats_type_priority() -> None:
    picked = select_columns("сумма по region", NAMES, 2, PROFILE)
    assert picked == ["region", "amount"]


def test_without_profile_order_is_kept_for_ties() -> None:
    picked = select_columns("Какая средняя выручка?", ["region", "amount"], 1)
    assert picked == ["region"]


def test_identifier_columns_not_boosted_for_aggregations() -> None:
    profile = make_profile({"ID_Аптеки": "identifier", "Сколько_Купили": "numeric"})
    names = [column.name for column in profile.columns]
    picked = select_columns("Какое среднее количество?", names, 1, profile)
    assert picked == ["Сколько_Купили"]


def test_russian_question_finds_latin_columns_by_title_and_value() -> None:
    profile = make_profile({"client": "numeric", "revenue": "numeric", "category": "text"})
    profile.columns[2].top_values = [{"value": "Электроника", "count": 3}]
    names = [column.name for column in profile.columns]
    picked = select_columns(
        "Средняя выручка продаж электроники", names, 2, profile, titles={"revenue": "Выручка"}
    )
    assert picked == ["revenue", "category"]


def test_describe_columns_shows_ranges_and_spelling_variants() -> None:
    from app.core.data.semantic_select import describe_columns

    profile = make_profile({"revenue": "numeric", "category": "text", "date": "temporal"})
    revenue, category, date = profile.columns
    revenue.min, revenue.max, revenue.median = 5, 100, 28.5
    category.distinct = 2
    category.top_values = [
        {"value": "Электроника", "count": 3},
        {"value": "електроника", "count": 1},
    ]
    date.min_date, date.max_date = "2024-01-01", "2024-03-01"
    text = describe_columns(["revenue", "category", "date"], profile, {"revenue": "Сумма, руб."})
    assert "- revenue [numeric, ] — Сумма, руб.; от 5 до 100, медиана 28.5" in text
    assert '"Электроника", "електроника"' in text
    assert "с 2024-01-01 по 2024-03-01" in text


def test_describe_columns_omits_facts_the_profile_does_not_have() -> None:
    from app.core.data.semantic_select import describe_columns

    profile = make_profile({"revenue": "numeric", "date": "temporal", "flag": "boolean"})
    text = describe_columns(["revenue", "date", "flag"], profile, {})
    assert text.splitlines() == [
        "- revenue [numeric, ]",
        "- date [temporal, ]",
        "- flag [boolean, ]",
    ]


def test_describe_columns_shows_titles_from_passport() -> None:
    from app.core.data.semantic_select import describe_columns

    profile = make_profile({"revenue": "numeric", "flag": "boolean"})
    text = describe_columns(
        ["revenue", "flag"], profile, {"revenue": "Сумма"}, {"revenue": "Выручка"}
    )
    assert text.splitlines() == ["- revenue «Выручка» [numeric, ] — Сумма", "- flag [boolean, ]"]


def test_describe_columns_shows_quality_flags() -> None:
    from app.core.data.semantic_select import describe_columns

    profile = make_profile({"Q1A": "text", "region": "text"})
    profile.columns[0].flags = ["numeric_as_text", "null_tokens:6", "header_value"]
    text = describe_columns(["Q1A", "region"], profile)
    q1a, region = text.splitlines()
    assert q1a == (
        "- Q1A [text, ]; ⚠ числа записаны текстом, считай через TRY_CAST(... AS DOUBLE); "
        "⚠ литералы пропусков в тексте: 6; ⚠ среди значений есть имя колонки"
    )
    assert region == "- region [text, ]"


def test_other_columns_are_listed_by_name_title_and_kind() -> None:
    from app.core.data.semantic_select import describe_other_columns

    text = describe_other_columns(["comment", "created_at"], PROFILE, {"created_at": "Дата"})
    assert text == (
        "Остальные колонки таблицы (без выжимки): comment [text], created_at «Дата» [temporal]"
    )


def test_other_columns_are_capped_and_can_be_disabled() -> None:
    from app.core.data.semantic_select import describe_other_columns

    assert describe_other_columns(NAMES, PROFILE, limit=2).endswith("и ещё 2")
    assert describe_other_columns(NAMES, PROFILE, limit=0) == ""
    assert describe_other_columns([], PROFILE) == ""


def test_other_columns_beyond_the_cap_are_ranked_by_the_question() -> None:
    from app.core.data.semantic_select import describe_other_columns

    names = ["comment", "created_at", "region", "amount"]
    titles = {"amount": "Выручка"}
    text = describe_other_columns(names, PROFILE, titles, limit=2, question="Выручка по region")
    assert text == (
        "Остальные колонки таблицы (без выжимки): region [text], amount «Выручка» [numeric] и ещё 2"
    )
    unranked = describe_other_columns(names, PROFILE, titles, limit=2)
    assert unranked.startswith(
        "Остальные колонки таблицы (без выжимки): comment [text], created_at"
    )


def test_other_columns_within_the_cap_keep_table_order() -> None:
    from app.core.data.semantic_select import describe_other_columns

    asked = describe_other_columns(NAMES, PROFILE, question="Выручка по регионам")
    assert asked == describe_other_columns(NAMES, PROFILE)


def test_other_columns_without_profile_are_listed_by_name() -> None:
    from app.core.data.semantic_select import describe_other_columns

    text = describe_other_columns(["region", "ghost"], None, {"ghost": "Призрак"})
    assert text == "Остальные колонки таблицы (без выжимки): region, ghost «Призрак»"


def test_planner_prompt_lists_columns_outside_the_top_k(monkeypatch) -> None:
    import asyncio

    from app.config import settings

    monkeypatch.setattr(settings, "semantic_top_k", 1)

    from app.core.agent.planner import StepPlanner
    from app.models.research_step import ResearchPlan, ResearchStep

    class LLM:
        prompt = ""

        async def complete_structured(self, system, user, schema):
            LLM.prompt = user
            return ResearchPlan(
                steps=[ResearchStep(tool="aggregate", arguments={"column": "region"})]
            )

    context = {"columns": NAMES, "profile": PROFILE}
    asyncio.run(StepPlanner(llm=LLM()).plan("Какая средняя выручка?", context))
    others = LLM.prompt.split("Остальные колонки таблицы (без выжимки): ", 1)[1].split("\n")[0]
    assert {"region", "comment", "created_at"} <= {e.split(" ")[0] for e in others.split(", ")}


def test_planner_ranks_other_columns_by_the_question(monkeypatch) -> None:
    import asyncio

    from app.config import settings

    monkeypatch.setattr(settings, "semantic_top_k", 1)
    monkeypatch.setattr(settings, "semantic_other_columns", 1)

    from app.core.agent.planner import StepPlanner
    from app.models.research_step import ResearchPlan, ResearchStep

    class LLM:
        prompt = ""

        async def complete_structured(self, system, user, schema):
            LLM.prompt = user
            return ResearchPlan(
                steps=[ResearchStep(tool="aggregate", arguments={"column": "region"})]
            )

    context = {"columns": NAMES, "profile": PROFILE, "titles": {"amount": "Выручка"}}
    asyncio.run(StepPlanner(llm=LLM()).plan("Выручка по region", context))
    assert (
        "Остальные колонки таблицы (без выжимки): amount «Выручка» [numeric] и ещё 2" in LLM.prompt
    )


# --- отбор по смыслу вопроса (#108)

WIDE = ["order_id", "revenue", "cost", "region", "city", "created_at"]


def test_no_similarity_keeps_the_order_by_words() -> None:
    question = "Какая средняя выручка по region?"
    titles = {"revenue": "Выручка"}
    assert rank_columns(question, NAMES, PROFILE, titles, None) == rank_columns(
        question, NAMES, PROFILE, titles
    )
    assert rank_columns(question, NAMES, PROFILE, titles, {}) == rank_columns(
        question, NAMES, PROFILE, titles
    )


def test_synonym_without_words_is_found_by_meaning() -> None:
    question = "Сколько денег мы заработали?"
    assert select_columns(question, WIDE, 1) == ["order_id"]
    similarity = {"revenue": 0.6, "cost": 0.4, "order_id": 0.1}
    assert select_columns(question, WIDE, 1, similarity=similarity) == ["revenue"]


def test_column_named_in_the_question_stays_first() -> None:
    similarity = {"revenue": 0.9, "city": 0.1}
    picked = select_columns("Покажи city отдельно", WIDE, 2, similarity=similarity)
    assert picked[0] == "city"
    assert "revenue" in picked


def test_equal_word_scores_do_not_follow_the_table_order() -> None:
    # «сколько» даёт бонус всем числовым колонкам поровну; порядок решает смысл.
    profile = make_profile({"a_num": "numeric", "b_num": "numeric", "c_num": "numeric"})
    names = [column.name for column in profile.columns]
    similarity = {"c_num": 0.8, "b_num": 0.5, "a_num": 0.2}
    assert select_columns("Сколько?", names, 3, profile, similarity=similarity) == [
        "c_num",
        "b_num",
        "a_num",
    ]


def test_type_bonus_does_not_outvote_meaning() -> None:
    profile = make_profile(
        {
            "revenue": "numeric",
            "price": "numeric",
            "cost": "numeric",
            "margin": "numeric",
            "segment": "text",
        }
    )
    names = [column.name for column in profile.columns]
    similarity = {"segment": 0.9, "revenue": 0.8, "price": 0.5, "cost": 0.4, "margin": 0.3}
    picked = select_columns(
        "Средняя выручка по типам клиентов",
        names,
        2,
        profile,
        titles={"revenue": "Выручка"},
        similarity=similarity,
    )
    assert picked == ["revenue", "segment"]


def test_type_breaks_ties_between_equal_fused_scores() -> None:
    profile = make_profile({"comment": "text", "amount": "numeric", "region": "text"})
    names = [column.name for column in profile.columns]
    ranked = rank_columns("Сколько всего?", names, profile, None, {"region": 0.5})
    assert ranked == ["region", "amount", "comment"]


def test_columns_without_any_hit_keep_the_table_order() -> None:
    similarity = {"cost": 0.3}
    assert rank_columns("загадка", WIDE, None, None, similarity) == [
        "cost",
        "order_id",
        "revenue",
        "region",
        "city",
        "created_at",
    ]


def test_other_columns_beyond_the_cap_are_ranked_by_meaning() -> None:
    text = describe_other_columns(
        WIDE, None, None, limit=1, question="загадка", similarity={"cost": 0.9}
    )
    assert text == "Остальные колонки таблицы (без выжимки): cost и ещё 5"


def _plan_prompt(context: dict, monkeypatch) -> str:
    import asyncio

    from app.config import settings
    from app.core.agent.planner import StepPlanner
    from app.models.research_step import ResearchPlan, ResearchStep

    monkeypatch.setattr(settings, "semantic_top_k", 1)
    monkeypatch.setattr(settings, "semantic_other_columns", 1)

    class LLM:
        prompt = ""

        async def complete_structured(self, system, user, schema):
            LLM.prompt = user
            return ResearchPlan(
                steps=[ResearchStep(tool="aggregate", arguments={"column": "region"})]
            )

    asyncio.run(StepPlanner(llm=LLM()).plan("загадка", context))
    return LLM.prompt


def test_planner_uses_column_similarity_from_the_context(monkeypatch) -> None:
    similarity = {"created_at": 0.9, "comment": 0.5}
    context = {"columns": NAMES, "profile": PROFILE, "column_similarity": similarity}
    prompt = _plan_prompt(context, monkeypatch)
    assert "- created_at [temporal" in prompt
    # Потолок остальных колонок — 1: из оставшихся показана ближайшая по смыслу.
    assert "Остальные колонки таблицы (без выжимки): comment [text] и ещё 2" in prompt


def test_planner_prompt_without_similarity_is_unchanged(monkeypatch) -> None:
    plain = _plan_prompt({"columns": NAMES, "profile": PROFILE}, monkeypatch)
    empty = _plan_prompt(
        {"columns": NAMES, "profile": PROFILE, "column_similarity": {}}, monkeypatch
    )
    assert plain == empty
