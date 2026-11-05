"""Правка готового графика без хода агента (F-21): оси, сортировка, топ-N, фильтр.

Правка — данные, а не новая спека: она хранится в usermeta.edit и
накладывается поверх спеки из build_vega_spec. Строки (data.values) не
режутся — фильтр, топ-N и сортировка уходят в transform/encoding Vega-Lite,
поэтому пересчёт плитки (dashboards/recalculate.py) и смена вида
перестраивают спеку по свежим строкам и снова накладывают ту же правку.
"""

import re
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

from app.core.viz.vega_spec_builder import field_ref

RANK_FIELD = "__edit_rank"
TOTAL_FIELD = "__edit_total"
# Палитра Vega по умолчанию (tableau10) — для неокрашенных серий
DEFAULT_PALETTE = (
    "#4c78a8",
    "#f58518",
    "#e45756",
    "#72b7b2",
    "#54a24b",
    "#eeca3b",
    "#b279a2",
    "#ff9da6",
    "#9d755d",
    "#bab0ac",
)
HEX_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
NUMBER_FORMATS = ("", ",.0f", ",.2f", ".1%", ".2~s")


class DateRange(BaseModel):
    field: str
    start: str | None = None
    end: str | None = None


class TileEdit(BaseModel):
    """Что пользователь поменял у плитки. Пустое поле — как построил агент."""

    x: str | None = None
    y: str | None = None
    color: str | None = None
    sort_by: Literal["value", "label"] | None = None
    sort_order: Literal["ascending", "descending"] = "descending"
    top_n: int | None = Field(default=None, ge=1, le=500)
    filter_field: str | None = None
    filter_values: list[Any] | None = None
    date_range: DateRange | None = None
    aggregate: Literal["sum", "mean", "min", "max", "count"] | None = None
    title: str | None = None
    x_title: str | None = None
    y_title: str | None = None
    number_format: str | None = None
    # Цвет и прозрачность столбцов: ключ — значение серии (если есть разбивка цветом)
    # или категории; opacity — для всех, opacities — для отдельных.
    colors: dict[str, str] | None = None
    opacity: float | None = Field(default=None, ge=0.05, le=1)
    opacities: dict[str, float] | None = None

    @field_validator("colors")
    @classmethod
    def _hex_colors(cls, value: dict[str, str] | None) -> dict[str, str] | None:
        if value and any(not HEX_COLOR.match(color) for color in value.values()):
            raise ValueError("цвет — #rrggbb")
        return value

    @field_validator("opacities")
    @classmethod
    def _opacity_range(cls, value: dict[str, float] | None) -> dict[str, float] | None:
        if value and any(not 0.05 <= alpha <= 1 for alpha in value.values()):
            raise ValueError("прозрачность — от 0.05 до 1")
        return value

    def picks(self) -> dict[str, str]:
        return {role: column for role in ("x", "y", "color") if (column := getattr(self, role))}


