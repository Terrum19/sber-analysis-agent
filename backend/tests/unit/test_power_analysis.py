"""power_analysis: методика в коде, единица рандомизации — не строка."""

import pytest

from app.core.data.duckdb_manager import DuckDBManager
from app.core.tools.registry import tool_registry
from app.core.tools.stats.power_analysis import required_per_group, two_sample_power


@pytest.fixture
def db() -> DuckDBManager:
    db = DuckDBManager(":memory:")
    # 6 магазинов × 10 недель × 2 товара: строк 120, единиц рандомизации — 6.
    db.execute(
        """
        CREATE TABLE sales AS
        SELECT s AS shop, DATE '2025-01-06' + (7 * w)::INTEGER AS day,
               CASE WHEN g = 0 THEN 'A' ELSE 'B' END AS item,
               (10 * s + w % 3 + CASE WHEN g = 0 THEN 1 ELSE 3 END)::DOUBLE AS qty
        FROM range(1, 7) t(s), range(10) u(w), range(2) v(g)
        """
    )
    yield db
    db.close()


def run(db: DuckDBManager, **arguments: object) -> dict:
    result = tool_registry.get("power_analysis").run(db, "sales", **arguments)
    return db.to_records(result)[0]


def test_reference_sample_size() -> None:
    # Коэн: d = 0.5, alpha 0.05, power 0.8 — 64 в группе.
    assert required_per_group(0.5, 0.05, 0.8) == 64
    assert two_sample_power(0.5, 64, 0.05) == pytest.approx(0.80, abs=0.01)


def test_units_are_shops_not_rows(db: DuckDBManager) -> None:
    row = run(db, unit="shop", metric="qty", mde=0.1)
    assert row["units_available"] == 6
    sums = [sum(10 * s + w % 3 + 1 + 10 * s + w % 3 + 3 for w in range(10)) for s in range(1, 7)]
    assert row["metric_mean_per_unit"] == pytest.approx(sum(sums) / 6)
    assert isinstance(row["units_per_group_needed"], int)
    assert row["units_total_needed"] == 2 * row["units_per_group_needed"]
    assert 0 < row["power_at_available"] < 1


def test_affected_share_and_weekly_mean(db: DuckDBManager) -> None:
    row = run(
        db,
        unit="shop",
        metric="qty",
        affected_column="item",
        affected_value="A",
        date_column="day",
        interval="week",
    )
    total = sum(20 * s + 2 * (w % 3) + 4 for s in range(1, 7) for w in range(10))
    share = sum(10 * s + w % 3 + 1 for s in range(1, 7) for w in range(10)) / total
    assert row["mde_relative"] == pytest.approx(share)
    assert row["metric_mean_per_unit"] == pytest.approx(total / 60)  # средняя неделя магазина


@pytest.mark.parametrize(
    "arguments",
    [
        {"unit": "shop", "metric": "qty"},
        {
            "unit": "shop",
            "metric": "qty",
            "mde": 0.1,
            "affected_column": "item",
            "affected_value": "A",
        },
        {"unit": "shop", "metric": "qty", "affected_column": "item"},
        {"unit": "shop", "metric": "qty", "mde": 0.1, "date_column": "day"},
    ],
)
def test_rejects_ambiguous_effect(db: DuckDBManager, arguments: dict) -> None:
    with pytest.raises(ValueError):
        run(db, **arguments)
