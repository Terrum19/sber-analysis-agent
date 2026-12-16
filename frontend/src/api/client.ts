/**
 * Клиент бэкенда с поддержкой автономного Демо/Mock-режима.
 * Моки используются ТОЛЬКО если включён флаг NEXT_PUBLIC_USE_MOCKS=true
 * или установлен ключ localStorage.quaestor_force_mock="true".
 * При ошибках сети или бэкенда выбрасывается ApiError.
 */
import type { ChatStreamEvent, Clarification, ClarifyQuestion, DashboardIdea, ResultColumn } from "@/types/chat";
import type { LlmStatus } from "@/types/llm";
import type {
  Datasource,
  DatasourceDbRequest,
  ImportedSession,
  ImportedSessionFile,
  MemoryItem,
  ReplayResult,
  SessionResponse,
  TableBrief,
  UserMemoryPatchPayload,
} from "@/types/datasource";
import type { SessionBundle } from "@/lib/shareLink";
import type {
  DashboardConfig,
  DashboardCreatePayload,
  DashboardListItem,
  DashboardUpdatePayload,
} from "@/types/dashboard";
import type {
  CleanTempResponse,
  CreateToolPayload,
  PingLLMResponse,
  RuntimeConfig,
  SandboxTestResponse,
  SystemStatus,
  TestToolPayload,
  TestToolResponse,
  ToolItem,
  UpdateRuntimeConfigPayload,
  UpdateToolPayload,
} from "@/types/tools";
import {
  mockAttachCsv,
  mockAttachDb,
  mockBrief,
  mockCreateDashboard,
  mockCreateSession,
  mockClarify,
  mockDashboardIdeas,
  mockDeleteDashboard,
  mockFetchDashboard,
  mockFetchDashboards,
  mockListSessions,
  mockListTables,
  mockListUserMemories,
  mockAddUserMemory,
  mockPatchUserMemory,
  mockDeleteUserMemory,
  mockPatchSession,
  mockRenameSession,
  mockRecalculateDashboard,
  mockStepResult,
  mockStreamChat,
  mockUpdateDashboard,
} from "./mockData";
import { filenameFromDisposition } from "@/lib/download";
import { migrateStorageKey } from "@/lib/storageMigration";

const API = "/api";
const FORCE_MOCK_KEY = "quaestor_force_mock";
const LEGACY_FORCE_MOCK_KEY = "sber_force_mock";

export class ApiError extends Error {
  public status: number;
  public detail: string;

  constructor(status: number, detail: string) {
    super(`API Error ${status}: ${detail}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

async function parseApiError(res: Response): Promise<ApiError> {
  let detail = `HTTP ${res.status}`;
  try {
    const text = await res.text();
    if (text) {
      try {
        const body = JSON.parse(text);
        if (typeof body?.detail === "string") {
          detail = body.detail;
        } else if (body?.detail) {
          detail = JSON.stringify(body.detail);
        } else if (typeof body?.message === "string") {
          detail = body.message;
        } else {
          detail = text;
        }
      } catch {
        detail = text;
      }
    }
  } catch {
    // тело не удалось прочесть
  }
  return new ApiError(res.status, detail);
}

function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new ApiError(0, message);
}

export function isMockMode(): boolean {
  if (process.env.NEXT_PUBLIC_USE_MOCKS === "true") return true;
  if (typeof window !== "undefined") {
    try {
      migrateStorageKey(window.localStorage, LEGACY_FORCE_MOCK_KEY, FORCE_MOCK_KEY);
      return window.localStorage.getItem(FORCE_MOCK_KEY) === "true";
    } catch {
      return false;
    }
  }
  return false;
}

/** GET /api/llm/status: готова ли модель (скачивание и подготовку бэкенд делает сам). */
export async function getLlmStatus(): Promise<LlmStatus> {
  if (isMockMode()) {
    return { state: "ok", model: "mock" };
  }
  try {
    const res = await fetch(`${API}/llm/status`);
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as LlmStatus;
  } catch (err) {
    throw toApiError(err);
  }
}

export async function createSession(
  table: string,
  datasourceId?: string | null,
  title?: string | null,
): Promise<SessionResponse> {
  if (isMockMode()) {
    return mockCreateSession(table, datasourceId ?? undefined, title ?? undefined);
  }
  try {
    const res = await fetch(`${API}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        table,
        datasource_id: datasourceId ?? null,
        title: title ?? null,
      }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    const apiErr = toApiError(err);
    if (apiErr.status === 404) {
      apiErr.detail = "Таблица не найдена";
    }
    throw apiErr;
  }
}

