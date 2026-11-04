"use client";

import { useEffect, useState } from "react";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import type { ToolItem } from "@/types/tools";

interface DisableBuiltinToolModalProps {
  tool: ToolItem;
  onClose: () => void;
  onConfirm: (tool: ToolItem, dontAskAgain: boolean) => Promise<void>;
}

export default function DisableBuiltinToolModal({
  tool,
  onClose,
  onConfirm,
}: DisableBuiltinToolModalProps) {
  const t = useT();
  const [countdown, setCountdown] = useState(5);
  const [riskConfirmed, setRiskConfirmed] = useState(false);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (countdown <= 0) return;
    const interval = setInterval(() => {
      setCountdown((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [countdown]);

  const canConfirm = countdown === 0 && riskConfirmed && !saving;

  async function handleConfirm() {
    if (!canConfirm) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      await onConfirm(tool, dontAskAgain);
      onClose();
    } catch (err: any) {
      setErrorMsg(err.detail || err.message || "Ошибка отключения инструмента");
      setSaving(false);
    }
  }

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
              {t("tools.disableBuiltinTitle")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="text-graphite-400 hover:text-graphite-100 transition"
            title={t("common.close")}
          >
            <Icon name="x" size={18} />
          </button>
        </div>

        {/* Текст предупреждения */}
        <div className="rounded-xl border border-warn/30 bg-warn/10 p-3.5 space-y-2">
          <p className="text-xs leading-relaxed text-graphite-200">
            {t("tools.disableBuiltinWarning", { name: tool.name })}
          </p>
        </div>

        {/* Сводка инструмента */}
        <div className="rounded-xl border border-graphite-800 bg-graphite-950/70 p-3.5 space-y-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-mono text-sm font-bold text-graphite-100">{tool.name}</span>
            <span className="rounded bg-graphite-800 px-2 py-0.5 text-[10.5px] font-mono text-graphite-400">
              {tool.kind}
            </span>
            <span className="rounded-md bg-graphite-800 px-2 py-0.5 text-[10.5px] font-medium text-graphite-400">
              {t("tools.badgeBuiltin")}
            </span>
          </div>
          <p className="text-xs text-graphite-300 leading-normal">{tool.description}</p>
          {tool.signature && (
            <div className="font-mono text-[11px] text-graphite-500 pt-0.5">
              arguments: {tool.signature}
            </div>
          )}
        </div>

        {/* Чекбоксы подтверждения */}
        <div className="space-y-2 py-1">
          <label className="flex items-center gap-2.5 cursor-pointer text-xs text-graphite-100 select-none">
            <input
              type="checkbox"
              checked={riskConfirmed}
              onChange={(e) => setRiskConfirmed(e.target.checked)}
              className="h-4 w-4 rounded border-graphite-600 cursor-pointer"
            />
            <span className="font-medium leading-none">{t("tools.riskCheckbox")}</span>
          </label>

          <label className="flex items-center gap-2.5 cursor-pointer text-xs text-graphite-300 select-none">
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(e) => setDontAskAgain(e.target.checked)}
              className="h-4 w-4 rounded border-graphite-600 cursor-pointer"
            />
            <span className="font-normal leading-none text-graphite-300">{t("tools.dontAskAgain")}</span>
          </label>
        </div>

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
            onClick={onClose}
            disabled={saving}
            className="rounded-lg border border-graphite-700 bg-transparent px-4 py-2 text-xs font-medium text-graphite-300 hover:bg-graphite-800 hover:text-graphite-100 transition disabled:opacity-50"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!canConfirm}
            className="flex items-center gap-2 rounded-lg bg-bad/90 hover:bg-bad text-white px-4 py-2 text-xs font-semibold disabled:bg-graphite-800 disabled:text-graphite-500 disabled:cursor-not-allowed shadow-md transition"
          >
            {saving ? (
              <span>{t("tools.saving")}</span>
            ) : countdown > 0 ? (
              <span>{t("tools.riskCountdown", { seconds: countdown })}</span>
            ) : (
              <span>{t("tools.disableBuiltinConfirm")}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
