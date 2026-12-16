"use client";

/**
 * Состояние интерфейса, общее для сайдбара, вкладок и экрана приветствия:
 * тема и язык, ширины панелей и масштаб артефактов (сохраняются), окно подключения БД,
 * запрос выбора CSV-файлов, видимость правой панели, открытые вкладки рабочей области
 * и пользовательские группы вкладок.
 */
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { createMigratingStorage } from "@/lib/storageMigration";
import { useSessionStore, type DatabaseFolder } from "@/store/sessionStore";
import { useArtifactStore } from "@/store/artifactStore";
import type { DashboardTile } from "@/types/dashboard";
import {
  AUTO_GROUP_MODES,
  DEFAULT_AUTO_GROUP_MODE,
  GROUP_COLORS,
  autoGroupKindOf,
  autoGroupSpecOf,
  collapseLargeGroupsOnLoad,
  dedupeTabs,
  defaultGroupName,
  migrateLegacyTabs,
  moveTabsToGroup as moveTabsToGroupPure,
  nextGroupOrder,
  normalizeGroups,
  pinnedFirst,
  regroupTabs,
  setTabGroup,
  ungroupAll,
  type AutoGroupContext,
  type AutoGroupMode,
  type GroupColor,
  type TabGroup,
} from "@/lib/tabGroups";

export type Theme = "dark" | "light";
export type Locale = "ru" | "en";

/**
 * Вкладка рабочей области (как вкладки редактора VS Code).
 * groupId необязателен: страницы по-прежнему передают только вид и id.
 * pinned — закреплённая вкладка: она первая, вне групп и не закрывается пачкой.
 */
export type WorkspaceTab = (
  | { kind: "welcome" }
  | { kind: "dashboards" }
  | { kind: "session"; id: string }
  | { kind: "dashboard"; id: string; title?: string }
  | { kind: "artifact"; id: string; title?: string }
) & { groupId?: string; pinned?: boolean };

export function tabKey(tab: WorkspaceTab): string {
  return "id" in tab ? `${tab.kind}:${tab.id}` : tab.kind;
}

export function tabHref(tab: WorkspaceTab): string {
  switch (tab.kind) {
    case "welcome":
      return "/";
    case "dashboards":
      return "/dashboards";
    case "session":
      return `/session/${tab.id}`;
    case "dashboard":
      return `/dashboard/${tab.id}`;
    case "artifact":
      return `/artifact/${tab.id}`;
  }
}

export const SIDEBAR_WIDTH = { min: 200, max: 440, initial: 256 };
export const PANEL_WIDTH = { min: 320, max: 1100, initial: 520 };
// Ниже 75% ряды сетки становятся ниже текста KPI — плитки перестают помещаться
export const ZOOM = { min: 0.75, max: 2, step: 0.25 };

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** Закреплённое приветствие: единственная вкладка, которая переживает «закрыть всё». */
const WELCOME_TAB: WorkspaceTab = { kind: "welcome", pinned: true };

function isAutoGroupMode(value: unknown): value is AutoGroupMode {
  return typeof value === "string" && (AUTO_GROUP_MODES as readonly string[]).includes(value);
}

/** База данных сессии: из неё берётся группа в режиме «по источникам данных». */
function datasetOfSession(sessionId: string | undefined): { id: string; title: string } | undefined {
  if (!sessionId) return undefined;
  const state = useSessionStore.getState();
  const databaseId = state.sessionDatabase[sessionId];
  if (!databaseId) return undefined;
  const database = state.databases.find((folder) => folder.id === databaseId);
  return database ? { id: database.id, title: database.title } : undefined;
}

/** Тип графика артефакта: для групп важно только «таблица это или нет». */
function artifactChartType(tile: DashboardTile | undefined): string | undefined {
  const usermeta = tile?.spec?.usermeta as Record<string, unknown> | undefined;
  const value = usermeta?.requested_type ?? usermeta?.chart_type;
  return typeof value === "string" ? value : undefined;
}

