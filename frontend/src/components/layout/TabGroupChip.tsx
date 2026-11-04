"use client";

/**
 * Плашка группы вкладок: цвет, название (правится двойным щелчком), число участников,
 * сворачивание и меню. Служит целью для перетаскивания вкладок, сама не перетаскивается.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useRouter } from "next/navigation";
import { useT, tabsLabel } from "@/i18n/useT";
import { tabHref, useUiStore } from "@/store/uiStore";
import type { TabGroup } from "@/lib/tabGroups";
import Icon from "@/components/ui/Icon";
import ConfirmDialog from "./ConfirmDialog";
import TabMenu, { anchorAt, type MenuAnchor } from "./TabMenu";

/** Готовые классы Tailwind на каждый цвет: склейка имён в рантайме не попадает в сборку. */
const TINT: Record<TabGroup["color"], string> = {
  slate: "bg-tab-slate/15 border-tab-slate/40 text-tab-slate",
  blue: "bg-tab-blue/15 border-tab-blue/40 text-tab-blue",
  green: "bg-tab-green/15 border-tab-green/40 text-tab-green",
  amber: "bg-tab-amber/15 border-tab-amber/40 text-tab-amber",
  rose: "bg-tab-rose/15 border-tab-rose/40 text-tab-rose",
  violet: "bg-tab-violet/15 border-tab-violet/40 text-tab-violet",
  cyan: "bg-tab-cyan/15 border-tab-cyan/40 text-tab-cyan",
  orange: "bg-tab-orange/15 border-tab-orange/40 text-tab-orange",
};

export interface TabGroupChipProps {
  group: TabGroup;
  memberCount: number;
  width: number;
  /** Анимации разрешены (нет системного «уменьшить движение»). */
  motion: boolean;
  /** Плашка появляется впервые (а не перемонтирована переходом по маршруту). */
  animateIn: boolean;
  exiting: boolean;
  dropTarget: boolean;
  /** Плашка сейчас в режиме переименования (в том числе сразу после создания группы). */
  editing: boolean;
  /** Активная вкладка — участник этой группы: после удаления группы уводим на следующую. */
  activeMember: boolean;
  onStartEdit: () => void;
  onEndEdit: () => void;
  onDragEnterChip: () => void;
  onDropChip: (fromKey: string) => void;
}

