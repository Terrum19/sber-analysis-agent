"""Chi-square test of independence for two categorical columns."""

from scipy import stats

from app.core.tools.base import BaseTool, identifier
from app.core.tools.stats._args import TwoColumnsArgs
from app.core.tools.stats._common import result
from app.core.tools.stats._effect import cramers_v, cramers_v_magnitude

COLUMNS = "test, compares, statistic, p_value, degrees_of_freedom, n, cramers_v, effect_magnitude"


class ChiSquareTool(BaseTool):
    name = "chi_square"
    description = (
        "Хи-квадрат: связаны ли две категориальные колонки (statistic, p_value, "
        "degrees_of_freedom, n, cramers_v — сила связи 0..1, effect_magnitude — "
        "пренебрежимый/малый/средний/большой)"
    )
    kind = "analysis"
    Args = TwoColumnsArgs

    def execute(self, db, input_table: str, args: TwoColumnsArgs) -> str:
        first, second = identifier(args.column_a), identifier(args.column_b)
        rows = db.query(
            f"SELECT {first} AS first_value, {second} AS second_value "
            f"FROM {identifier(input_table)} "
            f"WHERE {first} IS NOT NULL AND {second} IS NOT NULL"
        )
        if not rows:
            return result(
                db,
                input_table,
                COLUMNS,
                ("chi-square", "связь категорий", None, None, None, 0, None, None),
            )
        table: dict[object, dict[object, int]] = {}
        for row in rows:
            table.setdefault(row["first_value"], {}).setdefault(row["second_value"], 0)
            table[row["first_value"]][row["second_value"]] += 1
        columns_ = sorted({value for row in table.values() for value in row})
        observed = [[row.get(column, 0) for column in columns_] for row in table.values()]
        test = stats.chi2_contingency(observed)
        # V Крамера — по статистике без поправки Йейтса: с поправкой V для 2×2 занижен.
        plain = stats.chi2_contingency(observed, correction=False).statistic
        effect = cramers_v(float(plain), len(rows), len(observed), len(columns_))
        return result(
            db,
            input_table,
            COLUMNS,
            (
                "chi-square",
                "связь категорий",
                test.statistic,
                test.pvalue,
                test.dof,
                len(rows),
                effect,
                cramers_v_magnitude(effect, len(observed), len(columns_)),
            ),
        )
