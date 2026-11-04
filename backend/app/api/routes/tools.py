"""Роутер API пользовательских инструментов (/api/tools)."""

from __future__ import annotations

import logging
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, status

from app.api.deps import get_db
from app.api.schemas.tools import (
    ArgumentDefSchema,
    CustomToolCreateRequest,
    CustomToolUpdateRequest,
    ToolItemOut,
    ToolTestRequest,
    ToolTestResponse,
)
from app.core.data.duckdb_manager import DuckDBManager
from app.core.system.store import get_system_store
from app.core.tools.base import identifier
from app.core.tools.custom import (
    ArgumentDef,
    CustomTool,
    validate_code_syntax,
    validate_risk_confirmed,
    validate_tool_name,
)
from app.core.tools.registry import BUILTIN_TOOL_NAMES, tool_registry
from app.core.tools.store import CustomToolRecord, CustomToolStore

logger = logging.getLogger(__name__)

router = APIRouter()


def _get_store() -> CustomToolStore:
    return CustomToolStore()


@router.get("", response_model=list[ToolItemOut])
async def list_tools(
    store: Annotated[CustomToolStore, Depends(_get_store)],
) -> list[ToolItemOut]:
    """Получить список всех инструментов: встроенных и пользовательских."""
    custom_records = {rec.name: rec for rec in store.list()}
    items: list[ToolItemOut] = []

    # Пользовательские инструменты из базы
    for name, rec in custom_records.items():
        # Проверяем, зарегистрирован ли в рантайме
        registered_tool = tool_registry.get_tool(name)
        enabled = registered_tool.enabled() if registered_tool is not None else rec.enabled
        sig = registered_tool.signature() if registered_tool is not None else ""

        items.append(
            ToolItemOut(
                name=rec.name,
                description=rec.description,
                kind=rec.kind,
                signature=sig,
                is_custom=True,
                enabled=enabled,
                implementation_type=rec.implementation_type,
                code=rec.code,
                arguments=[
                    ArgumentDefSchema(
                        name=arg.name,
                        type=arg.type,
                        description=arg.description,
                        required=arg.required,
                        default=arg.default,
                    )
                    for arg in rec.arguments
                ],
                return_type=rec.return_type,
                created_at=rec.created_at,
                updated_at=rec.updated_at,
            )
        )

    # Встроенные инструменты
    for name, tool in tool_registry.all_tools().items():
        if name in custom_records:
            continue
        # Пропускаем алиасы
        if tool_registry.is_hidden(name) and name != tool.name:
            continue

        items.append(
            ToolItemOut(
                name=name,
                description=tool.description,
                kind=tool.kind,
                signature=tool.signature(),
                is_custom=False,
                enabled=tool.enabled(),
            )
        )

    return items


