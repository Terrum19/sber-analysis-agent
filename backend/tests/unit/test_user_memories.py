"""Воспоминания пользователя для всех сессий (F-13): хранилище, API, контекст хода."""

import asyncio

import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.core.agent.insight import InsightGenerator
from app.core.data.duckdb_manager import DuckDBManager
from app.core.llm.fake_client import FakeLLM
from app.core.memory import session_bundle, user_memory
from app.core.memory.session_memory import SessionMemory
from app.main import app


@pytest.fixture
def client() -> TestClient:
    return TestClient(app)


class PromptSpy(FakeLLM):
    async def complete_structured(self, system, user, schema):
        self.prompt = user
        return await super().complete_structured(system, user, schema)


def test_remember_normalizes_and_does_not_duplicate():
    first = user_memory.remember("  объясняй   проще ")
    assert (first["text"], first["source"], first["enabled"]) == ("объясняй проще", "user", True)
    user_memory.update(first["memory_id"], enabled=False)
    again = user_memory.remember("Объясняй проще")
    assert again["memory_id"] == first["memory_id"]
    assert again["enabled"] is True
    assert user_memory.remember("   ") is None
    assert len(user_memory.memories(include_disabled=True)) == 1


def test_update_text_rejects_duplicate_and_unknown_is_none():
    first = user_memory.remember("выручка без НДС")
    second = user_memory.remember("объясняй проще")
    assert user_memory.update(first["memory_id"], text=" выручка  с НДС")["text"] == "выручка с НДС"
    with pytest.raises(user_memory.DuplicateMemory):
        user_memory.update(second["memory_id"], text="Выручка с НДС")
    assert user_memory.update("nope", enabled=False) is None


def test_delete_removes_record():
    item = user_memory.remember("выручка без НДС")
    assert user_memory.delete(item["memory_id"]) is True
    assert user_memory.delete(item["memory_id"]) is False
    assert user_memory.memories(include_disabled=True) == []


def test_context_has_user_memories_first_in_every_session():
    user_memory.remember("объясняй как пятилетнему")
    off = user_memory.remember("выключенная запись")
    user_memory.update(off["memory_id"], enabled=False)
    first, second = SessionMemory("a"), SessionMemory("b")
    first.remember("клиенты — юрлица")
    first.remember("Объясняй как пятилетнему")

    assert first.context_memories() == ["объясняй как пятилетнему", "клиенты — юрлица"]
    assert second.build_context("?")["memories"] == ["объясняй как пятилетнему"]


def test_context_limits_each_kind(monkeypatch):
    monkeypatch.setattr(settings, "context_memories", 2)
    for n in range(3):
        user_memory.remember(f"общая {n}")
    session = SessionMemory("s")
    for n in range(3):
        session.remember(f"сессии {n}")
    assert session.context_memories() == ["общая 1", "общая 2", "сессии 1", "сессии 2"]
    monkeypatch.setattr(settings, "context_memories", 0)
    assert session.context_memories() == []


def test_bundle_does_not_carry_user_memories():
    user_memory.remember("объясняй проще")
    session = SessionMemory("shared")
    session.set_meta("Сессия", None)
    session.remember("выручка без НДС")
    bundle = session_bundle.build("shared")
    assert [item["text"] for item in bundle["memories"]] == ["выручка без НДС"]


def test_insight_prompt_asks_to_follow_style_records():
    db = DuckDBManager(":memory:")
    try:
        db.execute("CREATE TABLE temp_result_v1 AS SELECT 'msk' AS region, 10.0 AS revenue")
        llm = PromptSpy()
        asyncio.run(
            InsightGenerator(llm=llm, db=db).generate(
                "Выручка?", "temp_result_v1", memories=["объясняй как пятилетнему"]
            )
        )
    finally:
        db.close()
    assert "- объясняй как пятилетнему" in llm.prompt
    assert "выполняй в каждом ответе" in llm.prompt


def test_api_lists_adds_edits_toggles_and_deletes(client):
    assert client.get("/api/memories").json() == []
    created = client.post("/api/memories", json={"text": " объясняй  проще "})
    assert created.status_code == 201
    item = created.json()
    assert (item["text"], item["enabled"], item["turn_id"]) == ("объясняй проще", True, None)
    url = f"/api/memories/{item['memory_id']}"

    edited = client.patch(url, json={"text": "объясняй как пятилетнему"}).json()
    assert edited["text"] == "объясняй как пятилетнему"
    assert client.patch(url, json={"enabled": False}).json()["enabled"] is False
    assert [m["enabled"] for m in client.get("/api/memories").json()] == [False]
    assert SessionMemory("any").context_memories() == []

    assert client.delete(url).status_code == 204
    assert client.get("/api/memories").json() == []


def test_api_errors(client):
    item = client.post("/api/memories", json={"text": "выручка без НДС"}).json()
    other = client.post("/api/memories", json={"text": "объясняй проще"}).json()
    assert client.post("/api/memories", json={"text": "   "}).status_code == 422
    assert client.post("/api/memories", json={"text": "а" * 501}).status_code == 422
    assert client.patch(f"/api/memories/{item['memory_id']}", json={}).status_code == 422
    duplicate = client.patch(
        f"/api/memories/{other['memory_id']}", json={"text": "Выручка без НДС"}
    )
    assert duplicate.status_code == 409
    assert client.patch("/api/memories/nope", json={"enabled": True}).status_code == 404
    assert client.delete("/api/memories/nope").status_code == 404
