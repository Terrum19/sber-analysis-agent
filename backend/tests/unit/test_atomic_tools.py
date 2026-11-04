"""Описания group_by и time_bucket называют выходные колонки так же, как SQL (A-26)."""

import pytest

from app.core.tools.sql.atomic import GroupByTool, TimeBucketTool, aggregate_alias


@pytest.mark.parametrize("tool", [GroupByTool, TimeBucketTool])
def test_description_names_match_aggregate_alias(tool):
    description = tool.description
    assert f"— {aggregate_alias('COUNT', None)}," in description
    for function, column in [("SUM", "price"), ("AVG", "points"), ("COUNT_DISTINCT", "user_id")]:
        assert aggregate_alias(function, column) in description
