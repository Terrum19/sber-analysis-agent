"use client";

import { useEffect, useState } from "react";
import { createCustomToolApi, testCustomToolApi } from "@/api/client";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import type {
  CreateToolPayload,
  TestToolResponse,
  ToolArgType,
  ToolArgumentDef,
  ToolImplementationType,
  ToolItem,
  ToolKind,
} from "@/types/tools";

const ARG_TYPES: { value: ToolArgType; label: string }[] = [
  { value: "column", label: "column (колонка)" },
  { value: "str", label: "str (строка)" },
  { value: "int", label: "int (целое число)" },
  { value: "float", label: "float (число)" },
  { value: "bool", label: "bool (флаг)" },
  { value: "list[column]", label: "list[column] (список колонок)" },
];

const DEFAULT_SQL_CODE = `SELECT *,
  -- Пример: пользовательский расчет маржинальности
  ("revenue" - "cost") / NULLIF("revenue", 0) AS margin
FROM {input_table}`;

const DEFAULT_PY_CODE = `# Доступен DataFrame df из входной таблицы
# Вычислите результат и запишите его в result
df['margin'] = (df['revenue'] - df['cost']) / df['revenue']
result = df`;

interface RiskModalProps {
  toolName: string;
  kind: ToolKind;
  implType: ToolImplementationType;
  argumentsCount: number;
  testResult: TestToolResponse | null;
  testTable: string;
  saving: boolean;
  errorMsg: string | null;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

function RiskConfirmationModal({
  toolName,
  kind,
  implType,
  argumentsCount,
  testResult,
  testTable,
  saving,
  errorMsg,
  onCancel,
  onConfirm,
}: RiskModalProps) {
  const t = useT();
  const [countdown, setCountdown] = useState(5);
  const [riskConfirmed, setRiskConfirmed] = useState(false);

  useEffect(() => {
    if (countdown <= 0) return;
    const interval = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [countdown]);

  const canConfirm = countdown === 0 && riskConfirmed && !saving;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-xl border border-graphite-700 bg-graphite-900 p-6 shadow-2xl text-graphite-100 space-y-4 my-8">
        {/* Заголовок */}
        <div className="flex items-center justify-between border-b border-graphite-800 pb-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-warn/15 text-warn">
              <Icon name="alertTriangle" size={20} />
            </span>
            <h3 className="font-semibold text-base text-warn">
              {t("tools.riskConfirmTitle")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="text-graphite-400 hover:text-graphite-100 transition"
            title={t("common.close")}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        {/* Текст дисклеймера */}
        <div className="rounded-xl border border-warn/30 bg-warn/10 p-3.5 space-y-2">
          <p className="text-xs leading-relaxed text-graphite-200">
            {t("tools.riskDisclaimerText")}
          </p>
        </div>

        {/* Сводка инструмента */}
        <div className="rounded-xl border border-graphite-800 bg-graphite-950/70 p-3.5 space-y-2 text-xs">
          <div className="text-[11px] font-medium text-graphite-400 uppercase tracking-wider">
            {t("tools.riskSummary")}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-bold text-graphite-100">{toolName}</span>
            <span className="rounded bg-graphite-800 px-2 py-0.5 text-[10.5px] font-mono uppercase text-graphite-300">
              {implType}
            </span>
            <span className="rounded bg-graphite-800 px-2 py-0.5 text-[10.5px] font-mono text-graphite-400">
              {kind}
            </span>
            <span className="text-[11px] text-graphite-400">
              {argumentsCount > 0 ? `Аргументов: ${argumentsCount}` : "Без параметров"}
            </span>
          </div>

          {/* Статус проверки */}
          {testResult?.success ? (
            <div className="flex items-center gap-1.5 text-good text-xs pt-1 border-t border-graphite-850">
              <Icon name="check" size={14} className="shrink-0" />
              <span>
                {t("tools.riskTestSuccess", { table: testTable, count: testResult.total_rows ?? 0 })}
              </span>
            </div>
          ) : testResult && !testResult.success ? (
            <div className="flex items-center gap-1.5 text-bad text-xs pt-1 border-t border-graphite-850">
              <Icon name="alertTriangle" size={14} className="shrink-0" />
              <span>
                {t("tools.riskTestFailed")}: {testResult.error || "ошибка"}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-warn/90 text-[11.5px] pt-1 border-t border-graphite-850">
              <Icon name="alertTriangle" size={14} className="shrink-0 text-warn" />
              <span>{t("tools.riskTestNotRun")}</span>
            </div>
          )}
        </div>

        {/* Чекбокс согласия */}
        <label className="flex items-center gap-2.5 cursor-pointer py-1 text-xs text-graphite-100 select-none">
          <input
            type="checkbox"
            checked={riskConfirmed}
            onChange={(e) => setRiskConfirmed(e.target.checked)}
            className="h-4 w-4 rounded border-graphite-600 cursor-pointer"
          />
          <span className="font-medium leading-none">{t("tools.riskCheckbox")}</span>
        </label>

        {/* Полоска таймера */}
        <div className="pt-1">
          <div className="h-1.5 w-full bg-graphite-800 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-1000 ease-linear ${
                countdown === 0 ? "bg-good" : "bg-warn"
              }`}
              style={{ width: `${Math.min(100, ((5 - countdown) / 5) * 100)}%` }}
            />
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-bad/40 bg-bad/10 p-2.5 text-xs text-bad">
            {errorMsg}
          </div>
        )}

        {/* Кнопки действий */}
        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-graphite-800">
          <button
            type="button"
            onClick={onCancel}
            disabled={saving}
            className="rounded-lg border border-graphite-700 bg-transparent px-4 py-2 text-xs font-medium text-graphite-300 hover:bg-graphite-800 hover:text-graphite-100 transition disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={!canConfirm}
            className="flex items-center gap-2 rounded-lg bg-graphite-100 px-4 py-2 text-xs font-semibold text-graphite-950 hover:bg-white disabled:bg-graphite-800 disabled:text-graphite-500 disabled:cursor-not-allowed shadow-md transition"
          >
            {saving ? (
              <span>{t("tools.saving")}</span>
            ) : countdown > 0 ? (
              <span>{t("tools.riskCountdown", { seconds: countdown })}</span>
            ) : (
              <span>{t("tools.riskConfirmBtn")}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function CreateCustomToolModal({
  availableTables,
  onClose,
  onCreated,
}: {
  availableTables: string[];
  onClose: () => void;
  onCreated: (tool: ToolItem) => void;
}) {
  const t = useT();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [kind, setKind] = useState<ToolKind>("transform");
  const [returnType] = useState("table");
  const [implType, setImplType] = useState<ToolImplementationType>("sql");
  const [code, setCode] = useState(DEFAULT_SQL_CODE);
  const [argumentsList, setArgumentsList] = useState<ToolArgumentDef[]>([]);

  // Тестовый прогон
  const [testTable, setTestTable] = useState(availableTables[0] || "");
  const [testArgs] = useState<Record<string, string>>({});
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestToolResponse | null>(null);

  // Окно дисклеймера рисков с таймером
  const [showRiskModal, setShowRiskModal] = useState(false);

  // Сохранение
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  function handleImplChange(type: ToolImplementationType) {
    setImplType(type);
    if (type === "sql" && code === DEFAULT_PY_CODE) {
      setCode(DEFAULT_SQL_CODE);
    } else if (type === "python" && code === DEFAULT_SQL_CODE) {
      setCode(DEFAULT_PY_CODE);
    }
  }

  function addArgument() {
    setArgumentsList((prev) => [
      ...prev,
      {
        name: `arg_${prev.length + 1}`,
        type: "column",
        description: "",
        required: true,
      },
    ]);
  }

  function updateArgument(index: number, patch: Partial<ToolArgumentDef>) {
    setArgumentsList((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], ...patch };
      return next;
    });
  }

  function removeArgument(index: number) {
    setArgumentsList((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleTestRun() {
    if (!testTable) {
      setErrorMsg(t("tools.testSelectTable"));
      return;
    }
    setErrorMsg(null);
    setTesting(true);
    setTestResult(null);

    try {
      const parsedArgs: Record<string, unknown> = {};
      for (const arg of argumentsList) {
        const val = testArgs[arg.name];
        if (val !== undefined && val !== "") {
          if (arg.type === "int") parsedArgs[arg.name] = parseInt(val, 10);
          else if (arg.type === "float") parsedArgs[arg.name] = parseFloat(val);
          else if (arg.type === "bool") parsedArgs[arg.name] = val === "true" || val === "1";
          else parsedArgs[arg.name] = val;
        }
      }

      const res = await testCustomToolApi({
        implementation_type: implType,
        code,
        arguments: argumentsList,
        table_name: testTable,
        test_arguments: parsedArgs,
      });
      setTestResult(res);
      if (!res.success && res.error) {
        setErrorMsg(res.error);
      }
    } catch (err: any) {
      setErrorMsg(err.detail || err.message || "Ошибка тестового прогона");
    } finally {
      setTesting(false);
    }
  }

  function handleOpenRiskConfirmation(e: React.FormEvent) {
    e.preventDefault();
    if (!isFormValid) return;
    setErrorMsg(null);
    setShowRiskModal(true);
  }

  async function handleFinalSave() {
    setErrorMsg(null);
    setSaving(true);

    try {
      const payload: CreateToolPayload = {
        name: name.trim().toLowerCase(),
        description: description.trim(),
        kind,
        arguments: argumentsList,
        return_type: returnType,
        implementation_type: implType,
        code,
        risk_confirmed: true,
        test_table: testTable || undefined,
        test_arguments: testArgs,
      };

      const created = await createCustomToolApi(payload);
      onCreated(created);
      setShowRiskModal(false);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.detail || err.message || "Ошибка сохранения инструмента");
    } finally {
      setSaving(false);
    }
  }

  const isFormValid =
    name.trim().length >= 2 &&
    /^[a-z][a-z0-9_]*$/.test(name.trim().toLowerCase()) &&
    description.trim().length > 0 &&
    code.trim().length > 0;

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 overflow-y-auto">
        <div className="w-full max-w-2xl rounded-xl border border-graphite-700 bg-graphite-900 p-6 shadow-2xl text-graphite-100 space-y-4 my-8">
          {/* Заголовок */}
          <div className="flex items-center justify-between border-b border-graphite-800 pb-3">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-kpi/15 text-kpi">
                <Icon name="sparkle" size={16} />
              </span>
              <h3 className="font-semibold text-base">{t("tools.createTitle")}</h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="text-graphite-400 hover:text-graphite-100 transition"
              title={t("common.close")}
            >
              <Icon name="x" size={18} />
            </button>
          </div>

          {/* Маленькое первичное предупреждение */}
          <div className="flex items-center gap-2.5 rounded-lg border border-warn/30 bg-warn/10 px-3.5 py-2 text-xs text-graphite-200">
            <Icon name="alertTriangle" size={15} className="shrink-0 text-warn" />
            <span>{t("tools.createNotice")}</span>
          </div>

          <form onSubmit={handleOpenRiskConfirmation} className="space-y-4">
            {/* Имя и тип */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-graphite-300 mb-1">
                  {t("tools.name")} <span className="text-bad">*</span>
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="department_margin"
                  className="w-full rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-1.5 text-xs text-graphite-50 font-mono placeholder-graphite-500 outline-none focus:border-graphite-400"
                  required
                />
                <span className="text-[10.5px] text-graphite-400 mt-1 block">
                  {t("tools.nameHint")}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-graphite-300 mb-1">
                  Вид инструмента
                </label>
                <select
                  value={kind}
                  onChange={(e) => setKind(e.target.value as ToolKind)}
                  className="w-full rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-1.5 text-xs text-graphite-50 outline-none focus:border-graphite-400"
                >
                  <option value="transform">transform (преобразование таблицы)</option>
                  <option value="analysis">analysis (сводка / анализ)</option>
                  <option value="lookup">lookup (разведка данных)</option>
                </select>
              </div>
            </div>

            {/* Описание */}
            <div>
              <label className="block text-xs font-medium text-graphite-300 mb-1">
                {t("tools.description")} <span className="text-bad">*</span>
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Расчет маржинальности продаж по правилам отдела"
                className="w-full rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-1.5 text-xs text-graphite-50 placeholder-graphite-500 outline-none focus:border-graphite-400"
                required
              />
              <span className="text-[10.5px] text-graphite-400 mt-1 block">
                {t("tools.descriptionHint")}
              </span>
            </div>

            {/* Аргументы */}
            <div className="rounded-lg border border-graphite-800 bg-graphite-950/60 p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-graphite-300">{t("tools.arguments")}</span>
                <button
                  type="button"
                  onClick={addArgument}
                  className="text-[11px] font-medium text-graphite-300 hover:text-white flex items-center gap-1 transition"
                >
                  {t("tools.addArgument")}
                </button>
              </div>

              {argumentsList.length === 0 ? (
                <p className="text-[11px] text-graphite-500 italic">
                  Нет аргументов (инструмент выполняется над всей входной таблицей)
                </p>
              ) : (
                <div className="space-y-2">
                  {argumentsList.map((arg, idx) => (
                    <div key={idx} className="flex items-center gap-2 text-xs">
                      <input
                        type="text"
                        value={arg.name}
                        onChange={(e) => updateArgument(idx, { name: e.target.value })}
                        placeholder={t("tools.argName")}
                        className="w-28 rounded border border-graphite-700 bg-graphite-900 px-2 py-1 text-xs font-mono"
                      />
                      <select
                        value={arg.type}
                        onChange={(e) =>
                          updateArgument(idx, { type: e.target.value as ToolArgType })
                        }
                        className="rounded border border-graphite-700 bg-graphite-900 px-2 py-1 text-xs"
                      >
                        {ARG_TYPES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={arg.description}
                        onChange={(e) => updateArgument(idx, { description: e.target.value })}
                        placeholder={t("tools.argDesc")}
                        className="flex-1 rounded border border-graphite-700 bg-graphite-900 px-2 py-1 text-xs"
                      />
                      <label className="flex items-center gap-1 text-[11px] text-graphite-400">
                        <input
                          type="checkbox"
                          checked={arg.required}
                          onChange={(e) => updateArgument(idx, { required: e.target.checked })}
                        />
                        Req
                      </label>
                      <button
                        type="button"
                        onClick={() => removeArgument(idx)}
                        className="text-graphite-500 hover:text-bad"
                      >
                        <Icon name="x" size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Тип реализации и редактор кода */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-graphite-300">
                  {t("tools.implementation")}
                </span>
                <div className="flex rounded-lg border border-graphite-700 bg-graphite-950 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => handleImplChange("sql")}
                    className={`rounded px-3 py-0.5 transition ${
                      implType === "sql"
                        ? "bg-graphite-700 text-graphite-100 font-medium"
                        : "text-graphite-400"
                    }`}
                  >
                    SQL
                  </button>
                  <button
                    type="button"
                    onClick={() => handleImplChange("python")}
                    className={`rounded px-3 py-0.5 transition ${
                      implType === "python"
                        ? "bg-graphite-700 text-graphite-100 font-medium"
                        : "text-graphite-400"
                    }`}
                  >
                    Python (песочница)
                  </button>
                </div>
              </div>

              <textarea
                value={code}
                onChange={(e) => setCode(e.target.value)}
                rows={6}
                className="w-full rounded-lg border border-graphite-700 bg-graphite-950 p-2.5 font-mono text-xs text-graphite-50 placeholder-graphite-500 outline-none focus:border-graphite-400"
                required
              />
              <span className="text-[10.5px] text-graphite-400 mt-1 block">
                {implType === "sql" ? t("tools.codeSqlHint") : t("tools.codePyHint")}
              </span>
            </div>

            {/* Тестовый прогон */}
            <div className="rounded-lg border border-graphite-800 bg-graphite-950/40 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-graphite-300">{t("tools.testRun")}</span>
                <button
                  type="button"
                  onClick={handleTestRun}
                  disabled={testing || !testTable}
                  className="rounded border border-graphite-600 bg-graphite-800 px-3 py-1 text-xs text-graphite-200 hover:bg-graphite-700 disabled:opacity-50 transition"
                >
                  {testing ? t("tools.testing") : t("tools.testRun")}
                </button>
              </div>

              <div className="flex items-center gap-3">
                <label className="text-[11px] text-graphite-400">{t("tools.testTable")}:</label>
                {availableTables.length > 0 ? (
                  <select
                    value={testTable}
                    onChange={(e) => setTestTable(e.target.value)}
                    className="rounded border border-graphite-700 bg-graphite-900 px-2 py-1 text-xs text-graphite-200"
                  >
                    {availableTables.map((tbl) => (
                      <option key={tbl} value={tbl}>
                        {tbl}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={testTable}
                    onChange={(e) => setTestTable(e.target.value)}
                    placeholder="Имя таблицы"
                    className="rounded border border-graphite-700 bg-graphite-900 px-2 py-1 text-xs font-mono"
                  />
                )}
              </div>

              {testResult?.success && (
                <div className="rounded bg-good/10 border border-good/30 p-2 text-xs text-good space-y-1">
                  <div className="flex items-center justify-between font-medium">
                    <span>{t("tools.testSuccess")}</span>
                    <span>{t("tools.testRowsCount", { count: testResult.total_rows ?? 0 })}</span>
                  </div>
                  {testResult.columns && testResult.columns.length > 0 && (
                    <div className="text-[11px] text-graphite-300">
                      Колонки: <span className="font-mono">{testResult.columns.join(", ")}</span>
                    </div>
                  )}
                </div>
              )}
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-bad/40 bg-bad/10 p-2.5 text-xs text-bad">
                {errorMsg}
              </div>
            )}

            {/* Кнопки */}
            <div className="flex justify-end gap-2.5 pt-2 border-t border-graphite-800">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-graphite-700 px-4 py-1.5 text-xs font-medium text-graphite-300 hover:bg-graphite-800 transition"
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                disabled={!isFormValid}
                className="rounded-lg bg-graphite-100 px-4 py-1.5 text-xs font-semibold text-graphite-950 hover:bg-graphite-50 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm transition active:scale-[0.98]"
              >
                {t("tools.continueToConfirm")}
              </button>
            </div>
          </form>
        </div>
      </div>

      {/* Окно подтверждения рисков с таймером на 3 секунды */}
      {showRiskModal && (
        <RiskConfirmationModal
          toolName={name.trim().toLowerCase()}
          kind={kind}
          implType={implType}
          argumentsCount={argumentsList.length}
          testResult={testResult}
          testTable={testTable}
          saving={saving}
          errorMsg={errorMsg}
          onCancel={() => setShowRiskModal(false)}
          onConfirm={handleFinalSave}
        />
      )}
    </>
  );
}
