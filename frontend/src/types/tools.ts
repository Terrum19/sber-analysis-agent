/**
 * Типы для пользовательских и встроенных инструментов.
 */

export type ToolKind = "transform" | "analysis" | "lookup";

export type ToolImplementationType = "sql" | "python";

export type ToolArgType = "column" | "str" | "int" | "float" | "bool" | "list[column]";

export interface ToolArgumentDef {
  name: string;
  type: ToolArgType;
  description: string;
  required: boolean;
  default?: unknown;
}

export interface ToolItem {
  name: string;
  description: string;
  kind: ToolKind;
  signature: string;
  is_custom: boolean;
  enabled: boolean;
  implementation_type?: ToolImplementationType;
  code?: string;
  arguments?: ToolArgumentDef[];
  return_type?: string;
  created_at?: number;
  updated_at?: number;
  load_error?: string;
}

export const MIN_PLANNER_STEPS = 3;
export const MAX_PLANNER_STEPS = 25;

export interface CreateToolPayload {
  name: string;
  description: string;
  kind: ToolKind;
  arguments: ToolArgumentDef[];
  return_type: string;
  implementation_type: ToolImplementationType;
  code: string;
  risk_confirmed: boolean;
  test_table?: string;
  test_arguments?: Record<string, unknown>;
}

export interface UpdateToolPayload {
  description?: string;
  enabled?: boolean;
  code?: string;
  arguments?: ToolArgumentDef[];
}

export interface TestToolPayload {
  implementation_type: ToolImplementationType;
  code: string;
  arguments: ToolArgumentDef[];
  table_name: string;
  test_arguments: Record<string, unknown>;
}

export interface TestToolResponse {
  success: boolean;
  error?: string;
  columns?: string[];
  preview?: Record<string, unknown>[];
  total_rows?: number;
}

export interface StorageStatus {
  duckdb_path: string;
  duckdb_size_bytes: number;
  duckdb_size_formatted: string;
  sqlite_path: string;
  sqlite_size_bytes: number;
  sqlite_size_formatted: string;
  active_tables_count: number;
  temp_tables_count: number;
}

export interface LLMSystemStatus {
  model: string;
  base_url: string;
  num_ctx: number;
}

export interface EmbeddingsStatus {
  /** Пустая модель — эмбеддинги выключены. */
  model: string;
  /** Пустой адрес — тот же сервер, что у LLM. */
  base_url: string;
}

export interface SandboxStatus {
  installed: boolean;
  runtime: string;
  memory_limit_mb: number;
  timeout_s: number;
}

export interface PlannerConfig {
  max_steps: number;
  disabled_builtin_tools: string[];
}

export interface SystemStatus {
  storage: StorageStatus;
  llm: LLMSystemStatus;
  embeddings: EmbeddingsStatus;
  sandbox: SandboxStatus;
  planner: PlannerConfig;
}

export interface PingLLMResponse {
  status: "ok" | "unreachable";
  latency_ms?: number;
  model: string;
  error?: string;
}

export interface SandboxTestResponse {
  status: "ok" | "error";
  execution_time_ms?: number;
  runtime: string;
  memory_mb: number;
  error?: string;
}

export interface CleanTempResponse {
  dropped_count: number;
  message: string;
}

export interface RuntimeConfig {
  max_steps: number;
  llm_base_url: string;
  llm_model: string;
  llm_num_ctx: number;
  embed_model: string;
  embed_base_url: string;
}

export interface UpdateRuntimeConfigPayload {
  max_steps?: number;
  llm_base_url?: string;
  llm_model?: string;
  llm_num_ctx?: number;
  embed_model?: string;
  embed_base_url?: string;
}
