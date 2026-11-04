"use client";

import { useEffect, useState } from "react";
import {
  deleteCustomToolApi,
  fetchToolsApi,
  resetBuiltinToolsApi,
  updateCustomToolApi,
} from "@/api/client";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import type { ToolItem } from "@/types/tools";
import CreateCustomToolModal from "./CreateCustomToolModal";
import DisableBuiltinToolModal from "./DisableBuiltinToolModal";

type FilterTab = "all" | "custom" | "builtin";

interface ToolsManagementTabProps {
  availableTables?: string[];
  onToolsLoaded?: (count: number) => void;
}

export default function ToolsManagementTab({
  availableTables = [],
  onToolsLoaded,
}: ToolsManagementTabProps) {
  const t = useT();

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

  useEffect(() => {
    loadTools();
  }, []);

  async function loadTools() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await fetchToolsApi();
      setToolsList(data);
      if (onToolsLoaded) {
        onToolsLoaded(data.length);
      }
    } catch (err: any) {
      setErrorMsg(err.detail || err.message || "Ошибка загрузки инструментов");
    } finally {
      setLoading(false);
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
      setToolToDisable(tool);
    } else {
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

                  {tool.load_error && (
                    <div className="flex items-center gap-1.5 rounded-lg border border-bad/30 bg-bad/10 px-2.5 py-1 text-[11px] text-bad mt-1.5">
                      <Icon name="alertTriangle" size={13} className="shrink-0" />
                      <span>Ошибка загрузки: {tool.load_error}</span>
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

      {/* Модалки создания и отключения */}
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
