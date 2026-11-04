"""Unit tests for /api/tools endpoints."""

import tempfile
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.deps import get_db
from app.api.routes import tools
from app.core.data.duckdb_manager import DuckDBManager
from app.core.tools.custom import ArgumentDef
from app.core.tools.registry import tool_registry
from app.core.tools.store import CustomToolRecord, CustomToolStore


@pytest.fixture
def test_app_client():
    with tempfile.TemporaryDirectory() as tmpdir:
        sqlite_file = Path(tmpdir) / "test_api.sqlite"
        store = CustomToolStore(str(sqlite_file))
        db = DuckDBManager(":memory:")

        # Create demo table in duckdb
        db.execute("CREATE TABLE products (id INT, title VARCHAR, price DOUBLE, cost DOUBLE)")
        db.execute(
            "INSERT INTO products VALUES (1, 'Widget', 100.0, 60.0), (2, 'Gadget', 200.0, 150.0)"
        )

        app = FastAPI()
        app.include_router(tools.router, prefix="/api/tools")
        app.dependency_overrides[tools._get_store] = lambda: store
        app.dependency_overrides[get_db] = lambda: db

        client = TestClient(app)
        yield client, store, db

        # Cleanup registry of any custom tools added during test
        for tool_name in list(tool_registry.all_tools().keys()):
            if tool_name not in tools.BUILTIN_TOOL_NAMES:
                tool_registry.unregister(tool_name)


