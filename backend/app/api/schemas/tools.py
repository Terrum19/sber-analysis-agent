"""Pydantic-схемы для API пользовательских инструментов."""

from __future__ import annotations

import keyword
from typing import Any, Literal, Self

from pydantic import BaseModel, Field, field_validator, model_validator


class ArgumentDefSchema(BaseModel):
    name: str
    type: Literal["column", "str", "int", "float", "bool", "list[column]"] = "str"
    description: str = ""
    required: bool = True
    default: Any | None = None

    @field_validator("name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        if not isinstance(v, str) or not v.isidentifier() or keyword.iskeyword(v):
            raise ValueError(
                f"Имя аргумента '{v}' должно быть валидным идентификатором Python и не быть ключевым словом."
            )
        return v

    @model_validator(mode="after")
    def validate_default(self) -> Self:
        if self.default is None:
            return self
        val = self.default
        t = self.type
        if t == "int":
            if isinstance(val, bool) or not isinstance(val, int):
                raise ValueError(
                    f"Дефолтное значение для типа 'int' должно быть целым числом, получено {val!r}"
                )
        elif t == "float":
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                raise ValueError(
                    f"Дефолтное значение для типа 'float' должно быть числом, получено {val!r}"
                )
        elif t == "bool":
            if not isinstance(val, bool):
                raise ValueError(
                    f"Дефолтное значение для типа 'bool' должно быть True/False, получено {val!r}"
                )
        elif t in ("str", "column"):
            if not isinstance(val, str):
                raise ValueError(
                    f"Дефолтное значение для типа '{t}' должно быть строкой, получено {val!r}"
                )
        elif t == "list[column]" and (
            not isinstance(val, list) or not all(isinstance(x, str) for x in val)
        ):
            raise ValueError(
                f"Дефолтное значение для 'list[column]' должно быть списком строк, получено {val!r}"
            )
        return self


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
