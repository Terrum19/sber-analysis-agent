"use client";

/**
 * «Три точки» шапки — действия со всей полосой: закрыть все вкладки (закреплённые
 * остаются), перегруппировать автоматически, распустить все группы и переключатель
 * режима автоматической группировки (текущий помечен галочкой). Кнопка видна всегда,
 * меню закрывается щелчком снаружи и Escape.
 */
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { tabHref, tabKey, useUiStore } from "@/store/uiStore";
import { useT } from "@/i18n/useT";
import type { AutoGroupMode } from "@/lib/tabGroups";
import Icon from "@/components/ui/Icon";

export interface TabsGlobalMenuProps {
  /** Ключ активной вкладки: если её закрыло действие, уводим на следующую. */
  activeKey: string;
}

const ITEM_CLASS =
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-graphite-300 hover:bg-graphite-800 hover:text-graphite-50";
const MODE_CLASS =
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-graphite-400 hover:bg-graphite-800 hover:text-graphite-200";
const DANGER_CLASS =
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-bad hover:bg-bad/10 hover:text-bad transition";

export default function TabsGlobalMenu({ activeKey }: TabsGlobalMenuProps) {
  const t = useT();
  const router = useRouter();
  const autoGroupMode = useUiStore((s) => s.autoGroupMode);
  const setAutoGroupMode = useUiStore((s) => s.setAutoGroupMode);
  const regroupAutomatically = useUiStore((s) => s.regroupAutomatically);
  const closeAllTabs = useUiStore((s) => s.closeAllTabs);
  const dissolveAllGroups = useUiStore((s) => s.dissolveAllGroups);

  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "confirm_close_all">("menu");
  const rootRef = useRef<HTMLDivElement>(null);

  // Клик снаружи и Escape закрывают меню
  useEffect(() => {
    if (!open) return;

    function handlePointerDown(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setView("menu");
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (view === "confirm_close_all") {
          setView("menu");
        } else {
          setOpen(false);
        }
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open, view]);

  /**
   * Действие вернуло следующую активную вкладку: если той, что была активной,
   * больше нет в полосе (её закрыли), переходим на неё или на приветствие.
   */
  function navigateAfter(next: ReturnType<typeof closeAllTabs>) {
    const activeStillOpen = useUiStore.getState().tabs.some((tab) => tabKey(tab) === activeKey);
    if (activeStillOpen) return;
    router.push(next ? tabHref(next) : "/");
  }

  function run(action: () => void) {
    setOpen(false);
    setView("menu");
    action();
  }

  const modes: { mode: AutoGroupMode; label: string }[] = [
    { mode: "type", label: t("tabs.groupByType") },
    { mode: "dataset", label: t("tabs.groupByDataset") },
    { mode: "none", label: t("tabs.groupByNone") },
  ];

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => {
          setOpen((prev) => !prev);
          setView("menu");
        }}
        className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
          open ? "bg-graphite-800 text-graphite-100" : "text-graphite-400 hover:bg-graphite-800 hover:text-graphite-100"
        }`}
        title={t("tabs.globalActions")}
      >
        <Icon name="moreHorizontal" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-1 min-w-[220px] max-w-[280px] rounded-xl border border-graphite-700 bg-graphite-900 p-1.5 text-graphite-100 shadow-2xl"
        >
          {view === "confirm_close_all" ? (
            <div className="p-1 space-y-2.5">
              <div className="text-[12px] font-semibold text-graphite-100">
                {t("tabs.confirmCloseAllTitle")}
              </div>
              <div className="rounded-lg border border-bad/30 bg-bad/10 p-2 text-[11px] leading-snug text-bad">
                {t("tabs.confirmCloseAllWarning")}
              </div>
              <div className="flex items-center justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setView("menu")}
                  className="rounded-md border border-graphite-700 px-2.5 py-1 text-xs text-graphite-300 hover:bg-graphite-800 transition"
                >
                  {t("tabs.cancel")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    setView("menu");
                    navigateAfter(closeAllTabs());
                  }}
                  className="rounded-md bg-bad px-3 py-1 text-xs font-medium text-white hover:bg-bad/90 transition shadow-sm"
                >
                  {t("tabs.closeAll")}
                </button>
              </div>
            </div>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => setView("confirm_close_all")}
                className={DANGER_CLASS}
              >
                <Icon name="x" size={12} className="shrink-0 text-bad" />
                <span className="min-w-0 truncate">{t("tabs.closeAll")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => run(() => regroupAutomatically())}
                className={ITEM_CLASS}
              >
                <Icon name="refresh" size={12} className="shrink-0 text-graphite-500" />
                <span className="min-w-0 truncate">{t("tabs.regroupAuto")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => run(() => dissolveAllGroups())}
                className={ITEM_CLASS}
              >
                <Icon name="folderOpen" size={12} className="shrink-0 text-graphite-500" />
                <span className="min-w-0 truncate">{t("tabs.dissolveAll")}</span>
              </button>
              <div className="my-1 h-px bg-graphite-800" />
              {modes.map((item) => (
                <button
                  key={item.mode}
                  type="button"
                  role="menuitemradio"
                  aria-checked={autoGroupMode === item.mode}
                  onClick={() =>
                    run(() => {
                      if (autoGroupMode !== item.mode) setAutoGroupMode(item.mode);
                    })
                  }
                  className={MODE_CLASS}
                >
                  <span className="flex w-3 shrink-0 justify-center">
                    {autoGroupMode === item.mode && <Icon name="check" size={12} className="text-graphite-100" />}
                  </span>
                  <span className="min-w-0 truncate">{item.label}</span>
                </button>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}
