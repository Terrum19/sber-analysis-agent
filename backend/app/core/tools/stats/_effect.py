"""Размер эффекта для тестов сравнения групп (A-32, #295).

p-значение отвечает «случайна ли разница», размер эффекта — «велика ли она».
На больших выборках крошечный сдвиг даёт p < 0,05, поэтому тесты возвращают
обе вещи, а ``effect_magnitude`` словами — чтобы вывод не путал одно с другим.
"""

import math

import numpy as np

# Пороги по модулю меры: малый, средний, большой.
COHEN_D = (0.2, 0.5, 0.8)
# Cliff's delta = rank-biserial для Манна-Уитни (Romano et al., 2006).
RANK_BISERIAL = (0.147, 0.33, 0.474)
ETA_SQUARED = (0.01, 0.06, 0.14)
# Cohen's w при одной степени свободы меньшего измерения; для V Крамера делится на sqrt(k-1).
CRAMERS_V = (0.1, 0.3, 0.5)

LABELS = ("пренебрежимый", "малый", "средний", "большой")


def magnitude(value: float | None, thresholds: tuple[float, float, float]) -> str | None:
    """Словесная величина эффекта по модулю меры."""
    if value is None or not math.isfinite(value):
        return None
    size = abs(value)
    level = sum(size >= threshold for threshold in thresholds)
    return LABELS[level]


def finite(value: float) -> float | None:
    value = float(value)
    return value if math.isfinite(value) else None


def cohens_d(first: list[float], second: list[float]) -> float | None:
    """(mean_a − mean_b) / объединённое стандартное отклонение."""
    a, b = np.asarray(first), np.asarray(second)
    pooled = ((len(a) - 1) * a.var(ddof=1) + (len(b) - 1) * b.var(ddof=1)) / (len(a) + len(b) - 2)
    if pooled <= 0:
        return None
    return finite((a.mean() - b.mean()) / math.sqrt(pooled))


def cohens_dz(differences: list[float]) -> float | None:
    """Парный d: средняя разница / её стандартное отклонение."""
    d = np.asarray(differences)
    spread = d.std(ddof=1)
    if spread <= 0:
        return None
    return finite(d.mean() / spread)


def rank_biserial(u_statistic: float, n_a: int, n_b: int) -> float | None:
    """2U/(n_a·n_b) − 1 для U первой выборки: > 0 — значения a обычно больше."""
    if not n_a or not n_b:
        return None
    return finite(2 * u_statistic / (n_a * n_b) - 1)


def eta_squared(groups: list[list[float]]) -> float | None:
    """Доля разброса, объяснённая группами: SS_between / SS_total."""
    everything = np.concatenate([np.asarray(group) for group in groups])
    total = float(((everything - everything.mean()) ** 2).sum())
    if total <= 0:
        return None
    between = sum(len(group) * (np.mean(group) - everything.mean()) ** 2 for group in groups)
    return finite(between / total)


def cramers_v(chi2: float, n: int, rows: int, columns: int) -> float | None:
    k = min(rows, columns)
    if n <= 0 or k < 2:
        return None
    return finite(math.sqrt(chi2 / (n * (k - 1))))


def cramers_v_magnitude(value: float | None, rows: int, columns: int) -> str | None:
    k = max(min(rows, columns), 2)
    scale = math.sqrt(k - 1)
    return magnitude(value, tuple(threshold / scale for threshold in CRAMERS_V))