def _js_string(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def _datum(column: str) -> str:
    return f"datum[{_js_string(column)}]"


def _axes(spec: dict) -> tuple[str | None, str | None]:
    """(канал категории, канал значения) среди x/y: значение — с агрегатом или числом."""
    encoding = spec.get("encoding") or {}
    x, y = encoding.get("x") or {}, encoding.get("y") or {}
    if "aggregate" in x and "aggregate" not in y:
        return "y", "x"
    if "aggregate" in y:
        return "x", "y"
    if x.get("type") != "quantitative" and y.get("type") == "quantitative":
        return "x", "y"
    if y.get("type") != "quantitative" and x.get("type") == "quantitative":
        return "y", "x"
    return None, None


def color_target(spec: dict) -> str | None:
    """Колонка, значения которой красятся: серия цвета, иначе категория."""
    encoding = spec.get("encoding") or {}
    color = encoding.get("color")
    if isinstance(color, dict) and color.get("field"):
        return color["field"]
    category_key, _ = _axes(spec)
    return (encoding.get(category_key) or {}).get("field") if category_key else None


def _conditions(column: str, values: dict[str, Any]) -> list[dict]:
    datum = f"'' + {_datum(column.replace(chr(92), ''))}"
    return [
        {"test": f"{datum} === {_js_string(key)}", "value": value} for key, value in values.items()
    ]


def _series_domain(spec: dict, column: str) -> list[Any]:
    """Значения серии в порядке шкалы Vega-Lite по умолчанию (по возрастанию)."""
    data = spec.get("data")
    rows = data.get("values") if isinstance(data, dict) else None
    key = column.replace("\\", "")
    values = {repr(row.get(key)): row.get(key) for row in rows or [] if isinstance(row, dict)}
    return sorted(values.values(), key=lambda value: (value is None, str(type(value)), value))


def _paint(spec: dict, edit: TileEdit) -> None:
    """Цвета и прозрачность конкретных столбцов — условиями поверх палитры темы."""
    encoding = spec["encoding"]
    target = color_target(spec)
    if target and edit.colors:
        color = encoding.get("color")
        if isinstance(color, dict) and color.get("field"):
            # Серии — через шкалу: так легенда в тех же цветах, что и линии/столбцы.
            # Неокрашенные серии — палитра по умолчанию (фронт подменяет её палитрой темы).
            domain = _series_domain(spec, target)
            if edit.filter_field == target.replace("\\", "") and edit.filter_values:
                # Отфильтрованных серий нет на графике — нет и в легенде
                kept = {repr(value) for value in edit.filter_values}
                domain = [value for value in domain if repr(value) in kept]
            range_ = [
                edit.colors.get(str(value), DEFAULT_PALETTE[index % len(DEFAULT_PALETTE)])
                for index, value in enumerate(domain)
            ]
            encoding["color"] = {**color, "scale": {"domain": domain, "range": range_}}
        else:
            encoding["color"] = {"condition": _conditions(target, edit.colors)}
    if edit.opacity is not None or (target and edit.opacities):
        opacity: dict[str, Any] = {}
        if target and edit.opacities:
            opacity["condition"] = _conditions(target, edit.opacities)
        opacity["value"] = edit.opacity if edit.opacity is not None else 1
        encoding["opacity"] = opacity


def _filters(edit: TileEdit, columns: set[str]) -> list[dict]:
    transforms: list[dict] = []
    if edit.filter_field in columns and edit.filter_values:
        transforms.append(
            {"filter": {"field": field_ref(edit.filter_field), "oneOf": edit.filter_values}}
        )
    rng = edit.date_range
    if rng and rng.field in columns and (rng.start or rng.end):
        datum = f"time({_datum(rng.field)})"
        bounds = []
        if rng.start:
            bounds.append(f"{datum} >= time({_js_string(rng.start)})")
        if rng.end:
            bounds.append(f"{datum} <= time({_js_string(rng.end)})")
        transforms.append({"filter": " && ".join(bounds)})
    return transforms


def apply_edit(spec: dict, edit: TileEdit) -> dict:
    """Наложить правку на спеку из build_vega_spec (оси уже выбраны при сборке)."""
    spec = {**spec, "encoding": {**(spec.get("encoding") or {})}}
    encoding = spec["encoding"]
    usermeta = spec.get("usermeta") or {}
    columns = {column["field"] for column in usermeta.get("columns") or [] if column.get("field")}
    transforms = _filters(edit, columns)
    category_key, value_key = _axes(spec)
    category = dict(encoding[category_key]) if category_key else None
    value = dict(encoding[value_key]) if value_key else None

    if value is not None and edit.aggregate and "aggregate" in value:
        if edit.aggregate == "count":
            value = {**{k: v for k, v in value.items() if k != "field"}, "aggregate": "count"}
        elif "field" in value:
            value["aggregate"] = edit.aggregate
    op = (value or {}).get("aggregate")

    if category is not None and value is not None and op:
        value_field = value.get("field")
        if edit.top_n:
            # Топ-N по направлению сортировки значений: ↓ — самые большие, ↑ — самые малые.
            # Сортировка по подписи только упорядочивает показ: берутся самые большие.
            smallest = edit.sort_by == "value" and edit.sort_order == "ascending"
            total = {"op": op, "as": TOTAL_FIELD}
            if value_field:
                total["field"] = value_field
            transforms += [
                {"joinaggregate": [total], "groupby": [category["field"]]},
                {
                    "window": [{"op": "dense_rank", "as": RANK_FIELD}],
                    "sort": [
                        {"field": TOTAL_FIELD, "order": "ascending" if smallest else "descending"}
                    ],
                },
                {"filter": f"datum.{RANK_FIELD} <= {edit.top_n}"},
            ]
        if edit.sort_by == "value":
            by_value = {"op": op, "order": edit.sort_order}
            if value_field:
                by_value["field"] = value_field
            category["sort"] = by_value
        elif edit.sort_by == "label":
            category["sort"] = edit.sort_order
    elif category is not None and edit.sort_by == "label":
        category["sort"] = edit.sort_order

    if category is not None and category_key:
        if edit.x_title is not None and category_key == "x":
            category["title"] = edit.x_title
        if edit.y_title is not None and category_key == "y":
            category["title"] = edit.y_title
        encoding[category_key] = {k: v for k, v in category.items() if v is not None}
    if value is not None and value_key:
        if edit.x_title is not None and value_key == "x":
            value["title"] = edit.x_title
        if edit.y_title is not None and value_key == "y":
            value["title"] = edit.y_title
        if edit.number_format:
            value["axis"] = {**(value.get("axis") or {}), "format": edit.number_format}
        encoding[value_key] = value
    if category is None and value is None:
        for key, title in (("x", edit.x_title), ("y", edit.y_title)):
            if title is not None and isinstance(encoding.get(key), dict):
                encoding[key] = {**encoding[key], "title": title}

    tooltip = encoding.get("tooltip")
    if isinstance(tooltip, list) and value is not None:
        value_field = value.get("field")
        encoding["tooltip"] = [
            {
                **tip,
                **(
                    {"aggregate": value["aggregate"]}
                    if "aggregate" in tip and "aggregate" in value
                    else {}
                ),
                **({"format": edit.number_format} if edit.number_format else {}),
            }
            if tip.get("field") == value_field and (value_field or "aggregate" in tip)
            else tip
            for tip in tooltip
        ]

    _paint(spec, edit)
    if transforms:
        # Фильтр — до fold таблицы/матрицы: поля исходных строк есть только там.
        spec["transform"] = [*transforms, *(spec.get("transform") or [])]
    if edit.title is not None:
        spec["title"] = edit.title
    spec["usermeta"] = {
        **usermeta,
        "edit": edit.model_dump(exclude_none=True, exclude_defaults=True),
    }
    return spec


def edit_of(spec: dict) -> TileEdit | None:
    raw = (spec.get("usermeta") or {}).get("edit")
    if not raw:
        return None
    try:
        return TileEdit.model_validate(raw)
    except ValueError:
        return None
