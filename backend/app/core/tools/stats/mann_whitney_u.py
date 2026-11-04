"""Mann-Whitney U test tool."""

import numpy as np
from scipy import stats

from app.core.tools.base import BaseTool
from app.core.tools.stats._args import TwoSamplesArgs
from app.core.tools.stats._common import named_samples, result
from app.core.tools.stats._effect import RANK_BISERIAL, magnitude, rank_biserial

COLUMNS = (
    "test, compares, statistic, p_value, group_a, group_b, n_a, n_b, median_a, median_b, "
    "median_diff, rank_biserial, effect_magnitude"
)


class MannWhitneyUTool(BaseTool):
    name = "mann_whitney_u"
    description = (
        "Тест Манна-Уитни (непараметрический) — сравнивает РАСПРЕДЕЛЕНИЯ: обычно ли значения "
        "одной группы больше другой; устойчив к выбросам. Для длительностей, сумм, денег и "
        "других скошенных метрик — основной тест сравнения двух групп. Аргументы как у "
        "t_test_ind. Результат: statistic, p_value, group_a/group_b, n_*, median_a/median_b, "
        "median_diff = median_a − median_b, rank_biserial (−1..1, > 0 — значения a обычно "
        "больше) и effect_magnitude (пренебрежимый/малый/средний/большой)"
    )
    kind = "analysis"
    Args = TwoSamplesArgs

    def execute(self, db, input_table: str, args: TwoSamplesArgs) -> str:
        (name_a, first), (name_b, second) = named_samples(
            db, input_table, args.column_a, args.column_b, args.mode
        )
        statistic = p_value = effect = None
        median_a = float(np.median(first)) if first else None
        median_b = float(np.median(second)) if second else None
        if first and second:
            test = stats.mannwhitneyu(
                np.asarray(first),
                np.asarray(second),
                method="auto",
                alternative=args.alternative,
            )
            statistic, p_value = float(test.statistic), float(test.pvalue)
            effect = rank_biserial(statistic, len(first), len(second))
        diff = median_a - median_b if median_a is not None and median_b is not None else None
        return result(
            db,
            input_table,
            COLUMNS,
            (
                "Mann-Whitney U",
                "распределения (медианы)",
                statistic,
                p_value,
                name_a,
                name_b,
                len(first),
                len(second),
                median_a,
                median_b,
                diff,
                effect,
                magnitude(effect, RANK_BISERIAL),
            ),
        )
