"""Реестр инструментов: имя -> тул.

Центральная точка расширяемости: новый SQL-шаблон/стат-тест/TS-анализ
регистрируется здесь, оркестратор о нём не знает.
"""

from typing import Any

from app.config import settings
from app.core.llm.prompts.quality_rules import TOOL_HINTS
from app.core.tools.base import BaseTool
from app.core.tools.codegen import CodegenTool
from app.core.tools.domain.avg_order_value import AverageOrderValueTool
from app.core.tools.domain.conversion_funnel import ConversionFunnelTool
from app.core.tools.domain.product_performance import ProductPerformanceTool
from app.core.tools.domain.revenue_analysis import RevenueAnalysisTool
from app.core.tools.domain.seasonal_decompose import SeasonalDecomposeTool
from app.core.tools.domain.trend_analysis import TrendAnalysisTool
from app.core.tools.funnel.cohort_analysis import CohortAnalysisTool
from app.core.tools.funnel.funnel_drop_off import FunnelDropOffTool
from app.core.tools.funnel.funnel_steps import FunnelStepsTool
from app.core.tools.funnel.retention_matrix import RetentionMatrixTool
from app.core.tools.inspect_temp_table import InspectTempTableTool
from app.core.tools.read_history import ReadHistoryTool
from app.core.tools.sql.aggregate import AggregateTool
from app.core.tools.sql.atomic import (
    CreateColumnTool,
    FilterRowsTool,
    GroupByTool,
    JoinTablesTool,
    LeftJoinTablesTool,
    PivotTool,
    RenameColumnTool,
    SampleTool,
    SelectColumnsTool,
    SortLimitTool,
    TimeBucketTool,
    WindowMetricTool,
    WindowTool,
)
from app.core.tools.sql.join_related import JoinRelatedTool
from app.core.tools.sql.time_series import TimeSeriesTool
from app.core.tools.stats.anova_one_way import AnovaOneWayTool
from app.core.tools.stats.bootstrap_ci import BootstrapCITool
from app.core.tools.stats.bootstrap_corr import BootstrapCorrelationTool
from app.core.tools.stats.chi_square import ChiSquareTool
from app.core.tools.stats.correlation import CorrelationTool
from app.core.tools.stats.describe_stats import DescribeStatsTool
from app.core.tools.stats.detect_anomalies import DetectAnomaliesTool
from app.core.tools.stats.ks_test import KSTestTool
from app.core.tools.stats.linear_regression import LinearRegressionTool
from app.core.tools.stats.mann_whitney_u import MannWhitneyUTool
from app.core.tools.stats.pearson_corr import PearsonCorrelationTool
from app.core.tools.stats.power_analysis import PowerAnalysisTool
from app.core.tools.stats.search_categorical_values import SearchCategoricalValuesTool
from app.core.tools.stats.shapiro_wilk import ShapiroWilkTool
from app.core.tools.stats.spearman_corr import SpearmanCorrelationTool
from app.core.tools.stats.t_test_dep import PairedTTestTool
from app.core.tools.stats.t_test_ind import IndependentTTestTool
from app.core.tools.timeseries.forecast import ForecastTool
from app.core.tools.timeseries.lag_correlation import LagCorrelationTool
from app.core.tools.timeseries.period_compare import PeriodCompareTool
from app.core.tools.timeseries.seasonality import SeasonalityTool


