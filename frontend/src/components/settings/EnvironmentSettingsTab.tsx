"use client";

import { useEffect, useState } from "react";
import {
  cleanTempTablesApi,
  fetchSystemStatusApi,
  pingLlmApi,
  testSandboxApi,
  updateRuntimeConfigApi,
} from "@/api/client";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import {
  MAX_PLANNER_STEPS,
  MIN_PLANNER_STEPS,
  type CleanTempResponse,
  type PingLLMResponse,
  type SandboxTestResponse,
  type SystemStatus,
} from "@/types/tools";

export default function EnvironmentSettingsTab() {
  const t = useT();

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

  // Embedding model state
  const [editingEmbed, setEditingEmbed] = useState(false);
  const [embedModel, setEmbedModel] = useState("");
  const [embedBaseUrl, setEmbedBaseUrl] = useState("");
  const [savingEmbed, setSavingEmbed] = useState(false);
  const [embedSavedNotice, setEmbedSavedNotice] = useState(false);
  const [embedError, setEmbedError] = useState<string | null>(null);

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
    loadSystemStatus();
  }, []);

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
      setEmbedModel(data.embeddings.model);
      setEmbedBaseUrl(data.embeddings.base_url);
    } catch (err: any) {
      setSystemError(err.detail || err.message || "Ошибка загрузки статуса системы");
    } finally {
      setLoadingSystem(false);
    }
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

  async function handleSaveEmbed() {
    setSavingEmbed(true);
    setEmbedError(null);
    try {
      const res = await updateRuntimeConfigApi({
        embed_model: embedModel.trim(),
        embed_base_url: embedBaseUrl.trim(),
      });
      if (systemStatus) {
        setSystemStatus({
          ...systemStatus,
          embeddings: { model: res.embed_model, base_url: res.embed_base_url },
        });
      }
      setEmbedModel(res.embed_model);
      setEmbedBaseUrl(res.embed_base_url);
      setEditingEmbed(false);
      setEmbedSavedNotice(true);
      setTimeout(() => setEmbedSavedNotice(false), 2500);
    } catch (err: any) {
      setEmbedError(err.detail || err.message || "Ошибка сохранения параметров эмбеддингов");
    } finally {
      setSavingEmbed(false);
    }
  }

  function handleCancelEditEmbed() {
    if (systemStatus) {
      setEmbedModel(systemStatus.embeddings.model);
      setEmbedBaseUrl(systemStatus.embeddings.base_url);
    }
    setEditingEmbed(false);
    setEmbedError(null);
  }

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

  async function commitMaxSteps(val: number) {
    const clamped = Math.max(MIN_PLANNER_STEPS, Math.min(MAX_PLANNER_STEPS, val));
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

  function handleSliderChange(val: number) {
    const clamped = Math.max(MIN_PLANNER_STEPS, Math.min(MAX_PLANNER_STEPS, val));
    setMaxSteps(clamped);
  }

  function handleSliderCommit() {
    commitMaxSteps(maxSteps);
  }

  function handleStepDelta(delta: number) {
    const next = Math.max(MIN_PLANNER_STEPS, Math.min(MAX_PLANNER_STEPS, maxSteps + delta));
    commitMaxSteps(next);
  }

  return (
    <div className="space-y-4 w-full">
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

          {/* Карточка: Модель эмбеддингов */}
          <div className="rounded-xl border border-graphite-800 bg-graphite-950/60 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-graphite-800 text-graphite-200 border border-graphite-700">
                  <Icon name="search" size={14} />
                </span>
                <div>
                  <h4 className="font-semibold text-xs text-graphite-100">
                    {t("system.embeddings")}
                  </h4>
                  <span className="text-[11px] text-graphite-400 font-mono">
                    {systemStatus?.embeddings.model || t("system.embeddingsOff")}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {embedSavedNotice && (
                  <span className="inline-flex items-center gap-1 text-good text-xs font-medium bg-good/10 border border-good/30 rounded-md px-2 py-0.5 animate-fadeIn">
                    <Icon name="check" size={13} />
                    {t("system.saved")}
                  </span>
                )}

                {!editingEmbed && (
                  <button
                    type="button"
                    onClick={() => setEditingEmbed(true)}
                    className="flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-800 px-3 py-1.5 text-xs font-medium text-graphite-200 hover:bg-graphite-750 hover:text-white transition active:scale-[0.98]"
                  >
                    <Icon name="pencil" size={13} />
                    <span>{t("system.configureLlm")}</span>
                  </button>
                )}
              </div>
            </div>

            {editingEmbed ? (
              <div className="space-y-3 pt-3 border-t border-graphite-850">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-graphite-300">
                    {t("system.embedModel")}
                  </label>
                  <input
                    type="text"
                    value={embedModel}
                    onChange={(e) => setEmbedModel(e.target.value)}
                    placeholder="bge-m3"
                    className="w-full rounded-lg border border-graphite-800 bg-graphite-950 px-3 py-1.5 text-xs font-mono text-graphite-100 placeholder-graphite-500 outline-none focus:border-graphite-500"
                  />
                  <p className="text-[11px] text-graphite-500">{t("system.embedModelHint")}</p>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-graphite-300">
                    {t("system.embedBaseUrl")}
                  </label>
                  <input
                    type="text"
                    value={embedBaseUrl}
                    onChange={(e) => setEmbedBaseUrl(e.target.value)}
                    placeholder={systemStatus?.llm.base_url || "http://localhost:11434/v1"}
                    className="w-full rounded-lg border border-graphite-800 bg-graphite-950 px-3 py-1.5 text-xs font-mono text-graphite-100 placeholder-graphite-500 outline-none focus:border-graphite-500"
                  />
                  <p className="text-[11px] text-graphite-500">{t("system.embedBaseUrlHint")}</p>
                </div>

                {embedError && (
                  <div className="rounded-lg border border-bad/30 bg-bad/10 p-2 text-xs text-bad">
                    {embedError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-2 border-t border-graphite-850">
                  <button
                    type="button"
                    onClick={handleCancelEditEmbed}
                    disabled={savingEmbed}
                    className="rounded-lg border border-graphite-750 bg-transparent px-3 py-1.5 text-xs font-medium text-graphite-300 hover:bg-graphite-800 hover:text-graphite-100 transition disabled:opacity-50"
                  >
                    {t("system.cancelEdit")}
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveEmbed}
                    disabled={savingEmbed}
                    className="flex items-center gap-1.5 rounded-lg bg-graphite-100 px-3.5 py-1.5 text-xs font-semibold text-graphite-950 hover:bg-white transition disabled:opacity-50 shadow-sm"
                  >
                    {savingEmbed ? (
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
                  <span className="text-graphite-400">{t("system.activeEmbedModel")}</span>
                  <span className="font-mono font-medium text-graphite-200">
                    {systemStatus?.embeddings.model || t("system.embeddingsOff")}
                  </span>
                </div>
                <div className="flex items-center justify-between py-1 border-t border-graphite-850">
                  <span className="text-graphite-400">{t("system.embedServer")}</span>
                  <span className="font-mono text-graphite-200">
                    {systemStatus?.embeddings.base_url || t("system.embedSameServer")}
                  </span>
                </div>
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

            <div className="space-y-2.5 pt-1">
              <div className="flex items-center gap-4">
                <input
                  type="range"
                  min={MIN_PLANNER_STEPS}
                  max={MAX_PLANNER_STEPS}
                  step={1}
                  value={maxSteps}
                  onChange={(e) => handleSliderChange(Number(e.target.value))}
                  onPointerUp={handleSliderCommit}
                  onMouseUp={handleSliderCommit}
                  onTouchEnd={handleSliderCommit}
                  onKeyUp={handleSliderCommit}
                  className="flex-1 accent-kpi cursor-pointer h-2 bg-graphite-800 rounded-lg"
                />

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={savingSteps || maxSteps <= MIN_PLANNER_STEPS}
                    onClick={() => handleStepDelta(-1)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-graphite-750 bg-graphite-800 text-graphite-300 hover:bg-graphite-700 hover:text-white transition disabled:opacity-40"
                    title="Уменьшить на 1"
                  >
                    <Icon name="minus" size={12} />
                  </button>

                  <span className="min-w-[4.8rem] text-center font-mono text-xs font-bold text-graphite-100 bg-graphite-900 border border-graphite-800 px-2 py-1 rounded-md">
                    {maxSteps} шагов
                  </span>

                  <button
                    type="button"
                    disabled={savingSteps || maxSteps >= MAX_PLANNER_STEPS}
                    onClick={() => handleStepDelta(1)}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border border-graphite-750 bg-graphite-800 text-graphite-300 hover:bg-graphite-700 hover:text-white transition disabled:opacity-40"
                    title="Увеличить на 1"
                  >
                    <Icon name="plus" size={12} />
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={savingSteps || maxSteps === 12}
                  onClick={() => commitMaxSteps(12)}
                  className="px-2.5 py-1 rounded text-xs font-medium transition border bg-graphite-900 border-graphite-800 text-graphite-300 hover:bg-graphite-800 hover:text-white disabled:opacity-40 disabled:pointer-events-none"
                >
                  По умолчанию
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
