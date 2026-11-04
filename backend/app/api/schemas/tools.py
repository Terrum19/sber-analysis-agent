"""Pydantic-схемы для API пользовательских инструментов."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from app.core.tools.custom import ArgumentDef


class ArgumentDefSchema(BaseModel):
    name: str
    type: Literal["column", "str", "int", "float", "bool", "list[column]"] = "str"
    description: str = ""
    required: bool = True
    default: Any | None = None


class ToolItemOut(BaseModel):
    """Описание инструмента (встроенного или пользовательского)."""

    name: str
    description: str
    kind: str
    signature: str
    is_custom: bool = False
    enabled: bool = True
    implementation_type: Literal["sql", "python"] | None = None
    code: str | None = None
    arguments: list[ArgumentDefSchema] | None = None
    return_type: str | None = None
    created_at: float | None = None
    updated_at: float | None = None


class CustomToolCreateRequest(BaseModel):
    """Тело запроса на создание пользовательского инструмента."""

    name: str
    description: str
    kind: Literal["transform", "analysis", "lookup"] = "transform"
    arguments: list[ArgumentDefSchema] = Field(default_factory=list)
    return_type: str = "table"
    implementation_type: Literal["sql", "python"]
    code: str
    risk_confirmed: bool = False
    test_table: str | None = None
    test_arguments: dict[str, Any] | None = None


class CustomToolUpdateRequest(BaseModel):
    """Тело запроса на обновление инструмента (например, переключение enabled)."""

    description: str | None = None
    enabled: bool | None = None
    code: str | None = None
    arguments: list[ArgumentDefSchema] | None = None


class ToolTestRequest(BaseModel):
    """Тело запроса на пробный запуск (тестирование) тула."""

    implementation_type: Literal["sql", "python"]
    code: str
    arguments: list[ArgumentDefSchema] = Field(default_factory=list)
    table_name: str
    test_arguments: dict[str, Any] = Field(default_factory=dict)


class ToolTestResponse(BaseModel):
    """Результат тестового прогона."""

    success: bool
    error: str | None = None
    columns: list[str] | None = None
    preview: list[dict[str, Any]] | None = None
    total_rows: int | None = None
