"""Unit tests for CustomTool and its validation logic."""

import tempfile

import pytest

from app.config import settings
from app.core.data.duckdb_manager import DuckDBManager
from app.core.tools.custom import (
    ArgumentDef,
    CustomTool,
    format_sql_template,
    make_custom_args_model,
    validate_code_syntax,
    validate_risk_confirmed,
    validate_tool_name,
)


def test_validate_tool_name_success():
    validate_tool_name("custom_margin")
    validate_tool_name("dept_kpi_123")
    validate_tool_name("my_metric")


def test_validate_tool_name_errors():
    with pytest.raises(ValueError, match="Некорректное имя"):
        validate_tool_name("123bad")
    with pytest.raises(ValueError, match="Некорректное имя"):
        validate_tool_name("Margin")  # uppercase
    with pytest.raises(ValueError, match="Некорректное имя"):
        validate_tool_name("a")  # too short
    with pytest.raises(ValueError, match="Некорректное имя"):
        validate_tool_name("invalid-name")  # dash instead of underscore
    with pytest.raises(ValueError, match="уже встроен в платформу"):
        validate_tool_name("aggregate")


def test_validate_risk_confirmed():
    validate_risk_confirmed(True)
    with pytest.raises(ValueError, match="Необходимо подтвердить понимание рисков"):
        validate_risk_confirmed(False)


def test_validate_code_syntax_empty():
    with pytest.raises(ValueError, match="не может быть пустым"):
        validate_code_syntax("sql", "   ")
    with pytest.raises(ValueError, match="не может быть пустым"):
        validate_code_syntax("python", "")


def test_validate_code_syntax_sql():
    # Valid SQL with input table
    validate_code_syntax("sql", "SELECT * FROM {input_table} WHERE id > 0")
    validate_code_syntax("sql", "SELECT * FROM $input_table")
    validate_code_syntax("sql", "WITH cte AS (SELECT * FROM {input_table}) SELECT * FROM cte")
    # 'DROP' inside string literal should NOT trigger forbidden error
    validate_code_syntax("sql", "SELECT * FROM {input_table} WHERE status = 'DROP'")

    # Missing input table
    with pytest.raises(ValueError, match="SQL-шаблон должен содержать плейсхолдер {input_table}"):
        validate_code_syntax("sql", "SELECT a, b FROM table1")
    with pytest.raises(ValueError, match="SQL-шаблон должен содержать плейсхолдер {input_table}"):
        validate_code_syntax("sql", "SELECT 1 + 1")

    # Multiple statements
    with pytest.raises(ValueError, match="множественные запросы через ';' запрещены"):
        validate_code_syntax("sql", "SELECT * FROM {input_table}; DROP TABLE orders;")

    # Non-SELECT/WITH statements
    with pytest.raises(ValueError, match="должен начинаться с SELECT или WITH"):
        validate_code_syntax("sql", "VALUES (1, 2) -- {input_table}")

    # Forbidden operations
    with pytest.raises(ValueError, match="Недопустимая операция 'UPDATE'"):
        validate_code_syntax("sql", "UPDATE {input_table} SET a = 1")
    with pytest.raises(ValueError, match="Недопустимая операция 'DROP'"):
        validate_code_syntax("sql", "SELECT * FROM {input_table} WHERE id IN (DROP TABLE x)")
    with pytest.raises(ValueError, match="Недопустимая операция 'ATTACH'"):
        validate_code_syntax("sql", "SELECT * FROM {input_table} WHERE id = (ATTACH 'db.duckdb')")


def test_validate_code_syntax_python():
    validate_code_syntax("python", "df['margin'] = df['a'] - df['b']\nresult = df")
    with pytest.raises(ValueError, match="Синтаксическая ошибка в коде Python"):
        validate_code_syntax("python", "def broken_func(:\n    pass")
    # Unknown implementation type exits without error (branch 258->exit)
    validate_code_syntax("custom_unknown", "any code")


