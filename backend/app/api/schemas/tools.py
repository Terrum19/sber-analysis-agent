"""Pydantic-схемы для API пользовательских инструментов."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.tools.custom import ArgumentDef as ArgumentDefSchema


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
    load_error: str | None = None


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

    @field_validator("arguments")
    @classmethod
    def validate_unique_arguments(cls, args: list[ArgumentDefSchema]) -> list[ArgumentDefSchema]:
        names = [a.name for a in args]
        if len(names) != len(set(names)):
            raise ValueError(f"Имена аргументов должны быть уникальными (получено: {names})")
        return args


class CustomToolUpdateRequest(BaseModel):
    """Тело запроса на обновление инструмента (например, переключение enabled)."""

    description: str | None = None
    enabled: bool | None = None
    code: str | None = None
    arguments: list[ArgumentDefSchema] | None = None

    @field_validator("arguments")
    @classmethod
    def validate_unique_arguments(
        cls, args: list[ArgumentDefSchema] | None
    ) -> list[ArgumentDefSchema] | None:
        if args is not None:
            names = [a.name for a in args]
            if len(names) != len(set(names)):
                raise ValueError(f"Имена аргументов должны быть уникальными (получено: {names})")
        return args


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
