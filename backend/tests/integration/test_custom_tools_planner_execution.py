"""Integration tests for Custom Tools in planning, execution, and events."""

import pytest
from app.core.agent.orchestrator import _plan_event, _step_event
from app.core.agent.planner import StepPlanner, validate_plan
from app.core.agent.step_executor import StepExecutor
from app.core.data.duckdb_manager import DuckDBManager
from app.core.tools.custom import ArgumentDef, CustomTool
from app.core.tools.registry import tool_registry
from app.models.research_step import ResearchPlan, ResearchStep


@pytest.fixture
def clean_registry():
    yield
    # Cleanup any custom tools
    for name in list(tool_registry._tools.keys()):
        if getattr(tool_registry._tools[name], "is_custom", False):
            tool_registry.unregister(name)


@pytest.mark.asyncio
async def test_custom_tool_in_planner_and_executor(clean_registry):
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE deals (id INT, amount DOUBLE, margin_cost DOUBLE)")
    db.execute("INSERT INTO deals VALUES (1, 1000.0, 700.0), (2, 2000.0, 1200.0)")

    # 1. Register custom tool
    tool = CustomTool(
        name="department_margin_kpi",
        description="Рассчитать маржинальность сделок по правилам отдела",
        implementation_type="sql",
        code="SELECT *, ({amt} - {cost}) / {amt} AS net_margin FROM {input_table}",
        arguments=[
            ArgumentDef(name="amt", type="column", description="Amount col", required=True),
            ArgumentDef(name="cost", type="column", description="Cost col", required=True),
        ],
    )
    tool_registry.register(tool)

    # 2. Planner sees it in describe()
    descriptions = tool_registry.describe()
    assert "- department_margin_kpi [transform]:" in descriptions
    assert "arguments={amt: column (обязательный), cost: column (обязательный)}" in descriptions

    # 3. Plan validation recognizes the tool
    step = ResearchStep(
        step_id=0,
        tool="department_margin_kpi",
        input="$source",
        arguments={"amt": "amount", "cost": "margin_cost"},
        purpose="Рассчитать маржинальность",
    )
    plan = ResearchPlan(steps=[step])
    errors = validate_plan(plan, 0)
    assert errors == []

    # 4. StepExecutor executes the custom tool
    executor = StepExecutor(db=db)
    result_table = await executor.execute(step, input_table="deals", source_table="deals")
    assert result_table.startswith("temp_result_v")

    rows = db.query(f"SELECT * FROM {result_table} ORDER BY id")
    assert len(rows) == 2
    assert pytest.approx(rows[0]["net_margin"], 0.001) == 0.3
    assert pytest.approx(rows[1]["net_margin"], 0.001) == 0.4

    # 5. Events mark is_custom = True
    step_evt = _step_event(step, "finished")
    assert step_evt["data"]["is_custom"] is True
    assert step_evt["data"]["tool"] == "department_margin_kpi"

    plan_evt = _plan_event([step])
    assert plan_evt["data"]["steps"][0]["is_custom"] is True

    # 6. Disabling the tool hides it from planner and execution
    tool.set_enabled(False)
    assert "- department_margin_kpi" not in tool_registry.describe()

    with pytest.raises(KeyError):
        tool_registry.get("department_margin_kpi")

    # Step validation fails when tool is disabled
    disabled_errors = validate_plan(plan, 0)
    assert any("неизвестный инструмент" in err for err in disabled_errors)

    # Execution fails when tool is disabled
    with pytest.raises(ValueError, match="не зарегистрирован"):
        await executor.execute(step, input_table="deals", source_table="deals")
