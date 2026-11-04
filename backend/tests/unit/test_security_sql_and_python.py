"""Security and robust validation tests for SQL templating and Python execution.

Covers:
- Comments and string literals containing SQL keywords are not falsely blocked.
- Actual SQL injection attacks (DROP, ALTER, TRUNCATE, COPY, EXEC) are strictly blocked.
- Placeholder sanitization against semicolon, null bytes, and identifier evasion.
- List[column] validation: non-empty check and string type verification.
- Python AST security: blocking forbidden imports, builtins, and reflection exploits.
- Python execution in fallback mode uses safe dictionary scope.
"""

from __future__ import annotations

import ast

import pytest

from app.core.data.duckdb_manager import DuckDBManager
from app.core.tools.custom import (
    ArgumentDef,
    CustomTool,
    format_sql_template,
    validate_code_syntax,
    validate_safe_python_ast,
)


def test_sql_with_keywords_in_comments():
    """Comments containing DROP/ALTER/TRUNCATE should be safely stripped and allowed."""
    query_line_comment = "SELECT * FROM {input_table} -- DROP TABLE users\nWHERE id > 0"
    validate_code_syntax("sql", query_line_comment, [])

    query_block_comment = (
        "SELECT * FROM {input_table} /* ALTER TABLE users DROP COLUMN id */ WHERE id > 0"
    )
    validate_code_syntax("sql", query_block_comment, [])


def test_sql_with_keywords_in_string_literals():
    """String literals containing DROP/ALTER/TRUNCATE should not be falsely rejected."""
    query1 = "SELECT * FROM {input_table} WHERE status = 'DROP'"
    validate_code_syntax("sql", query1, [])

    query2 = "SELECT * FROM {input_table} WHERE action = 'TRUNCATE TABLE'"
    validate_code_syntax("sql", query2, [])

    query3 = "SELECT * FROM {input_table} WHERE note = 'GRANT ALL PRIVILEGES'"
    validate_code_syntax("sql", query3, [])


def test_actual_sql_injection_attempts_blocked():
    """Genuine destructive SQL statements must be blocked."""
    injections = [
        "SELECT * FROM {input_table}; DROP TABLE orders",
        "SELECT * FROM {input_table}; ALTER TABLE users DROP COLUMN email",
        "SELECT * FROM {input_table}; TRUNCATE TABLE orders",
        "SELECT * FROM {input_table}; COPY orders TO '/tmp/pwn'",
        "SELECT * FROM {input_table}; EXEC xp_cmdshell('dir')",
        "INSERT INTO audit_log VALUES (1); SELECT * FROM {input_table}",
        "UPDATE users SET role = 'admin'; SELECT * FROM {input_table}",
        "DELETE FROM orders; SELECT * FROM {input_table}",
    ]
    for sql in injections:
        with pytest.raises(ValueError):
            validate_code_syntax("sql", sql, [])


def test_sql_placeholder_sanitization():
    """Identifiers injected into SQL templates are safely quoted or rejected."""
    template = "SELECT {col} FROM {input_table}"
    args_def = [ArgumentDef(name="col", type="column", description="Target column", required=True)]

    # 1. Identifier with semicolon and injection must be safely quoted as a column identifier
    rendered = format_sql_template(template, "my_table", {"col": "status; DROP TABLE x"}, args_def)
    assert '"status; DROP TABLE x"' in rendered
    assert "; DROP TABLE" not in rendered.replace('"status; DROP TABLE x"', "")

    # 2. Null byte in column name must raise ValueError
    with pytest.raises(ValueError, match="Invalid SQL identifier"):
        format_sql_template(template, "my_table", {"col": "status\x00injection"}, args_def)


def test_list_column_validation():
    """list[column] must reject empty lists and non-strings, and format safely."""
    template = "SELECT {cols} FROM {input_table}"
    args_def = [
        ArgumentDef(name="cols", type="list[column]", description="Columns list", required=True)
    ]

    # 1. Valid list of columns
    rendered = format_sql_template(
        template, "my_table", {"cols": ["id", "title", "price"]}, args_def
    )
    assert '"id", "title", "price"' in rendered

    # 2. Empty list must be rejected
    with pytest.raises(ValueError, match="не может быть пустым"):
        format_sql_template(template, "my_table", {"cols": []}, args_def)

    # 3. Non-list must format as single identifier
    rendered_single = format_sql_template(template, "my_table", {"cols": "single_col"}, args_def)
    assert '"single_col"' in rendered_single


def test_python_ast_security():
    """Python AST validator blocks malicious code patterns."""
    malicious_scripts = [
        "import os\nos.system('rm -rf /')",
        "import subprocess\nsubprocess.run(['ls'])",
        "import socket\nsocket.socket()",
        "f = open('/etc/passwd')\nresult = f.read()",
        "eval('1 + 1')",
        "exec('1 + 1')",
        "__import__('os').system('ls')",
        "result = object.__subclasses__()",
    ]
    for code in malicious_scripts:
        parsed = ast.parse(code)
        with pytest.raises(ValueError, match="(?i)запрещён"):
            validate_safe_python_ast(parsed)


def test_python_fallback_safe_execution(monkeypatch):
    """Python fallback executes valid pandas code using local_scope dict without string injection."""
    from app.config import settings

    monkeypatch.setattr(settings, "allow_unsafe_python_fallback", True)

    db = DuckDBManager(":memory:")
    with db.lock:
        db.execute("CREATE TABLE products (id INT, title VARCHAR, price DOUBLE)")
        db.execute("INSERT INTO products VALUES (1, 'A', 10.0), (2, 'B', 25.0)")

    tool = CustomTool(
        name="discount_calc",
        description="Apply discount",
        kind="transform",
        implementation_type="python",
        code="""
df['discounted'] = df['price'] * (1 - discount_rate)
result = df
""",
        arguments=[
            ArgumentDef(
                name="discount_rate", type="float", description="Discount rate", required=True
            )
        ],
    )

    with monkeypatch.context() as m:
        m.setattr("app.core.sandbox.wasm_runtime.WASMSandbox.available", lambda self: False)
        parsed = tool.parse_args(arguments={"discount_rate": 0.2})
        out_table = tool.execute(db, "products", parsed)

    res = db.query(f"SELECT discounted FROM {out_table} WHERE title = 'A'")
    assert res[0]["discounted"] == 8.0