class ToolRegistry:
    """Реестр тулов с диспетчеризацией по имени."""

    def __init__(self) -> None:
        self._tools: dict[str, BaseTool] = {}
        self._hidden: set[str] = set()
        self._aliases: dict[str, str] = {}
        self._synced_version: float = 0.0

    def register(self, tool: BaseTool, *, visible: bool = True) -> None:
        """Зарегистрировать тул под его именем.

        visible=False — тул исполним, но не показывается планировщику
        (дубли и совместимость со старыми планами).
        """
        self._tools[tool.name] = tool
        if visible:
            self._hidden.discard(tool.name)
        else:
            self._hidden.add(tool.name)

    def get(self, name: str) -> BaseTool:
        """Получить тул по имени (KeyError -> recovery/rephrase).

        Выключенный тул (enabled() = False) — как незарегистрированный.
        """
        tool = self._tools[name]
        if not tool.enabled():
            raise KeyError(name)
        return tool

    def register_alias(self, alias: str, tool_name: str) -> None:
        """Register an additional planner-facing name for an existing tool."""
        self._tools[alias] = self.get(tool_name)
        self._hidden.add(alias)
        self._aliases[alias] = tool_name

    def resolve_canonical_name(self, name: str) -> str:
        """Вернуть каноническое имя инструмента, если передан алиас."""
        tool = self._tools.get(name)
        if tool is not None and hasattr(tool, "name"):
            return tool.name
        return self._aliases.get(name, name)

    def canonical_builtin_names(self) -> frozenset[str]:
        """Канонические имена встроенных инструментов платформы (без алиасов)."""
        return frozenset(
            tool.name for name, tool in self._tools.items() if not getattr(tool, "is_custom", False)
        )

    def unregister(self, name: str) -> bool:
        """Удалить тул из реестра. Возвращает True, если тул был зарегистрирован."""
        existed = name in self._tools
        self._tools.pop(name, None)
        self._hidden.discard(name)
        self._aliases.pop(name, None)
        return existed

    def get_tool(self, name: str) -> BaseTool | None:
        """Получить инструмент по имени независимо от статуса enabled (None, если не найден)."""
        return self._tools.get(name)

    def is_hidden(self, name: str) -> bool:
        """Скрыт ли инструмент от планировщика."""
        return name in self._hidden

    def is_registered(self, name: str) -> bool:
        """Проверить, зарегистрирован ли тул под именем."""
        return name in self._tools

    def all_tools(self) -> dict[str, BaseTool]:
        """Все зарегистрированные инструменты."""
        return dict(self._tools)

    def sync_if_needed(self, tool_store: Any = None, system_store: Any = None) -> None:
        """Синхронизировать реестр инструментов с БД SQLite при обновлении версии в другом процессе."""
        from app.core.system.store import SystemSettingsStore
        from app.core.tools.store import CustomToolStore, load_custom_tools_into_registry

        sys_store = system_store or SystemSettingsStore()
        db_version = sys_store.get_tools_version()
        if db_version <= self._synced_version:
            return

        t_store = tool_store or CustomToolStore()
        sys_store.apply_to_runtime(registry=self)
        load_custom_tools_into_registry(t_store, registry=self)
        self._synced_version = db_version

    def planner_tools(self) -> list[BaseTool]:
        """Тулы, которые видит планировщик."""
        return [
            tool
            for name, tool in self._tools.items()
            if name not in self._hidden and tool.enabled()
        ]

    def describe(self) -> str:
        """Описания тулов для LLM (по одному на строку)."""
        hints = TOOL_HINTS if settings.agent_quality_fixes else {}
        return "\n".join(
            f"- {tool.describe()}{hints.get(tool.name, '')}" for tool in self.planner_tools()
        )


tool_registry = ToolRegistry()

for _tool in (
    SelectColumnsTool(),
    FilterRowsTool(),
    CreateColumnTool(),
    RenameColumnTool(),
    JoinTablesTool(),
    LeftJoinTablesTool(),
    JoinRelatedTool(),
    GroupByTool(),
    PivotTool(),
    TimeBucketTool(),
    SortLimitTool(),
    SampleTool(),
    WindowTool("lag", "LAG", "Значение из предыдущей строки (offset строк назад)"),
    WindowTool("lead", "LEAD", "Значение из следующей строки (offset строк вперёд)"),
    WindowMetricTool(),
    AggregateTool(),
    PearsonCorrelationTool(),
    SpearmanCorrelationTool(),
    LinearRegressionTool(),
    AnovaOneWayTool(),
    IndependentTTestTool(),
    PairedTTestTool(),
    MannWhitneyUTool(),
    PowerAnalysisTool(),
    DescribeStatsTool(),
    BootstrapCITool(),
    BootstrapCorrelationTool(),
    ChiSquareTool(),
    SearchCategoricalValuesTool(),
    InspectTempTableTool(),
    ReadHistoryTool(),
    KSTestTool(),
    ShapiroWilkTool(),
    ForecastTool(),
    SeasonalityTool(),
    PeriodCompareTool(),
    LagCorrelationTool(),
    DetectAnomaliesTool(),
    FunnelStepsTool(),
    FunnelDropOffTool(),
    CohortAnalysisTool(),
    RetentionMatrixTool(),
    RevenueAnalysisTool(),
    AverageOrderValueTool(),
    TrendAnalysisTool(),
    SeasonalDecomposeTool(),
    CodegenTool(),  # виден, только если CODEGEN_ENABLED и песочница установлена
):
    tool_registry.register(_tool)

# Дубли: исполняются для старых планов, но планировщику не показываются.
for _tool in (
    TimeSeriesTool(),  # = time_bucket(metric_column, function)
    CorrelationTool(),  # = pearson_corr без p-value
    ProductPerformanceTool(),  # = group_by с metrics
    ConversionFunnelTool(),  # = funnel_steps
):
    tool_registry.register(_tool, visible=False)

# Accept the spelling used in external research plans while keeping the
# Python-friendly canonical name available to callers.
tool_registry.register_alias("funnel-drop-off", "funnel_drop_off")

BUILTIN_TOOL_NAMES = frozenset(tool_registry._tools.keys())
