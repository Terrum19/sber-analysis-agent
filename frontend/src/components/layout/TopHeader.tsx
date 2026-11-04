"use client";

/**
 * Верхняя строка рабочей области:
 * - Слева: полоса вкладок как в VS Code (приветствие, дашборды, сессии, дашборды,
 *   артефакты) с плашками групп; вкладки перетаскиваются, полоса прокручивается колесом
 *   и уходит под панель справа. Закреплённые вкладки идут первыми и не сжимаются
 * - Выделение вкладок (Ctrl/Cmd и Shift, в том числе протяжкой мышью) — состояние только
 *   этой строки: не сохраняется и снимается при переходе и закрытии выделенных
 * - Справа: кнопка действий со всеми вкладками (видна всегда), а в сессии ещё
 *   «Поделиться» и показ правой панели
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useRouter } from "next/navigation";
import { buildStrip, dedupeTabs, tabKeyOf, type TabGroup } from "@/lib/tabGroups";
import { tabHref, tabKey, useUiStore, type WorkspaceTab } from "@/store/uiStore";
import { useT } from "@/i18n/useT";
import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { useStripPresence } from "@/hooks/useStripPresence";
import { CHIP_W, useTabStripMetrics } from "@/hooks/useTabStripMetrics";
import { forgetShown, getNavWidth, getScrollLeft, rememberShown, shouldAnimateIn, setScrollLeft } from "@/lib/tabStripCache";
import Icon from "@/components/ui/Icon";
import ShareSessionButton from "./ShareSessionButton";
import TabGroupChip from "./TabGroupChip";
import TabItem from "./TabItem";
import type { MenuBulkSelection } from "./TabMenu";
import TabsGlobalMenu from "./TabsGlobalMenu";

/** Сколько ушедшая запись живёт призраком: столько же ждём перед забыванием её id. */
const PRESENCE_MS = 160;

// На сервере useLayoutEffect не нужен: берём useEffect
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

type GroupEntry = { id: string; type: "group"; group: TabGroup; members: WorkspaceTab[] };
type StripEntry = { id: string; type: "tab"; tab: WorkspaceTab } | GroupEntry;

/**
 * Плоский список записей полосы: плашка группы и, если группа развёрнута,
 * отдельные записи её участников сразу за плашкой.
 */
function flattenStrip(tabs: WorkspaceTab[], groups: TabGroup[], active: WorkspaceTab): StripEntry[] {
  const activeKey = tabKey(active);
  // Активная вкладка видна, даже если её закрыли и открыли по прямой ссылке
  const base = tabs.some((tab) => tabKey(tab) === activeKey) ? tabs : [...tabs, active];
  const entries: StripEntry[] = [];
  const seen = new Set<string>();
  const push = (entry: StripEntry) => {
    // Один id — одна запись: второй раз тот же tab:<key> или group:<id> не появится
    if (seen.has(entry.id)) return;
    seen.add(entry.id);
    entries.push(entry);
  };
  for (const item of buildStrip(dedupeTabs(base), groups)) {
    if (item.type === "tab") {
      push({ id: `tab:${tabKeyOf(item.tab)}`, type: "tab", tab: item.tab });
      continue;
    }
    push({ id: `group:${item.group.id}`, type: "group", group: item.group, members: item.tabs });
    if (item.collapsed) continue;
    for (const member of item.tabs) push({ id: `tab:${tabKeyOf(member)}`, type: "tab", tab: member });
  }
  return entries;
}

