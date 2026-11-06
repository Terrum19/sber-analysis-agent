"""Contract and schema alignment tests between backend Pydantic models and frontend TypeScript interfaces.

Verifies:
- All fields expected by frontend TypeScript interfaces exist in backend Pydantic schemas.
- JSON serialization/deserialization compatibility for tools and system settings.
- Bounds consistency (MIN_PLANNER_STEPS=3, MAX_PLANNER_STEPS=25).
- Argument types enum parity ('column', 'str', 'int', 'float', 'bool', 'list[column]').
"""

from __future__ import annotations

import json
from typing import get_args

import pytest

from app.api.schemas.system import (
    CleanTempResponse,
    PingLLMResponse,
    RuntimeConfigOut,
    RuntimeConfigUpdate,
    SandboxTestResponse,
)
from app.api.schemas.tools import (
    ArgumentDefSchema,
    CustomToolUpdateRequest,
    ToolItemOut,
)
from app.core.tools.custom import ArgumentType


def test_argument_def_types_parity():
    """ArgumentType in backend must strictly match ToolArgType in frontend."""
    expected_types = {"column", "str", "int", "float", "bool", "list[column]"}
    backend_types = set(get_args(ArgumentType))
    assert backend_types == expected_types

    # Ensure ArgumentDefSchema accepts all permitted types
    for arg_type in expected_types:
        arg = ArgumentDefSchema(
            name="test_col",
            type=arg_type,
            description="Test description",
            required=True,
        )
        assert arg.type == arg_type


def test_tool_item_contract_matches_frontend():
    """ToolItemOut schema matches frontend ToolItem interface."""
    data = {
        "name": "my_custom_tool",
        "description": "Custom analysis",
        "kind": "transform",
        "signature": "my_custom_tool(col: column)",
        "is_custom": True,
        "enabled": True,
        "implementation_type": "sql",
        "code": "SELECT {col} FROM {input_table}",
        "arguments": [
            {
                "name": "col",
                "type": "column",
                "description": "Target column",
                "required": True,
                "default": None,
            }
        ],
        "return_type": "table",
        "created_at": 1700000000.0,
        "updated_at": 1700000005.0,
        "load_error": None,
    }
    model = ToolItemOut.model_validate(data)
    dumped = json.loads(model.model_dump_json())

    # Every key in data is present in serialized output
    for key, val in data.items():
        assert key in dumped
        assert dumped[key] == val


def test_system_status_and_runtime_config_contract():
    """Verify system diagnostics and runtime config match frontend expectations."""
    # 1. CleanTempResponse
    clean_res = CleanTempResponse(dropped_count=5, message="Удалено 5 таблиц")
    assert clean_res.dropped_count == 5
    assert clean_res.message == "Удалено 5 таблиц"

    # 2. PingLLMResponse
    ping_res = PingLLMResponse(status="ok", latency_ms=42, model="qwen3", error=None)
    assert ping_res.status == "ok"
    assert ping_res.latency_ms == 42
    assert ping_res.model == "qwen3"

    # 3. SandboxTestResponse
    sb_res = SandboxTestResponse(
        status="ok", execution_time_ms=15, runtime="pyodide", memory_mb=512
    )
    assert sb_res.status == "ok"
    assert sb_res.runtime == "pyodide"
    assert sb_res.memory_mb == 512

    # 4. RuntimeConfigOut & RuntimeConfigUpdate
    runtime_cfg = RuntimeConfigOut(
        max_steps=12,
        llm_base_url="http://localhost:11434/v1",
        llm_model="llama3",
        llm_num_ctx=32768,
        embed_model="bge-m3",
        embed_base_url="",
    )
    assert runtime_cfg.max_steps == 12
    assert runtime_cfg.llm_num_ctx == 32768
    assert runtime_cfg.embed_model == "bge-m3"
    assert runtime_cfg.embed_base_url == ""

    update_in = RuntimeConfigUpdate(max_steps=15, llm_num_ctx=65536)
    assert update_in.max_steps == 15
    assert update_in.llm_num_ctx == 65536
    assert update_in.embed_model is None
    assert RuntimeConfigUpdate(embed_model="").embed_model == ""


def test_planner_steps_bounds():
    """Validate 3..25 bounds enforcement."""
    # Valid bounds
    cfg_min = RuntimeConfigUpdate(max_steps=3)
    assert cfg_min.max_steps == 3
    cfg_max = RuntimeConfigUpdate(max_steps=25)
    assert cfg_max.max_steps == 25

    # Out of bounds
    with pytest.raises(ValueError):
        RuntimeConfigUpdate(max_steps=2)
    with pytest.raises(ValueError):
        RuntimeConfigUpdate(max_steps=26)


def test_tool_patch_request_arguments_validator_none():
    """Verify CustomToolUpdateRequest validator handles arguments=None cleanly."""
    req = CustomToolUpdateRequest(arguments=None)
    assert req.arguments is None
    assert CustomToolUpdateRequest.validate_unique_arguments(None) is None
