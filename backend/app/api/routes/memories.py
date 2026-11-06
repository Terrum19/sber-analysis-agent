"""Воспоминания пользователя для всех сессий (F-13).

Список, добавление, правка текста, включение и выключение, удаление записи
(см. core/memory/user_memory.py). Воспоминания одной сессии — в
``/api/sessions/{id}/memories``.
"""

from fastapi import APIRouter, HTTPException, Response

from app.api.schemas.chat import MemoryCreate, MemoryOut, UserMemoryUpdate
from app.core.memory import user_memory

router = APIRouter()

NOT_FOUND = "Воспоминание не найдено."


@router.get("", response_model=list[MemoryOut])
def list_memories() -> list[MemoryOut]:
    """Все воспоминания, включённые и выключенные, старые первыми."""
    return [MemoryOut(**item) for item in user_memory.memories(include_disabled=True)]


@router.post("", response_model=MemoryOut, status_code=201)
def add_memory(payload: MemoryCreate) -> MemoryOut:
    """Добавить воспоминание; тот же текст не дублируется, а снова включается."""
    return MemoryOut(**user_memory.remember(payload.text))


@router.patch("/{memory_id}", response_model=MemoryOut)
def update_memory(memory_id: str, payload: UserMemoryUpdate) -> MemoryOut:
    """Изменить текст или включить/выключить: выключенное не идёт в контекст хода."""
    try:
        item = user_memory.update(memory_id, text=payload.text, enabled=payload.enabled)
    except user_memory.DuplicateMemory as exc:
        raise HTTPException(status_code=409, detail="Такое воспоминание уже есть.") from exc
    if item is None:
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return MemoryOut(**item)


@router.delete("/{memory_id}", status_code=204)
def delete_memory(memory_id: str) -> Response:
    if not user_memory.delete(memory_id):
        raise HTTPException(status_code=404, detail=NOT_FOUND)
    return Response(status_code=204)
