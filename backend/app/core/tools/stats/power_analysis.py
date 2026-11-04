"""Мощность и размер выборки эксперимента с двумя группами единиц рандомизации.

Методику выбирает код, а не модель: планировщик указывает только единицу, метрику
и ожидаемый эффект. Строки одной единицы (дни, недели, товары) сводятся в одно
значение на единицу — повторные измерения не считаются независимыми наблюдениями.
"""

import math
from typing import Literal

from pydantic import model_validator
from scipy import stats

from app.core.tools.base import BaseTool, Ident, ToolArgs, identifier
from app.core.tools.stats._common import rows_result, text_literal

# Потолок поиска n: дальше эксперимент на практике не ставят.
MAX_UNITS_PER_GROUP = 1_000_000


class PowerArgs(ToolArgs):
    """unit — кого делят на группы; metric — целевая числовая метрика.

    Эффект — ровно одно из: mde (ожидаемое относительное изменение метрики, 0.05 = 5%)
    или affected_column + affected_value (изменение = доля метрики в строках, где
    affected_column = affected_value). date_column + interval — метрика единицы
    как среднее её сумм за период, а не сумма за всё время.
    """

    unit: Ident
    metric: Ident
    mde: float | None = None
    affected_column: Ident | None = None
    affected_value: str | None = None
    date_column: Ident | None = None
    interval: Literal["day", "week", "month"] | None = None
    alpha: float = 0.05
    power: float = 0.8

    @model_validator(mode="after")
    def _check(self) -> "PowerArgs":
        by_share = self.affected_column is not None or self.affected_value is not None
        if (self.mde is None) == (not by_share):
            raise ValueError("укажи ровно одно: mde или affected_column + affected_value")
        if by_share and (self.affected_column is None or self.affected_value is None):
            raise ValueError("affected_column и affected_value указываются вместе")
        if self.mde is not None and not 0 < abs(self.mde) < 10:
            raise ValueError("mde — относительное изменение, например 0.05 для 5%")
        if (self.date_column is None) != (self.interval is None):
            raise ValueError("date_column и interval указываются вместе")
        if not 0 < self.alpha < 0.5 or not 0 < self.power < 1:
            raise ValueError("alpha в (0, 0.5), power в (0, 1)")
        return self


def two_sample_power(effect_size: float, per_group: int, alpha: float) -> float:
    """Мощность двустороннего t-теста двух равных групп (нецентральное t)."""
    if per_group < 2 or effect_size == 0:
        return float("nan") if per_group < 2 else alpha
    df = 2 * per_group - 2
    shift = abs(effect_size) * math.sqrt(per_group / 2)
    critical = stats.t.ppf(1 - alpha / 2, df)
    return float(stats.nct.sf(critical, df, shift) + stats.nct.cdf(-critical, df, shift))


def required_per_group(effect_size: float, alpha: float, power: float) -> int | None:
    """Наименьшее n в группе с мощностью ≥ power; None — недостижимо в разумных пределах."""
    if effect_size == 0:
        return None
    # Удвоение, а не поиск от потолка: при огромном n нецентральное t даёт NaN.
    high = 2
    while not two_sample_power(effect_size, high, alpha) >= power:
        if high >= MAX_UNITS_PER_GROUP:
            return None
        high = min(2 * high, MAX_UNITS_PER_GROUP)
    low = max(2, high // 2)
    while low < high:
        middle = (low + high) // 2
        if two_sample_power(effect_size, middle, alpha) >= power:
            high = middle
        else:
            low = middle + 1
    return low


class PowerAnalysisTool(BaseTool):
    name = "power_analysis"
    description = (
        "Мощность и размер выборки эксперимента (A/B, пилот, исключение товара): "
        "сколько единиц (магазинов, клиентов) нужно в каждой группе, чтобы заметить "
        "изменение метрики, и какая мощность при доступном числе единиц. unit — кого "
        "делят на группы, metric — целевая метрика; эффект — mde или доля затронутых "
        "строк (affected_column = affected_value) в метрике"
    )
    kind = "analysis"
    Args = PowerArgs

    def execute(self, db, input_table: str, args: PowerArgs) -> str:
        unit, metric = identifier(args.unit), identifier(args.metric)
        affected = "0"
        if args.affected_column is not None and args.affected_value is not None:
            affected = (
                f"CASE WHEN CAST({identifier(args.affected_column)} AS VARCHAR) = "
                f"{text_literal(args.affected_value)} THEN {metric} ELSE 0 END"
            )
        if args.date_column is not None:
            period = f"DATE_TRUNC('{args.interval}', {identifier(args.date_column)})"
            per_unit = (
                f"SELECT u, AVG(v) AS v, AVG(a) AS a FROM ("
                f"SELECT {unit} AS u, {period} AS p, SUM({metric}) AS v, SUM({affected}) AS a "
                f"FROM {identifier(input_table)} WHERE {unit} IS NOT NULL GROUP BY 1, 2"
                f") GROUP BY u"
            )
        else:
            per_unit = (
                f"SELECT {unit} AS u, SUM({metric}) AS v, SUM({affected}) AS a "
                f"FROM {identifier(input_table)} WHERE {unit} IS NOT NULL GROUP BY 1"
            )
        rows = db.query(
            f"SELECT COUNT(*) AS n, AVG(v) AS mean, STDDEV_SAMP(v) AS sd, "
            f"SUM(v) AS total, SUM(a) AS affected FROM ({per_unit}) WHERE v IS NOT NULL"
        )
        stat = rows[0]
        units = int(stat["n"] or 0)
        if units < 2:
            raise ValueError(f"power_analysis: нужно хотя бы 2 единицы {args.unit}, есть {units}")
        mean, sd = float(stat["mean"]), float(stat["sd"] or 0)
        if args.mde is not None:
            mde = float(args.mde)
        else:
            total = float(stat["total"] or 0)
            if total == 0:
                raise ValueError("power_analysis: сумма метрики равна нулю, долю не посчитать")
            mde = float(stat["affected"] or 0) / total
            if mde == 0:
                raise ValueError(
                    f"power_analysis: строк {args.affected_column} = {args.affected_value} "
                    "с ненулевой метрикой нет"
                )
        if sd == 0:
            raise ValueError("power_analysis: метрика одинакова у всех единиц, разброса нет")
        delta = mde * mean
        effect_size = delta / sd
        per_group = required_per_group(effect_size, args.alpha, args.power)
        available_per_group = units // 2
        return rows_result(
            db,
            input_table,
            [
                "units_available",
                "metric_mean_per_unit",
                "metric_sd_per_unit",
                "mde_relative",
                "mde_absolute",
                "effect_size",
                "alpha",
                "target_power",
                "units_per_group_needed",
                "units_total_needed",
                "power_at_available",
            ],
            [
                (
                    units,
                    mean,
                    sd,
                    mde,
                    delta,
                    effect_size,
                    args.alpha,
                    args.power,
                    per_group,
                    None if per_group is None else 2 * per_group,
                    two_sample_power(effect_size, available_per_group, args.alpha),
                )
            ],
        )
