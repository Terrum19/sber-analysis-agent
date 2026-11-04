"use client";

/**
 * Одна вкладка полосы: иконка вида, название (или только иконка в сжатом режиме),
 * точка состояния хода, закрытие, перетаскивание и меню группы/закрытия/закрепления.
 * Все подписи — из словаря; строка подсказки собирается так же, как раньше.
 *
 * Закреплённая вкладка: фиксированная ширина TAB_WIDTH.icon, только иконка с точкой хода,
 * без кнопок закрытия и меню (закрыть и открепить можно из меню правой кнопкой).
 * Выделение — состояние родителя: вкладка только сообщает о щелчках и просит выделить.
 */
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { tableTitle, useSessionStore } from "@/store/sessionStore";
import { tabHref, tabKey, useUiStore, type WorkspaceTab } from "@/store/uiStore";
import { useChatRunStore } from "@/store/chatRunStore";
import { useT } from "@/i18n/useT";
import { COMPACT_ACTIONS_BELOW } from "@/hooks/useTabStripMetrics";
import { TAB_WIDTH, type TabGroup } from "@/lib/tabGroups";
import Icon, { type IconName } from "@/components/ui/Icon";
import RunDot from "./RunDot";
import TabMenu, { anchorAt, type MenuAnchor, type MenuBulkSelection } from "./TabMenu";

const TAB_ICON: Record<WorkspaceTab["kind"], IconName> = {
  welcome: "home",
  dashboards: "layout",
  session: "chat",
  dashboard: "layout",
  artifact: "chart",
};

function useTabTitle(tab: WorkspaceTab): string {
  const t = useT();
  const sessionTitle = useSessionStore((s) =>
    tab.kind === "session" ? s.databases.flatMap((d) => d.sessions).find((x) => x.id === tab.id)?.title : undefined,
  );
  const activeTableTitle = useActiveTableTitle(tab);
  switch (tab.kind) {
    case "welcome":
      return t("tabs.welcome");
    case "dashboards":
      return t("tabs.dashboards");
    case "session":
      return sessionTitle ?? activeTableTitle ?? t("sidebar.newSession");
    case "dashboard":
      return tab.title ?? t("tabs.dashboard");
    case "artifact":
      return tab.title ?? t("tabs.artifact");
  }
}

/** Название активной таблицы сессии для пользователя (display_name), без сессии — undefined. */
function useActiveTableTitle(tab: WorkspaceTab): string | undefined {
  return useSessionStore((s) => {
    if (tab.kind !== "session") return undefined;
    const table = s.sessionActiveTable[tab.id];
    if (!table) return undefined;
    return tableTitle(s.databases.find((d) => d.id === s.sessionDatabase[tab.id]), table);
  });
}

export interface TabItemProps {
  tab: WorkspaceTab;
  active: boolean;
  /** Ширина незакреплённой вкладки (из useTabStripMetrics). */
  width: number;
  iconOnly: boolean;
  /** Вкладка закреплена: фиксированная ширина, только иконка, без кнопок. */
  pinned: boolean;
  /** Вкладка входит в выделение. */
  selected: boolean;
  /** Пачечные действия: определены, только когда вкладка выделена. */
  selection?: MenuBulkSelection;
  /** Анимации разрешены (нет системного «уменьшить движение»). */
  motion: boolean;
  /** Вкладка появляется впервые (а не перемонтирована переходом по маршруту). */
  animateIn: boolean;
  dragging: boolean;
  dropTarget: boolean;
  exiting: boolean;
  groups: TabGroup[];
  onDragStart: (key: string) => void;
  onDragEnter: (key: string) => void;
  onDragEnd: () => void;
  onDropTab: (fromKey: string, overKey: string) => void;
  /** Родитель открывает только что созданную группу в режиме переименования. */
  onNewGroup: (groupId: string) => void;
  /** Любой щелчок по вкладке: обычный родитель встречает снятием выделения. */
  onClickSelectable: (e: ReactMouseEvent, key: string) => void;
  /** Ctrl/Cmd+щелчок: переключить выделение, не открывая ссылку. */
  onSelectToggle: (key: string) => void;
  /** Shift+щелчок: продолжить выделение от якоря. */
  onSelectRange: (key: string) => void;
  /** Правый клик по невыделенной вкладке: выделение снимается. */
  onSelectClear: () => void;
  /** Shift+ЛКМ по вкладке: начало выделения протяжкой. */
  onSelectDragStart: (e: ReactMouseEvent, key: string) => void;
  /** Курсор вошёл во вкладку: протяжка выделения продолжается. */
  onSelectDragEnter: (e: ReactMouseEvent, key: string) => void;
  /** Закрепить/открепить вкладку. */
  onPinToggle: (key: string) => void;
}

