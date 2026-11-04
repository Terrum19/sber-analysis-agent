"""Unit tests for CustomToolStore and persistence in SQLite."""

import tempfile
from pathlib import Path

import pytest

from app.core.tools.custom import ArgumentDef
from app.core.tools.registry import tool_registry
from app.core.tools.store import (
    CustomToolRecord,
    CustomToolStore,
    load_custom_tools_into_registry,
)


@pytest.fixture
def temp_store():
    with tempfile.TemporaryDirectory() as tmpdir:
        db_path = Path(tmpdir) / "test_sessions.sqlite"
        store = CustomToolStore(str(db_path))
        yield store


def test_create_and_get_tool(temp_store: CustomToolStore):
    record = CustomToolRecord(
        name="sales_margin",
        description="Calculate sales margin",
        implementation_type="sql",
        code="SELECT *, ({rev} - {cost}) AS margin FROM {input_table}",
        arguments=[
            ArgumentDef(name="rev", type="column", required=True),
            ArgumentDef(name="cost", type="column", required=True),
        ],
    )
    saved = temp_store.create(record)
    assert saved.id.startswith("tool-")

    # Get by id
    by_id = temp_store.get(saved.id)
    assert by_id is not None
    assert by_id.name == "sales_margin"
    assert len(by_id.arguments) == 2
    assert by_id.enabled is True

    # Get by name
    by_name = temp_store.get("sales_margin")
    assert by_name is not None
    assert by_name.id == saved.id

    # Get non-existent
    assert temp_store.get("does_not_exist") is None


def test_list_tools(temp_store: CustomToolStore):
    assert len(temp_store.list()) == 0

    t1 = CustomToolRecord(
        name="tool_one",
        description="First tool",
        implementation_type="sql",
        code="SELECT 1",
    )
    t2 = CustomToolRecord(
        name="tool_two",
        description="Second tool",
        implementation_type="python",
        code="result = df",
    )
    temp_store.create(t1)
    temp_store.create(t2)

    tools = temp_store.list()
    assert len(tools) == 2
    names = {t.name for t in tools}
    assert names == {"tool_one", "tool_two"}


def test_update_tool(temp_store: CustomToolStore):
    record = CustomToolRecord(
        name="update_target",
        description="Original description",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
        arguments=[ArgumentDef(name="col", type="column")],
        enabled=True,
    )
    temp_store.create(record)

    # 1. Update description and enabled
    updated = temp_store.update(
        "update_target",
        {"description": "New description", "enabled": False},
    )
    assert updated is not None
    assert updated.description == "New description"
    assert updated.enabled is False

    # 2. Update arguments (both ArgumentDef and dicts) and code
    updated2 = temp_store.update(
        "update_target",
        {
            "code": "SELECT 100",
            "arguments": [
                {"name": "new_col", "type": "str", "required": False, "default": "x"},
                ArgumentDef(name="second_col", type="int", required=True),
            ],
            "kind": "analysis",
            "return_type": "scalar",
        },
    )
    assert updated2 is not None
    assert updated2.code == "SELECT 100"
    assert updated2.kind == "analysis"
    assert updated2.return_type == "scalar"
    assert len(updated2.arguments) == 2
    assert updated2.arguments[0].name == "new_col"
    assert updated2.arguments[1].name == "second_col"

    # 3. Update with empty/unallowed updates
    same = temp_store.update("update_target", {"unsupported_field": 123})
    assert same.description == "New description"

    # 4. Update non-existent tool
    assert temp_store.update("non_existent", {"description": "X"}) is None


def test_delete_tool(temp_store: CustomToolStore):
    record = CustomToolRecord(
        name="delete_target",
        description="To be deleted",
        implementation_type="sql",
        code="SELECT 1",
    )
    temp_store.create(record)
    assert temp_store.get("delete_target") is not None

    deleted = temp_store.delete("delete_target")
    assert deleted is True
    assert temp_store.get("delete_target") is None

    # Deleting again returns False
    assert temp_store.delete("delete_target") is False


def test_row_to_record_corrupt_json(temp_store: CustomToolStore):
    # Direct insert corrupt JSON into custom_tools
    with temp_store._transaction() as conn:
        conn.execute(
            """
            INSERT INTO custom_tools (
                id, name, description, kind, arguments_json,
                return_type, implementation_type, code, enabled,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "corrupt-id",
                "corrupt_tool",
                "Corrupt arguments JSON",
                "transform",
                "NOT_VALID_JSON{",
                "table",
                "sql",
                "SELECT 1",
                1,
                100.0,
                100.0,
            ),
        )

    rec = temp_store.get("corrupt_tool")
    assert rec is not None
    assert rec.arguments == []


def test_load_custom_tools_into_registry(temp_store: CustomToolStore):
    t = CustomToolRecord(
        name="autoload_tool",
        description="Test autoload",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    temp_store.create(t)

    loaded = load_custom_tools_into_registry(temp_store)
    assert len(loaded) == 1
    assert loaded[0].name == "autoload_tool"

    # Check it is in registry
    reg_tool = tool_registry.get("autoload_tool")
    assert reg_tool is not None
    assert reg_tool.is_custom is True

    # Cleanup
    tool_registry.unregister("autoload_tool")


def test_load_custom_tools_skips_builtin_collision_and_errors(temp_store: CustomToolStore):
    with temp_store._transaction() as conn:
        conn.execute(
            """
            INSERT INTO custom_tools (
                id, name, description, kind, arguments_json,
                return_type, implementation_type, code, enabled,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "tool-bad-1",
                "aggregate",  # builtin name collision
                "Collision",
                "transform",
                "[]",
                "table",
                "sql",
                "SELECT * FROM {input_table}",
                1,
                100.0,
                100.0,
            ),
        )
        conn.execute(
            """
            INSERT INTO custom_tools (
                id, name, description, kind, arguments_json,
                return_type, implementation_type, code, enabled,
                created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                "tool-bad-2",
                "invalid_sql_tool",
                "Invalid code syntax",
                "transform",
                "[]",
                "table",
                "sql",
                "DROP TABLE dangerous;",  # invalid forbidden sql
                1,
                100.0,
                100.0,
            ),
        )
    loaded = load_custom_tools_into_registry(temp_store)
    assert len(loaded) == 0
    from app.core.tools.store import get_tool_load_error

    assert get_tool_load_error("aggregate") is not None
    assert get_tool_load_error("invalid_sql_tool") is not None


def test_create_duplicate_tool_raises_tool_already_exists_error(temp_store: CustomToolStore):
    from app.core.tools.store import ToolAlreadyExistsError

    t1 = CustomToolRecord(
        name="unique_tool",
        description="First",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    temp_store.create(t1)

    t2 = CustomToolRecord(
        name="unique_tool",
        description="Duplicate",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    with pytest.raises(ToolAlreadyExistsError, match="уже существует"):
        temp_store.create(t2)
