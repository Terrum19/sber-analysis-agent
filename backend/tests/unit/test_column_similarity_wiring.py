"""Близость вопроса к колонкам идёт в контекст планировщика только при включённых эмбеддингах (#108)."""

import asyncio

import pytest

from app.config import settings
from app.core.agent.orchestrator import AgentOrchestrator
from app.core.agent.step_executor import StepExecutor
from app.core.data.duckdb_manager import DuckDBManager
from app.core.data.profiling import ColumnStats, TableProfile
from app.models.research_step import ResearchPlan

PROFILE = TableProfile(
    table="sales",
    row_count=1,
    column_count=1,
    columns=[ColumnStats(name="revenue", dtype="", kind="numeric")],
    profiled_at="",
)


class RecordingVectors:
    def __init__(self) -> None:
        self.asked: list[tuple] = []

    async def column_similarity(self, *args) -> dict[str, float]:
        self.asked.append(args)
        return {"revenue": 0.7}


class Planner:
    contexts: list[dict]

    def __init__(self) -> None:
        self.contexts = []

    async def plan(self, question: str, context: dict) -> ResearchPlan:
        self.contexts.append(context)
        return ResearchPlan(steps=[], final_viz="none")


@pytest.fixture
def agent():
    db = DuckDBManager(":memory:")
    agent = AgentOrchestrator(
        planner=Planner(), executor=StepExecutor(db=db), insight_gen=object(), db=db
    )
    agent.vectors = RecordingVectors()
    yield agent
    db.close()


def context() -> dict:
    return {
        "datasource": "sales",
        "profile": PROFILE,
        "columns": ["revenue"],
        "titles": {"revenue": "Выручка"},
        "descriptions": {},
        "clarifications": [{"answer": "за квартал"}],
    }


def test_similarity_goes_to_the_planner_context(agent, monkeypatch) -> None:
    monkeypatch.setattr(settings, "embed_model", "bge-m3")
    monkeypatch.setattr(settings, "semantic_column_embeddings", True)
    ready = context()
    asyncio.run(agent._plan("деньги", ready))
    assert agent.planner.contexts == [ready]
    assert ready["column_similarity"] == {"revenue": 0.7}
    assert agent.vectors.asked == [
        ("sales", "деньги за квартал", ["revenue"], PROFILE, {"revenue": "Выручка"}, {})
    ]


@pytest.mark.parametrize(("model", "switch"), [("bge-m3", False), ("", True)])
def test_switched_off_does_not_ask_for_similarity(agent, monkeypatch, model, switch) -> None:
    monkeypatch.setattr(settings, "embed_model", model)
    monkeypatch.setattr(settings, "semantic_column_embeddings", switch)
    ready = context()
    asyncio.run(agent._plan("деньги", ready))
    assert agent.vectors.asked == []
    assert "column_similarity" not in ready


def test_no_passport_means_no_similarity(agent, monkeypatch) -> None:
    monkeypatch.setattr(settings, "embed_model", "bge-m3")
    ready = {**context(), "profile": None}
    asyncio.run(agent._plan("деньги", ready))
    assert agent.vectors.asked == []
