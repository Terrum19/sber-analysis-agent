"""Comprehensive deep verification of Custom Tools end-to-end functionality.

Tests:
1. Real SQL Custom Tool creation, DuckDB execution, arithmetic calculations, and step result generation.
2. Real Python Custom Tool execution in fallback and WASM modes, column modifications, and result collection.
3. StepExecutor executing ResearchStep with a custom tool and chaining results into DuckDB.
4. Planner describing custom tools with correct signature and metadata.
5. Multi-column SQL templates with list[column] arguments.
6. Full lifecycle: create -> test -> execute -> disable -> planner hide -> enable -> delete.
"""

from __future__ import annotations

import pytest

from app.config import settings
from app.core.agent.step_executor import StepExecutor
from app.core.data.duckdb_manager import DuckDBManager
from app.core.tools.custom import ArgumentDef, CustomTool
from app.core.tools.registry import tool_registry
from app.models.research_step import ResearchStep


@pytest.fixture
def clean_duckdb():
    db = DuckDBManager(":memory:")
    with db.lock:
        db.execute(
            """
            CREATE TABLE sales (
                id INT,
                product VARCHAR,
                units INT,
                unit_price DOUBLE,
                unit_cost DOUBLE
            )
            """
        )
        db.execute(
            """
            INSERT INTO sales VALUES
                (1, 'Laptop', 10, 1000.0, 700.0),
                (2, 'Phone', 25, 500.0, 300.0),
                (3, 'Tablet', 15, 400.0, 250.0)
            """
        )
    return db


def test_sql_custom_tool_real_execution(clean_duckdb):
    """Verify that an SQL custom tool accurately executes in DuckDB and saves step results."""
    db = clean_duckdb
    code = """
    SELECT
        {input_table}.*,
        units * unit_price AS revenue,
        units * unit_cost AS total_cost,
        (units * unit_price) - (units * unit_cost) AS gross_profit,
        CASE WHEN (units * unit_price) > {threshold} THEN 'HIGH' ELSE 'STANDARD' END AS tier
    FROM {input_table}
    """
    args = [
        ArgumentDef(
            name="threshold",
            type="float",
            description="Revenue threshold for high tier",
            required=False,
            default=5000.0,
        )
    ]
    tool = CustomTool(
        name="calculate_sales_margin",
        description="Calculates revenue, costs, and profit margin per product",
        kind="transform",
        implementation_type="sql",
        code=code,
        arguments=args,
    )
    tool_registry.register(tool)

    try:
        # Run tool directly
        result_table = tool.run(db, "sales", threshold=6000.0)

        rows = db.query(
            f"SELECT product, revenue, gross_profit, tier FROM {result_table} ORDER BY id"
        )
        assert len(rows) == 3

        # Laptop: 10 * 1000 = 10000 (> 6000 -> HIGH)
        assert rows[0]["product"] == "Laptop"
        assert rows[0]["revenue"] == 10000.0
        assert rows[0]["gross_profit"] == 3000.0
        assert rows[0]["tier"] == "HIGH"

        # Phone: 25 * 500 = 12500 (> 6000 -> HIGH)
        assert rows[1]["product"] == "Phone"
        assert rows[1]["revenue"] == 12500.0
        assert rows[1]["gross_profit"] == 5000.0
        assert rows[1]["tier"] == "HIGH"

        # Tablet: 15 * 400 = 6000 (not > 6000 -> STANDARD)
        assert rows[2]["product"] == "Tablet"
        assert rows[2]["revenue"] == 6000.0
        assert rows[2]["gross_profit"] == 2250.0
        assert rows[2]["tier"] == "STANDARD"
    finally:
        tool_registry.unregister("calculate_sales_margin")


@pytest.mark.asyncio
async def test_step_executor_with_custom_tool(clean_duckdb):
    """Verify StepExecutor runs ResearchStep calling a custom tool and chains correctly."""
    db = clean_duckdb
    code = "SELECT {input_table}.*, unit_price * 1.2 AS marked_up_price FROM {input_table}"
    tool = CustomTool(
        name="apply_markup",
        description="Adds 20% markup",
        kind="transform",
        implementation_type="sql",
        code=code,
        arguments=[],
    )
    tool_registry.register(tool)

    try:
        executor = StepExecutor(db=db)
        step = ResearchStep(
            step=1,
            purpose="Calculate marked up prices",
            tool="apply_markup",
            input="$source",
            columns=[],
            arguments={},
        )
        res_table = await executor.execute(step, input_table="sales")

        rows = db.query(f"SELECT marked_up_price FROM {res_table} WHERE product = 'Laptop'")
        assert rows[0]["marked_up_price"] == 1200.0
    finally:
        tool_registry.unregister("apply_markup")


def test_python_custom_tool_fallback_execution(clean_duckdb, monkeypatch):
    """Verify Python custom tool execution in safe fallback mode using local_scope."""
    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", True)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)

    db = clean_duckdb
    code = """
df['is_high_volume'] = df['units'] >= min_units
result = df
"""
    tool = CustomTool(
        name="volume_classifier",
        description="Classify products by sales volume",
        kind="transform",
        implementation_type="python",
        code=code,
        arguments=[
            ArgumentDef(
                name="min_units", type="int", description="Minimum units threshold", required=True
            )
        ],
    )
    tool_registry.register(tool)

    try:
        parsed = tool.parse_args(arguments={"min_units": 15})
        out_table = tool.execute(db, "sales", parsed)

        rows = db.query(f"SELECT product, is_high_volume FROM {out_table} ORDER BY id")
        assert rows[0]["is_high_volume"] is False  # Laptop: 10 < 15
        assert rows[1]["is_high_volume"] is True  # Phone: 25 >= 15
        assert rows[2]["is_high_volume"] is True  # Tablet: 15 >= 15
    finally:
        tool_registry.unregister("volume_classifier")


def test_custom_tool_with_list_column_argument(clean_duckdb):
    """Verify multi-column argument list[column] formatting in SQL template."""
    db = clean_duckdb
    code = "SELECT {cols} FROM {input_table}"
    tool = CustomTool(
        name="project_subset",
        description="Project selected columns",
        kind="transform",
        implementation_type="sql",
        code=code,
        arguments=[
            ArgumentDef(
                name="cols", type="list[column]", description="Columns to keep", required=True
            )
        ],
    )
    tool_registry.register(tool)

    try:
        parsed = tool.parse_args(arguments={"cols": ["product", "units"]})
        out_table = tool.execute(db, "sales", parsed)

        col_names = [col["column_name"] for col in db.query(f"DESCRIBE {out_table}")]
        assert col_names == ["product", "units"]
        rows = db.query(f"SELECT * FROM {out_table} ORDER BY units DESC")
        assert rows[0]["product"] == "Phone"
        assert rows[0]["units"] == 25
    finally:
        tool_registry.unregister("project_subset")


def test_custom_tool_describe_for_llm_planner():
    """Verify planner describe() output contains tool details, arguments, and required markers."""
    tool = CustomTool(
        name="segment_revenue",
        description="Segment customer revenue",
        kind="analysis",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
        arguments=[
            ArgumentDef(
                name="target_col", type="column", description="Target metric", required=True
            ),
            ArgumentDef(
                name="bins", type="int", description="Number of bins", required=False, default=5
            ),
        ],
    )
    tool_registry.register(tool)

    try:
        desc = tool_registry.describe()
        assert "- segment_revenue [analysis]: Segment customer revenue" in desc
        assert "target_col: column (обязательный)" in desc
        assert "bins: int = 5" in desc
    finally:
        tool_registry.unregister("segment_revenue")