/**
 * Источник данных и тип вкладки для автоматической группировки.
 * Дашборды и служебные вкладки источника не имеют — они уходят в «Прочее».
 */
function contextOf(tab: WorkspaceTab, chartType?: string): AutoGroupContext {
  if (tab.kind === "session") return { dataset: datasetOfSession(tab.id) };
  if (tab.kind === "artifact") {
    const artifact = useArtifactStore.getState().artifacts[tab.id];
    return {
      chartType: chartType ?? artifactChartType(artifact?.tile),
      dataset: datasetOfSession(artifact?.sessionId),
    };
  }
  return {};
}

function makeGroupId(groups: TabGroup[]): string {
  const taken = new Set(groups.map((group) => group.id));
  let id = `g-${Date.now().toString(36)}`;
  let i = 2;
  while (taken.has(id)) {
    id = `g-${Date.now().toString(36)}-${i}`;
    i++;
  }
  return id;
}

/** Группа, в которую вкладка должна попасть автоматически (создаётся при необходимости). */
function resolveAutoGroup(
  tab: WorkspaceTab,
  ctx: AutoGroupContext,
  mode: AutoGroupMode,
  groups: TabGroup[],
): { groups: TabGroup[]; groupId: string } {
  const spec = autoGroupSpecOf(tab, mode, ctx);
  const existing = groups.find((group) => group.id === spec.id && group.auto !== undefined);
  if (existing) return { groups, groupId: existing.id };
  const taken = new Set(groups.map((group) => group.id));
  let id = spec.id;
  let suffix = 2;
  while (taken.has(id)) id = `${spec.id}-${suffix++}`;
  const created: TabGroup = {
    id,
    name: spec.name,
    color: spec.color,
    collapsed: false,
    auto: mode === "dataset" ? "other" : autoGroupKindOf(tab, ctx.chartType),
    order: nextGroupOrder(groups),
  };
  return { groups: [...groups, created], groupId: created.id };
}

