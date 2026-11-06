/**
 * Типы источников данных (дубль контракта backend/app/api/schemas/datasource.py).
 */
import type { DashboardEvent } from "@/types/chat";

export type DbKind = "postgres" | "clickhouse";

export type DescriptionStatus = "none" | "pending" | "ready" | "failed";

/** Этап фонового описания таблицы: в очереди → колонки из документа → описание таблицы → готово. */
export type DescribeStage = "queued" | "columns" | "summary" | "done";

export interface StageTokens {
  prompt_tokens: number;
  /** Пока live — оценка по пришедшим кускам ответа модели. */
  completion_tokens: number;
  /** Вызов модели на этом этапе ещё идёт. */
  live: boolean;
}

/**
 * Что не удалось: unavailable — модель недоступна, unparsed — модель не разобрала
 * документ по columns колонкам, error — иной сбой.
 */
export interface DescribeError {
  stage: "columns" | "summary";
  reason: "unavailable" | "unparsed" | "error";
  columns?: number | null;
}

/** Ход фонового описания таблицы (#285). */
export interface DescribeProgress {
  stage: DescribeStage;
  /** Сколько идёт текущий этап на момент ответа. */
  elapsed_ms: number;
  /** От подключения (или повтора) до конца описания; пока идёт — до момента ответа. */
  total_ms: number;
  /** Сколько длились законченные этапы. */
  stage_ms: Partial<Record<"columns" | "summary", number>>;
  /** Колонки, обработанные переносом описания; 0 из 0 — перенос не начинался. */
  columns_done: number;
  columns_total: number;
  /** Токены по этапам columns и summary: пока модель пишет — живая оценка, в конце — точные. */
  tokens: Partial<Record<"columns" | "summary", StageTokens>>;
  error?: DescribeError | null;
}

/** Название и описание колонки, перенесённые в паспорт. */
export interface ColumnNote {
  column: string;
  title?: string | null;
  description?: string | null;
}

/** Сводка паспорта таблицы для карточки (TableBrief). */
export interface TableBrief {
  /** Имя таблицы в DuckDB: для SQL и запросов к API. */
  table: string;
  /** Название для пользователя (его или от LLM); нет — показываем table. */
  display_name?: string | null;
  rows: number;
  columns: number;
  period_from?: string | null;
  period_to?: string | null;
  /** pending — описание колонок переносится в паспорт после ответа. */
  description_status: DescriptionStatus;
  summary?: string | null;
  /** Описание строится в фоне после подключения: сводку стоит перезапросить. */
  summary_pending?: boolean;
  /** Замечания о данных (исправления при загрузке и предупреждения профилировщика). */
  warnings: string[];
  /** Коды и категории — по названиям колонок из профиля. */
  entities?: string[];
  /** Числовые колонки. */
  metrics?: string[];
  /** Подсказки к первому вопросу по колонкам таблицы. */
  suggested_questions?: string[];
  /** Сколько колонок каждого вида: numeric, identifier, temporal, text, bool, other. */
  column_kinds?: Record<string, number>;
  /** Колонки, у которых уже есть название или описание из документа. */
  column_notes?: ColumnNote[];
  /** Ход фонового описания; нет — с перезапуска бэкенда таблицу не описывали. */
  progress?: DescribeProgress | null;
}

export interface Datasource {
  datasource_id: string;
  kind: "csv" | DbKind;
  tables: string[];
  profiles?: TableBrief[];
  profile_summary?: string;
}

export interface DatasourceDbRequest {
  kind: DbKind;
  dsn: string;
  schema?: string;
  /** Документ-описание таблиц (README, словарь колонок). */
  description?: string;
}

export interface SessionCreatePayload {
  table: string;
  datasource_id?: string | null;
  title?: string | null;
}

/** Тело PATCH /api/sessions/{id}: хотя бы одно из полей (иначе 422). */
export interface SessionPatchPayload {
  table?: string;
  title?: string;
}

/** Воспоминание сессии (#197): выключенное не идёт в контекст хода. */
export interface MemoryItem {
  memory_id: string;
  text: string;
  /** "user" — просьба в чате или кнопка; позже — результаты исследования. */
  source: string;
  /** ISO 8601 в UTC. */
  created_at: string;
  enabled: boolean;
  /** Ход, в котором запись сделана из чата; у добавленной кнопкой — null. */
  turn_id: string | null;
}

/** Тело POST /api/sessions/{id}/memories (пустой текст — 422). */
export interface MemoryCreatePayload {
  text: string;
}

/** Тело PATCH /api/sessions/{id}/memories/{memory_id}. */
export interface MemoryPatchPayload {
  enabled: boolean;
}

/** Тело PATCH /api/memories/{memory_id} (F-13): хотя бы одно поле, иначе 422; текст другой записи — 409. */
export interface UserMemoryPatchPayload {
  text?: string;
  enabled?: boolean;
}

export interface SessionResponse {
  session_id: string;
  table: string | null;
  datasource_id?: string | null;
  title?: string | null;
  /** ISO 8601 в UTC; у старых сессий null. */
  created_at?: string | null;
  /** Сессия из ссылки другого пользователя (#249): в сайдбаре — папка «Импортированные». */
  imported?: boolean;
}

/** Ответ POST /api/sessions/import. */
export interface ImportedSession {
  session_id: string;
  title: string;
  /** Старый id дашборда -> новый. */
  dashboards: Record<string, string>;
  /** Таблица получателя, к которой привязана сессия; null — не нашлась. */
  table?: string | null;
  /** Нашлась ли таблица автора; null — в ссылке её нет. */
  check?: TableCheck | null;
}

/** Ответ импорта файла .session (#251): session — бандл и лента с новыми именами таблиц. */
export interface ImportedSessionFile extends ImportedSession {
  session: Record<string, unknown>;
}

/**
 * Таблица автора у получателя: found — привязана (bound); different — CSV с тем же
 * именем, но другими данными; missing — CSV нет; no_table — база подключена, таблицы
 * нет; not_connected — базы автора нет.
 */
export interface TableCheck {
  status: "found" | "different" | "missing" | "no_table" | "not_connected";
  kind: string;
  table: string;
  bound?: string | null;
  dsn?: string | null;
  /** Схема базы автора: для формы подключения. */
  db_schema?: string | null;
  file?: string | null;
}

/** Итог пересчёта рецепта (#250): графики по turn_id, дашборды, причины отказов. */
export interface ReplayResult {
  /** Таблица автора у получателя; без bound — пересчитывать не по чему. */
  check: TableCheck | null;
  charts: Record<string, { spec: Record<string, unknown>; result_table?: string | null }>;
  dashboards: DashboardEvent["data"][];
  /** turn_id или id плитки -> почему не пересчитан. */
  failed: Record<string, string>;
}