def test_validate_safe_python_ast_security():
    # Allowed imports (branches 213->211, 215->213, 222->211)
    validate_code_syntax("python", "import math\nresult = df")
    validate_code_syntax("python", "from math import sqrt\nresult = df")

    # Relative import without module (branch 220->211)
    import ast

    from app.core.tools.custom import validate_safe_python_ast

    relative_ast = ast.parse("from . import helper")
    validate_safe_python_ast(relative_ast)

    # Block dangerous imports
    with pytest.raises(ValueError, match="Импорт модуля 'os' запрещён"):
        validate_code_syntax("python", "import os\nresult = df")
    with pytest.raises(ValueError, match="Импорт модуля 'sys' запрещён"):
        validate_code_syntax("python", "import sys\nresult = df")
    with pytest.raises(ValueError, match="запрещён в пользовательском коде"):
        validate_code_syntax("python", "from subprocess import run\nresult = df")
    with pytest.raises(ValueError, match="Импорт модуля 'shutil' запрещён"):
        validate_code_syntax("python", "import shutil\nresult = df")

    # Block dangerous calls
    with pytest.raises(ValueError, match="Вызов функции 'eval\\(\\)' запрещён"):
        validate_code_syntax("python", "eval('1+1')\nresult = df")
    with pytest.raises(ValueError, match="Вызов функции 'exec\\(\\)' запрещён"):
        validate_code_syntax("python", "exec('1+1')\nresult = df")
    with pytest.raises(ValueError, match="Вызов функции 'open\\(\\)' запрещён"):
        validate_code_syntax("python", "open('/etc/passwd')\nresult = df")
    with pytest.raises(ValueError, match="Вызов функции '__import__\\(\\)' запрещён"):
        validate_code_syntax("python", "__import__('os')\nresult = df")

    # Block dangerous attributes
    with pytest.raises(
        ValueError, match="Доступ к специальному атрибуту '__subclasses__' запрещён"
    ):
        validate_code_syntax("python", "x = ().__class__.__subclasses__()\nresult = df")
    with pytest.raises(ValueError, match="Доступ к специальному атрибуту '__globals__' запрещён"):
        validate_code_syntax("python", "x = func.__globals__\nresult = df")


def test_argument_def_validations():
    # Valid argument def
    arg = ArgumentDef(name="valid_name", type="int", default=42)
    assert arg.name == "valid_name"

    # Invalid names
    with pytest.raises(ValueError, match="должно быть валидным идентификатором Python"):
        ArgumentDef(name="123bad", type="int")
    with pytest.raises(ValueError, match="должно быть валидным идентификатором Python"):
        ArgumentDef(name="foo-bar", type="int")

    # Python keyword names
    with pytest.raises(ValueError, match="не быть ключевым словом"):
        ArgumentDef(name="def", type="str")
    with pytest.raises(ValueError, match="не быть ключевым словом"):
        ArgumentDef(name="class", type="str")
    with pytest.raises(ValueError, match="не быть ключевым словом"):
        ArgumentDef(name="import", type="str")

    # Type mismatch in default
    with pytest.raises(
        ValueError, match="Дефолтное значение для типа 'int' должно быть целым числом"
    ):
        ArgumentDef(name="val", type="int", default="not an int")
    with pytest.raises(ValueError, match="Дефолтное значение для типа 'float' должно быть числом"):
        ArgumentDef(name="val", type="float", default="not a float")
    with pytest.raises(
        ValueError, match="Дефолтное значение для типа 'bool' должно быть True/False"
    ):
        ArgumentDef(name="val", type="bool", default="not a bool")
    with pytest.raises(ValueError, match="Дефолтное значение для типа 'str' должно быть строкой"):
        ArgumentDef(name="val", type="str", default=123)
    with pytest.raises(
        ValueError, match="Дефолтное значение для 'list\\[column\\]' должно быть списком"
    ):
        ArgumentDef(name="val", type="list[column]", default="col1")

    # Valid list[column] default (branch 148->154)
    arg_list = ArgumentDef(name="cols", type="list[column]", default=["col_a", "col_b"])
    assert arg_list.default == ["col_a", "col_b"]


def test_make_custom_args_model():
    args_def = [
        ArgumentDef(name="col_a", type="column", description="First col", required=True),
        ArgumentDef(name="cols", type="list[column]", description="Cols list", required=True),
        ArgumentDef(
            name="threshold", type="float", description="Threshold", required=False, default=0.5
        ),
        ArgumentDef(name="limit", type="int", description="Limit", required=False, default=10),
        ArgumentDef(
            name="active", type="bool", description="Active flag", required=False, default=True
        ),
        ArgumentDef(name="label", type="str", description="Label", required=False, default="test"),
    ]
    Model = make_custom_args_model("test_tool", args_def)
    parsed = Model(col_a="revenue", cols=["a", "b"])
    assert parsed.col_a == "revenue"
    assert parsed.cols == ["a", "b"]
    assert parsed.threshold == 0.5
    assert parsed.limit == 10
    assert parsed.active is True
    assert parsed.label == "test"