interface UiState {
  theme: Theme;
  locale: Locale;
  dbModalOpen: boolean;
  /** Окно загрузки CSV: файлы и необязательный документ-описание. */
  csvModalOpen: boolean;
  tableModalTarget: DatabaseFolder | null;
  canvasOpen: boolean;
  tabs: WorkspaceTab[];
  /** Группы вкладок: пользовательские и созданные автоматически (у них заполнено auto). */
  groups: TabGroup[];
  /** По какому признаку раскладывать вкладки автоматически: по виду или по источнику данных. */
  autoGroupMode: AutoGroupMode;
  sidebarWidth: number;
  panelWidth: number;
  /** Масштаб плиток в правой панели и на странице дашборда. */
  zoom: number;
  /** Растёт, когда список таблиц на бэкенде изменился (удалён источник): шапка чата перечитывает его. */
  tablesVersion: number;
  /** «Открыть в чате» с вкладки инсайтов (F-17): лента прокручивает к ходу. Не сохраняется. */
  focusTurn: { turnId: string; nonce: number } | null;
  requestFocusTurn: (turnId: string) => void;
  setTheme: (theme: Theme) => void;
  setLocale: (locale: Locale) => void;
  setDbModalOpen: (open: boolean) => void;
  setCsvModalOpen: (open: boolean) => void;
  setTableModalTarget: (target: DatabaseFolder | null) => void;
  setCanvasOpen: (open: boolean) => void;
  /** Сессия, для которой меню «…» попросило открыть окно «Поделиться». */
  shareRequest: string | null;
  setShareRequest: (sessionId: string | null) => void;
  setSidebarWidth: (px: number) => void;
  setPanelWidth: (px: number) => void;
  setZoom: (zoom: number) => void;
  refreshTables: () => void;
  /** Открывает вкладку: повторный вызов для уже открытой вкладки не создаёт дубль. */
  openTab: (tab: WorkspaceTab, opts?: { chartType?: string }) => void;
  /** Переносит вкладку fromKey на место вкладки toKey (перетаскивание). */
  moveTab: (fromKey: string, toKey: string) => void;
  /** Закрепить/открепить вкладку: закреплённые идут первыми, вне групп и не закрываются пачкой. */
  togglePinned: (key: string) => void;
  /** Закрывает вкладку и возвращает ту, что станет активной вместо неё. */
  closeTab: (tab: WorkspaceTab) => WorkspaceTab | null;
  /** Закрывает пачку вкладок (закреплённые пропускаются) и возвращает новую активную вкладку. */
  closeTabs: (keys: string[]) => WorkspaceTab | null;
  /** Закрывает всё, кроме закреплённых, и возвращает новую активную вкладку. */
  closeAllTabs: () => WorkspaceTab | null;
  /** Закрывает вкладки удалённых сессий, артефактов и дашбордов и возвращает новую активную вкладку. */
  closeTabsForSessions: (sessionIds: string[], artifactIds?: string[], dashboardIds?: string[]) => WorkspaceTab | null;
  /** Кладёт вкладку в группу (null — убрать из группы), порядок вкладок не меняется. */
  moveTabToGroup: (key: string, groupId: string | null) => void;
  /** То же для пачки вкладок: закреплённые ключи игнорируются. */
  moveTabsToGroup: (keys: string[], groupId: string | null) => void;
  /** Создаёт группу в конце списка и возвращает её id. */
  createGroup: (name: string, color?: GroupColor) => string;
  renameGroup: (id: string, name: string) => void;
  setGroupColor: (id: string, color: GroupColor) => void;
  toggleGroupCollapsed: (id: string) => void;
  /** Удаляет группу; её вкладки остаются открытыми и становятся вне групп. */
  deleteGroup: (id: string) => void;
  /** Распустить группу: вкладки остаются открытыми и вне групп (то же, что deleteGroup). */
  dissolveGroup: (id: string) => void;
  /** Удалить группу вместе с её вкладками; возвращает новую активную вкладку. */
  deleteGroupAndCloseTabs: (id: string) => WorkspaceTab | null;
  /** Распустить все группы: вкладки остаются открытыми и вне групп. */
  dissolveAllGroups: () => void;
  reorderGroup: (fromId: string, toId: string) => void;
  /** Переключить режим автоматической группировки и сразу переложить вкладки. */
  setAutoGroupMode: (mode: AutoGroupMode) => void;
  /** Переложить вкладки по автоматическим группам текущего режима. */
  regroupAutomatically: () => void;
  /** Убирает вкладки, которых уже нет (артефакты) и дубли ключей. */
  pruneDeadTabs: () => void;
}

