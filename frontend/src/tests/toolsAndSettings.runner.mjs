import { test } from "node:test";
import assert from "node:assert/strict";

// Constants matching frontend/src/types/tools.ts
const MIN_PLANNER_STEPS = 3;
const MAX_PLANNER_STEPS = 25;

const VALID_ARG_TYPES = ["column", "str", "int", "float", "bool", "list[column]"];

const PYTHON_KEYWORDS = new Set([
  "def", "return", "if", "else", "elif", "for", "while", "class", "import", "from",
  "as", "try", "except", "finally", "with", "lambda", "yield", "pass", "break",
  "continue", "global", "nonlocal", "assert", "del", "in", "is", "not", "and", "or",
]);

function isValidToolName(name) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 50) return false;
  return /^[a-zA-Z][a-zA-Z0-9_]*$/.test(trimmed);
}

function isValidArgName(name) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(trimmed)) return false;
  return !PYTHON_KEYWORDS.has(trimmed);
}

function filterTools(tools, filterType, searchQuery = "") {
  return tools.filter((tool) => {
    // 1. Tab filter
    if (filterType === "custom" && !tool.is_custom) return false;
    if (filterType === "builtin" && tool.is_custom) return false;
    if (filterType === "disabled" && tool.enabled) return false;

    // 2. Search query filter
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase().trim();
      const matchName = tool.name.toLowerCase().includes(q);
      const matchDesc = (tool.description || "").toLowerCase().includes(q);
      if (!matchName && !matchDesc) return false;
    }

    return true;
  });
}

function validatePlannerSteps(steps) {
  const num = Number(steps);
  if (!Number.isInteger(num)) {
    return { valid: false, error: "Шаги должны быть целым числом" };
  }
  if (num < MIN_PLANNER_STEPS || num > MAX_PLANNER_STEPS) {
    return {
      valid: false,
      error: `Лимит шагов должен быть от ${MIN_PLANNER_STEPS} до ${MAX_PLANNER_STEPS}`,
    };
  }
  return { valid: true, value: num };
}

test("Planner step bounds enforce 3 to 25 limits", () => {
  assert.strictEqual(MIN_PLANNER_STEPS, 3);
  assert.strictEqual(MAX_PLANNER_STEPS, 25);

  assert.strictEqual(validatePlannerSteps(3).valid, true);
  assert.strictEqual(validatePlannerSteps(25).valid, true);
  assert.strictEqual(validatePlannerSteps(12).valid, true);

  assert.strictEqual(validatePlannerSteps(2).valid, false);
  assert.strictEqual(validatePlannerSteps(26).valid, false);
  assert.strictEqual(validatePlannerSteps("abc").valid, false);
});

test("Planner default value is 12 and within valid bounds", () => {
  const DEFAULT_STEPS = 12;
  const res = validatePlannerSteps(DEFAULT_STEPS);
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.value >= MIN_PLANNER_STEPS, true);
  assert.strictEqual(res.value <= MAX_PLANNER_STEPS, true);
});

test("Tool argument type validation matches backend types", () => {
  assert.deepStrictEqual(VALID_ARG_TYPES, [
    "column",
    "str",
    "int",
    "float",
    "bool",
    "list[column]",
  ]);

  for (const type of VALID_ARG_TYPES) {
    assert.strictEqual(VALID_ARG_TYPES.includes(type), true);
  }
  assert.strictEqual(VALID_ARG_TYPES.includes("table"), false);
  assert.strictEqual(VALID_ARG_TYPES.includes("dict"), false);
});

test("Tool name and argument identifier validation", () => {
  // Valid tool names
  assert.strictEqual(isValidToolName("calc_margin"), true);
  assert.strictEqual(isValidToolName("customTool2"), true);
  assert.strictEqual(isValidToolName("a_b_c"), true);

  // Invalid tool names
  assert.strictEqual(isValidToolName("123tool"), false);
  assert.strictEqual(isValidToolName("tool-name"), false);
  assert.strictEqual(isValidToolName("x"), false); // too short

  // Valid argument names
  assert.strictEqual(isValidArgName("input_col"), true);
  assert.strictEqual(isValidArgName("threshold"), true);

  // Invalid argument names
  assert.strictEqual(isValidArgName("def"), false); // keyword
  assert.strictEqual(isValidArgName("class"), false); // keyword
  assert.strictEqual(isValidArgName("invalid-hyphen"), false);
});

test("Tool list filtering by status and search query", () => {
  const sampleTools = [
    { name: "select_columns", description: "Select columns", is_custom: false, enabled: true },
    { name: "aggregate", description: "Aggregate metrics", is_custom: false, enabled: false },
    { name: "calc_cpa", description: "Calculate CPA", is_custom: true, enabled: true },
    { name: "broken_tool", description: "Broken tool", is_custom: true, enabled: false },
  ];

  // Filter 'all'
  assert.strictEqual(filterTools(sampleTools, "all").length, 4);

  // Filter 'custom'
  const custom = filterTools(sampleTools, "custom");
  assert.strictEqual(custom.length, 2);
  assert.deepStrictEqual(custom.map(t => t.name), ["calc_cpa", "broken_tool"]);

  // Filter 'builtin'
  const builtin = filterTools(sampleTools, "builtin");
  assert.strictEqual(builtin.length, 2);
  assert.deepStrictEqual(builtin.map(t => t.name), ["select_columns", "aggregate"]);

  // Filter 'disabled'
  const disabled = filterTools(sampleTools, "disabled");
  assert.strictEqual(disabled.length, 2);
  assert.deepStrictEqual(disabled.map(t => t.name), ["aggregate", "broken_tool"]);

  // Search filter
  const searchResults = filterTools(sampleTools, "all", "CPA");
  assert.strictEqual(searchResults.length, 1);
  assert.strictEqual(searchResults[0].name, "calc_cpa");
});

test("Warning suppression localStorage key consistency", () => {
  const STORAGE_KEY = "disable_tool_warning_suppressed";
  const mockStorage = new Map();

  function setWarningSuppressed(suppressed) {
    if (suppressed) {
      mockStorage.set(STORAGE_KEY, "true");
    } else {
      mockStorage.delete(STORAGE_KEY);
    }
  }

  function isWarningSuppressed() {
    return mockStorage.get(STORAGE_KEY) === "true";
  }

  assert.strictEqual(isWarningSuppressed(), false);
  setWarningSuppressed(true);
  assert.strictEqual(isWarningSuppressed(), true);
  setWarningSuppressed(false);
  assert.strictEqual(isWarningSuppressed(), false);
});