def test_list_tools(test_app_client):
    client, store, _ = test_app_client

    # Add one custom tool to store and registry
    rec = CustomToolRecord(
        name="custom_list_test",
        description="A custom tool for listing test",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    store.create(rec)
    tool_registry.register(rec.to_tool())

    resp = client.get("/api/tools")
    assert resp.status_code == 200
    data = resp.json()
    assert isinstance(data, list)

    custom_items = [t for t in data if t["is_custom"]]
    builtin_items = [t for t in data if not t["is_custom"]]

    assert len(custom_items) >= 1
    assert any(t["name"] == "custom_list_test" for t in custom_items)
    assert len(builtin_items) > 10
    assert any(t["name"] == "aggregate" for t in builtin_items)


def test_create_custom_tool_success_sql(test_app_client):
    client, _store, _db = test_app_client

    payload = {
        "name": "calc_margin_rate",
        "description": "Calculate margin percentage",
        "kind": "transform",
        "arguments": [
            {"name": "p_col", "type": "column", "description": "Price column", "required": True},
            {"name": "c_col", "type": "column", "description": "Cost column", "required": True},
        ],
        "return_type": "table",
        "implementation_type": "sql",
        "code": "SELECT *, ({p_col} - {c_col}) / {p_col} AS margin_pct FROM {input_table}",
        "risk_confirmed": True,
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 201
    created = resp.json()
    assert created["name"] == "calc_margin_rate"
    assert created["is_custom"] is True
    assert created["enabled"] is True

    # Tool is immediately registered without restart
    tool = tool_registry.get("calc_margin_rate")
    assert tool is not None
    assert tool.is_custom is True


def test_create_custom_tool_success_python(test_app_client):
    client, _store, _db = test_app_client

    payload = {
        "name": "calc_python_discount",
        "description": "Calculate discount via Python",
        "kind": "transform",
        "arguments": [
            {
                "name": "rate",
                "type": "float",
                "description": "Discount rate",
                "required": False,
                "default": 0.1,
            }
        ],
        "return_type": "table",
        "implementation_type": "python",
        "code": "df['discounted'] = df['price'] * (1 - rate)\nresult = df",
        "risk_confirmed": True,
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 201
    created = resp.json()
    assert created["name"] == "calc_python_discount"
    assert created["implementation_type"] == "python"

    tool = tool_registry.get("calc_python_discount")
    assert tool is not None


def test_create_custom_tool_risk_not_confirmed(test_app_client):
    client, _, _ = test_app_client

    payload = {
        "name": "unconfirmed_risk_tool",
        "description": "Testing missing risk",
        "implementation_type": "sql",
        "code": "SELECT 1",
        "risk_confirmed": False,
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 400
    assert "Необходимо подтвердить понимание рисков" in resp.json()["detail"]


def test_create_custom_tool_invalid_name_or_collision(test_app_client):
    client, _, _ = test_app_client

    # 1. Invalid name
    payload1 = {
        "name": "BadName",
        "description": "Invalid name",
        "implementation_type": "sql",
        "code": "SELECT 1",
        "risk_confirmed": True,
    }
    resp1 = client.post("/api/tools", json=payload1)
    assert resp1.status_code == 400
    assert "Некорректное имя" in resp1.json()["detail"]

    # 2. Collision with builtin tool
    payload2 = {
        "name": "aggregate",
        "description": "Collides with aggregate",
        "implementation_type": "sql",
        "code": "SELECT 1",
        "risk_confirmed": True,
    }
    resp2 = client.post("/api/tools", json=payload2)
    assert resp2.status_code == 400
    assert "уже встроен в платформу" in resp2.json()["detail"]


def test_create_custom_tool_duplicate_name(test_app_client):
    client, store, _ = test_app_client

    rec = CustomToolRecord(
        name="existing_tool",
        description="Existing",
        implementation_type="sql",
        code="SELECT 1",
    )
    store.create(rec)

    payload = {
        "name": "existing_tool",
        "description": "Duplicate",
        "implementation_type": "sql",
        "code": "SELECT 1",
        "risk_confirmed": True,
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 400
    assert "уже существует" in resp.json()["detail"]


def test_create_custom_tool_invalid_syntax(test_app_client):
    client, _, _ = test_app_client

    payload = {
        "name": "broken_code_tool",
        "description": "Broken syntax",
        "implementation_type": "python",
        "code": "for x in (:\n    pass",
        "risk_confirmed": True,
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 400
    assert "Синтаксическая ошибка" in resp.json()["detail"]


def test_create_custom_tool_with_test_table_validation(test_app_client):
    client, _, _ = test_app_client

    # 1. Non-existent table
    payload_bad_table = {
        "name": "test_table_tool_1",
        "description": "Test table not found",
        "implementation_type": "sql",
        "code": "SELECT * FROM {input_table}",
        "risk_confirmed": True,
        "test_table": "non_existent_table",
    }
    resp1 = client.post("/api/tools", json=payload_bad_table)
    assert resp1.status_code == 400
    assert "не найдена в базе данных" in resp1.json()["detail"]

    # 2. Execution error during test run
    payload_runtime_error = {
        "name": "test_table_tool_2",
        "description": "Runtime error on products",
        "implementation_type": "sql",
        "code": "SELECT nonexistent_column FROM {input_table}",
        "risk_confirmed": True,
        "test_table": "products",
    }
    resp2 = client.post("/api/tools", json=payload_runtime_error)
    assert resp2.status_code == 400
    assert "Тестовый прогон инструмента завершился ошибкой" in resp2.json()["detail"]

    # 3. Successful test run
    payload_success = {
        "name": "test_table_tool_3",
        "description": "Valid test on products",
        "implementation_type": "sql",
        "code": "SELECT id, price * 2 AS double_price FROM {input_table}",
        "risk_confirmed": True,
        "test_table": "products",
    }
    resp3 = client.post("/api/tools", json=payload_success)
    assert resp3.status_code == 201


def test_test_tool_endpoint(test_app_client):
    client, _, _ = test_app_client

    # 1. Success preview
    req_success = {
        "implementation_type": "sql",
        "code": "SELECT title, price FROM {input_table} WHERE price > 150",
        "table_name": "products",
        "arguments": [],
        "test_arguments": {},
    }
    resp1 = client.post("/api/tools/test", json=req_success)
    assert resp1.status_code == 200
    res1 = resp1.json()
    assert res1["success"] is True
    assert res1["columns"] == ["title", "price"]
    assert res1["total_rows"] == 1
    assert res1["preview"][0]["title"] == "Gadget"

    # 2. Syntax error
    req_syntax_err = {
        "implementation_type": "python",
        "code": "def func(:\n    pass",
        "table_name": "products",
    }
    resp2 = client.post("/api/tools/test", json=req_syntax_err)
    assert resp2.status_code == 200
    assert resp2.json()["success"] is False
    assert "Синтаксическая ошибка" in resp2.json()["error"]

    # 3. Table not found
    req_no_table = {
        "implementation_type": "sql",
        "code": "SELECT 1 FROM {input_table}",
        "table_name": "missing_tbl",
    }
    resp3 = client.post("/api/tools/test", json=req_no_table)
    assert resp3.status_code == 200
    assert resp3.json()["success"] is False
    assert "не найдена" in resp3.json()["error"]

    # 4. Execution failure
    req_exec_fail = {
        "implementation_type": "sql",
        "code": "SELECT nonexistent_col FROM {input_table}",
        "table_name": "products",
    }
    resp4 = client.post("/api/tools/test", json=req_exec_fail)
    assert resp4.status_code == 200
    assert resp4.json()["success"] is False
    assert "nonexistent_col" in resp4.json()["error"]


def test_patch_tool_and_toggle_enabled(test_app_client):
    client, store, _ = test_app_client

    # Create initial tool
    rec = CustomToolRecord(
        name="patch_target_tool",
        description="Initial desc",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
        enabled=True,
    )
    store.create(rec)
    tool_registry.register(rec.to_tool())

    assert tool_registry.get("patch_target_tool").enabled() is True

    # 1. Disable tool
    resp1 = client.patch("/api/tools/patch_target_tool", json={"enabled": False})
    assert resp1.status_code == 200
    assert resp1.json()["enabled"] is False

    # In registry, tool is disabled, so get() raises KeyError
    with pytest.raises(KeyError):
        tool_registry.get("patch_target_tool")
    assert "patch_target_tool" not in [t.name for t in tool_registry.planner_tools()]

    # 2. Enable tool again
    resp2 = client.patch("/api/tools/patch_target_tool", json={"enabled": True})
    assert resp2.status_code == 200
    assert resp2.json()["enabled"] is True
    assert tool_registry.get("patch_target_tool").enabled() is True
    assert "patch_target_tool" in [t.name for t in tool_registry.planner_tools()]

    # 3. Update description and code
    resp3 = client.patch(
        "/api/tools/patch_target_tool",
        json={
            "description": "Updated description",
            "code": "SELECT id, title FROM {input_table}",
            "arguments": [{"name": "extra", "type": "str", "required": False, "default": "val"}],
        },
    )
    assert resp3.status_code == 200
    updated_json = resp3.json()
    assert updated_json["description"] == "Updated description"
    assert updated_json["code"] == "SELECT id, title FROM {input_table}"
    assert len(updated_json["arguments"]) == 1

    # 4. Patch with syntax error
    resp_err = client.patch(
        "/api/tools/patch_target_tool",
        json={"code": "SELECT 1 + 1"},  # missing {input_table} / FROM
    )
    assert resp_err.status_code == 400

    # 5. Patch built-in tool parameters forbidden
    resp_builtin = client.patch("/api/tools/aggregate", json={"description": "New description"})
    assert resp_builtin.status_code == 400
    assert (
        "Встроенный инструмент" in resp_builtin.json()["detail"]
        or "Параметры" in resp_builtin.json()["detail"]
    )

    # 6. Patch 404
    resp_404 = client.patch("/api/tools/non_existent", json={"enabled": False})
    assert resp_404.status_code == 404


def test_delete_tool(test_app_client):
    client, store, _ = test_app_client

    rec = CustomToolRecord(
        name="delete_target_tool",
        description="To be deleted",
        implementation_type="sql",
        code="SELECT * FROM {input_table}",
    )
    store.create(rec)
    tool_registry.register(rec.to_tool())

    assert tool_registry.get_tool("delete_target_tool") is not None

    # 1. Delete custom tool
    resp1 = client.delete("/api/tools/delete_target_tool")
    assert resp1.status_code == 200
    assert resp1.json()["status"] == "deleted"

    # Verifies it's deleted from SQLite and registry
    assert store.get("delete_target_tool") is None
    assert tool_registry.get_tool("delete_target_tool") is None

    # 2. Delete non-existent (404)
    resp2 = client.delete("/api/tools/delete_target_tool")
    assert resp2.status_code == 404

    # 3. Delete built-in forbidden
    resp3 = client.delete("/api/tools/aggregate")
    assert resp3.status_code == 400
    assert "Встроенный инструмент" in resp3.json()["detail"]


def test_get_store_default():
    s = tools._get_store()
    assert isinstance(s, CustomToolStore)


def test_patch_tool_edge_cases(test_app_client, monkeypatch):
    client, store, _ = test_app_client

    rec = CustomToolRecord(
        name="edge_case_tool",
        description="Edge case desc",
        implementation_type="sql",
        code="SELECT 1",
    )
    store.create(rec)
    # Ensure it is NOT in tool_registry
    tool_registry.unregister("edge_case_tool")

    # 1. Patch when tool not in registry yet (hits line 342)
    resp = client.patch("/api/tools/edge_case_tool", json={"description": "Now registered"})
    assert resp.status_code == 200
    assert tool_registry.get_tool("edge_case_tool") is not None

    # 2. Patch when store.update returns None (hits line 325)
    monkeypatch.setattr(store, "update", lambda *args, **kwargs: None)
    resp_err = client.patch("/api/tools/edge_case_tool", json={"description": "Fails"})
    assert resp_err.status_code == 500

    # 3. Patch builtin tool with empty body (req.enabled is None, hits line 316->318)
    resp_builtin_noop = client.patch("/api/tools/aggregate", json={})
    assert resp_builtin_noop.status_code == 200
    assert resp_builtin_noop.json()["name"] == "aggregate"


def test_test_tool_cleans_up_temporary_tables(test_app_client):
    client, _, db = test_app_client
    req = {
        "implementation_type": "sql",
        "code": "SELECT title FROM {input_table}",
        "table_name": "products",
    }
    resp = client.post("/api/tools/test", json=req)
    assert resp.status_code == 200
    assert resp.json()["success"] is True

    # Check duckdb tables: no temp_result_ tables exist
    tables = [row["name"] for row in db.query("SHOW TABLES")]
    temp_tables = [t for t in tables if t.startswith("temp_result_")]
    assert len(temp_tables) == 0


def test_create_tool_test_table_cleans_up_temporary_tables(test_app_client):
    client, _, db = test_app_client
    payload = {
        "name": "cleanup_test_tool",
        "description": "Verify table cleanup",
        "implementation_type": "sql",
        "code": "SELECT id, title FROM {input_table}",
        "risk_confirmed": True,
        "test_table": "products",
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 201

    # Check duckdb tables: no temp_result_ tables exist
    tables = [row["name"] for row in db.query("SHOW TABLES")]
    temp_tables = [t for t in tables if t.startswith("temp_result_")]
    assert len(temp_tables) == 0


def test_patch_tool_argument_validation(test_app_client):
    client, store, _ = test_app_client
    rec = CustomToolRecord(
        name="patch_val_tool",
        description="Test validation",
        implementation_type="sql",
        code="SELECT {my_arg} FROM {input_table}",
        arguments=[ArgumentDef(name="my_arg", type="column")],
    )
    store.create(rec)
    tool_registry.register(rec.to_tool())

    # Try patching arguments with invalid name
    resp = client.patch(
        "/api/tools/patch_val_tool",
        json={"arguments": [{"name": "123bad", "type": "column"}]},
    )
    assert resp.status_code == 422

    # Duplicate argument names in patch
    resp_dup = client.patch(
        "/api/tools/patch_val_tool",
        json={
            "arguments": [
                {"name": "col_a", "type": "column"},
                {"name": "col_a", "type": "column"},
            ]
        },
    )
    assert resp_dup.status_code == 422

    # Arguments missing placeholder used in existing code
    resp_mismatch = client.patch(
        "/api/tools/patch_val_tool",
        json={"arguments": [{"name": "other_arg", "type": "column"}]},
    )
    assert resp_mismatch.status_code == 400
    assert "необъявленные аргументы" in resp_mismatch.json()["detail"]


def test_schema_argument_validation_and_defaults(test_app_client):
    client, _, _ = test_app_client

    # 1. Duplicate argument names on create
    resp_dup = client.post(
        "/api/tools",
        json={
            "name": "dup_args_tool",
            "description": "Dup",
            "implementation_type": "sql",
            "code": "SELECT * FROM {input_table}",
            "risk_confirmed": True,
            "arguments": [
                {"name": "x", "type": "int"},
                {"name": "x", "type": "int"},
            ],
        },
    )
    assert resp_dup.status_code == 422

    # 2. Type mismatch defaults
    mismatches = [
        ("int", "abc"),
        ("float", "xyz"),
        ("bool", "true_str"),
        ("str", 123),
        ("column", 123),
        ("list[column]", "not_a_list"),
        ("list[column]", [1, 2, 3]),
    ]
    for arg_type, bad_val in mismatches:
        resp_bad = client.post(
            "/api/tools",
            json={
                "name": "bad_arg_tool",
                "description": "Bad default",
                "implementation_type": "sql",
                "code": "SELECT * FROM {input_table}",
                "risk_confirmed": True,
                "arguments": [{"name": "col", "type": arg_type, "default": bad_val}],
            },
        )
        assert resp_bad.status_code == 422


def test_patch_builtin_tool_missing_from_registry(test_app_client, monkeypatch):
    client, _, _ = test_app_client
    monkeypatch.setattr(tool_registry, "get_tool", lambda name: None)
    resp = client.patch("/api/tools/aggregate", json={"enabled": False})
    assert resp.status_code == 404


def test_patch_builtin_alias_resolves_to_canonical(test_app_client):
    client, _, _ = test_app_client
    # Patch alias "funnel-drop-off" should resolve to canonical "funnel_drop_off"
    resp = client.patch("/api/tools/funnel-drop-off", json={"enabled": False})
    assert resp.status_code == 200
    assert resp.json()["name"] == "funnel_drop_off"
    assert resp.json()["enabled"] is False

    # Reset it back
    resp2 = client.patch("/api/tools/funnel_drop_off", json={"enabled": True})
    assert resp2.status_code == 200
    assert resp2.json()["enabled"] is True


def test_create_tool_race_condition_error(test_app_client, monkeypatch):
    client, store, _ = test_app_client
    from app.core.tools.store import ToolAlreadyExistsError

    # Simulate race where store.get passed, but store.create raised ToolAlreadyExistsError
    monkeypatch.setattr(
        store,
        "create",
        lambda *args, **kwargs: (_ for _ in ()).throw(ToolAlreadyExistsError("Race duplicate")),
    )

    resp = client.post(
        "/api/tools",
        json={
            "name": "race_tool",
            "description": "Race test",
            "implementation_type": "sql",
            "code": "SELECT * FROM {input_table}",
            "risk_confirmed": True,
        },
    )
    assert resp.status_code == 400
    assert "Race duplicate" in resp.json()["detail"]


def test_list_tools_returns_load_error(test_app_client):
    client, store, _ = test_app_client

    rec = CustomToolRecord(
        name="failed_load_tool",
        description="Load failed",
        implementation_type="python",
        code="def syntax_broken(:\n    pass",
    )
    store.create(rec)

    resp = client.get("/api/tools")
    assert resp.status_code == 200
    matched = [t for t in resp.json() if t["name"] == "failed_load_tool"]
    assert len(matched) == 1
    assert matched[0]["load_error"] is not None
    assert "Синтаксическая ошибка" in matched[0]["load_error"]


def test_create_custom_tool_drop_cleanup_exception(test_app_client):
    client, _, db = test_app_client
    orig_execute = db.execute

    def mock_execute(query, *args, **kwargs):
        if "DROP TABLE" in query:
            raise RuntimeError("simulated drop error")
        return orig_execute(query, *args, **kwargs)

    db.execute = mock_execute
    payload = {
        "name": "calc_margin_cleanup_test",
        "description": "Calculate margin",
        "kind": "transform",
        "implementation_type": "sql",
        "code": "SELECT * FROM {input_table}",
        "arguments": [],
        "test_first": True,
        "test_table": "products",
        "risk_confirmed": True,
    }
    resp = client.post("/api/tools", json=payload)
    assert resp.status_code == 201


def test_existing_tool_drop_cleanup_exception(test_app_client):
    client, _store, db = test_app_client
    orig_execute = db.execute

    def mock_execute(query, *args, **kwargs):
        if "DROP TABLE" in query:
            raise RuntimeError("simulated drop error")
        return orig_execute(query, *args, **kwargs)

    db.execute = mock_execute
    req = {
        "implementation_type": "sql",
        "code": "SELECT title, price FROM {input_table}",
        "table_name": "products",
        "arguments": [],
        "test_arguments": {},
    }
    resp = client.post("/api/tools/test", json=req)
    assert resp.status_code == 200
    assert resp.json()["success"] is True