export default function TabGroupChip({
  group,
  memberCount,
  width,
  motion,
  animateIn,
  exiting,
  dropTarget,
  editing,
  activeMember,
  onStartEdit,
  onEndEdit,
  onDragEnterChip,
  onDropChip,
}: TabGroupChipProps) {
  const t = useT();
  const router = useRouter();
  const locale = useUiStore((s) => s.locale);
  const renameGroup = useUiStore((s) => s.renameGroup);
  const setGroupColor = useUiStore((s) => s.setGroupColor);
  const toggleGroupCollapsed = useUiStore((s) => s.toggleGroupCollapsed);
  const dissolveGroup = useUiStore((s) => s.dissolveGroup);
  const deleteGroupAndCloseTabs = useUiStore((s) => s.deleteGroupAndCloseTabs);

  const [draft, setDraft] = useState(group.name);
  const [menu, setMenu] = useState<MenuAnchor | null>(null);
  // Подтверждение нужно только разрушительному удалению: оно закрывает вкладки группы
  const [confirming, setConfirming] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const countLabel = tabsLabel(locale, memberCount);

  useEffect(() => {
    if (!editing) return;
    setDraft(group.name);
    const input = inputRef.current;
    if (input) {
      input.focus();
      input.select();
    }
  }, [editing, group.name]);

  useEffect(
    () => () => {
      if (clickTimer.current !== null) clearTimeout(clickTimer.current);
    },
    [],
  );

  function commit() {
    const name = draft.trim();
    // Пустое имя не сохраняем: renameGroup его игнорирует, но и выходить некуда
    if (name) renameGroup(group.id, name);
    onEndEdit();
  }

  // Одиночный щелчок разворачивает полосу, двойной — переименование:
  // отложенный toggle снимается, если рядом пришёл второй щелчок
  function handleChipClick() {
    if (clickTimer.current !== null) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
      return;
    }
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      toggleGroupCollapsed(group.id);
    }, 200);
  }

  function handleDoubleClick(e: React.MouseEvent) {
    const target = e.target as HTMLElement;
    if (target.closest("button") || target.closest("input")) return;
    if (clickTimer.current !== null) {
      clearTimeout(clickTimer.current);
      clickTimer.current = null;
    }
    onStartEdit();
  }

  const style = { width, maxWidth: width, flex: "0 0 auto", "--tab-w": `${width}px` } as CSSProperties;
  // Выход важнее входа: уходящая плашка доигрывает свою анимацию
  const animation = exiting
    ? motion
      ? "animate-group-out"
      : ""
    : animateIn && motion
      ? "animate-group-in"
      : "";

  return (
    <>
      <div
        data-motion="tab"
        style={style}
        onDragEnter={onDragEnterChip}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onDropChip(e.dataTransfer.getData("text/plain"));
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu(anchorAt(e.clientX, e.clientY));
        }}
        onClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest("button") || target.closest("input")) return;
          handleChipClick();
        }}
        onDoubleClick={handleDoubleClick}
        title={`${group.name} · ${countLabel}`}
        className={`group relative flex h-7 shrink-0 items-center gap-1 self-center overflow-hidden rounded-md border px-1.5 text-[12.5px] tab-transition ${TINT[group.color]} ${
          dropTarget ? "ring-2 ring-inset ring-graphite-300" : ""
        } ${exiting ? "pointer-events-none" : ""} ${animation}`}
      >
        <button
          type="button"
          onClick={() => toggleGroupCollapsed(group.id)}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-80 hover:opacity-100"
          title={group.collapsed ? t("tabs.group.expand") : t("tabs.group.collapse")}
        >
          <Icon name={group.collapsed ? "chevronRight" : "chevronDown"} size={12} />
        </button>
        {editing ? (
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onEndEdit();
              }
            }}
            placeholder={t("tabs.group.namePlaceholder")}
            aria-label={t("tabs.group.rename")}
            className="min-w-0 flex-1 rounded bg-graphite-950/70 px-1 text-[12px] text-graphite-50 outline-none placeholder:text-graphite-500"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate font-medium">{group.name}</span>
        )}
        {!editing && (
          <span
            className="shrink-0 rounded bg-graphite-950/30 px-1 text-[10.5px] tabular-nums opacity-80"
            title={countLabel}
          >
            {memberCount}
          </span>
        )}
        <button
          type="button"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu({ top: rect.bottom, bottom: rect.bottom, left: rect.left, right: rect.right });
          }}
          className="flex h-4 w-4 shrink-0 items-center justify-center rounded opacity-70 hover:opacity-100"
          title={`${group.name} · ${countLabel}`}
        >
          <Icon name="moreHorizontal" size={12} />
        </button>
      </div>
      {menu && (
        <TabMenu
          kind="group"
          anchor={menu}
          group={group}
          onRename={() => onStartEdit()}
          onColor={(color) => setGroupColor(group.id, color)}
          onToggleCollapse={() => toggleGroupCollapsed(group.id)}
          onDissolve={() => dissolveGroup(group.id)}
          onDelete={() => setConfirming(true)}
          onClose={() => setMenu(null)}
        />
      )}
      {confirming && (
        <ConfirmDialog
          title={t("tabs.deleteGroupTitle")}
          body={t("tabs.deleteGroupBody")}
          confirmLabel={t("tabs.deleteGroupConfirm")}
          cancelLabel={t("tabs.cancel")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            const next = deleteGroupAndCloseTabs(group.id);
            // Активная вкладка была в группе — уводим на ту, что стала активной
            if (activeMember) router.push(next ? tabHref(next) : "/");
          }}
        />
      )}
    </>
  );
}
