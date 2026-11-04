"""F-21: правка готового графика по его строкам, без LLM, переживает пересчёт и смену вида."""

from app.core.dashboards.recalculate import edit_spec, rebuild_spec, respec
from app.core.viz.tile_edit import RANK_FIELD, TileEdit
from app.core.viz.vega_spec_builder import build_vega_spec

ROWS = [
    {"region": f"R{n}", "year": 2020 + n % 3, "revenue": float(n), "orders": n * 2}
    for n in range(8)
]


def bar() -> dict:
    return build_vega_spec(
        "bar", "temp_result_v1", data=ROWS, x="region", y="revenue", title="Выручка"
    )


def test_axes_change_and_reset_returns_agent_choice() -> None:
    edited = edit_spec(bar(), TileEdit(y="orders", title="Заказы"))
    assert edited["encoding"]["y"]["field"] == "orders"
    assert edited["title"] == "Заказы"
    assert edited["data"]["values"] == bar()["data"]["values"]
    again = edit_spec(edited, TileEdit(x="year"))
    assert again["encoding"]["x"]["field"] == "year"
    assert again["encoding"]["y"]["field"] == "revenue"
    reset = edit_spec(again, None)
    assert reset["encoding"]["x"]["field"] == "region"
    assert reset["encoding"]["y"]["field"] == "revenue"
    assert reset["title"] == "Выручка"
    assert "edit" not in reset["usermeta"]


def test_sort_top_n_filter_aggregate_go_to_transforms() -> None:
    edit = TileEdit(
        sort_by="value",
        sort_order="ascending",
        top_n=3,
        filter_field="year",
        filter_values=[2020, 2021],
        aggregate="mean",
        number_format=",.0f",
    )
    spec = edit_spec(bar(), edit)
    x, y = spec["encoding"]["x"], spec["encoding"]["y"]
    assert y["aggregate"] == "mean" and y["axis"]["format"] == ",.0f"
    assert x["sort"] == {"op": "mean", "order": "ascending", "field": "revenue"}
    transforms = spec["transform"]
    assert transforms[0] == {"filter": {"field": "year", "oneOf": [2020, 2021]}}
    assert transforms[-1] == {"filter": f"datum.{RANK_FIELD} <= 3"}
    assert len(spec["data"]["values"]) == len(ROWS)


def test_edit_survives_recalculate_and_chart_type_change() -> None:
    spec = edit_spec(bar(), TileEdit(top_n=2, sort_by="label", y_title="Деньги"))
    fresh = [*ROWS, {"region": "R9", "year": 2022, "revenue": 99.0, "orders": 1}]
    rebuilt = rebuild_spec(spec, "temp_result_v1", fresh)
    assert len(rebuilt["data"]["values"]) == len(fresh)
    assert rebuilt["transform"][-1] == {"filter": f"datum.{RANK_FIELD} <= 2"}
    assert rebuilt["encoding"]["y"]["title"] == "Деньги"
    line = respec(rebuilt, "line")
    assert line["usermeta"]["chart_type"] == "line"
    assert line["usermeta"]["edit"]["top_n"] == 2


def test_date_range_filter_precedes_table_fold() -> None:
    rows = [{"day": "2024-01-0" + str(d), "value": d} for d in range(1, 6)]
    table = build_vega_spec("table", data=rows)
    spec = edit_spec(table, TileEdit(date_range={"field": "day", "start": "2024-01-02"}))
    assert spec["transform"][0] == {"filter": "time(datum['day']) >= time('2024-01-02')"}


def test_unknown_columns_are_ignored() -> None:
    spec = edit_spec(bar(), TileEdit(x="nope", filter_field="nope", filter_values=[1]))
    assert spec["encoding"]["x"]["field"] == "region"
    assert "transform" not in spec


def test_top_n_follows_value_sort_direction() -> None:
    def rank_order(edit: TileEdit) -> str:
        window = next(t for t in edit_spec(bar(), edit)["transform"] if "window" in t)
        return window["sort"][0]["order"]

    assert rank_order(TileEdit(top_n=3)) == "descending"
    assert rank_order(TileEdit(top_n=3, sort_by="value", sort_order="descending")) == "descending"
    assert rank_order(TileEdit(top_n=3, sort_by="value", sort_order="ascending")) == "ascending"
    assert rank_order(TileEdit(top_n=3, sort_by="label", sort_order="ascending")) == "descending"


def test_colors_and_opacity_paint_categories_or_series() -> None:
    spec = edit_spec(bar(), TileEdit(colors={"R1": "#ff0000"}, opacity=0.6, opacities={"R2": 0.2}))
    color, opacity = spec["encoding"]["color"], spec["encoding"]["opacity"]
    assert color == {"condition": [{"test": "'' + datum['region'] === 'R1'", "value": "#ff0000"}]}
    assert opacity["value"] == 0.6
    assert opacity["condition"][0]["value"] == 0.2
    series = build_vega_spec("bar", data=ROWS, x="region", y="revenue", color="year")
    painted = edit_spec(series, TileEdit(colors={"2021": "#00ff00"}))
    # Серии красятся шкалой — легенда совпадает с линиями
    assert painted["encoding"]["color"]["field"] == "year"
    assert painted["encoding"]["color"]["scale"]["domain"] == [2020, 2021, 2022]
    assert painted["encoding"]["color"]["scale"]["range"][1] == "#00ff00"
    assert "condition" not in painted["encoding"]["color"]


def test_bad_colors_are_rejected() -> None:
    import pytest
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        TileEdit(colors={"R1": "red; drop"})
    with pytest.raises(ValidationError):
        TileEdit(opacities={"R1": 3})