def test_make_custom_args_model_duplicate_names():
    with pytest.raises(ValueError, match="должны быть уникальными"):
        make_custom_args_model(
            "dup_tool",
            [
                ArgumentDef(name="col", type="column"),
                ArgumentDef(name="col", type="column"),
            ],
        )


def test_format_sql_template():
    args_def = [
        ArgumentDef(name="col_a", type="column"),
        ArgumentDef(name="cols", type="list[column]"),
        ArgumentDef(name="num", type="float"),
        ArgumentDef(name="flag", type="bool"),
        ArgumentDef(name="text", type="str"),
        ArgumentDef(name="null_val", type="str"),
    ]
    args_dict = {
        "col_a": "revenue",
        "cols": ["cat", "region"],
        "num": 42.5,
        "flag": True,
        "text": "O'Reilly",
        "null_val": None,
    }
    template = (
        "SELECT {col_a}, {cols}, {num}, {flag}, {text}, {null_val} "
        "FROM {input_table} WHERE $col_a IS NOT NULL"
    )
    res = format_sql_template(template, "sales_data", args_dict, args_def)
    assert '"sales_data"' in res
    assert '"revenue"' in res
    assert '"cat", "region"' in res
    assert "42.5" in res
    assert "TRUE" in res
    assert "'O''Reilly'" in res
    assert "NULL" in res


def test_format_sql_template_substring_safety_and_unknown_placeholders():
    # Substring collision test: {cat} vs {category}
    args_def = [
        ArgumentDef(name="category", type="column"),
        ArgumentDef(name="cat", type="column"),
    ]
    args_dict = {
        "category": "big_category",
        "cat": "small_cat",
    }
    template = "SELECT {category}, {cat}, $category, $cat FROM {input_table}"
    res = format_sql_template(template, "items", args_dict, args_def)
    assert '"big_category", "small_cat", "big_category", "small_cat"' in res

    # Unknown placeholder test
    with pytest.raises(ValueError, match="незаполненные или неизвестные плейсхолдеры"):
        format_sql_template("SELECT {unknown_field} FROM {input_table}", "items", {}, [])

    # Empty list[column] test
    with pytest.raises(
        ValueError, match="Список колонок для аргумента 'cols' не может быть пустым"
    ):
        format_sql_template(
            "SELECT {cols} FROM {input_table}",
            "items",
            {"cols": []},
            [ArgumentDef(name="cols", type="list[column]")],
        )


def test_custom_tool_sql_execution():
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE orders (id INT, revenue DOUBLE, cost DOUBLE)")
    db.execute("INSERT INTO orders VALUES (1, 100.0, 80.0), (2, 200.0, 150.0)")

    tool = CustomTool(
        name="dept_margin",
        description="Рассчитать маржинальность",
        implementation_type="sql",
        code="SELECT *, ({rev} - {cost}) / {rev} AS margin FROM {input_table}",
        arguments=[
            ArgumentDef(name="rev", type="column", required=True),
            ArgumentDef(name="cost", type="column", required=True),
        ],
    )
    assert tool.is_custom is True
    assert tool.enabled() is True
    assert "margin" in tool.describe()

    res_table = tool.run(db, "orders", rev="revenue", cost="cost")
    assert res_table.startswith("temp_result_v")

    rows = db.query(f"SELECT * FROM {res_table} ORDER BY id")
    assert len(rows) == 2
    assert pytest.approx(rows[0]["margin"], 0.001) == 0.2
    assert pytest.approx(rows[1]["margin"], 0.001) == 0.25


def test_custom_tool_python_blocked_without_sandbox(monkeypatch):
    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", False)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE metrics (val INT)")

    tool = CustomTool(
        name="blocked_py",
        description="Blocked without sandbox",
        implementation_type="python",
        code="result = df",
        arguments=[],
    )
    with pytest.raises(RuntimeError, match="Изолированная песочница WASM недоступна"):
        tool.run(db, "metrics")


def test_custom_tool_python_execution_fallback(monkeypatch):
    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", True)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE metrics (val INT)")
    db.execute("INSERT INTO metrics VALUES (10), (20), (30)")

    py_code = """
df['val_sq'] = df['val'] ** 2
result = df
"""
    tool = CustomTool(
        name="square_metric",
        description="Возвести значения в квадрат",
        implementation_type="python",
        code=py_code,
        arguments=[],
    )
    res_table = tool.run(db, "metrics")
    rows = db.query(f"SELECT * FROM {res_table} ORDER BY val")
    assert len(rows) == 3
    assert rows[0]["val_sq"] == 100
    assert rows[2]["val_sq"] == 900