export async function deleteSessionApi(sessionId: string): Promise<{ ok: boolean }> {
  if (isMockMode()) {
    return { ok: true };
  }
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}`, {
      method: "DELETE",
    });
    if (!res.ok) throw await parseApiError(res);
    return { ok: true };
  } catch (err) {
    throw toApiError(err);
  }
}

export async function patchSession(
  sessionId: string,
  table: string,
): Promise<SessionResponse> {
  if (isMockMode()) {
    return mockPatchSession(sessionId, table);
  }
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ table }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    const apiErr = toApiError(err);
    if (apiErr.status === 404) {
      apiErr.detail = "Таблица не найдена";
    }
    throw apiErr;
  }
}

export async function getSession(sessionId: string): Promise<SessionResponse> {
  if (isMockMode()) {
    return { session_id: sessionId, table: "mock_table" };
  }
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    const apiErr = toApiError(err);
    if (apiErr.status === 404) {
      apiErr.detail = "Сессия не найдена";
    }
    throw apiErr;
  }
}

/** GET /api/sessions/{id}/bundle: бандл сессии без ленты (#249), пароля в нём нет. */
export async function getSessionBundle(sessionId: string): Promise<SessionBundle> {
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}/bundle`);
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as SessionBundle;
  } catch (err) {
    throw toApiError(err);
  }
}

/** POST /api/sessions/import: новая сессия из бандла; 400 — текст ошибки для пользователя. */
export async function importSessionApi(bundle: SessionBundle): Promise<ImportedSession> {
  try {
    const res = await fetch(`${API}/sessions/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bundle),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as ImportedSession;
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * POST /api/sessions/{id}/export-file: файл .session — бандл, лента и итоговые
 * таблицы в parquet (#251); 413 — файл больше лимита импорта.
 */
export async function exportSessionFile(
  sessionId: string,
  body: { table: string | null; feed: unknown[] },
): Promise<Blob> {
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}/export-file`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.blob();
  } catch (err) {
    throw toApiError(err);
  }
}

/** POST /api/sessions/import-file: новая сессия из файла .session (#251); 400/413 — текст для пользователя. */
export async function importSessionFile(file: File): Promise<ImportedSessionFile> {
  const form = new FormData();
  form.append("file", file);
  try {
    const res = await fetch(`${API}/sessions/import-file`, { method: "POST", body: form });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as ImportedSessionFile;
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * POST /api/sessions/{id}/replay: пересчитать графики рецепта на данных получателя (#250).
 * charts — спеки графиков ленты по turn_id (без точек): тип и подписи автора.
 */
export async function replaySessionApi(
  sessionId: string,
  charts: Record<string, Record<string, unknown>>,
): Promise<ReplayResult> {
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}/replay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ charts }),
    });
    if (!res.ok) throw await parseApiError(res);
    return (await res.json()) as ReplayResult;
  } catch (err) {
    throw toApiError(err);
  }
}

/** PATCH /api/sessions/{id} {table}: сменить таблицу сессии (404 — «Таблица не найдена»). */
export const setSessionTable = patchSession;

/** PATCH /api/sessions/{id} {title}: переименовать сессию на бэкенде (404 — «Сессия не найдена»). */
export async function renameSessionApi(sessionId: string, title: string): Promise<SessionResponse> {
  if (isMockMode()) {
    return mockRenameSession(sessionId, title);
  }
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    const apiErr = toApiError(err);
    if (apiErr.status === 404) {
      apiErr.detail = "Сессия не найдена";
    }
    throw apiErr;
  }
}

/** Страница сессий (до SESSIONS_PAGE штук), недавно изменённые первыми. */
export const SESSIONS_PAGE = 30;

