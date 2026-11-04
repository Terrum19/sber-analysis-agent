"""Paired two-sample t-test tool."""

import numpy as np
from scipy import stats

from app.core.tools.base import BaseTool, Ident, ToolArgs
from app.core.tools.stats._args import Alternative
from app.core.tools.stats._common import paired_values, result
from app.core.tools.stats._effect import COHEN_D, cohens_dz, finite, magnitude

COLUMNS = (
    "test, compares, statistic, p_value, degrees_of_freedom, n, mean_before, mean_after, "
    "mean_diff, ci_low, ci_high, cohens_d, effect_magnitude"
)


class PairedTTestArgs(ToolArgs):
    column_before: Ident
    column_after: Ident
    alternative: Alternative = "two-sided"


class PairedTTestTool(BaseTool):
    name = "t_test_dep"
    description = (
        "Парный t-тест (до/после в одной строке) — сравнивает СРЕДНЕЕ парных разниц: "
        "statistic, p_value, n, mean_before/mean_after, mean_diff = before − after и её 95% ДИ "
        "(ci_low, ci_high), cohens_d (d_z) и effect_magnitude"
    )
    kind = "analysis"
    Args = PairedTTestArgs

    def execute(self, db, input_table: str, args: PairedTTestArgs) -> str:
        before, after = paired_values(db, input_table, args.column_before, args.column_after)
        if len(before) < 2:
            raise ValueError("Paired test requires at least two complete pairs")
        first, second = np.asarray(before), np.asarray(after)
        test = stats.ttest_rel(first, second, alternative=args.alternative)
        interval = test.confidence_interval()
        d = cohens_dz(list(first - second))
        return result(
            db,
            input_table,
            COLUMNS,
            (
                "paired t-test",
                "средние (парные разницы)",
                test.statistic,
                test.pvalue,
                test.df,
                len(before),
                first.mean(),
                second.mean(),
                (first - second).mean(),
                finite(interval.low),
                finite(interval.high),
                d,
                magnitude(d, COHEN_D),
            ),
        )
