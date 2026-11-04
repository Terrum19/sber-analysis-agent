"use client";

/**
 * Всплывающее меню вкладки и группы. Одно на два случая: режим задаётся полем kind.
 * Позиционирование как у ItemActionMenu: после первого рендера прижимаем меню к окну
 * (useLayoutEffect), закрываем по клику снаружи и по Escape.
 * У вкладки из выделения сверху идёт блок пачечных действий, ниже — обычные.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import { GROUP_COLORS, type GroupColor, type TabGroup } from "@/lib/tabGroups";

export interface MenuAnchor {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

/** Якорь у курсора: правый клик открывает меню там, где нажали. */
export function anchorAt(x: number, y: number): MenuAnchor {
  return { top: y, bottom: y, left: x, right: x };
}

/** Готовый набор классов Tailwind: динамическая склейка имён не попадает в сборку. */
const SWATCH: Record<GroupColor, string> = {
  slate: "bg-tab-slate",
  blue: "bg-tab-blue",
  green: "bg-tab-green",
  amber: "bg-tab-amber",
  rose: "bg-tab-rose",
  violet: "bg-tab-violet",
  cyan: "bg-tab-cyan",
  orange: "bg-tab-orange",
};

const ITEM_CLASS =
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-graphite-300 hover:bg-graphite-800 hover:text-graphite-50";
const MUTED_CLASS = "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-graphite-400 hover:bg-graphite-800 hover:text-graphite-200";
const DANGER_CLASS =
  "flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12.5px] text-bad hover:bg-bad/10 hover:text-bad";
const HEADING_CLASS = "px-2 py-1 text-[11px] uppercase tracking-wide text-graphite-500";

/** Пачечные действия: определены, только когда вкладка входит в выделение. */
export interface MenuBulkSelection {
  /** Сколько вкладок в выделении (включая эту). */
  count: number;
  /** null — убрать из групп. */
  onMoveTo: (groupId: string | null) => void;
  onNewGroup: () => void;
  onClose: () => void;
  onClear: () => void;
}

interface TabModeProps {
  kind: "tab";
  anchor: MenuAnchor;
  groups: TabGroup[];
  currentGroupId?: string;
  /** Закреплённая вкладка вне групп: блок перемещения по группам не показывается. */
  pinned: boolean;
  onTogglePin: () => void;
  /** Блок пачечных действий; нет — вкладка не в выделении. */
  selection?: MenuBulkSelection;
  onMoveTo: (groupId: string | null) => void;
  onNewGroup: () => void;
  onCloseTab: () => void;
  onClose: () => void;
}

interface GroupModeProps {
  kind: "group";
  anchor: MenuAnchor;
  group: TabGroup;
  onRename: () => void;
  onColor: (color: GroupColor) => void;
  onToggleCollapse: () => void;
  /** Распустить группу: вкладки остаются открытыми. */
  onDissolve: () => void;
  /** Удалить группу вместе с вкладками (родитель спросит подтверждение). */
  onDelete: () => void;
  onClose: () => void;
}

export type TabMenuProps = TabModeProps | GroupModeProps;

