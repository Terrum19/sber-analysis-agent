"""Independent two-sample t-test tool."""

import numpy as np
from scipy import stats

from app.core.tools.base import BaseTool
from app.core.tools.stats._args import TwoSamplesArgs
from app.core.tools.stats._common import named_samples, result
from app.core.tools.stats._effect import COHEN_D, cohens_d, finite, magnitude

COLUMNS = (
    "test, compares, statistic, p_value, degrees_of_freedom, group_a, group_b, n_a, n_b, "
    "mean_a, mean_b, mean_diff, ci_low, ci_high, cohens_d, effect_magnitude"
)


class IndependentTTestTool(BaseTool):
    name = "t_test_ind"
    description = (
        "Welch t-тест независимых выборок — сравнивает СРЕДНИЕ: column_a/column_b — две "
        "числовые колонки или value_column + колонка ровно с двумя группами (для трёх и более — "
        "anova_one_way). Средние чувствительны к выбросам: для длительностей, сумм, денег "
        "рядом нужен mann_whitney_u. Результат: statistic, p_value, degrees_of_freedom, "
        "group_a/group_b, n_*, mean_a/mean_b, mean_diff = mean_a − mean_b и её 95% ДИ "
        "(ci_low, ci_high), cohens_d и effect_magnitude (пренебрежимый/малый/средний/большой)"
    )
    kind = "analysis"
    Args = TwoSamplesArgs

    def execute(self, db, input_table: str, args: TwoSamplesArgs) -> str:
        (name_a, first), (name_b, second) = named_samples(
            db, input_table, args.column_a, args.column_b, args.mode
        )
        if len(first) < 2 or len(second) < 2:
            raise ValueError("t_test_ind requires at least two observations in each sample")
        a, b = np.asarray(first), np.asarray(second)
        test = stats.ttest_ind(a, b, equal_var=False, alternative=args.alternative)
        interval = test.confidence_interval()
        d = cohens_d(first, second)
        return result(
            db,
            input_table,
            COLUMNS,
            (
                "Welch t-test",
                "средние",
                test.statistic,
                test.pvalue,
                test.df,
                name_a,
                name_b,
                len(a),
                len(b),
                a.mean(),
                b.mean(),
                a.mean() - b.mean(),
                finite(interval.low),
                finite(interval.high),
                d,
                magnitude(d, COHEN_D),
            ),
        )
