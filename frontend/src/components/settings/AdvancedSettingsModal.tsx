"use client";

import { useState } from "react";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import EnvironmentSettingsTab from "./EnvironmentSettingsTab";
import ToolsManagementTab from "./ToolsManagementTab";

export default function AdvancedSettingsModal({
  availableTables = [],
  onClose,
}: {
  availableTables?: string[];
  onClose: () => void;
}) {
  const t = useT();
  const [activeTab, setActiveTab] = useState<"tools" | "system">("tools");
  const [toolsCount, setToolsCount] = useState<number | null>(null);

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
            {t("settings.tabTools")} {toolsCount !== null ? `(${toolsCount})` : ""}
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
          {activeTab === "tools" ? (
            <ToolsManagementTab
              availableTables={availableTables}
              onToolsLoaded={setToolsCount}
            />
          ) : (
            <EnvironmentSettingsTab />
          )}
        </div>
      </div>
    </div>
  );
}