export default function TabItem({
  tab,
  active,
  width,
  iconOnly,
  pinned,
  selected,
  selection,
  motion,
  animateIn,
  dragging,
  dropTarget,
  exiting,
  groups,
  onDragStart,
  onDragEnter,
  onDragEnd,
  onDropTab,
  onNewGroup,
  onClickSelectable,
  onSelectToggle,
  onSelectRange,
  onSelectClear,
  onSelectDragStart,
  onSelectDragEnter,
  onPinToggle,
}: TabItemProps) {
  const t = useT();
  const router = useRouter();
  const closeTab = useUiStore((s) => s.closeTab);
  const moveTabToGroup = useUiStore((s) => s.moveTabToGroup);
  const createGroup = useUiStore((s) => s.createGroup);
  const title = useTabTitle(tab);
  const ref = useRef<HTMLAnchorElement>(null);
  const key = tabKey(tab);
  const run = useChatRunStore((s) => (tab.kind === "session" ? s.runs[tab.id] : undefined));
  const [menu, setMenu] = useState<MenuAnchor | null>(null);

  const databaseTitle = useSessionStore((s) => {
    if (tab.kind !== "session") return undefined;
    const dbId = s.sessionDatabase[tab.id];
    return s.databases.find((d) => d.id === dbId)?.title;
  });
  const activeTable = useActiveTableTitle(tab);

  // Активная вкладка видна в полосе без вызова глобального scrollIntoView.
  // Полосу двигаем только если вкладка ЦЕЛИКОМ вне видимой области: частично
  // видимая вкладка не должна дёргать полосу в момент переключения.
  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    const container = el?.parentElement;
    if (!el || !container) return;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    const viewLeft = container.scrollLeft;
    const viewRight = viewLeft + container.clientWidth;
    if (right <= viewLeft) {
      container.scrollLeft = left;
    } else if (left >= viewRight) {
      container.scrollLeft = right - container.clientWidth;
    }
  }, [active]);

  function handleClose(e: ReactMouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const next = closeTab(tab);
    if (active) router.push(next ? tabHref(next) : "/");
  }

  function closeFromMenu() {
    const next = closeTab(tab);
    if (active) router.push(next ? tabHref(next) : "/");
  }

  function openMenuFrom(target: HTMLElement) {
    const rect = target.getBoundingClientRect();
    setMenu({ top: rect.bottom, bottom: rect.bottom, left: rect.left, right: rect.right });
  }

  function handleNewGroup() {
    const id = createGroup(t("tabs.group.new"));
    moveTabToGroup(key, id);
    onNewGroup(id);
  }

  /**
   * Щелчок по вкладке. Ctrl/Cmd переключает выделение, Shift продолжает диапазон —
   * в обоих случаях ссылка НЕ открывается (preventDefault); обычный щелчок отдаётся
   * родителю (он снимает выделение) и дальше идёт обычный переход по ссылке.
   */
  function handleClick(e: ReactMouseEvent) {
    onClickSelectable(e, key);
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      onSelectToggle(key);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      onSelectRange(key);
    }
  }

  // Закреплённая вкладка не сжимается и не показывает название: только иконка
  const itemWidth = pinned ? TAB_WIDTH.icon : width;
  const iconOnlyView = pinned || iconOnly;
  const tableNote = activeTable && activeTable !== title ? ` (${activeTable})` : "";
  const tooltipTitle = databaseTitle ? `${databaseTitle} / ${title}${tableNote}` : `${title}${tableNote}`;

  const style = { width: itemWidth, maxWidth: itemWidth, flex: "0 0 auto", "--tab-w": `${itemWidth}px` } as CSSProperties;
  // Выход важнее входа: уходящий элемент доигрывает свою анимацию
  const animation = exiting
    ? motion
      ? "animate-tab-out"
      : ""
    : animateIn && motion
      ? "animate-tab-in"
      : "";
  // Узкая вкладка: кнопки уходят из потока, чтобы название сохранило ширину.
  // У закреплённой кнопок нет вовсе: закрыть и открепить можно из меню правой кнопкой.
  const compactActions = !pinned && !iconOnly && width < COMPACT_ACTIONS_BELOW;
  const actionBackdrop = active ? "bg-graphite-900/95" : "bg-graphite-950/95";
  // Выделение — отдельный слой и рамка: активная вкладка остаётся читаемой
  const selectionClasses = selected ? "ring-1 ring-inset ring-tab-blue/60" : "";

  return (
    <>
      <Link
        ref={ref}
        href={tabHref(tab)}
        draggable
        data-motion="tab"
        style={style}
        onClick={handleClick}
        // Shift+ЛКМ — начало выделения протяжкой (решает родитель: preventDefault там же)
        onMouseDown={(e) => onSelectDragStart(e, key)}
        onMouseEnter={(e) => onSelectDragEnter(e, key)}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", key);
          onDragStart(key);
        }}
        onDragEnter={() => onDragEnter(key)}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onDropTab(e.dataTransfer.getData("text/plain"), key);
        }}
        onDragEnd={onDragEnd}
        onAuxClick={(e) => {
          if (e.button !== 1) return;
          // У закреплённой вкладки средняя кнопка не делает ничего (закрытие — из меню),
          // но и не открывает дубль в новой вкладке браузера
          if (pinned) {
            e.preventDefault();
            return;
          }
          handleClose(e);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          // Правый клик по невыделенной вкладке — обычное меню, выделение снимается
          if (!selected) onSelectClear();
          setMenu(anchorAt(e.clientX, e.clientY));
        }}
        title={tooltipTitle}
        className={`group relative flex h-full shrink-0 items-center overflow-hidden border-r border-graphite-800 text-[12.5px] tab-transition ${
          iconOnlyView ? "justify-center px-1" : "gap-2 pl-3 pr-1.5"
        } ${
          active
            ? "bg-graphite-900 text-graphite-50"
            : "bg-graphite-950 text-graphite-400 hover:bg-graphite-900/60 hover:text-graphite-200"
        } ${dragging ? "opacity-40" : ""} ${exiting ? "pointer-events-none" : ""} ${selectionClasses} ${animation}`}
      >
        {selected && <span aria-hidden className="pointer-events-none absolute inset-0 bg-tab-blue/20" />}
        {active && <span className="absolute inset-x-0 top-0 h-px bg-graphite-300" />}
        {dropTarget && <span className="absolute inset-y-1 left-0 w-0.5 rounded bg-graphite-300" />}
        <Icon name={TAB_ICON[tab.kind]} size={14} className="shrink-0 text-graphite-500" />
        {!iconOnlyView && <span className="min-w-0 flex-1 truncate">{title}</span>}
        {iconOnlyView ? (
          <span className="absolute right-1 top-1 flex">
            <RunDot run={run} />
          </span>
        ) : (
          <RunDot run={run} />
        )}
        {!pinned && !iconOnly && !compactActions && (
          <>
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openMenuFrom(e.currentTarget);
              }}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-graphite-500 hover:bg-graphite-800 hover:text-graphite-100 ${
                active ? "opacity-70" : "opacity-0 group-hover:opacity-100"
              }`}
              title={t("tabs.group.moveTo")}
            >
              <Icon name="moreHorizontal" size={12} />
            </button>
            <button
              type="button"
              onClick={handleClose}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-graphite-500 hover:bg-graphite-800 hover:text-graphite-100 ${
                active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
              }`}
              title={t("tabs.close")}
            >
              <Icon name="x" size={12} />
            </button>
          </>
        )}
        {compactActions && (
          <div className="absolute inset-y-0 right-1 flex items-center gap-0.5">
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openMenuFrom(e.currentTarget);
              }}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-graphite-500 opacity-0 hover:text-graphite-100 focus-visible:opacity-100 group-hover:opacity-100 ${actionBackdrop}`}
              title={t("tabs.group.moveTo")}
            >
              <Icon name="moreHorizontal" size={12} />
            </button>
            <button
              type="button"
              onClick={handleClose}
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded text-graphite-500 opacity-0 hover:text-graphite-100 focus-visible:opacity-100 group-hover:opacity-100 ${actionBackdrop}`}
              title={t("tabs.close")}
            >
              <Icon name="x" size={12} />
            </button>
          </div>
        )}
      </Link>
      {menu && (
        <TabMenu
          kind="tab"
          anchor={menu}
          groups={groups}
          currentGroupId={tab.groupId}
          pinned={pinned}
          onTogglePin={() => onPinToggle(key)}
          selection={selection}
          onMoveTo={(groupId) => moveTabToGroup(key, groupId)}
          onNewGroup={handleNewGroup}
          onCloseTab={closeFromMenu}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  );
}