def test_custom_tool_python_scalar_result(monkeypatch):
    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", True)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE test_data (x INT)")
    db.execute("INSERT INTO test_data VALUES (1), (2), (3)")

    tool = CustomTool(
        name="sum_all",
        description="Сумма всех значений",
        implementation_type="python",
        code="result = int(df['x'].sum())",
        arguments=[],
    )
    res_table = tool.run(db, "test_data")
    rows = db.query(f"SELECT * FROM {res_table}")
    assert len(rows) == 1
    assert rows[0]["value"] == 6


def test_custom_tool_python_empty_result_error(monkeypatch):
    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", True)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE test_data (x INT)")

    tool = CustomTool(
        name="no_result_tool",
        description="Тест отсутствия result",
        implementation_type="python",
        code="a = 1 + 1",
        arguments=[],
    )
    with pytest.raises(ValueError, match="должен присвоить результат переменной 'result'"):
        tool.run(db, "test_data")


def test_custom_tool_python_with_sandbox(monkeypatch):
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE test_data (x INT)")
    db.execute("INSERT INTO test_data VALUES (5)")

    class FakeSandbox:
        def available(self):
            return True

        from contextlib import contextmanager

        @contextmanager
        def workspace(self):
            with tempfile.TemporaryDirectory() as tmpdir:
                from pathlib import Path

                p = Path(tmpdir)
                # Create result.csv
                (p / "result.csv").write_text("x,res\n5,25\n")
                yield p

        def run(self, code, workdir):
            pass

    monkeypatch.setattr("app.core.tools.custom.WASMSandbox", FakeSandbox)

    tool = CustomTool(
        name="sandbox_tool",
        description="Тест песочницы",
        implementation_type="python",
        code="result = df",
        arguments=[ArgumentDef(name="mult", type="int", default=2)],
    )
    res_table = tool.run(db, "test_data", mult=5)
    rows = db.query(f"SELECT * FROM {res_table}")
    assert len(rows) == 1
    assert rows[0]["res"] == 25


def test_custom_tool_enable_toggle():
    tool = CustomTool(
        name="toggle_tool",
        description="Test toggle",
        code="SELECT * FROM {input_table}",
        arguments=[],
    )
    assert tool.enabled() is True
    tool.set_enabled(False)
    assert tool.enabled() is False


def test_custom_tool_unknown_implementation():
    tool = CustomTool(
        name="unknown_tool",
        description="Unknown",
        code="",
        implementation_type="ruby",  # type: ignore
        arguments=[],
    )
    db = DuckDBManager(":memory:")
    with pytest.raises(ValueError, match="Неизвестный тип реализации"):
        tool.execute(db, "table", tool.parse_args())


def test_format_sql_template_list_column_single_str():
    args_def = [ArgumentDef(name="cols", type="list[column]")]
    res = format_sql_template(
        "SELECT {cols} FROM {input_table}", "tab", {"cols": "single_col"}, args_def
    )
    assert '"single_col"' in res


def test_custom_tool_python_list_and_empty_results(monkeypatch):
    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", True)
    monkeypatch.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)
    db = DuckDBManager(":memory:")
    db.execute("CREATE TABLE test_data (x INT)")
    db.execute("INSERT INTO test_data VALUES (1)")

    # 1. result is list of dicts
    tool_list = CustomTool(
        name="list_tool",
        description="Test list result",
        implementation_type="python",
        code="result = [{'val': 100}, {'val': 200}]",
        arguments=[],
    )
    res_table = tool_list.run(db, "test_data")
    assert len(db.query(f"SELECT * FROM {res_table}")) == 2

    # 2. result is empty list
    tool_empty = CustomTool(
        name="empty_tool",
        description="Test empty result",
        implementation_type="python",
        code="result = []",
        arguments=[],
    )
    res_empty = tool_empty.run(db, "test_data")
    rows = db.query(f"SELECT * FROM {res_empty}")
    assert len(rows) == 1
    assert rows[0]["result"] == "empty"


def test_tool_registry_is_registered():
    from app.core.tools.registry import tool_registry

    assert tool_registry.is_registered("aggregate") is True
    assert tool_registry.is_registered("definitely_not_registered_xyz") is False
