"use client";

import { useEffect, useState } from "react";
import { deleteCustomToolApi, fetchToolsApi, updateCustomToolApi } from "@/api/client";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import type { ToolItem } from "@/types/tools";
import CreateCustomToolModal from "./CreateCustomToolModal";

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

  const [createModalOpen, setCreateModalOpen] = useState(false);

  useEffect(() => {
    loadTools();
  }, []);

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

  async function handleToggleEnabled(tool: ToolItem) {
    const nextEnabled = !tool.enabled;
    try {
      const updated = await updateCustomToolApi(tool.name, { enabled: nextEnabled });
      setToolsList((prev) =>
        prev.map((t) => (t.name === tool.name ? { ...t, enabled: updated.enabled } : t))
      );
    } catch (err: any) {
      alert(err.detail || err.message || "Не удалось изменить статус инструмента");
    }
  }

  async function handleDeleteTool(tool: ToolItem) {
    const confirmed = window.confirm(t("tools.deleteConfirm", { name: tool.name }));
    if (!confirmed) return;

    try {
      await deleteCustomToolApi(tool.name);
      setToolsList((prev) => prev.filter((t) => t.name !== tool.name));
    } catch (err: any) {
      alert(err.detail || err.message || "Не удалось удалить инструмент");
    }
  }

  function handleToolCreated(created: ToolItem) {
    setToolsList((prev) => [created, ...prev]);
  }

  const customCount = toolsList.filter((t) => t.is_custom).length;
  const builtinCount = toolsList.filter((t) => !t.is_custom).length;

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
              {/* Панель действий: фильтры, поиск, кнопка добавления */}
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
                      className="h-11 w-48 sm:w-64 rounded-lg border border-graphite-800 bg-graphite-950 pl-8 pr-3 text-xs text-graphite-100 placeholder-graphite-500 outline-none focus:border-graphite-500"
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
                          {tool.is_custom && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleToggleEnabled(tool)}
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
            <div className="space-y-4 max-w-xl">
              <div className="rounded-xl border border-graphite-800 bg-graphite-950/60 p-4 space-y-3">
                <h4 className="font-medium text-xs text-graphite-200 uppercase tracking-wider">
                  Окружение исполнителя
                </h4>

                <div className="space-y-2 text-xs">
                  <div className="flex justify-between py-1 border-b border-graphite-850">
                    <span className="text-graphite-400">{t("system.llmModel")}</span>
                    <span className="font-mono text-graphite-200">qwen2.5-coder:14b</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-graphite-850">
                    <span className="text-graphite-400">{t("system.storage")}</span>
                    <span className="font-mono text-graphite-200">DuckDB / SQLite</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-graphite-850">
                    <span className="text-graphite-400">{t("system.sandboxStatus")}</span>
                    <span className="text-graphite-200">{t("system.sandboxAvailable")}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-graphite-400">План шагов (максимум)</span>
                    <span className="font-mono text-graphite-200">12 шагов</span>
                  </div>
                </div>
              </div>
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
    </div>
  );
}