@router.post("", response_model=ToolItemOut, status_code=status.HTTP_201_CREATED)
async def create_tool(
    req: CustomToolCreateRequest,
    store: Annotated[CustomToolStore, Depends(_get_store)],
    db: Annotated[DuckDBManager, Depends(get_db)],
) -> ToolItemOut:
    """Создать и зарегистрировать новый пользовательский инструмент."""
    # 1. Валидация подтверждения рисков
    try:
        validate_risk_confirmed(req.risk_confirmed)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    # 2. Валидация имени инструмента
    try:
        validate_tool_name(req.name)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    if store.get(req.name) is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Пользовательский инструмент с именем '{req.name}' уже существует.",
        )

    # 3. Валидация аргументов и синтаксиса кода
    arguments = [
        ArgumentDef(
            name=arg.name,
            type=arg.type,
            description=arg.description,
            required=arg.required,
            default=arg.default,
        )
        for arg in req.arguments
    ]

    try:
        validate_code_syntax(req.implementation_type, req.code, arguments)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    # 4. Создаем экземпляр инструмента
    custom_tool = CustomTool(
        name=req.name,
        description=req.description,
        code=req.code,
        implementation_type=req.implementation_type,
        kind=req.kind,
        return_type=req.return_type,
        arguments=arguments,
        enabled=True,
    )

    # 5. Тестовый прогон на таблице, если указана
    if req.test_table:
        # Проверяем наличие таблицы в базе
        tables = db.query(
            "SELECT table_name FROM information_schema.tables WHERE table_name = $tbl",
            {"tbl": req.test_table},
        )
        if not tables:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Таблица '{req.test_table}' не найдена в базе данных.",
            )

        test_args = req.test_arguments or {}
        test_tbl = None
        try:
            parsed = custom_tool.parse_args(arguments=test_args)
            test_tbl = custom_tool.execute(db, req.test_table, parsed)
        except Exception as exc:
            logger.warning("Тестовый прогон инструмента %s провалился: %s", req.name, exc)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Тестовый прогон инструмента завершился ошибкой: {exc}",
            ) from exc
        finally:
            if test_tbl:
                try:
                    with db.lock:
                        db.execute(f'DROP TABLE IF EXISTS "{test_tbl}"')
                except Exception as exc:  # noqa: BLE001
                    logger.debug(
                        "Не удалось удалить временную тестовую таблицу %s: %s", test_tbl, exc
                    )

    # 6. Сохраняем в SQLite
    record = CustomToolRecord(
        name=req.name,
        description=req.description,
        kind=req.kind,
        arguments=arguments,
        return_type=req.return_type,
        implementation_type=req.implementation_type,
        code=req.code,
        enabled=True,
    )
    saved = store.create(record)

    # 7. Регистрируем в ToolRegistry без перезапуска
    tool_registry.register(custom_tool)
    get_system_store().touch_tools_version()
    logger.info("Пользовательский инструмент '%s' успешно зарегистрирован", req.name)

    return ToolItemOut(
        name=saved.name,
        description=saved.description,
        kind=saved.kind,
        signature=custom_tool.signature(),
        is_custom=True,
        enabled=True,
        implementation_type=saved.implementation_type,
        code=saved.code,
        arguments=req.arguments,
        return_type=saved.return_type,
        created_at=saved.created_at,
        updated_at=saved.updated_at,
    )


@router.post("/test", response_model=ToolTestResponse)
async def test_tool(
    req: ToolTestRequest,
    db: Annotated[DuckDBManager, Depends(get_db)],
) -> ToolTestResponse:
    """Выполнить пробный запуск кода над выбранной таблицей без сохранения."""
    # 1. Валидация синтаксиса
    arguments = [
        ArgumentDef(
            name=arg.name,
            type=arg.type,
            description=arg.description,
            required=arg.required,
            default=arg.default,
        )
        for arg in req.arguments
    ]
    try:
        validate_code_syntax(req.implementation_type, req.code, arguments)
    except ValueError as exc:
        return ToolTestResponse(success=False, error=str(exc))

    # 2. Проверяем наличие таблицы
    tables = db.query(
        "SELECT table_name FROM information_schema.tables WHERE table_name = $tbl",
        {"tbl": req.table_name},
    )
    if not tables:
        return ToolTestResponse(
            success=False, error=f"Таблица '{req.table_name}' не найдена в базе данных."
        )

    # 3. Выполняем пробный запуск через временный CustomTool
    temp_tool = CustomTool(
        name="_temp_test_tool",
        description="Пробный инструмент",
        code=req.code,
        implementation_type=req.implementation_type,
        arguments=arguments,
    )
    result_table = None
    try:
        parsed = temp_tool.parse_args(arguments=req.test_arguments)
        result_table = temp_tool.execute(db, req.table_name, parsed)
        preview_rows = db.query(f"SELECT * FROM {identifier(result_table)} LIMIT 10")
        total_count = db.query(f"SELECT count(*) AS cnt FROM {identifier(result_table)}")[0]["cnt"]
        columns = list(preview_rows[0].keys()) if preview_rows else []

        return ToolTestResponse(
            success=True,
            columns=columns,
            preview=preview_rows,
            total_rows=total_count,
        )
    except Exception as exc:  # noqa: BLE001
        logger.info("Пробный запуск тула завершился с ошибкой: %s", exc)
        return ToolTestResponse(success=False, error=str(exc))
    finally:
        if result_table:
            try:
                with db.lock:
                    db.execute(f'DROP TABLE IF EXISTS "{result_table}"')
            except Exception as exc:  # noqa: BLE001
                logger.debug("Не удалось удалить временную таблицу %s: %s", result_table, exc)