export default function TopHeader({ active }: { active: WorkspaceTab }) {
  const t = useT();
  const router = useRouter();
  const tabs = useUiStore((s) => s.tabs);
  const groups = useUiStore((s) => s.groups);
  const moveTab = useUiStore((s) => s.moveTab);
  const moveTabToGroup = useUiStore((s) => s.moveTabToGroup);
  const moveTabsToGroup = useUiStore((s) => s.moveTabsToGroup);
  const createGroup = useUiStore((s) => s.createGroup);
  const closeTabs = useUiStore((s) => s.closeTabs);
  const togglePinned = useUiStore((s) => s.togglePinned);
  const canvasOpen = useUiStore((s) => s.canvasOpen);
  const setCanvasOpen = useUiStore((s) => s.setCanvasOpen);

  const navRef = useRef<HTMLElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [overGroupId, setOverGroupId] = useState<string | null>(null);
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  /** Выделение: только UI-состояние, вне хранилища. */
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  /** Якорь диапазона Shift+щелчка и Shift+протяжки. */
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [dragSelecting, setDragSelecting] = useState(false);
  // Ref, а не состояние: mouseenter должен видеть протяжку сразу, без перерисовки
  const dragSelectRef = useRef(false);
  /** Выделение на момент начала протяжки: диапазон пересчитывается от якоря поверх него. */
  const dragBaseRef = useRef<Set<string>>(new Set());

  const activeKey = tabKey(active);
  const entries = useMemo(() => flattenStrip(tabs, groups, active), [tabs, groups, active]);
  // id записей полосы: по ним решается, что уже показывали, а что появилось впервые
  const entryIds = useMemo(() => entries.map((entry) => entry.id), [entries]);
  // Порядок вкладок в полосе: по нему считается диапазон выделения
  const stripKeys = useMemo(
    () => entries.flatMap((entry) => (entry.type === "tab" ? [tabKey(entry.tab)] : [])),
    [entries],
  );
  // Только группы, реально присутствующие на полосе вкладок (не пустые и не скрытые)
  const stripGroupIds = useMemo(
    () => new Set(entries.flatMap((entry) => (entry.type === "group" ? [entry.group.id] : []))),
    [entries],
  );
  const visibleGroups = useMemo(
    () => groups.filter((g) => stripGroupIds.has(g.id)),
    [groups, stripGroupIds],
  );

  // Закреплённые вкладки не сжимаются: у них своя фиксированная ширина и свой счётчик
  const pinnedCount = entries.reduce(
    (count, entry) => count + (entry.type === "tab" && entry.tab.pinned === true ? 1 : 0),
    0,
  );
  const visibleTabCount = entries.reduce(
    (count, entry) => count + (entry.type === "tab" && entry.tab.pinned !== true ? 1 : 0),
    0,
  );
  const chipCount = entries.reduce((count, entry) => count + (entry.type === "group" ? 1 : 0), 0);
  // Ширину берём из кэша: с нуля полоса на первый кадр показала бы максимальную ширину
  const { width, iconOnly } = useTabStripMetrics(navRef, visibleTabCount, chipCount, pinnedCount, getNavWidth());
  const presence = useStripPresence(entries, reducedMotion ? 0 : PRESENCE_MS);
  const motion = !reducedMotion;

  /** Что полоса уже показывала: переживает перемонтирование шапки при переходе по вкладке. */
  const shownIdsRef = useRef<string[]>([]);
  const forgetTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // Отмечаем показанное после отрисовки: первая отрисовка новой записи ещё анимируется
  useEffect(() => {
    rememberShown(entryIds);
    const live = new Set(entryIds);
    const timers = forgetTimersRef.current;

    // Вернувшаяся запись отменяет запланированное забывание: она снова на экране
    for (const id of entryIds) {
      const pending = timers.get(id);
      if (pending === undefined) continue;
      clearTimeout(pending);
      timers.delete(id);
    }

    for (const id of shownIdsRef.current) {
      if (live.has(id) || timers.has(id)) continue;
      // Призрак ушедшей записи живёт ещё PRESENCE_MS: раньше забывать нечего.
      // После этого открытая заново вкладка снова проиграет вход. Таймер не снимается
      // при размонтировании намеренно: забывание — запись в модульный кэш, и она должна
      // случиться, даже если шапка успела перемонтироваться (иначе id останется «показанным»).
      timers.set(
        id,
        setTimeout(() => {
          timers.delete(id);
          forgetShown(id);
        }, PRESENCE_MS),
      );
    }

    shownIdsRef.current = entryIds;
  }, [entryIds]);

  // Полоса возвращается на своё место до отрисовки: иначе она прыгает вбок с нуля
  useIsomorphicLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;
    const scrollLeft = getScrollLeft();
    if (scrollLeft > 0) el.scrollLeft = scrollLeft;
  }, []);

  // Переход на другую вкладку снимает выделение
  useEffect(() => {
    setSelectedKeys(new Set());
    setAnchorKey(null);
  }, [activeKey]);

  // Выделенными остаются только вкладки, которые ещё есть в полосе
  useEffect(() => {
    setSelectedKeys((prev) => {
      if (prev.size === 0) return prev;
      const alive = new Set(stripKeys);
      const next = new Set<string>();
      for (const key of prev) if (alive.has(key)) next.add(key);
      return next.size === prev.size ? prev : next;
    });
  }, [stripKeys]);

  // Отпускание кнопки мыши в любом месте завершает выделение протяжкой
  useEffect(() => {
    if (!dragSelecting) return;
    function endDragSelect() {
      dragSelectRef.current = false;
      setDragSelecting(false);
    }
    window.addEventListener("mouseup", endDragSelect);
    return () => window.removeEventListener("mouseup", endDragSelect);
  }, [dragSelecting]);

  function clearDrag() {
    setDragKey(null);
    setOverKey(null);
    setOverGroupId(null);
  }

  function draggedKey(rawKey: string): string | null {
    const key = rawKey || dragKey;
    return key ? key : null;
  }

  function dropOnTab(rawKey: string, overTabKey: string) {
    const from = draggedKey(rawKey);
    if (from && from !== overTabKey) {
      const target = tabs.find((tab) => tabKey(tab) === overTabKey);
      moveTab(from, overTabKey);
      // Состав группы честный: вкладка остаётся в группе цели или выходит из своей
      const targetGroupId =
        target?.groupId && groups.some((group) => group.id === target.groupId) ? target.groupId : null;
      moveTabToGroup(from, targetGroupId);
    }
    clearDrag();
  }

  function dropOnGroup(rawKey: string, entry: GroupEntry) {
    const from = draggedKey(rawKey);
    if (from) {
      moveTabToGroup(from, entry.group.id);
      // Участники группы держим подряд: ставим вкладку на место первого участника
      const first = entry.members[0];
      if (first) moveTab(from, tabKey(first));
    }
    clearDrag();
  }

  function dropOnStrip(rawKey: string) {
    const from = draggedKey(rawKey);
    if (from) moveTabToGroup(from, null);
    clearDrag();
  }

  function clearSelection() {
    setAnchorKey(null);
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set<string>()));
  }

  function toggleSelection(key: string) {
    setAnchorKey(key);
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  /**
   * Диапазон от якоря до key; без якоря диапазон — сама вкладка.
   * base — выделение на начало протяжки: тогда диапазон пересчитывается, а не копится,
   * поэтому обратное движение курсора снова сужает выделение.
   */
  function extendSelection(key: string, base?: Set<string>) {
    const from = anchorKey && stripKeys.includes(anchorKey) ? anchorKey : key;
    const right = stripKeys.indexOf(key);
    if (right < 0) return;
    const left = stripKeys.indexOf(from);
    if (left < 0) return;
    const [start, end] = left <= right ? [left, right] : [right, left];
    const range = stripKeys.slice(start, end + 1);
    if (!base) setAnchorKey(from);
    setSelectedKeys((prev) => {
      const next = new Set(base ?? prev);
      for (const item of range) next.add(item);
      return next;
    });
  }

  /** Обычный щелчок снимает выделение; Ctrl/Cmd и Shift решаются в toggle/extend. */
  function handleClickSelectable(e: ReactMouseEvent, key: string) {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    setSelectedKeys((prev) => (prev.size === 0 ? prev : new Set<string>()));
    setAnchorKey(key);
  }

  /** Shift+ЛКМ по вкладке: начинаем протяжку и сразу выделяем от якоря. */
  function handleSelectDragStart(e: ReactMouseEvent, key: string) {
    if (e.button !== 0 || !e.shiftKey) return;
    // Ссылка не открывается, браузер не начинает перетаскивание и не выделяет текст
    e.preventDefault();
    dragSelectRef.current = true;
    setDragSelecting(true);
    dragBaseRef.current = new Set(selectedKeys);
    // Якоря нет — диапазон начинается с этой вкладки
    const from = anchorKey && stripKeys.includes(anchorKey) ? anchorKey : key;
    setAnchorKey(from);
    extendSelection(key, dragBaseRef.current);
  }

  /** Курсор вошёл в следующую вкладку при зажатых Shift и кнопке мыши. */
  function handleSelectDragEnter(e: ReactMouseEvent, key: string) {
    if (!dragSelectRef.current || !e.shiftKey) return;
    extendSelection(key, dragBaseRef.current);
  }

  /** Ключи выделения в порядке полосы (свёрнутые участники групп в него не попадают). */
  function selectionKeys(): string[] {
    return stripKeys.filter((key) => selectedKeys.has(key));
  }

  function moveSelectionToGroup(groupId: string | null) {
    // Закреплённые ключи хранилище игнорирует само
    moveTabsToGroup(selectionKeys(), groupId);
  }

  function createGroupWithSelection() {
    const keys = selectionKeys();
    if (keys.length === 0) return;
    const id = createGroup(t("tabs.group.new"));
    moveTabsToGroup(keys, id);
    setEditingGroupId(id);
  }

  function closeSelection() {
    const next = closeTabs(selectionKeys());
    clearSelection();
    // Активную вкладку закрыли (закреплённая выживает) — уводим на ставшую активной
    const activeStillOpen = useUiStore.getState().tabs.some((tab) => tabKey(tab) === activeKey);
    if (!activeStillOpen) router.push(next ? tabHref(next) : "/");
  }

  /** Пачечные действия для меню выделенной вкладки. */
  function bulkSelection(): MenuBulkSelection {
    return {
      count: selectedKeys.size,
      onMoveTo: moveSelectionToGroup,
      onNewGroup: createGroupWithSelection,
      onClose: closeSelection,
      onClear: clearSelection,
    };
  }

  return (
    <header className="relative flex h-10 w-full shrink-0 items-stretch border-b border-graphite-800 bg-graphite-950 text-graphite-300 select-none">
      {/* Вкладки: прокрутка колесом, перетаскивание порядка и групп.
          Правый отступ — резерв под правый блок шапки: 8 (pl-2) + 28 (кнопка меню) +
          12 (pr-3) = 48 -> pr-14; в сессии ещё «Поделиться» и переключатель панели
          с зазором 6: 128 старого резерва + 28 + 6 = 162 -> pr-[164px], чтобы
          резерв был не меньше содержимого. */}
      <nav
        ref={navRef}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
        onDragOver={(e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }}
        onDrop={(e) => {
          e.preventDefault();
          dropOnStrip(e.dataTransfer.getData("text/plain"));
        }}
        className={`flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${
          active.kind === "session" ? "pr-[164px]" : "pr-14"
        }`}
      >
        {presence.items.map((entry) =>
          entry.type === "tab" ? (
            <TabItem
              key={entry.id}
              tab={entry.tab}
              active={tabKey(entry.tab) === activeKey}
              width={width}
              iconOnly={iconOnly}
              pinned={entry.tab.pinned === true}
              selected={selectedKeys.has(tabKey(entry.tab))}
              selection={selectedKeys.has(tabKey(entry.tab)) ? bulkSelection() : undefined}
              motion={motion}
              animateIn={motion && shouldAnimateIn(entry.id) && tabKey(entry.tab) !== activeKey}
              dragging={dragKey !== null && dragKey === tabKey(entry.tab)}
              dropTarget={dragKey !== null && overKey === tabKey(entry.tab) && dragKey !== tabKey(entry.tab)}
              exiting={presence.exiting.has(entry.id)}
              groups={visibleGroups}
              onDragStart={setDragKey}
              onDragEnter={(key) => {
                setOverKey(key);
                setOverGroupId(null);
              }}
              onDragEnd={clearDrag}
              onDropTab={dropOnTab}
              onNewGroup={setEditingGroupId}
              onClickSelectable={handleClickSelectable}
              onSelectToggle={toggleSelection}
              onSelectRange={extendSelection}
              onSelectClear={clearSelection}
              onSelectDragStart={handleSelectDragStart}
              onSelectDragEnter={handleSelectDragEnter}
              onPinToggle={togglePinned}
            />
          ) : (
            <TabGroupChip
              key={entry.id}
              group={entry.group}
              memberCount={entry.members.length}
              width={CHIP_W}
              motion={motion}
              animateIn={
                motion && shouldAnimateIn(entry.id) && !entry.members.some((member) => tabKey(member) === activeKey)
              }
              exiting={presence.exiting.has(entry.id)}
              dropTarget={dragKey !== null && overGroupId === entry.group.id}
              editing={editingGroupId === entry.group.id}
              activeMember={entry.members.some((member) => tabKey(member) === activeKey)}
              onStartEdit={() => setEditingGroupId(entry.group.id)}
              onEndEdit={() => setEditingGroupId(null)}
              onDragEnterChip={() => {
                setOverGroupId(entry.group.id);
                setOverKey(null);
              }}
              onDropChip={(fromKey) => dropOnGroup(fromKey, entry)}
            />
          ),
        )}
      </nav>

      {/* Панель справа: вкладки уходят под неё (сплошной фон и мягкий край).
          Кнопка действий со всеми вкладками видна всегда; в сессии — сразу слева
          от «Поделиться» и переключателя панели. */}
      <div className="absolute inset-y-0 right-0 flex items-center gap-1.5 bg-graphite-950 pl-2 pr-3 before:pointer-events-none before:absolute before:inset-y-0 before:right-full before:w-10 before:bg-gradient-to-l before:from-graphite-950 before:to-transparent">
        <TabsGlobalMenu activeKey={activeKey} />
        {active.kind === "session" && (
          <>
            <ShareSessionButton sessionId={active.id} />
            <button
              onClick={() => setCanvasOpen(!canvasOpen)}
              className={`flex h-7 w-7 items-center justify-center rounded-lg transition ${
                canvasOpen ? "bg-graphite-800 text-graphite-100" : "text-graphite-400 hover:bg-graphite-800 hover:text-graphite-100"
              }`}
              title={canvasOpen ? t("header.hidePanel") : t("header.showPanel")}
            >
              <Icon name="panelRight" />
            </button>
          </>
        )}
      </div>
    </header>
  );
}
