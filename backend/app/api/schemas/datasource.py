"""Pydantic-схемы источников данных."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from app.core.data.ingest import DescribeProgress
from app.core.data.overview import DISPLAY_NAME_MAX_CHARS, key_columns, starter_questions
from app.core.data.profiling import TableProfile, profile_warnings
from app.models.enrichment import ColumnEnrichment


class DatasourceCreate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    kind: Literal["postgres", "clickhouse"]
    dsn: str
    db_schema: str | None = Field(default=None, alias="schema")
    # Документ-описание таблиц (README, словарь колонок): из него в паспорт
    # попадут названия и описания колонок.
    description: str | None = None


# Виды колонок профиля (profiling.classify) в порядке строки карточки.
COLUMN_KINDS = ("numeric", "identifier", "temporal", "text", "bool", "other")


class StageTokens(BaseModel):
    """Токены этапа; пока вызов LLM идёт (live), completion_tokens — оценка по кускам стрима."""

    prompt_tokens: int = 0
    completion_tokens: int = 0
    live: bool = False


class DescribeError(BaseModel):
    """Что не удалось: этап, причина (ingest.DescribeProgress) и сколько колонок не разобрано."""

    stage: Literal["columns", "summary"]
    reason: Literal["unavailable", "unparsed", "error"]
    columns: int | None = None


class DescribeProgressOut(BaseModel):
    """Ход фонового описания таблицы для карточки (#285).

    elapsed_ms — сколько идёт текущий этап; total_ms — от подключения (или
    повтора) до конца описания, пока идёт — до сейчас; stage_ms — сколько
    длились законченные этапы columns и summary; columns_done из columns_total —
    колонки, обработанные переносом описания (0 из 0 — перенос не начинался
    или не нужен); tokens — промпт и ответ LLM по этапам columns и summary.
    """

    stage: Literal["queued", "columns", "summary", "done"]
    elapsed_ms: int
    total_ms: int = 0
    stage_ms: dict[str, int] = Field(default_factory=dict)
    columns_done: int = 0
    columns_total: int = 0
    tokens: dict[str, StageTokens] = Field(default_factory=dict)
    error: DescribeError | None = None

    @classmethod
    def from_progress(cls, progress: DescribeProgress | None) -> "DescribeProgressOut | None":
        if progress is None:
            return None
        error = None
        if progress.error is not None:
            stage, reason, columns = progress.error
            error = DescribeError(stage=stage, reason=reason, columns=columns)
        return cls(
            stage=progress.stage,
            elapsed_ms=progress.elapsed_ms(),
            total_ms=progress.total_ms(),
            stage_ms=dict(progress.stage_ms),
            columns_done=progress.columns_done,
            columns_total=progress.columns_total,
            tokens={
                stage: StageTokens(prompt_tokens=prompt, completion_tokens=completion, live=live)
                for stage, (prompt, completion, live) in list(progress.tokens.items())
            },
            error=error,
        )


class ColumnNote(BaseModel):
    """Название и описание колонки, перенесённые в паспорт из документа или комментария."""

    column: str
    title: str | None = None
    description: str | None = None


class TableBrief(BaseModel):
    """Сводка паспорта таблицы для карточки на фронте.

    table — имя таблицы в DuckDB для SQL; display_name — название для
    пользователя (его или от LLM), None — названия ещё нет.
    """

    table: str
    display_name: str | None = None
    rows: int
    columns: int
    period_from: str | None = None
    period_to: str | None = None
    description_status: Literal["none", "pending", "ready", "failed"] = "none"
    summary: str | None = None
    # Описание строится в фоне: фронт перезапрашивает сводку только пока True.
    summary_pending: bool = False
    warnings: list[str] = Field(default_factory=list)
    entities: list[str] = Field(default_factory=list)
    metrics: list[str] = Field(default_factory=list)
    suggested_questions: list[str] = Field(default_factory=list)
    # Сколько колонок каждого вида (COLUMN_KINDS), виды без колонок не входят.
    column_kinds: dict[str, int] = Field(default_factory=dict)
    # Колонки, у которых в паспорте уже есть название или описание.
    column_notes: list[ColumnNote] = Field(default_factory=list)
    # Ход фонового описания; None — с перезапуска таблицу не описывали.
    progress: DescribeProgressOut | None = None

    @classmethod
    def from_profile(
        cls,
        profile: TableProfile,
        description_status: str,
        warnings: list[str],
        summary: str | None = None,
        display_name: str | None = None,
        enrichment: list[ColumnEnrichment] | None = None,
    ) -> "TableBrief":
        """Период — min_date/max_date первой temporal-колонки профиля.

        warnings — что исправил загрузчик, за ними флаги качества профиля (profile_warnings).
        Сущности, метрики и подсказки к вопросам — из профиля и названий колонок, без LLM.
        """
        temporal = profile.temporal_column()
        enrichment = enrichment or []
        entities, metrics = key_columns(profile, enrichment)
        kinds = [column.kind for column in profile.columns]
        return cls(
            table=profile.table,
            display_name=display_name,
            rows=profile.row_count,
            columns=profile.column_count,
            period_from=None if temporal is None else iso(temporal.min_date),
            period_to=None if temporal is None else iso(temporal.max_date),
            description_status=description_status,
            summary=summary,
            warnings=warnings + profile_warnings(profile),
            entities=entities,
            metrics=metrics,
            suggested_questions=starter_questions(profile, enrichment),
            column_kinds={kind: kinds.count(kind) for kind in COLUMN_KINDS if kind in kinds},
            column_notes=[
                ColumnNote(column=row.column, title=row.title, description=row.description)
                for row in enrichment
                if row.title or row.description
            ],
        )


class TableRename(BaseModel):
    """Тело PATCH /api/datasources/tables/{table}: название таблицы от пользователя."""

    display_name: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=DISPLAY_NAME_MAX_CHARS),
    ]


def iso(value: object) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


class DatasourceOut(BaseModel):
    datasource_id: str
    kind: Literal["csv", "postgres", "clickhouse"]
    tables: list[str]
    profiles: list[TableBrief] = Field(default_factory=list)