/** Убирает группы, у которых нет ни одной вкладки в рабочей области. */
function pruneEmptyGroups(groups: TabGroup[], tabs: WorkspaceTab[]): TabGroup[] {
  const used = new Set<string>();
  for (const tab of tabs) {
    if (tab.groupId) used.add(tab.groupId);
  }
  return groups.filter((g) => used.has(g.id));
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      theme: "dark",
      locale: "ru",
      dbModalOpen: false,
      csvModalOpen: false,
      tableModalTarget: null,
      canvasOpen: true,
      tabs: [WELCOME_TAB],
      groups: [],
      autoGroupMode: DEFAULT_AUTO_GROUP_MODE,
      sidebarWidth: SIDEBAR_WIDTH.initial,
      panelWidth: PANEL_WIDTH.initial,
      zoom: 1,
      tablesVersion: 0,
      focusTurn: null,
      requestFocusTurn: (turnId) => set({ focusTurn: { turnId, nonce: Date.now() } }),
      setTheme: (theme) => {
        // Сразу, до перерисовки: цвета графиков читаются из CSS-переменных темы
        if (typeof document !== "undefined") document.documentElement.dataset.theme = theme;
        set({ theme });
      },
      setLocale: (locale) => set({ locale }),
      setDbModalOpen: (dbModalOpen) => set({ dbModalOpen }),
      setCsvModalOpen: (csvModalOpen) => set({ csvModalOpen }),
      setTableModalTarget: (tableModalTarget) => set({ tableModalTarget }),
      setCanvasOpen: (canvasOpen) => set({ canvasOpen }),
      shareRequest: null,
      setShareRequest: (shareRequest) => set({ shareRequest }),
      setSidebarWidth: (px) => set({ sidebarWidth: clamp(Math.round(px), SIDEBAR_WIDTH.min, SIDEBAR_WIDTH.max) }),
      setPanelWidth: (px) => set({ panelWidth: clamp(Math.round(px), PANEL_WIDTH.min, PANEL_WIDTH.max) }),
      setZoom: (zoom) => set({ zoom: clamp(Math.round(zoom * 100) / 100, ZOOM.min, ZOOM.max) }),
      refreshTables: () => set((s) => ({ tablesVersion: s.tablesVersion + 1 })),
      openTab: (tab, opts) =>
        set((s) => {
          const key = tabKey(tab);
          const index = s.tabs.findIndex((t) => tabKey(t) === key);
          if (index >= 0) {
            // Уже открыта: обновляем название вкладки дашборда или артефакта, если оно пришло.
            // Группа и закрепление сохраняются — вкладка не должна возвращаться в автоматическую группу.
            const current = s.tabs[index] as { title?: string; groupId?: string; pinned?: boolean };
            if ("title" in tab && tab.title && current.title !== tab.title) {
              return {
                tabs: s.tabs.map((t, i) =>
                  i === index ? { ...tab, groupId: current.groupId ?? tab.groupId, pinned: current.pinned } : t,
                ),
              };
            }
            return {};
          }
          const explicit = tab.groupId && s.groups.some((group) => group.id === tab.groupId) ? tab.groupId : undefined;
          if (explicit) return { tabs: dedupeTabs([...s.tabs, tab]) };
          // Закреплённая вкладка живёт вне групп: группа ей не нужна
          if (tab.pinned === true) return { tabs: pinnedFirst(dedupeTabs([...s.tabs, tab])) };
          if (s.autoGroupMode === "none") {
            return { tabs: dedupeTabs([...s.tabs, tab]) };
          }
          const resolved = resolveAutoGroup(tab, contextOf(tab, opts?.chartType), s.autoGroupMode, s.groups);
          const created: WorkspaceTab = { ...tab, groupId: resolved.groupId };
          return { tabs: pinnedFirst(dedupeTabs([...s.tabs, created])), groups: resolved.groups };
        }),
      moveTab: (fromKey, toKey) =>
        set((s) => {
          const from = s.tabs.findIndex((t) => tabKey(t) === fromKey);
          const to = s.tabs.findIndex((t) => tabKey(t) === toKey);
          if (from < 0 || to < 0 || from === to) return {};
          const tabs = [...s.tabs];
          const [moved] = tabs.splice(from, 1);
          tabs.splice(to, 0, moved);
          return { tabs };
        }),
      togglePinned: (key) =>
        set((s) => {
          const index = s.tabs.findIndex((t) => tabKey(t) === key);
          if (index < 0) return {};
          const tab = s.tabs[index];
          if (tab.pinned === true) {
            // Открепление:
            if (tab.groupId) {
              // Вкладка в группе: остаётся в той же группе, просто снимает статус закрепления
              const unpinned = { ...tab } as WorkspaceTab;
              delete unpinned.pinned;
              const tabs = s.tabs.map((t, i) => (i === index ? unpinned : t));
              return { tabs };
            }
            if (s.autoGroupMode === "none") {
              const unpinned = { ...tab } as WorkspaceTab;
              delete unpinned.pinned;
              const tabs = s.tabs.map((t, i) => (i === index ? unpinned : t));
              return { tabs };
            }
            // Вкладка вне группы: возвращается в автоматическую группу текущего режима
            const ctx = contextOf(tab);
            const resolved = resolveAutoGroup(tab, ctx, s.autoGroupMode, s.groups);
            const unpinned = { ...tab, groupId: resolved.groupId } as WorkspaceTab;
            delete unpinned.pinned;
            const tabs = s.tabs.map((t, i) => (i === index ? unpinned : t));
            return { tabs, groups: resolved.groups };
          }
          // Закрепление:
          // Если вкладка в группе — она остаётся в своей группе
          // Если вне группы — встаёт в начало полосы
          const pinned = { ...tab, pinned: true } as WorkspaceTab;
          const nextTabs = s.tabs.map((t, i) => (i === index ? pinned : t));
          return { tabs: pinnedFirst(nextTabs) };
        }),
      closeTab: (tab) => {
        const tabs = get().tabs;
        const index = tabs.findIndex((t) => tabKey(t) === tabKey(tab));
        if (index < 0) return null;
        const next = tabs.filter((_, i) => i !== index);
        const groups = pruneEmptyGroups(get().groups, next);
        set({ tabs: next, groups });
        return next[Math.min(index, next.length - 1)] ?? null;
      },
      closeTabs: (keys) => {
        const wanted = new Set(keys);
        const tabs = get().tabs;
        const kept: { tab: WorkspaceTab; index: number }[] = [];
        let lastClosed = -1;
        tabs.forEach((tab, index) => {
          // Закреплённые вкладки вне групп не закрываются пачкой
          if ((tab.pinned === true && !tab.groupId) || !wanted.has(tabKey(tab))) kept.push({ tab, index });
          else lastClosed = index;
        });
        if (lastClosed < 0) return null;
        const next = kept.length > 0 ? kept.map((entry) => entry.tab) : [WELCOME_TAB];
        const groups = pruneEmptyGroups(get().groups, next);
        set({ tabs: next, groups });
        // Активной становится соседняя справа вкладка, иначе последняя оставшаяся
        const neighbour = kept.find((entry) => entry.index > lastClosed) ?? kept[kept.length - 1];
        return neighbour ? neighbour.tab : (next[next.length - 1] ?? null);
      },
      closeAllTabs: () => {
        const kept = get().tabs.filter((tab) => tab.pinned === true);
        const next = kept.length > 0 ? kept : [WELCOME_TAB];
        const groups = pruneEmptyGroups(get().groups, next);
        set({ tabs: next, groups });
        return next[next.length - 1] ?? null;
      },
      closeTabsForSessions: (sessionIds, artifactIds = [], dashboardIds = []) => {
        const sSet = new Set(sessionIds);
        const aSet = new Set(artifactIds);
        const dSet = new Set(dashboardIds);
        let nextTab: WorkspaceTab | null = null;
        set((s) => {
          const next = s.tabs.filter((t) => {
            if (t.kind === "session" && sSet.has(t.id)) return false;
            if (t.kind === "artifact" && aSet.has(t.id)) return false;
            if (t.kind === "dashboard" && dSet.has(t.id)) return false;
            return true;
          });
          const tabs = next.length > 0 ? next : [WELCOME_TAB];
          nextTab = tabs[tabs.length - 1] ?? null;
          return { tabs, groups: pruneEmptyGroups(s.groups, tabs) };
        });
        return nextTab;
      },
      moveTabToGroup: (key, groupId) =>
        set((s) => {
          if (groupId && !s.groups.some((group) => group.id === groupId)) return {};
          const tabs = setTabGroup(s.tabs, key, groupId ?? undefined);
          if (tabs === s.tabs) return {};
          return { tabs: pinnedFirst(tabs), groups: pruneEmptyGroups(s.groups, tabs) };
        }),
      moveTabsToGroup: (keys, groupId) =>
        set((s) => {
          if (groupId && !s.groups.some((group) => group.id === groupId)) return {};
          const allowed = (Array.isArray(keys) ? keys : []).filter((key) => {
            const tab = s.tabs.find((t) => tabKey(t) === key);
            return tab !== undefined;
          });
          const tabs = moveTabsToGroupPure(s.tabs, allowed, groupId ?? undefined);
          if (tabs === s.tabs) return {};
          return { tabs: pinnedFirst(tabs), groups: pruneEmptyGroups(s.groups, tabs) };
        }),
      createGroup: (name, color) => {
        const groups = get().groups;
        const order = nextGroupOrder(groups);
        const id = makeGroupId(groups);
        const trimmed = name.trim();
        set({
          groups: [
            ...groups,
            {
              id,
              name: trimmed || defaultGroupName("other"),
              color: color ?? GROUP_COLORS[order % GROUP_COLORS.length],
              collapsed: false,
              order,
            },
          ],
        });
        return id;
      },
      renameGroup: (id, name) =>
        set((s) => {
          const trimmed = name.trim();
          if (!trimmed) return {};
          // Метка auto сохраняется: следующие вкладки этого вида попадут в ту же группу
          return { groups: s.groups.map((group) => (group.id === id ? { ...group, name: trimmed } : group)) };
        }),
      setGroupColor: (id, color) =>
        set((s) => ({ groups: s.groups.map((group) => (group.id === id ? { ...group, color } : group)) })),
      toggleGroupCollapsed: (id) =>
        set((s) => ({
          groups: s.groups.map((group) => (group.id === id ? { ...group, collapsed: !group.collapsed } : group)),
        })),
      deleteGroup: (id) => get().dissolveGroup(id),
      dissolveGroup: (id) =>
        set((s) => {
          if (!s.groups.some((group) => group.id === id)) return {};
          // Вкладки остаются открытыми, выходят из группы, статус закрепления спадает
          const tabs = s.tabs.map((tab) => {
            if (tab.groupId !== id) return tab;
            const clone = { ...tab } as WorkspaceTab;
            delete clone.groupId;
            delete clone.pinned;
            return clone;
          });
          return { groups: normalizeGroups(s.groups.filter((group) => group.id !== id)), tabs: pinnedFirst(tabs) };
        }),
      deleteGroupAndCloseTabs: (id) => {
        if (!get().groups.some((group) => group.id === id)) return null;
        const keys = get()
          .tabs.filter((tab) => tab.groupId === id && tab.pinned !== true)
          .map((tab) => tabKey(tab));
        const active = get().closeTabs(keys);
        set((s) => ({ groups: normalizeGroups(s.groups.filter((group) => group.id !== id)) }));
        return active;
      },
      dissolveAllGroups: () =>
        set((s) => {
          if (s.groups.length === 0) return {};
          return { groups: [], tabs: pinnedFirst(ungroupAll(s.tabs)) };
        }),
      reorderGroup: (fromId, toId) =>
        set((s) => {
          const from = s.groups.findIndex((group) => group.id === fromId);
          const to = s.groups.findIndex((group) => group.id === toId);
          if (from < 0 || to < 0 || from === to) return {};
          const groups = [...s.groups];
          const [moved] = groups.splice(from, 1);
          groups.splice(to, 0, moved);
          return { groups: normalizeGroups(groups) };
        }),
      setAutoGroupMode: (mode) =>
        set((s) => {
          const nextMode = isAutoGroupMode(mode) ? mode : DEFAULT_AUTO_GROUP_MODE;
          const result = regroupTabs(s.tabs, s.groups, nextMode, (tab) => contextOf(tab));
          return { autoGroupMode: nextMode, tabs: result.tabs, groups: result.groups };
        }),
      regroupAutomatically: () =>
        set((s) => {
          const mode = s.autoGroupMode === "none" ? "type" : s.autoGroupMode;
          const result = regroupTabs(s.tabs, s.groups, mode, (tab) => contextOf(tab));
          return result.tabs === s.tabs && result.groups === s.groups && s.autoGroupMode === mode
            ? {}
            : { autoGroupMode: mode, tabs: result.tabs, groups: result.groups };
        }),
      pruneDeadTabs: () => {
        const persistApi = (useArtifactStore as unknown as { persist?: { hasHydrated?: () => boolean } }).persist;
        // Пока артефакты не прочитаны из localStorage, об артефактах судить нельзя
        const hydrated = persistApi?.hasHydrated?.() === true;
        const artifacts = useArtifactStore.getState().artifacts;
        set((s) => {
          const alive = hydrated
            ? s.tabs.filter((tab) => tab.kind !== "artifact" || Boolean(tab.id && artifacts[tab.id]))
            : s.tabs;
          const tabs = dedupeTabs(alive);
          const nextTabs = tabs.length > 0 ? tabs : [WELCOME_TAB];
          const nextGroups = pruneEmptyGroups(s.groups, nextTabs);
          if (
            nextTabs.length === s.tabs.length &&
            nextTabs.every((tab, i) => tab === s.tabs[i]) &&
            nextGroups.length === s.groups.length
          )
            return {};
          return { tabs: nextTabs, groups: nextGroups };
        });
      },
    }),
    {
      name: "quaestor_ui",
      version: 4,
      storage: createJSONStorage(() => createMigratingStorage("sber_ui")),
      partialize: (s) => ({
        theme: s.theme,
        tabs: s.tabs,
        groups: s.groups,
        autoGroupMode: s.autoGroupMode,
        canvasOpen: s.canvasOpen,
        sidebarWidth: s.sidebarWidth,
        panelWidth: s.panelWidth,
        zoom: s.zoom,
      }),
      // Версия 1 (только tabs), версия 2 (без режима группировки), версия 3 (группировка по умолчанию)
      // превращаются в валидное состояние с отключенной по умолчанию группировкой; пользовательские группы переживают миграцию
      migrate: (persistedState, version) => {
        const raw = (persistedState && typeof persistedState === "object" ? persistedState : {}) as Record<string, unknown>;
        if (typeof version === "number" && version < 4) {
          const autoGroupMode: AutoGroupMode = "none";
          const rawTabs = Array.isArray(raw.tabs) ? (raw.tabs as WorkspaceTab[]) : [WELCOME_TAB];
          const rawGroups = Array.isArray(raw.groups) ? (raw.groups as TabGroup[]) : [];
          const result = regroupTabs(rawTabs, rawGroups, "none", () => ({}));
          return { ...raw, tabs: result.tabs, groups: result.groups, autoGroupMode } as unknown as UiState;
        }
        const migrated = migrateLegacyTabs(raw);
        const tabs = (migrated.tabs.length > 0 ? migrated.tabs : [WELCOME_TAB]) as unknown as WorkspaceTab[];
        const autoGroupMode = isAutoGroupMode(raw.autoGroupMode) ? raw.autoGroupMode : DEFAULT_AUTO_GROUP_MODE;
        return { ...raw, tabs, groups: migrated.groups, autoGroupMode } as unknown as UiState;
      },
      merge: (persistedState, currentState) => {
        const raw = (persistedState && typeof persistedState === "object" ? persistedState : {}) as Record<string, unknown>;
        const tabsRaw = Array.isArray(raw.tabs) ? (raw.tabs as WorkspaceTab[]) : currentState.tabs;
        const groupsRaw = Array.isArray(raw.groups) ? (raw.groups as TabGroup[]) : currentState.groups;
        const tabs = dedupeTabs(tabsRaw);
        const nextTabs = tabs.length > 0 ? tabs : currentState.tabs;
        const used = new Set(nextTabs.flatMap((t) => (t.groupId ? [t.groupId] : [])));
        const validGroups = groupsRaw.filter((g) => g && used.has(g.id));
        // Осознанное следствие правила «чистого старта»: группу, развёрнутую вручную,
        // после следующей загрузки снова свернёт, если в ней COLLAPSE_ON_LOAD_MIN и больше
        // вкладок. Так задумано, это не ошибка. В живом сеансе ничего не сворачивается.
        return {
          ...currentState,
          ...raw,
          tabs: nextTabs,
          groups: collapseLargeGroupsOnLoad(nextTabs, normalizeGroups(validGroups)),
          autoGroupMode: isAutoGroupMode(raw.autoGroupMode) ? raw.autoGroupMode : currentState.autoGroupMode,
          locale: "ru",
        } as UiState;
      },
    },
  ),
);