export async function listSessions(offset = 0): Promise<SessionResponse[]> {
  if (isMockMode()) {
    return mockListSessions(offset);
  }
  try {
    const res = await fetch(`${API}/sessions?offset=${offset}`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** GET /api/memories: воспоминания для всех сессий (F-13), включённые и выключенные, старые первыми. */
export async function listUserMemories(): Promise<MemoryItem[]> {
  if (isMockMode()) {
    return mockListUserMemories();
  }
  try {
    const res = await fetch(`${API}/memories`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** POST /api/memories {text}: тот же текст не дублируется, выключенная запись снова включается. */
export async function addUserMemory(text: string): Promise<MemoryItem> {
  if (isMockMode()) {
    return mockAddUserMemory(text);
  }
  try {
    const res = await fetch(`${API}/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** PATCH /api/memories/{id}: новый текст и/или флаг enabled (404 — нет записи, 409 — такой текст уже есть). */
export async function patchUserMemory(memoryId: string, payload: UserMemoryPatchPayload): Promise<MemoryItem> {
  if (isMockMode()) {
    return mockPatchUserMemory(memoryId, payload);
  }
  try {
    const res = await fetch(`${API}/memories/${encodeURIComponent(memoryId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** DELETE /api/memories/{id}: удалить запись (404 — её уже нет). */
export async function deleteUserMemory(memoryId: string): Promise<void> {
  if (isMockMode()) {
    return mockDeleteUserMemory(memoryId);
  }
  try {
    const res = await fetch(`${API}/memories/${encodeURIComponent(memoryId)}`, { method: "DELETE" });
    if (!res.ok) throw await parseApiError(res);
  } catch (err) {
    throw toApiError(err);
  }
}

/** Удаляет источник на бэкенде: его таблицы, паспорта и файлы (CSV) или подключение (БД). */
export async function deleteDatasourceApi(datasourceId: string): Promise<{ ok: boolean }> {
  if (isMockMode()) {
    return { ok: true };
  }
  try {
    const res = await fetch(`${API}/datasources/${encodeURIComponent(datasourceId)}`, {
      method: "DELETE",
    });
    if (!res.ok) throw await parseApiError(res);
    return { ok: true };
  } catch (err) {
    throw toApiError(err);
  }
}

/** Таблицы пользователя по алфавиту (CSV и PostgreSQL). */
export async function listTables(): Promise<string[]> {
  if (isMockMode()) {
    return mockListTables();
  }
  try {
    const res = await fetch(`${API}/datasources/tables`);
    if (!res.ok) throw await parseApiError(res);
    const body: Array<string | { table: string }> = await res.json();
    return body.map((item) => (typeof item === "string" ? item : item.table));
  } catch (err) {
    throw toApiError(err);
  }
}

/** Сводка паспорта таблицы: описание и название от LLM появляются в ней после подключения. */
export async function getTableBrief(table: string): Promise<TableBrief> {
  if (isMockMode()) {
    return mockBrief(table);
  }
  try {
    const res = await fetch(`${API}/datasources/tables/${encodeURIComponent(table)}`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * Описать таблицу заново: force=false — «Повторить» то, что не удалось, force=true —
 * «Описать заново» всё. 409 — описание ещё идёт или источник не найден.
 */
export async function retryDescribeTable(table: string, force = false): Promise<TableBrief> {
  if (isMockMode()) {
    return mockBrief(table);
  }
  try {
    const query = force ? "?force=true" : "";
    const res = await fetch(`${API}/datasources/tables/${encodeURIComponent(table)}/describe${query}`, { method: "POST" });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Документ-описание к подключённой таблице: бэкенд сохраняет его и описывает таблицу заново. */
export async function uploadTableDescription(table: string, file: File): Promise<TableBrief> {
  if (isMockMode()) {
    return mockBrief(table);
  }
  try {
    const body = new FormData();
    body.append("description", file);
    const res = await fetch(`${API}/datasources/tables/${encodeURIComponent(table)}/description`, { method: "POST", body });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** PATCH /api/datasources/tables/{table}: название таблицы для пользователя; имя в SQL прежнее. */
export async function renameTableApi(table: string, displayName: string): Promise<TableBrief> {
  if (isMockMode()) {
    return { ...mockBrief(table), display_name: displayName };
  }
  try {
    const res = await fetch(`${API}/datasources/tables/${encodeURIComponent(table)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ display_name: displayName }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * POST /api/sessions/{id}/dashboard-ideas: 4 варианта дашборда по таблице сессии (#224).
 * exclude — названия прежних вариантов: тогда приходят новые, их не повторяющие.
 * 404 — нет сессии, 409 — нет таблицы, 502 — модель не ответила.
 */
export async function fetchDashboardIdeas(sessionId: string, exclude: string[] = []): Promise<DashboardIdea[]> {
  if (isMockMode()) {
    return mockDashboardIdeas(exclude);
  }
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}/dashboard-ideas`, {
      method: "POST",
      ...(exclude.length > 0
        ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ exclude }) }
        : {}),
    });
    if (!res.ok) throw await parseApiError(res);
    const body: { ideas: DashboardIdea[] } = await res.json();
    return body.ideas;
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * POST /api/sessions/{id}/clarify: уточняющие вопросы глубокого исследования до начала хода (A-28).
 * enough_info — вопрос однозначен, ход запускается сразу.
 * 404 — нет сессии, 409 — нет таблицы, 502 — модель не ответила.
 */
export async function clarifyQuestions(
  sessionId: string,
  question: string,
  replyTo: string | null,
): Promise<{ enough_info: boolean; questions: ClarifyQuestion[] }> {
  if (isMockMode()) {
    return mockClarify(question);
  }
  try {
    const res = await fetch(`${API}/sessions/${encodeURIComponent(sessionId)}/clarify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, reply_to: replyTo }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Страница результата шага: GET /api/sessions/{id}/results/{table}. */
export interface StepResultPage {
  columns: ResultColumn[];
  rows: Record<string, unknown>[];
  /** Сколько строк в результате всего. */
  total: number;
}

/**
 * Строки результата шага temp_result_vN начиная с offset (#239).
 * 404 — результат чужой или удалён (рестарт): фронт оставляет превью из события.
 */
export async function getStepResult(
  sessionId: string,
  table: string,
  offset = 0,
  limit = 50,
): Promise<StepResultPage> {
  if (isMockMode()) {
    return mockStepResult(table, offset, limit);
  }
  try {
    const query = new URLSearchParams({ offset: String(offset), limit: String(limit) });
    const res = await fetch(
      `${API}/sessions/${encodeURIComponent(sessionId)}/results/${encodeURIComponent(table)}?${query}`,
    );
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Запрос хода в режиме дашборда; idea — выбранный вариант или null. */
export interface DashboardRequest {
  idea: DashboardIdea | null;
}

/**
 * Подписка на SSE-поток диалога; onEvent вызывается на каждое событие,
 * onClose — один раз, когда поток закончился, оборвался или был отменён.
 * replyTo — turn_id из события done: вопрос продолжает конкретный прошлый ход (#166).
 * dashboard — ход строит дашборд (mode: "dashboard", #224).
 * resumeTurn — turn_id остановленного хода: бэкенд продолжает его с чекпоинта.
 */
export function streamChat(
  sessionId: string,
  question: string,
  onEvent: (event: ChatStreamEvent) => void,
  onClose?: (error?: string, status?: number) => void,
  optionsOrRecoveryResponse?:
    | {
        recoveryResponse?: string;
        replyTo?: string | null;
        dashboard?: DashboardRequest;
        resumeTurn?: string;
        /** Режим «Проверка» (A-29): после ответа агент проверяет и при необходимости исправляет его. */
        verify?: boolean;
        /** Ответы на уточняющие вопросы глубокого исследования (A-28). */
        clarifications?: Clarification[];
      }
    | string,
): () => void {
  const options =
    typeof optionsOrRecoveryResponse === "string"
      ? { recoveryResponse: optionsOrRecoveryResponse }
      : optionsOrRecoveryResponse;

  if (isMockMode()) {
    return mockStreamChat(sessionId, question, onEvent, onClose, options);
  }

  const controller = new AbortController();

  (async () => {
    try {
      const res = await fetch(`${API}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          session_id: sessionId,
          question,
          recovery_response: options?.recoveryResponse ?? null,
          reply_to: options?.replyTo ?? null,
          mode: options?.dashboard ? "dashboard" : "chat",
          idea: options?.dashboard?.idea ?? null,
          resume_turn: options?.resumeTurn ?? null,
          verify: options?.verify ?? false,
          clarifications: options?.clarifications ?? null,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw await parseApiError(res);
      }

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      if (!reader) {
        throw new ApiError(res.status, "Empty response body");
      }
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          // SSE-комментарий (": ping" бэкенда) держит соединение, событием не является
          if (line.startsWith(":")) continue;
          const data = line.replace(/^data: /, "").trim();
          if (!data) continue;
          let event: ChatStreamEvent;
          try {
            event = JSON.parse(data) as ChatStreamEvent;
          } catch {
            continue;
          }
          onEvent(event);
        }
      }
      onClose?.();
    } catch (err: any) {
      if (controller.signal.aborted) {
        onClose?.();
        return;
      }
      const apiErr = toApiError(err);
      console.error("[QuaestorClient] Ошибка обращения к бэкенду:", apiErr);
      onClose?.(apiErr.detail || apiErr.message, apiErr.status);
    }
  })();

  return () => controller.abort();
}

/**
 * Загрузить один или несколько сырых CSV (multipart-поле files).
 * description — необязательный документ-описание данных в том же multipart.
 * onUpload — сколько процентов файлов передано: XMLHttpRequest, потому что fetch
 * не сообщает о ходе отправки. 100 — файлы переданы, бэкенд читает и профилирует таблицы.
 */
export async function attachCsv(
  files: File[],
  description?: File | null,
  onUpload?: (percent: number) => void,
): Promise<Datasource> {
  if (isMockMode()) {
    return mockAttachCsv(files);
  }
  const body = new FormData();
  for (const file of files) body.append("files", file);
  if (description) body.append("description", description);
  const res = await new Promise<Response>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API}/datasources/csv`);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onUpload?.(Math.min(100, Math.round((e.loaded / e.total) * 100)));
    };
    xhr.upload.onload = () => onUpload?.(100);
    xhr.onload = () => resolve(new Response(xhr.responseText, { status: xhr.status }));
    xhr.onerror = () => reject(new ApiError(0, "Network error"));
    xhr.send(body);
  });
  try {
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Подключить PostgreSQL / ClickHouse по DSN (только чтение). */
export async function attachDb(payload: DatasourceDbRequest): Promise<Datasource> {
  if (isMockMode()) {
    return mockAttachDb(payload.kind, payload.dsn);
  }
  try {
    const res = await fetch(`${API}/datasources/db`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: payload.kind,
        dsn: payload.dsn,
        schema: payload.schema || null,
        description: payload.description || null,
      }),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/* ========================================================================= */
/*                          API ДАШБОРДОВ                                     */
/* ========================================================================= */

export function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.status === 404;
}

/** Получить список дашбордов (всех или конкретной сессии). */
export async function fetchDashboards(
  sessionId?: string,
  signal?: AbortSignal,
): Promise<DashboardListItem[]> {
  if (isMockMode()) {
    return mockFetchDashboards(sessionId);
  }
  try {
    const url = sessionId
      ? `${API}/dashboards?session_id=${encodeURIComponent(sessionId)}`
      : `${API}/dashboards`;
    const res = await fetch(url, { signal });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Получить полный конфиг дашборда по ID. */
export async function fetchDashboard(id: string): Promise<DashboardConfig> {
  if (isMockMode()) {
    return mockFetchDashboard(id);
  }
  try {
    const res = await fetch(`${API}/dashboards/${id}`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Создать дашборд. */
export async function createDashboard(payload: DashboardCreatePayload): Promise<DashboardConfig> {
  if (isMockMode()) {
    return mockCreateDashboard(payload);
  }
  try {
    const res = await fetch(`${API}/dashboards`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Обновить заголовок, плитки или раскладку дашборда. */
export async function updateDashboard(
  id: string,
  payload: DashboardUpdatePayload,
): Promise<DashboardConfig> {
  if (isMockMode()) {
    return mockUpdateDashboard(id, payload);
  }
  try {
    const res = await fetch(`${API}/dashboards/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/** Удалить дашборд по ID. */
export async function deleteDashboard(id: string): Promise<{ ok: boolean }> {
  if (isMockMode()) {
    return mockDeleteDashboard(id);
  }
  try {
    const res = await fetch(`${API}/dashboards/${id}`, {
      method: "DELETE",
    });
    if (!res.ok) throw await parseApiError(res);
    if (res.status === 204 || res.headers.get("content-length") === "0") {
      return { ok: true };
    }
    const text = await res.text();
    if (!text) return { ok: true };
    try {
      return JSON.parse(text);
    } catch {
      return { ok: true };
    }
  } catch (err) {
    throw toApiError(err);
  }
}

/** Пересчитать снимки данных плиток дашборда. */
export async function recalculateDashboard(id: string): Promise<DashboardConfig> {
  if (isMockMode()) {
    return mockRecalculateDashboard(id);
  }
  try {
    const res = await fetch(`${API}/dashboards/${id}/recalculate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

/**
 * Спека плитки в другом виде по её же данным (data.values): бэкенд строит её
 * тем же построителем, что и график ответа. Без SQL и LLM, дашборд не нужен.
 */
export async function rebuildTileSpec(
  spec: Record<string, unknown>,
  chartType: string,
): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}/dashboards/tile-spec`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spec, chart_type: chartType }),
  });
  if (!res.ok) throw await parseApiError(res);
  return await res.json();
}

/** Правка готового графика (F-21): пустое поле — как построил агент. */
export interface TileEdit {
  x?: string;
  y?: string;
  color?: string;
  sort_by?: "value" | "label";
  sort_order?: "ascending" | "descending";
  top_n?: number;
  filter_field?: string;
  filter_values?: unknown[];
  date_range?: { field: string; start?: string; end?: string };
  aggregate?: "sum" | "mean" | "min" | "max";
  title?: string;
  x_title?: string;
  y_title?: string;
  number_format?: string;
  /** Цвет столбца по значению серии (если есть разбивка цветом) или категории. */
  colors?: Record<string, string>;
  /** Прозрачность всех столбцов, 0.05–1. */
  opacity?: number;
  /** Прозрачность отдельных столбцов. */
  opacities?: Record<string, number>;
}

/**
 * Спека плитки с правкой (или без неё при reset) по её же строкам: бэкенд
 * пересобирает её построителем без SQL и LLM, правка живёт в usermeta.edit.
 */
export async function editTileSpec(
  spec: Record<string, unknown>,
  change: { edit?: TileEdit; reset?: boolean },
): Promise<Record<string, unknown>> {
  const res = await fetch(`${API}/dashboards/tile-spec`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ spec, ...change }),
  });
  if (!res.ok) throw await parseApiError(res);
  return await res.json();
}

/** Выгрузка артефактов (Excel / PDF). */
export interface ExportPayload {
  session_id: string;
  format: "xlsx" | "pdf";
  /** Ссылка на temp_result_vN в DuckDB (обязательна для Excel). */
  result_ref?: string | null;
  /** Дашборд-источник: владение результатом проверяется по его плиткам. */
  dashboard_id?: string;
  /** Вопрос пользователя — для PDF-отчёта (E-01). */
  question?: string;
  /** Заголовок инсайта — для PDF-отчёта (E-01). */
  headline?: string;
  /** Детали инсайта — для PDF-отчёта (E-01). */
  details?: string[];
  /** Заголовок отчёта / дашборда из интерфейса. */
  title?: string;
  /** Название сессии для шапки отчёта дашборда. */
  session_title?: string;
  /** Название базы данных для шапки отчёта дашборда. */
  database_name?: string;
  /** Название источника / базы данных / файла для шапки отчёта дашборда. */
  source_name?: string;
  /** Vega-Lite спека графика — для картинки в PDF (E-01). */
  spec?: Record<string, unknown>;
}

export interface ExportResult {
  blob: Blob;
  /** Имя из Content-Disposition либо запасное. */
  filename: string;
}

export async function exportArtifact(
  payload: ExportPayload,
  fallbackName?: string,
): Promise<ExportResult> {
  const { session_id, format, result_ref, dashboard_id, ...insight } = payload;
  const fallback = fallbackName ?? `agent_export.${format}`;
  if (isMockMode()) {
    const content = `Экспорт отчёта (${format.toUpperCase()})\nСессия: ${session_id}\nДата: ${new Date().toLocaleString("ru-RU")}`;
    return {
      blob: new Blob([content], {
        type: format === "xlsx" ? "application/vnd.ms-excel" : "application/pdf",
      }),
      filename: fallback,
    };
  }
  try {
    const res = await fetch(`${API}/artifacts/export`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id,
        format,
        result_ref: result_ref || null,
        dashboard_id: dashboard_id || null,
        ...insight,
      }),
    });
    if (!res.ok) throw await parseApiError(res);
    const blob = await res.blob();
    return {
      blob,
      filename: filenameFromDisposition(res.headers.get("Content-Disposition"), fallback),
    };
  } catch (err) {
    throw toApiError(err);
  }
}

export async function fetchToolsApi(): Promise<ToolItem[]> {
  if (isMockMode()) {
    return [];
  }
  try {
    const res = await fetch(`${API}/tools`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function createCustomToolApi(payload: CreateToolPayload): Promise<ToolItem> {
  if (isMockMode()) {
    throw new ApiError(400, "Mock mode does not support creating tools");
  }
  try {
    const res = await fetch(`${API}/tools`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function testCustomToolApi(payload: TestToolPayload): Promise<TestToolResponse> {
  if (isMockMode()) {
    return { success: true, columns: ["test"], preview: [{ test: "mock" }], total_rows: 1 };
  }
  try {
    const res = await fetch(`${API}/tools/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function updateCustomToolApi(name: string, payload: UpdateToolPayload): Promise<ToolItem> {
  if (isMockMode()) {
    throw new ApiError(400, "Mock mode does not support updating tools");
  }
  try {
    const res = await fetch(`${API}/tools/${encodeURIComponent(name)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function deleteCustomToolApi(name: string): Promise<{ status: string; name: string }> {
  if (isMockMode()) {
    return { status: "deleted", name };
  }
  try {
    const res = await fetch(`${API}/tools/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function resetBuiltinToolsApi(): Promise<{ status: string; re_enabled_count: number }> {
  if (isMockMode()) {
    return { status: "ok", re_enabled_count: 0 };
  }
  try {
    const res = await fetch(`${API}/tools/reset-builtin`, {
      method: "POST",
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function fetchSystemStatusApi(): Promise<SystemStatus> {
  if (isMockMode()) {
    return {
      llm: {
        model: "mock-model",
        base_url: "http://localhost:11434",
        num_ctx: 32768,
      },
      embeddings: {
        model: "bge-m3",
        base_url: "",
      },
      storage: {
        duckdb_path: "/data/main.duckdb",
        duckdb_size_bytes: 1048576,
        duckdb_size_formatted: "1.0 MB",
        sqlite_path: "/data/sessions.sqlite",
        sqlite_size_bytes: 262144,
        sqlite_size_formatted: "256.0 KB",
        active_tables_count: 1,
        temp_tables_count: 0,
      },
      sandbox: {
        installed: true,
        runtime: "wasm",
        memory_limit_mb: 256,
        timeout_s: 15,
      },
      planner: {
        max_steps: 10,
        disabled_builtin_tools: [],
      },
    };
  }
  try {
    const res = await fetch(`${API}/system/status`);
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function pingLlmApi(): Promise<PingLLMResponse> {
  if (isMockMode()) {
    return { status: "ok", latency_ms: 12, model: "mock-model" };
  }
  try {
    const res = await fetch(`${API}/system/ping-llm`, {
      method: "POST",
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function testSandboxApi(): Promise<SandboxTestResponse> {
  if (isMockMode()) {
    return { status: "ok", execution_time_ms: 35, runtime: "wasm", memory_mb: 256 };
  }
  try {
    const res = await fetch(`${API}/system/test-sandbox`, {
      method: "POST",
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function cleanTempTablesApi(): Promise<CleanTempResponse> {
  if (isMockMode()) {
    return {
      dropped_count: 0,
      message: "No temporary tables found",
    };
  }
  try {
    const res = await fetch(`${API}/system/clean-temp-tables`, {
      method: "POST",
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}

export async function updateRuntimeConfigApi(
  payload: number | UpdateRuntimeConfigPayload
): Promise<RuntimeConfig> {
  const body = typeof payload === "number" ? { max_steps: payload } : payload;
  if (isMockMode()) {
    return {
      max_steps: body.max_steps ?? 10,
      llm_base_url: body.llm_base_url ?? "http://localhost:11434",
      llm_model: body.llm_model ?? "mock-model",
      llm_num_ctx: body.llm_num_ctx ?? 32768,
      embed_model: body.embed_model ?? "bge-m3",
      embed_base_url: body.embed_base_url ?? "",
    };
  }
  try {
    const res = await fetch(`${API}/system/runtime-config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw await parseApiError(res);
    return await res.json();
  } catch (err) {
    throw toApiError(err);
  }
}
