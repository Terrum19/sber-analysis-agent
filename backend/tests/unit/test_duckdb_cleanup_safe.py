"""Tests for safe DuckDB temporary table cleanup.

Covers:
- Tables referenced by active sessions or dashboard tiles are preserved.
- Orphaned temporary tables (temp_*, _temp_*) are safely dropped.
- Permanent data tables (e.g. orders, users) are never touched.
- Empty cleanup returns appropriate count (0) and user-facing message.
"""

from __future__ import annotations

from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.routes import system
from app.core.data.duckdb_manager import DuckDBManager


@pytest.fixture
def cleanup_test_app():
    db = DuckDBManager(":memory:")
    app = FastAPI()
    app.include_router(system.router, prefix="/api/system")
    app.dependency_overrides[system._get_db] = lambda: db

    client = TestClient(app)
    yield client, db


def test_clean_temp_tables_preserves_active_and_dashboard_tables(cleanup_test_app):
    """Temporary tables referenced by active sessions or dashboards must not be dropped."""
    client, db = cleanup_test_app

    # Create test tables in duckdb
    with db.lock:
        db.execute("CREATE TABLE orders (id INT, amount DOUBLE)")
        db.execute("CREATE TABLE temp_orphan_1 (id INT)")
        db.execute("CREATE TABLE _temp_orphan_2 (id INT)")
        db.execute("CREATE TABLE temp_active_session (id INT)")
        db.execute("CREATE TABLE temp_dashboard_tile (id INT)")

    # Mock collect_keep to simulate active session and dashboard references
    protected_tables = {"temp_active_session", "temp_dashboard_tile"}
    with patch("app.api.routes.system.collect_keep", return_value=protected_tables):
        resp = client.post("/api/system/clean-temp-tables")

    assert resp.status_code == 200
    data = resp.json()
    assert data["dropped_count"] == 2
    assert "Успешно удалено 2 временных таблиц" in data["message"]

    # Verify tables in database
    existing_tables = {
        r["table_name"]
        for r in db.query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'"
        )
    }

    assert "orders" in existing_tables
    assert "temp_active_session" in existing_tables
    assert "temp_dashboard_tile" in existing_tables
    assert "temp_orphan_1" not in existing_tables
    assert "_temp_orphan_2" not in existing_tables


def test_clean_temp_tables_when_nothing_to_clean(cleanup_test_app):
    """When no temporary tables exist, cleanup returns 0 dropped and informational message."""
    client, db = cleanup_test_app

    with db.lock:
        db.execute("CREATE TABLE users (id INT, name VARCHAR)")

    with patch("app.api.routes.system.collect_keep", return_value=set()):
        resp = client.post("/api/system/clean-temp-tables")

    assert resp.status_code == 200
    data = resp.json()
    assert data["dropped_count"] == 0
    assert data["message"] == "Временные таблицы отсутствуют"

    existing_tables = {
        r["table_name"]
        for r in db.query(
            "SELECT table_name FROM information_schema.tables WHERE table_schema = 'main'"
        )
    }
    assert "users" in existing_tables
