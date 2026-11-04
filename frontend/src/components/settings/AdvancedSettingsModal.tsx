"use client";

import { useEffect, useState } from "react";
import {
  cleanTempTablesApi,
  deleteCustomToolApi,
  fetchSystemStatusApi,
  fetchToolsApi,
  pingLlmApi,
  resetBuiltinToolsApi,
  testSandboxApi,
  updateCustomToolApi,
  updateRuntimeConfigApi,
} from "@/api/client";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import type {
  CleanTempResponse,
  PingLLMResponse,
  SandboxTestResponse,
  SystemStatus,
  ToolItem,
} from "@/types/tools";
import CreateCustomToolModal from "./CreateCustomToolModal";
import DisableBuiltinToolModal from "./DisableBuiltinToolModal";

type FilterTab = "all" | "custom" | "builtin";

export default function AdvancedSettingsModal({
  availableTables = [],
  onClose,
}: {
  availableTables?: string[];
  onClose: () => void;
}) {
  const t = useT();

  const [activeTab, setActiveTab] = useState<"tools" | "system">("tools");
  const [filter, setFilter] = useState<FilterTab>("all");
  const [search, setSearch] = useState("");
  const [toolsList, setToolsList] = useState<ToolItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Modals
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [toolToDisable, setToolToDisable] = useState<ToolItem | null>(null);
  const [dontAskAgainForBuiltin, setDontAskAgainForBuiltin] = useState(false);
  const [resetNotice, setResetNotice] = useState<string | null>(null);

  // System Tab state
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [loadingSystem, setLoadingSystem] = useState(false);
  const [systemError, setSystemError] = useState<string | null>(null);

  // LLM Config state
  const [editingLlm, setEditingLlm] = useState(false);
  const [llmBaseUrl, setLlmBaseUrl] = useState("");
  const [llmModel, setLlmModel] = useState("");
  const [llmNumCtx, setLlmNumCtx] = useState(16384);
  const [savingLlm, setSavingLlm] = useState(false);
  const [llmSavedNotice, setLlmSavedNotice] = useState(false);
  const [llmError, setLlmError] = useState<string | null>(null);

  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<PingLLMResponse | null>(null);

  const [testingSandbox, setTestingSandbox] = useState(false);
  const [sandboxResult, setSandboxResult] = useState<SandboxTestResponse | null>(null);

  const [cleaningTemp, setCleaningTemp] = useState(false);
  const [cleanTempNotice, setCleanTempNotice] = useState<string | null>(null);

  const [maxSteps, setMaxSteps] = useState(10);
  const [savingSteps, setSavingSteps] = useState(false);
  const [stepsSavedNotice, setStepsSavedNotice] = useState(false);

  useEffect(() => {
    loadTools();
  }, []);

  useEffect(() => {
    if (activeTab === "system") {
      loadSystemStatus();
    }
  }, [activeTab]);

  async function loadTools() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchToolsApi();
      setToolsList(data);
    } catch (err: any) {
      setErrorMsg(err.detail || err.message || "Ошибка загрузки инструментов");
    } finally {
      setLoading(false);
    }
  }

  async function loadSystemStatus() {
    setLoadingSystem(true);
    setSystemError(null);
    try {
      const data = await fetchSystemStatusApi();
      setSystemStatus(data);
      setMaxSteps(data.planner.max_steps);
      setLlmBaseUrl(data.llm.base_url);
      setLlmModel(data.llm.model);
      setLlmNumCtx(data.llm.num_ctx);
    } catch (err: any) {
      setSystemError(err.detail || err.message || "Ошибка загрузки статуса системы");
    } finally {
      setLoadingSystem(false);
    }
  }

  async function handleToggleCustomTool(tool: ToolItem) {
    const nextEnabled = !tool.enabled;
    try {
      const updated = await updateCustomToolApi(tool.name, { enabled: nextEnabled });
      setToolsList((prev) =>
        prev.map((item) => (item.name === tool.name ? { ...item, enabled: updated.enabled } : item))
      );
    } catch (err: any) {
      alert(err.detail || err.message || "Не удалось изменить статус инструмента");
    }
  }

  async function handleToggleBuiltinTool(tool: ToolItem) {
    if (tool.enabled) {
      if (dontAskAgainForBuiltin) {
        // Прямое отключение без модалки, если пользователь выбрал "Больше не предупреждать"
        try {
          const updated = await updateCustomToolApi(tool.name, { enabled: false });
          setToolsList((prev) =>
            prev.map((item) => (item.name === tool.name ? { ...item, enabled: updated.enabled } : item))
          );
        } catch (err: any) {
          alert(err.detail || err.message || "Не удалось отключить инструмент");
        }
        return;
      }
      // Иначе открываем модалку подтверждения рисков
      setToolToDisable(tool);
    } else {
      // Re-enabling built-in tool can be done immediately
      try {
        const updated = await updateCustomToolApi(tool.name, { enabled: true });
        setToolsList((prev) =>
          prev.map((item) => (item.name === tool.name ? { ...item, enabled: updated.enabled } : item))
        );
      } catch (err: any) {
        alert(err.detail || err.message || "Не удалось включить инструмент");
      }
    }
  }

  async function handleConfirmDisableBuiltin(tool: ToolItem, dontAskAgain: boolean) {
    if (dontAskAgain) {
      setDontAskAgainForBuiltin(true);
    }
    const updated = await updateCustomToolApi(tool.name, { enabled: false });
    setToolsList((prev) =>
      prev.map((item) => (item.name === tool.name ? { ...item, enabled: updated.enabled } : item))
    );
  }

  async function handleSaveLlm() {
    setSavingLlm(true);
    setLlmError(null);
    try {
      const res = await updateRuntimeConfigApi({
        llm_base_url: llmBaseUrl.trim(),
        llm_model: llmModel.trim(),
        llm_num_ctx: Number(llmNumCtx),
      });
      if (systemStatus) {
        setSystemStatus({
          ...systemStatus,
          llm: {
            ...systemStatus.llm,
            base_url: res.llm_base_url,
            model: res.llm_model,
            num_ctx: res.llm_num_ctx,
          },
        });
      }
      setEditingLlm(false);
      setLlmSavedNotice(true);
      setTimeout(() => setLlmSavedNotice(false), 2500);
    } catch (err: any) {
      setLlmError(err.detail || err.message || "Ошибка сохранения параметров LLM");
    } finally {
      setSavingLlm(false);
    }
  }

  function handleCancelEditLlm() {
    if (systemStatus) {
      setLlmBaseUrl(systemStatus.llm.base_url);
      setLlmModel(systemStatus.llm.model);
      setLlmNumCtx(systemStatus.llm.num_ctx);
    }
    setEditingLlm(false);
    setLlmError(null);
  }

  async function handleResetBuiltinTools() {
    try {
      await resetBuiltinToolsApi();
      await loadTools();
      setResetNotice(t("tools.resetBuiltinSuccess"));
      setTimeout(() => setResetNotice(null), 3000);
    } catch (err: any) {
      alert(err.detail || err.message || "Не удалось сбросить инструменты");
    }
  }

  async function handleDeleteTool(tool: ToolItem) {
    const confirmed = window.confirm(t("tools.deleteConfirm", { name: tool.name }));
    if (!confirmed) return;

    try {
      await deleteCustomToolApi(tool.name);
      setToolsList((prev) => prev.filter((item) => item.name !== tool.name));
    } catch (err: any) {
      alert(err.detail || err.message || "Не удалось удалить инструмент");
    }
  }

  function handleToolCreated(created: ToolItem) {
    setToolsList((prev) => [created, ...prev]);
  }

  // System actions
  async function handlePingLlm() {
    setPinging(true);
    setPingResult(null);
    try {
      const res = await pingLlmApi();
      setPingResult(res);
    } catch (err: any) {
      setPingResult({
        status: "unreachable",
        latency_ms: 0,
        model: systemStatus?.llm.model || "llm",
        error: err.detail || err.message || "Connection failed",
      });
    } finally {
      setPinging(false);
    }
  }

  async function handleTestSandbox() {
    setTestingSandbox(true);
    setSandboxResult(null);
    try {
      const res = await testSandboxApi();
      setSandboxResult(res);
    } catch (err: any) {
      setSandboxResult({
        status: "error",
        execution_time_ms: 0,
        runtime: "unknown",
        memory_mb: 256,
        error: err.detail || err.message || "Sandbox test failed",
      });
    } finally {
      setTestingSandbox(false);
    }
  }

  async function handleCleanTemp() {
    setCleaningTemp(true);
    try {
      const res: CleanTempResponse = await cleanTempTablesApi();
      if (res.dropped_count > 0) {
        setCleanTempNotice(t("system.cleanSuccess", { count: res.dropped_count }));
      } else {
        setCleanTempNotice(t("system.cleanNone"));
      }
      setTimeout(() => setCleanTempNotice(null), 3500);

      if (systemStatus) {
        setSystemStatus({
          ...systemStatus,
          storage: {
            ...systemStatus.storage,
            temp_tables_count: 0,
          },
        });
      }
    } catch (err: any) {
      alert(err.detail || err.message || "Ошибка очистки временных таблиц");
    } finally {
      setCleaningTemp(false);
    }
  }

  async function handleMaxStepsChange(val: number) {
    const clamped = Math.max(3, Math.min(20, val));
    setMaxSteps(clamped);
    setSavingSteps(true);
    try {
      const res = await updateRuntimeConfigApi(clamped);
      setMaxSteps(res.max_steps);
      setStepsSavedNotice(true);
      setTimeout(() => setStepsSavedNotice(false), 2000);
    } catch (err: any) {
      alert(err.detail || err.message || "Не удалось сохранить настройку шагов");
    } finally {
      setSavingSteps(false);
    }
  }

  const customCount = toolsList.filter((item) => item.is_custom).length;
  const builtinCount = toolsList.filter((item) => !item.is_custom).length;
  const hasDisabledBuiltin = toolsList.some((item) => !item.is_custom && !item.enabled);

  const filteredTools = toolsList.filter((tool) => {
    if (filter === "custom" && !tool.is_custom) return false;
    if (filter === "builtin" && tool.is_custom) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      return (
        tool.name.toLowerCase().includes(q) ||
        tool.description.toLowerCase().includes(q) ||
        tool.signature.toLowerCase().includes(q)
      );
    }
    return true;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="flex flex-col h-[85vh] w-full max-w-4xl rounded-2xl border border-graphite-700 bg-graphite-900 shadow-2xl text-graphite-100 overflow-hidden">
        {/* Заголовок */}
        <div className="flex items-center justify-between border-b border-graphite-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-graphite-800 text-graphite-200 border border-graphite-700">
              <Icon name="settings" size={18} />
            </span>
            <h2 className="font-semibold text-base leading-tight">{t("settings.title")}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-graphite-400 hover:bg-graphite-800 hover:text-graphite-100 transition"
            title={t("common.close")}
          >
            <Icon name="x" size={20} />
          </button>
        </div>

        {/* Навигация по вкладкам */}
        <div className="flex border-b border-graphite-800 px-6 gap-6 bg-graphite-950/40 text-xs">
          <button
            type="button"
            onClick={() => setActiveTab("tools")}
            className={`py-3 font-medium border-b-2 transition ${
              activeTab === "tools"
                ? "border-graphite-100 text-graphite-100 font-semibold"
                : "border-transparent text-graphite-400 hover:text-graphite-200"
            }`}
          >
            {t("settings.tabTools")} ({toolsList.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("system")}
            className={`py-3 font-medium border-b-2 transition ${
              activeTab === "system"
                ? "border-graphite-100 text-graphite-100 font-semibold"
                : "border-transparent text-graphite-400 hover:text-graphite-200"
            }`}
          >
            {t("settings.tabSystem")}
          </button>
        </div>

        {/* Контент */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === "tools" && (
            <div className="space-y-4">
              {/* Уведомление о сбросе встроенных */}
              {resetNotice && (
                <div className="flex items-center gap-2 rounded-xl border border-good/40 bg-good/10 p-3 text-xs text-good animate-fadeIn">
                  <Icon name="check" size={15} />
                  <span>{resetNotice}</span>
                </div>
              )}

              {/* Панель действий: фильтры, поиск, кнопка сброса, кнопка добавления */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="h-11 flex items-center gap-1.5 rounded-lg border border-graphite-800 bg-graphite-950 p-1 text-xs">
                  <button
                    type="button"
                    onClick={() => setFilter("all")}
                    className={`h-full rounded-md px-2.5 flex flex-col justify-center items-center leading-tight transition ${
                      filter === "all" ? "bg-graphite-800 text-graphite-100 font-medium" : "text-graphite-400"
                    }`}
                  >
                    {t("tools.filterAll", { count: toolsList.length })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilter("custom")}
                    className={`h-full rounded-md px-2.5 flex flex-col justify-center items-center leading-tight transition ${
                      filter === "custom" ? "bg-graphite-800 text-graphite-100 font-medium" : "text-graphite-400"
                    }`}
                  >
                    {t("tools.filterCustom", { count: customCount })}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFilter("builtin")}
                    className={`h-full rounded-md px-2.5 flex flex-col justify-center items-center leading-tight transition ${
                      filter === "builtin" ? "bg-graphite-800 text-graphite-100 font-medium" : "text-graphite-400"
                    }`}
                  >
                    {t("tools.filterBuiltin", { count: builtinCount })}
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  {/* Кнопка сброса встроенных при наличии отключенных */}
                  {hasDisabledBuiltin && (
                    <button
                      type="button"
                      onClick={handleResetBuiltinTools}
                      className="h-11 flex items-center gap-1.5 rounded-lg border border-warn/40 bg-warn/10 px-3 text-xs font-medium text-warn hover:bg-warn/20 transition active:scale-[0.98]"
                      title={t("tools.resetBuiltin")}
                    >
                      <Icon name="refresh" size={14} />
                      <span className="leading-tight hidden md:inline">{t("tools.resetBuiltin")}</span>
                    </button>
                  )}

                  <div className="relative h-11">
                    <Icon
                      name="search"
                      size={14}
                      className="absolute left-2.5 top-1/2 -translate-y-1/2 text-graphite-500"
                    />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder={t("tools.searchPlaceholder")}
                      className="h-11 w-44 sm:w-56 rounded-lg border border-graphite-800 bg-graphite-950 pl-8 pr-3 text-xs text-graphite-100 placeholder-graphite-500 outline-none focus:border-graphite-500"
                    />
                  </div>

                  <button
                    type="button"
                    onClick={() => setCreateModalOpen(true)}
                    className="h-11 flex items-center gap-1.5 rounded-lg bg-graphite-100 px-3.5 text-xs font-semibold text-graphite-950 hover:bg-graphite-50 shadow-sm transition active:scale-[0.98]"
                  >
                    <Icon name="plus" size={14} className="shrink-0" />
                    <span className="leading-tight">{t("tools.addCustomTool")}</span>
                  </button>
                </div>
              </div>

              {/* Список инструментов */}
              {loading ? (
                <div className="py-12 text-center text-xs text-graphite-400 animate-pulse">
                  Загрузка инструментов...
                </div>
              ) : errorMsg ? (
                <div className="rounded-xl border border-bad/30 bg-bad/10 p-4 text-xs text-bad">
                  {errorMsg}
                </div>
              ) : filteredTools.length === 0 ? (
                <div className="py-12 text-center text-xs text-graphite-500">
                  {t("tools.noToolsFound")}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {filteredTools.map((tool) => (
                    <div
                      key={tool.name}
                      className={`rounded-xl border p-4 transition ${
                        tool.enabled
                          ? "border-graphite-800 bg-graphite-950/60 hover:border-graphite-700"
                          : "border-graphite-850 bg-graphite-950/20 opacity-60"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-semibold text-graphite-100">
                              {tool.name}
                            </span>

                            {tool.is_custom ? (
                              <span className="rounded-md bg-kpi/15 border border-kpi/40 px-2 py-0.5 text-[10.5px] font-medium text-kpi">
                                {t("tools.badgeCustom")}
                              </span>
                            ) : (
                              <span className="rounded-md bg-graphite-800 px-2 py-0.5 text-[10.5px] font-medium text-graphite-400">
                                {t("tools.badgeBuiltin")}
                              </span>
                            )}

                            <span className="rounded bg-graphite-850 px-1.5 py-0.5 text-[10.5px] font-mono text-graphite-400">
                              {tool.kind}
                            </span>

                            {tool.implementation_type && (
                              <span className="rounded bg-graphite-800/80 px-1.5 py-0.5 text-[10.5px] font-mono text-graphite-300 uppercase">
                                {tool.implementation_type}
                              </span>
                            )}
                          </div>

                          <p className="text-xs text-graphite-300 leading-normal">{tool.description}</p>

                          {tool.signature && (
                            <div className="font-mono text-[11px] text-graphite-500 pt-0.5">
                              arguments: {tool.signature}
                            </div>
                          )}
                        </div>

                        {/* Переключатели и действия */}
                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
                          {tool.is_custom ? (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleCustomTool(tool)}
                                className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                                  tool.enabled
                                    ? "border-good/40 bg-good/10 text-good hover:bg-good/20"
                                    : "border-graphite-700 bg-graphite-800 text-graphite-400 hover:text-graphite-200"
                                }`}
                                title={tool.enabled ? t("tools.disableTool") : t("tools.enableTool")}
                              >
                                <span
                                  className={`h-2 w-2 rounded-full ${
                                    tool.enabled ? "bg-good" : "bg-graphite-500"
                                  }`}
                                />
                                <span>{tool.enabled ? "Включен" : "Выключен"}</span>
                              </button>

                              <button
                                type="button"
                                onClick={() => handleDeleteTool(tool)}
                                className="rounded-lg border border-graphite-800 p-1.5 text-graphite-400 hover:border-bad/40 hover:bg-bad/10 hover:text-bad transition"
                                title={t("common.delete")}
                              >
                                <Icon name="trash" size={15} />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleToggleBuiltinTool(tool)}
                              className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                                tool.enabled
                                  ? "border-good/40 bg-good/10 text-good hover:bg-good/20"
                                  : "border-graphite-700 bg-graphite-800 text-graphite-400 hover:text-graphite-200"
                              }`}
                              title={tool.enabled ? t("tools.disableTool") : t("tools.enableTool")}
                            >
                              <span
                                className={`h-2 w-2 rounded-full ${
                                  tool.enabled ? "bg-good" : "bg-graphite-500"
                                }`}
                              />
                              <span>{tool.enabled ? "Включен" : "Выключен"}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {activeTab === "system" && (
            <div className="space-y-4 max-w-2xl">
              {loadingSystem ? (
                <div className="py-12 text-center text-xs text-graphite-400 animate-pulse">
                  Загрузка параметров системы...
                </div>
              ) : systemError ? (
                <div className="rounded-xl border border-bad/30 bg-bad/10 p-4 text-xs text-bad">
                  {systemError}
                </div>
              ) : (
                <>
                  {/* Карточка 1: Модель LLM и пингование */}
                  <div className="rounded-xl border border-graphite-800 bg-graphite-950/60 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-graphite-800 text-graphite-200 border border-graphite-700">
                          <Icon name="sparkle" size={14} />
                        </span>
                        <div>
                          <h4 className="font-semibold text-xs text-graphite-100">
                            {t("system.llmModel")}
                          </h4>
                          <span className="text-[11px] text-graphite-400 font-mono">
                            {systemStatus?.llm.base_url || "http://localhost:11434"}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        {llmSavedNotice && (
                          <span className="inline-flex items-center gap-1 text-good text-xs font-medium bg-good/10 border border-good/30 rounded-md px-2 py-0.5 animate-fadeIn">
                            <Icon name="check" size={13} />
                            {t("system.saved")}
                          </span>
                        )}

                        {!editingLlm && (
                          <button
                            type="button"
                            onClick={() => setEditingLlm(true)}
                            className="flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-800 px-3 py-1.5 text-xs font-medium text-graphite-200 hover:bg-graphite-750 hover:text-white transition active:scale-[0.98]"
                          >
                            <Icon name="pencil" size={13} />
                            <span>{t("system.configureLlm")}</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={handlePingLlm}
                          disabled={pinging}
                          className="flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-800 px-3 py-1.5 text-xs font-medium text-graphite-200 hover:bg-graphite-750 hover:text-white transition disabled:opacity-50"
                        >
                          <Icon name="refresh" size={13} className={pinging ? "animate-spin" : ""} />
                          <span>{pinging ? t("system.pinging") : t("system.pingLlm")}</span>
                        </button>
                      </div>
                    </div>

                    {editingLlm ? (
                      <div className="space-y-3 pt-3 border-t border-graphite-850">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-graphite-300">
                            {t("system.apiUrl")}
                          </label>
                          <input
                            type="text"
                            value={llmBaseUrl}
                            onChange={(e) => setLlmBaseUrl(e.target.value)}
                            placeholder="http://localhost:11434/v1"
                            className="w-full rounded-lg border border-graphite-800 bg-graphite-950 px-3 py-1.5 text-xs font-mono text-graphite-100 placeholder-graphite-500 outline-none focus:border-graphite-500"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-graphite-300">
                            {t("system.modelName")}
                          </label>
                          <input
                            type="text"
                            value={llmModel}
                            onChange={(e) => setLlmModel(e.target.value)}
                            placeholder="qwen2.5-coder:14b"
                            className="w-full rounded-lg border border-graphite-800 bg-graphite-950 px-3 py-1.5 text-xs font-mono text-graphite-100 placeholder-graphite-500 outline-none focus:border-graphite-500"
                          />
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-[11px] font-medium text-graphite-300">
                            {t("system.contextWindow")}
                          </label>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {[8192, 16384, 32768, 65536, 131072].map((ctx) => (
                              <button
                                key={ctx}
                                type="button"
                                onClick={() => setLlmNumCtx(ctx)}
                                className={`rounded-md px-2.5 py-1 text-[11px] font-mono transition ${
                                  llmNumCtx === ctx
                                    ? "bg-graphite-700 text-graphite-100 font-semibold border border-graphite-600"
                                    : "bg-graphite-850 text-graphite-400 hover:text-graphite-200"
                                }`}
                              >
                                {ctx / 1024}k
                              </button>
                            ))}
                            <input
                              type="number"
                              min={1024}
                              max={262144}
                              step={1024}
                              value={llmNumCtx}
                              onChange={(e) => setLlmNumCtx(Number(e.target.value))}
                              className="w-24 rounded-md border border-graphite-800 bg-graphite-950 px-2 py-0.5 text-[11px] font-mono text-graphite-100 outline-none focus:border-graphite-500"
                            />
                          </div>
                        </div>

                        {llmError && (
                          <div className="rounded-lg border border-bad/30 bg-bad/10 p-2 text-xs text-bad">
                            {llmError}
                          </div>
                        )}

                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-graphite-850">
                          <button
                            type="button"
                            onClick={handleCancelEditLlm}
                            disabled={savingLlm}
                            className="rounded-lg border border-graphite-750 bg-transparent px-3 py-1.5 text-xs font-medium text-graphite-300 hover:bg-graphite-800 hover:text-graphite-100 transition disabled:opacity-50"
                          >
                            {t("system.cancelEdit")}
                          </button>
                          <button
                            type="button"
                            onClick={handleSaveLlm}
                            disabled={savingLlm}
                            className="flex items-center gap-1.5 rounded-lg bg-graphite-100 px-3.5 py-1.5 text-xs font-semibold text-graphite-950 hover:bg-white transition disabled:opacity-50 shadow-sm"
                          >
                            {savingLlm ? (
                              <span>Сохранение...</span>
                            ) : (
                              <>
                                <Icon name="check" size={13} />
                                <span>{t("system.saveLlm")}</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2 text-xs pt-1 border-t border-graphite-850">
                        <div className="flex items-center justify-between py-1">
                          <span className="text-graphite-400">Активная модель</span>
                          <span className="font-mono font-medium text-graphite-200">
                            {systemStatus?.llm.model || "qwen2.5-coder:14b"}
                          </span>
                        </div>
                        <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                          <span className="text-graphite-400">Контекстное окно</span>
                          <span className="font-mono text-graphite-200">
                            {systemStatus?.llm.num_ctx
                              ? `${(systemStatus.llm.num_ctx / 1024).toFixed(0)}k токенов (${systemStatus.llm.num_ctx.toLocaleString()} токенов)`
                              : "32k токенов"}
                          </span>
                        </div>

                        {pingResult && (
                          <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                            <span className="text-graphite-400">Статус связи</span>
                            {pingResult.status === "ok" ? (
                              <span className="inline-flex items-center gap-1.5 text-good text-xs font-medium bg-good/10 border border-good/30 rounded-md px-2 py-0.5">
                                <span className="h-1.5 w-1.5 rounded-full bg-good" />
                                {t("system.pingOnline", { ms: pingResult.latency_ms ?? 0 })}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-bad text-xs font-medium bg-bad/10 border border-bad/30 rounded-md px-2 py-0.5">
                                <span className="h-1.5 w-1.5 rounded-full bg-bad" />
                                {t("system.pingOffline")}
                                {pingResult.error ? ` (${pingResult.error})` : ""}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Карточка 2: Хранилище SQLite / DuckDB */}
                  <div className="rounded-xl border border-graphite-800 bg-graphite-950/60 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-graphite-800 text-graphite-200 border border-graphite-700">
                          <Icon name="database" size={14} />
                        </span>
                        <div>
                          <h4 className="font-semibold text-xs text-graphite-100">
                            {t("system.storage")}
                          </h4>
                          <span className="text-[11px] text-graphite-400 font-mono">
                            SQLite / DuckDB
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleCleanTemp}
                        disabled={cleaningTemp}
                        className="flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-800 px-3 py-1.5 text-xs font-medium text-graphite-200 hover:bg-graphite-750 hover:text-white transition disabled:opacity-50"
                        title={t("system.cleanTemp")}
                      >
                        <Icon name="trash" size={13} className={cleaningTemp ? "animate-spin" : ""} />
                        <span>{cleaningTemp ? t("system.cleaning") : t("system.cleanTemp")}</span>
                      </button>
                    </div>

                    {cleanTempNotice && (
                      <div className="rounded-lg border border-good/40 bg-good/10 p-2 text-xs text-good animate-fadeIn">
                        {cleanTempNotice}
                      </div>
                    )}

                    <div className="space-y-2 text-xs pt-1 border-t border-graphite-850">
                      <div className="flex items-center justify-between py-1">
                        <span className="text-graphite-400">{t("system.duckdbSize")}</span>
                        <span className="font-mono text-graphite-200">
                          {systemStatus?.storage.duckdb_size_formatted || "0 B"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                        <span className="text-graphite-400">{t("system.sqliteSize")}</span>
                        <span className="font-mono text-graphite-200">
                          {systemStatus?.storage.sqlite_size_formatted || "0 B"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                        <span className="text-graphite-400">{t("system.activeTables")}</span>
                        <span className="font-mono text-graphite-200">
                          {systemStatus?.storage.active_tables_count ?? 0}
                        </span>
                      </div>
                      <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                        <span className="text-graphite-400">{t("system.tempTables")}</span>
                        <span className="font-mono text-graphite-200">
                          {systemStatus?.storage.temp_tables_count ?? 0}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Карточка 3: Песочница WASM */}
                  <div className="rounded-xl border border-graphite-800 bg-graphite-950/60 p-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-graphite-800 text-graphite-200 border border-graphite-700">
                          <Icon name="settings" size={14} />
                        </span>
                        <div>
                          <h4 className="font-semibold text-xs text-graphite-100">
                            {t("system.sandboxStatus")}
                          </h4>
                          <span className="text-[11px] text-graphite-400 font-mono">
                            {systemStatus?.sandbox.runtime === "wasm"
                              ? "WebAssembly (Isolated)"
                              : "Python Native Subprocess"}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleTestSandbox}
                        disabled={testingSandbox}
                        className="flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-800 px-3 py-1.5 text-xs font-medium text-graphite-200 hover:bg-graphite-750 hover:text-white transition disabled:opacity-50"
                      >
                        <Icon name="refresh" size={13} className={testingSandbox ? "animate-spin" : ""} />
                        <span>
                          {testingSandbox ? t("system.testingSandbox") : t("system.testSandbox")}
                        </span>
                      </button>
                    </div>

                    <div className="space-y-2 text-xs pt-1 border-t border-graphite-850">
                      <div className="flex items-center justify-between py-1">
                        <span className="text-graphite-400">Лимиты ресурсов</span>
                        <span className="font-mono text-graphite-200">
                          {systemStatus?.sandbox.memory_limit_mb ?? 256} MB / {systemStatus?.sandbox.timeout_s ?? 15} с
                        </span>
                      </div>
                      <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                        <span className="text-graphite-400">Доступность среды</span>
                        <span className="text-good font-medium">
                          {systemStatus?.sandbox.installed
                            ? t("system.sandboxAvailable")
                            : t("system.sandboxNotInstalled")}
                        </span>
                      </div>

                      {sandboxResult && (
                        <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                          <span className="text-graphite-400">Результат теста</span>
                          {sandboxResult.status === "ok" ? (
                            <span className="inline-flex items-center gap-1.5 text-good text-xs font-medium bg-good/10 border border-good/30 rounded-md px-2 py-0.5">
                              <span className="h-1.5 w-1.5 rounded-full bg-good" />
                              {t("system.sandboxOk", { ms: sandboxResult.execution_time_ms ?? 0 })}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-bad text-xs font-medium bg-bad/10 border border-bad/30 rounded-md px-2 py-0.5">
                              <span className="h-1.5 w-1.5 rounded-full bg-bad" />
                              {sandboxResult.error || "ошибка"}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Карточка 4: Параметры планировщика шагов */}
                  <div className="rounded-xl border border-graphite-800 bg-graphite-950/60 p-4 space-y-3">
                    <div className="flex items-start justify-between">
                      <div>
                        <h4 className="font-semibold text-xs text-graphite-100">
                          {t("system.maxSteps")}
                        </h4>
                        <p className="text-[11.5px] text-graphite-400 pt-0.5">
                          {t("system.maxStepsHint")}
                        </p>
                      </div>

                      {stepsSavedNotice && (
                        <span className="inline-flex items-center gap-1 text-good text-xs font-medium bg-good/10 border border-good/30 rounded-md px-2 py-0.5 animate-fadeIn">
                          <Icon name="check" size={13} />
                          {t("system.saved")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-4 pt-1">
                      <input
                        type="range"
                        min={3}
                        max={20}
                        step={1}
                        value={maxSteps}
                        disabled={savingSteps}
                        onChange={(e) => handleMaxStepsChange(Number(e.target.value))}
                        className="flex-1 accent-graphite-100 cursor-pointer"
                      />

                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={savingSteps || maxSteps <= 3}
                          onClick={() => handleMaxStepsChange(maxSteps - 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-graphite-750 bg-graphite-800 text-graphite-300 hover:bg-graphite-700 hover:text-white transition disabled:opacity-40"
                        >
                          <Icon name="minus" size={12} />
                        </button>

                        <span className="min-w-[4.5rem] text-center font-mono text-xs font-bold text-graphite-100">
                          {maxSteps} шагов
                        </span>

                        <button
                          type="button"
                          disabled={savingSteps || maxSteps >= 20}
                          onClick={() => handleMaxStepsChange(maxSteps + 1)}
                          className="flex h-7 w-7 items-center justify-center rounded-lg border border-graphite-750 bg-graphite-800 text-graphite-300 hover:bg-graphite-700 hover:text-white transition disabled:opacity-40"
                        >
                          <Icon name="plus" size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {createModalOpen && (
        <CreateCustomToolModal
          availableTables={availableTables}
          onClose={() => setCreateModalOpen(false)}
          onCreated={handleToolCreated}
        />
      )}

      {toolToDisable && (
        <DisableBuiltinToolModal
          tool={toolToDisable}
          onClose={() => setToolToDisable(null)}
          onConfirm={handleConfirmDisableBuiltin}
        />
      )}
    </div>
  );
}