export default function TabMenu(props: TabMenuProps) {
  const t = useT();
  const menuRef = useRef<HTMLDivElement>(null);
  const [groupView, setGroupView] = useState<"menu" | "confirm_delete">("menu");
  const [pos, setPos] = useState({ top: props.anchor.bottom + 4, left: props.anchor.left });

  // Держим меню внутри окна: сначала прикидываем от якоря, потом поправляем по размерам
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const padding = 8;
    const { offsetWidth, offsetHeight } = el;
    const { anchor } = props;

    let left = anchor.left;
    if (left + offsetWidth > window.innerWidth - padding) left = Math.max(padding, anchor.right - offsetWidth);
    if (left < padding) left = padding;

    let top = anchor.bottom + 4;
    if (top + offsetHeight > window.innerHeight - padding) {
      top = Math.max(padding, anchor.top - offsetHeight - 4);
    }

    setPos((prev) => (prev.top === top && prev.left === left ? prev : { top, left }));
  }, [props, groupView]);

  // Клик снаружи и Escape закрывают меню
  useEffect(() => {
    const { onClose } = props;

    function handlePointerDown(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (groupView === "confirm_delete") {
          setGroupView("menu");
        } else {
          onClose();
        }
      }
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [props, groupView]);

  /** Строка группы: одна на блок выделения и на блок одной вкладки. */
  const groupRow = (group: TabGroup, onPick: (groupId: string) => void) => (
    <button
      key={group.id}
      type="button"
      role="menuitem"
      onClick={() => {
        onPick(group.id);
        props.onClose();
      }}
      className={ITEM_CLASS}
    >
      <span className={`h-2 w-2 shrink-0 rounded-full ${SWATCH[group.color]}`} />
      <span className="min-w-0 truncate">{group.name}</span>
    </button>
  );

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ top: pos.top, left: pos.left }}
      className="fixed z-50 min-w-[220px] max-w-[280px] rounded-xl border border-graphite-700 bg-graphite-900 p-1.5 text-graphite-100 shadow-2xl"
      onContextMenu={(e) => e.preventDefault()}
    >
      {props.kind === "tab" ? (
        <>
          {props.selection && (
            <div className={HEADING_CLASS}>{t("tabs.selected", { n: props.selection.count })}</div>
          )}
          <div className={HEADING_CLASS}>{t("tabs.group.moveTo")}</div>
          <div className="max-h-56 overflow-y-auto">
            {props.groups
              .filter((group) => group.id !== props.currentGroupId)
              .map((group) =>
                groupRow(group, (id) => {
                  if (props.selection) props.selection.onMoveTo(id);
                  else props.onMoveTo(id);
                }),
              )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (props.selection) props.selection.onNewGroup();
                else props.onNewGroup();
                props.onClose();
              }}
              className={ITEM_CLASS}
            >
              <Icon name="plus" size={12} className="shrink-0 text-graphite-500" />
              <span className="min-w-0 truncate">{t("tabs.group.new")}</span>
            </button>
            {(props.currentGroupId || props.selection) && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (props.selection) props.selection.onMoveTo(null);
                  else props.onMoveTo(null);
                  props.onClose();
                }}
                className={ITEM_CLASS}
              >
                <Icon name="folderOpen" size={12} className="shrink-0 text-graphite-500" />
                <span className="min-w-0 truncate">{t("tabs.group.noGroup")}</span>
              </button>
            )}
          </div>
          <div className="my-1 h-px bg-graphite-800" />
          {props.selection ? (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  props.selection?.onClose();
                  props.onClose();
                }}
                className={ITEM_CLASS}
              >
                <Icon name="x" size={12} className="shrink-0 text-graphite-500" />
                <span className="min-w-0 truncate">{t("tabs.closeSelected")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  props.selection?.onClear();
                  props.onClose();
                }}
                className={MUTED_CLASS}
              >
                <Icon name="minus" size={12} className="shrink-0" />
                <span className="min-w-0 truncate">{t("tabs.clearSelection")}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  props.onTogglePin();
                  props.onClose();
                }}
                className={ITEM_CLASS}
              >
                <Icon name="pin" size={12} className="shrink-0 text-graphite-500" />
                <span className="min-w-0 truncate">{props.pinned ? t("tabs.unpin") : t("tabs.pin")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  props.onCloseTab();
                  props.onClose();
                }}
                className={MUTED_CLASS}
              >
                <Icon name="x" size={12} className="shrink-0" />
                <span className="min-w-0 truncate">{t("tabs.close")}</span>
              </button>
            </>
          )}
        </>
      ) : groupView === "confirm_delete" ? (
        <div className="p-1 space-y-2.5">
          <div className="text-[12px] font-semibold text-graphite-100">
            {t("tabs.deleteGroupTitle")}
          </div>
          <div className="rounded-lg border border-bad/30 bg-bad/10 p-2 text-[11px] leading-snug text-bad">
            {t("tabs.deleteGroupBody")}
          </div>
          <div className="flex items-center justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => setGroupView("menu")}
              className="rounded-md border border-graphite-700 px-2.5 py-1 text-xs text-graphite-300 hover:bg-graphite-800 transition"
            >
              {t("tabs.cancel")}
            </button>
            <button
              type="button"
              onClick={() => {
                props.onDelete();
                props.onClose();
              }}
              className="rounded-md bg-bad px-3 py-1 text-xs font-medium text-white hover:bg-bad/90 transition shadow-sm"
            >
              {t("tabs.deleteGroupConfirm")}
            </button>
          </div>
        </div>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.onRename();
              props.onClose();
            }}
            className={ITEM_CLASS}
          >
            <Icon name="pencil" size={12} className="shrink-0 text-graphite-500" />
            <span className="min-w-0 truncate">{t("tabs.group.rename")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.onToggleCollapse();
              props.onClose();
            }}
            className={ITEM_CLASS}
          >
            <Icon name={props.group.collapsed ? "chevronDown" : "chevronRight"} size={12} className="shrink-0 text-graphite-500" />
            <span className="min-w-0 truncate">
              {props.group.collapsed ? t("tabs.group.expand") : t("tabs.group.collapse")}
            </span>
          </button>
          <div className="my-1 h-px bg-graphite-800" />
          <div className={HEADING_CLASS}>{t("tabs.group.color")}</div>
          <div className="grid grid-cols-4 gap-1 px-2 pb-1">
            {GROUP_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                role="menuitem"
                aria-label={t("tabs.group.color")}
                title={t("tabs.group.color")}
                aria-current={props.group.color === color ? "true" : undefined}
                onClick={() => props.onColor(color)}
                className={`flex h-5 w-5 items-center justify-center rounded ${SWATCH[color]} ${
                  props.group.color === color ? "ring-2 ring-graphite-300" : "opacity-80 hover:opacity-100"
                }`}
              >
                {props.group.color === color && <Icon name="check" size={11} className="text-graphite-950" />}
              </button>
            ))}
          </div>
          <div className="my-1 h-px bg-graphite-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.onDissolve();
              props.onClose();
            }}
            className={ITEM_CLASS}
          >
            <Icon name="folderOpen" size={12} className="mt-0.5 shrink-0 text-graphite-500" />
            <span className="min-w-0">
              <span className="block">{t("tabs.dissolveGroup")}</span>
              <span className="block text-[11px] leading-snug text-graphite-500">
                {t("tabs.group.deleteConfirm")}
              </span>
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => setGroupView("confirm_delete")}
            className={DANGER_CLASS}
          >
            <Icon name="trash" size={12} className="shrink-0" />
            <span className="min-w-0 truncate">{t("tabs.group.delete")}</span>
          </button>
        </>
      )}
    </div>
  );
}