@router.post("/reset-builtin", response_model=list[str])
async def reset_builtin_tools() -> list[str]:
    """Включить все встроенные инструменты платформы обратно."""
    system_store = get_system_store()
    return system_store.reset_all_builtin_tools()


@router.patch("/{name}", response_model=ToolItemOut)
async def update_tool(
    name: str,
    req: CustomToolUpdateRequest,
    store: Annotated[CustomToolStore, Depends(_get_store)],
) -> ToolItemOut:
    """Обновить параметры или включить/выключить инструмент."""
    if name in BUILTIN_TOOL_NAMES:
        if req.description is not None or req.code is not None or req.arguments is not None:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Параметры встроенного инструмента '{name}' не могут быть изменены.",
            )
        if req.enabled is not None:
            system_store = get_system_store()
            system_store.set_builtin_tool_enabled(name, req.enabled)
        tool = tool_registry.get_tool(name)
        if tool is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Инструмент '{name}' не найден в реестре.",
            )
        return ToolItemOut(
            name=tool.name,
            description=tool.description,
            kind=tool.kind,
            signature=tool.signature(),
            is_custom=False,
            enabled=tool.enabled(),
        )

    record = store.get(name)
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Пользовательский инструмент '{name}' не найден.",
        )

    updates: dict[str, Any] = {}
    if req.description is not None:
        updates["description"] = req.description
    if req.enabled is not None:
        updates["enabled"] = req.enabled

    # Если обновляется код
    if req.code is not None:
        arguments = [
            ArgumentDef(
                name=arg.name,
                type=arg.type,
                description=arg.description,
                required=arg.required,
                default=arg.default,
            )
            for arg in (req.arguments or record.arguments)
        ]
        try:
            validate_code_syntax(record.implementation_type, req.code, arguments)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        updates["code"] = req.code

    # Если обновляются аргументы без изменения кода — проверяем совместимость старого кода с новыми аргументами
    if req.arguments is not None:
        new_args = [
            ArgumentDef(
                name=arg.name,
                type=arg.type,
                description=arg.description,
                required=arg.required,
                default=arg.default,
            )
            for arg in req.arguments
        ]
        target_code = req.code or record.code
        try:
            validate_code_syntax(record.implementation_type, target_code, new_args)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
        updates["arguments"] = new_args

    updated = store.update(name, updates)
    if updated is None:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Не удалось обновить инструмент.",
        )

    # Обновляем реестр
    registered_tool = tool_registry.get_tool(name)
    if isinstance(registered_tool, CustomTool):
        if req.enabled is not None:
            registered_tool.set_enabled(req.enabled)
        if req.description is not None:
            registered_tool.description = req.description
        if req.code is not None or req.arguments is not None:
            new_tool = updated.to_tool()
            tool_registry.register(new_tool)
    else:
        # Если тул ещё не был в реестре (например, только что добавили)
        tool_registry.register(updated.to_tool())

    get_system_store().touch_tools_version()
    tool_in_reg = tool_registry.get_tool(name)
    sig = tool_in_reg.signature() if tool_in_reg else ""

    return ToolItemOut(
        name=updated.name,
        description=updated.description,
        kind=updated.kind,
        signature=sig,
        is_custom=True,
        enabled=updated.enabled,
        implementation_type=updated.implementation_type,
        code=updated.code,
        arguments=[
            ArgumentDefSchema(
                name=arg.name,
                type=arg.type,
                description=arg.description,
                required=arg.required,
                default=arg.default,
            )
            for arg in updated.arguments
        ],
        return_type=updated.return_type,
        created_at=updated.created_at,
        updated_at=updated.updated_at,
    )


@router.delete("/{name}", status_code=status.HTTP_200_OK)
async def delete_tool(
    name: str,
    store: Annotated[CustomToolStore, Depends(_get_store)],
) -> dict[str, str]:
    """Удалить пользовательский инструмент из базы и из реестра."""
    if name in BUILTIN_TOOL_NAMES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Встроенный инструмент '{name}' не может быть удалён.",
        )

    deleted = store.delete(name)
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Пользовательский инструмент '{name}' не найден.",
        )

    tool_registry.unregister(name)
    get_system_store().touch_tools_version()
    logger.info("Пользовательский инструмент '%s' удалён из системы", name)
    return {"status": "deleted", "name": name}
