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
}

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
