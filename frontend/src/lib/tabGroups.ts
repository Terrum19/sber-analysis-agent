/**
 * Модель вкладок рабочей области с группами: чистые функции без зависимостей.
 * В файле намеренно нет ни одной директивы подключения модулей и ни одного алиаса
 * путей — его можно запускать напрямую в `node --test` без сборки.
 * Структурные типы описаны локально, чтобы модуль ничего не знал о сторах и React.
 */

export type GroupColor = "slate" | "blue" | "green" | "amber" | "rose" | "violet" | "cyan" | "orange";

export const GROUP_COLORS: readonly GroupColor[] = [
  "slate",
  "blue",
  "green",
  "amber",
  "rose",
  "violet",
  "cyan",
  "orange",
];

export type AutoGroupKind = "session" | "chart" | "table" | "dashboard" | "other";

export const AUTO_GROUP_KINDS: readonly AutoGroupKind[] = ["session", "chart", "table", "dashboard", "other"];

/** По какому признаку раскладывать вкладки по автоматическим группам. */
export type AutoGroupMode = "type" | "dataset" | "none";

export const AUTO_GROUP_MODES: readonly AutoGroupMode[] = ["type", "dataset", "none"];

export const DEFAULT_AUTO_GROUP_MODE: AutoGroupMode = "none";

/** Источник данных вкладки: папка базы данных из сайдбара. */
export interface DatasetRef {
  id: string;
  title: string;
}

/** Всё, что нужно знать о вкладке сверх её вида, чтобы отнести её к группе. */
export interface AutoGroupContext {
  /** Тип графика артефакта: от него зависит «Графики» это или «Таблицы». */
  chartType?: string;
  dataset?: DatasetRef;
}

export interface TabGroup {
  id: string;
  name: string;
  color: GroupColor;
  collapsed: boolean;
  /** Тип, по которому группа создана автоматически. Метка переживает переименование и смену цвета. */
  auto?: AutoGroupKind;
  order: number;
}

export interface TabLike {
  kind: string;
  id?: string;
  title?: string;
  groupId?: string;
  /** Закреплённая вкладка: всегда первая, никогда не в группе и не закрывается пачкой. */
  pinned?: boolean;
}

/** Автоматическая группа показывается плашкой только начиная с двух участников. */
export const GROUP_CHIP_MIN = 2;

/**
 * Нужна ли отдельная плашка группы. Пользовательская группа (без метки auto) видна
 * уже с одним участником — иначе только что созданную группу нельзя ни увидеть,
 * ни переименовать. Автоматическая группа появляется от GROUP_CHIP_MIN участников,
 * чтобы одиночная вкладка оставалась обычной вкладкой. Пустая группа не рисуется никогда.
 */
export function shouldRenderGroup(group: TabGroup | undefined, memberCount: number): boolean {
  if (!group) return false;
  if (memberCount < 1) return false;
  if (group.auto === undefined) return true;
  return memberCount >= GROUP_CHIP_MIN;
}

export const TAB_WIDTH = { min: 96, max: 220, icon: 44 } as const;

/** Группа считается большой начиная с этого числа вкладок (то есть «больше пяти»). */
export const COLLAPSE_ON_LOAD_MIN = 6;

/**
 * Правило «чистого старта»: при загрузке страницы большая группа показывается свёрнутой,
 * маленькая и пустая — как была. В живом сеансе ничего не сворачивается само.
 * Если менять нечего, возвращается тот же массив, чтобы zustand не перерисовывал полосу.
 */
export function collapseLargeGroupsOnLoad<T extends TabLike>(tabs: T[], groups: TabGroup[]): TabGroup[] {
  const groupList = Array.isArray(groups) ? groups : [];
  const tabList = Array.isArray(tabs) ? tabs : [];

  const counts = new Map<string, number>();
  for (const tab of tabList) {
    const gid = tab?.groupId;
    if (!gid) continue;
    counts.set(gid, (counts.get(gid) ?? 0) + 1);
  }

  let changed = false;
  const next = groupList.map((group) => {
    if (!group || typeof group !== "object") return group;
    if (group.collapsed) return group;
    if ((counts.get(group.id) ?? 0) < COLLAPSE_ON_LOAD_MIN) return group;
    changed = true;
    return { ...group, collapsed: true };
  });
  return changed ? next : groupList;
}


const TAB_KINDS: readonly string[] = ["welcome", "dashboards", "session", "dashboard", "artifact"];
const ID_KINDS: readonly string[] = ["session", "dashboard", "artifact"];

const GROUP_NAMES_RU: Record<AutoGroupKind, string> = {
  session: "Чаты",
  chart: "Графики",
  table: "Таблицы",
  dashboard: "Дашборды",
  other: "Прочее",
};

export function autoGroupKindOf(tab: TabLike, chartType?: string): AutoGroupKind {
  const kind = typeof tab?.kind === "string" ? tab.kind : "";
  if (kind === "session") return "session";
  if (kind === "dashboard" || kind === "dashboards") return "dashboard";
  if (kind === "welcome") return "other";
  if (kind === "artifact") return chartType === "table" ? "table" : "chart";
  return "other";
}

export function defaultGroupName(kind: AutoGroupKind): string {
  return GROUP_NAMES_RU[kind] ?? GROUP_NAMES_RU.other;
}

/**
 * Автоматическая группа вкладки в выбранном режиме.
 * «type» — сегодняшнее правило: группа своего вида. «dataset» — группа источника
 * данных с его названием; цвет считается из id источника, поэтому один источник
 * всегда одного цвета независимо от порядка открытия вкладок. Вкладка без
 * источника в режиме «dataset» уходит в «Прочее» (то же правило, что у вида other).
 */
export function autoGroupSpecOf(
  tab: TabLike,
  mode: AutoGroupMode,
  ctx?: AutoGroupContext,
): { id: string; name: string; color: GroupColor } {
  const dataset = mode === "dataset" ? ctx?.dataset : undefined;
  if (dataset && dataset.id) {
    return {
      id: `ds-${dataset.id}`,
      name: dataset.title,
      color: GROUP_COLORS[hashOf(dataset.id) % GROUP_COLORS.length],
    };
  }
  const kind: AutoGroupKind = mode === "dataset" ? "other" : autoGroupKindOf(tab, ctx?.chartType);
  return {
    id: `auto-${kind}`,
    name: defaultGroupName(kind),
    color: GROUP_COLORS[AUTO_GROUP_KINDS.indexOf(kind) % GROUP_COLORS.length],
  };
}

/** Тот же ключ, что у uiStore.tabKey: вкладки без id различаются только видом. */
export function tabKeyOf(tab: TabLike): string {
  const kind = typeof tab?.kind === "string" ? tab.kind : "";
  const id = tab?.id;
  return id === undefined || id === null || id === "" ? kind : `${kind}:${id}`;
}

export function dedupeTabs<T extends TabLike>(tabs: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const tab of tabs ?? []) {
    const key = tabKeyOf(tab);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tab);
  }
  return out;
}

export type StripItem<T extends TabLike> =
  | { type: "tab"; tab: T; index: number; inCollapsedGroup: boolean }
  | { type: "group"; group: TabGroup; tabs: T[]; collapsed: boolean; firstIndex: number };

/**
 * Плоский список вкладок -> элементы полосы. Группа, для которой shouldRenderGroup
 * вернул true, даёт одну плашку на месте первого участника; остальные участники
 * отдельных элементов не получают (даже когда группа свёрнута — их список лежит в плашке).
 */
export function buildStrip<T extends TabLike>(tabs: T[], groups: TabGroup[]): StripItem<T>[] {
  const list = tabs ?? [];
  const byId = new Map<string, TabGroup>();
  for (const group of groups ?? []) {
    if (group && typeof group.id === "string") byId.set(group.id, group);
  }

  const counts = new Map<string, number>();
  for (const tab of list) {
    const gid = tab?.groupId;
    if (!gid || !byId.has(gid)) continue;
    counts.set(gid, (counts.get(gid) ?? 0) + 1);
  }

  const members = new Map<string, T[]>();
  const emitted = new Set<string>();
  const out: StripItem<T>[] = [];

  for (let index = 0; index < list.length; index++) {
    const tab = list[index];
    if (tab?.pinned === true && !tab.groupId) {
      // Закреплённая вкладка вне группы — одиночная вкладка полосы
      out.push({ type: "tab", tab, index, inCollapsedGroup: false });
      continue;
    }
    const gid = tab?.groupId;
    const candidate = gid && byId.has(gid) ? byId.get(gid) : undefined;
    const group = shouldRenderGroup(candidate, candidate ? (counts.get(candidate.id) ?? 0) : 0) ? candidate : undefined;
    if (!group) {
      out.push({ type: "tab", tab, index, inCollapsedGroup: false });
      continue;
    }
    if (emitted.has(group.id)) continue;
    emitted.add(group.id);
    let own = members.get(group.id);
    if (!own) {
      const allMembers = list.filter((candidate) => candidate?.groupId === group.id);
      const pinnedMembers = allMembers.filter((m) => m?.pinned === true);
      const unpinnedMembers = allMembers.filter((m) => m?.pinned !== true);
      own = [...pinnedMembers, ...unpinnedMembers];
      members.set(group.id, own);
    }
    out.push({ type: "group", group, tabs: own, collapsed: Boolean(group.collapsed), firstIndex: index });
  }
  return out;
}

export type StripEntry<T extends TabLike> =
  | { id: string; type: "tab"; tab: T }
  | { id: string; type: "group"; group: TabGroup; members: T[] };

/**
 * Плоский список записей полосы: плашки групп и, если группа развёрнута,
 * отдельные записи её участников сразу за плашкой.
 * Если группа свёрнута, но в ней находится активная вкладка, эта вкладка вылазит
 * из группы (отображается сразу за плашкой свёрнутой группы).
 */
export function flattenStrip<T extends TabLike>(tabs: T[], groups: TabGroup[], active?: T): StripEntry<T>[] {
  const activeKey = active ? tabKeyOf(active) : undefined;
  // Активная вкладка видна, даже если её закрыли и открыли по прямой ссылке
  const base = activeKey && !tabs.some((tab) => tabKeyOf(tab) === activeKey) && active ? [...tabs, active] : tabs;
  const entries: StripEntry<T>[] = [];
  const seen = new Set<string>();
  const push = (entry: StripEntry<T>) => {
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
    if (item.collapsed) {
      if (activeKey) {
        for (const member of item.tabs) {
          if (tabKeyOf(member) === activeKey) {
            push({ id: `tab:${tabKeyOf(member)}`, type: "tab", tab: member });
          }
        }
      }
      continue;
    }
    for (const member of item.tabs) push({ id: `tab:${tabKeyOf(member)}`, type: "tab", tab: member });
  }
  return entries;
}


/** Меняет только groupId, порядок вкладок сохраняется. */
export function setTabGroup<T extends TabLike>(tabs: T[], key: string, groupId: string | undefined): T[] {
  let changed = false;
  const next = (tabs ?? []).map((tab) => {
    if (tabKeyOf(tab) !== key) return tab;
    const current = tab.groupId;
    if (groupId ? current === groupId : current === undefined || current === null) return tab;
    changed = true;
    const clone = { ...tab } as TabLike;
    if (groupId) clone.groupId = groupId;
    else delete clone.groupId;
    return clone as T;
  });
  return changed ? next : (tabs ?? []);
}

export function pruneMissing<T extends TabLike>(tabs: T[], exists: (tab: T) => boolean): T[] {
  const out: T[] = [];
  for (const tab of tabs ?? []) if (exists(tab)) out.push(tab);
  return out;
}

/** Массовый перенос в группу (undefined — убрать из группы); порядок вкладок сохраняется. */
export function moveTabsToGroup<T extends TabLike>(tabs: T[], keys: string[], groupId: string | undefined): T[] {
  const list = tabs ?? [];
  if (!Array.isArray(keys) || keys.length === 0) return list;
  let out = list;
  for (const key of keys) out = setTabGroup(out, key, groupId);
  return out;
}

/** Закреплённые без группы вкладки — в начало списка, остальные сохраняют относительный порядок. */
export function pinnedFirst<T extends TabLike>(tabs: T[]): T[] {
  const list = tabs ?? [];
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const tab of list) {
    if (tab?.pinned === true && !tab.groupId) pinned.push(tab);
    else rest.push(tab);
  }
  if (pinned.length === 0) return list;
  const out = pinned.concat(rest);
  return out.every((tab, index) => tab === list[index]) ? list : out;
}

/** Все вкладки выходят из групп; при расформировании группы статус закрепления спадает. */
export function ungroupAll<T extends TabLike>(tabs: T[]): T[] {
  const list = tabs ?? [];
  let changed = false;
  const out = list.map((tab) => {
    if (!tab?.groupId) return tab;
    changed = true;
    const clone = { ...tab } as TabLike;
    delete clone.groupId;
    delete clone.pinned;
    return clone as T;
  });
  return changed ? out : list;
}

/**
 * Раскладка по автоматическим группам под выбранный режим. Пользовательские группы
 * (без метки auto) не трогаются вовсе: ни состав, ни имя, ни цвет, ни свёрнутость.
 * Опустевшие автоматические группы исчезают.
 * Если менять нечего, возвращаются исходные массивы, чтобы zustand не перерисовывал полосу.
 */
export function regroupTabs<T extends TabLike>(
  tabs: T[],
  groups: TabGroup[],
  mode: AutoGroupMode,
  ctxOf: (tab: T) => AutoGroupContext,
): { tabs: T[]; groups: TabGroup[] } {
  const list = tabs ?? [];
  const currentGroups = groups ?? [];

  const byId = new Map<string, TabGroup>();
  for (const group of currentGroups) {
    if (!group || typeof group.id !== "string" || byId.has(group.id)) continue;
    byId.set(group.id, group);
  }
  const manualIds = new Set<string>();
  for (const group of byId.values()) if (group.auto === undefined) manualIds.add(group.id);

  /** Группа для автоматической вкладки: существующая с тем же id либо новая в конце списка. */
  const ensureAutoGroup = (spec: { id: string; name: string; color: GroupColor }): string => {
    const existing = byId.get(spec.id);
    if (existing && existing.auto !== undefined) return existing.id;
    let id = spec.id;
    if (existing) {
      // Канонический id занят пользовательской группой — берём следующий свободный
      let i = 2;
      while (byId.has(`${spec.id}-${i}`)) i++;
      id = `${spec.id}-${i}`;
    }
    const created: TabGroup = {
      id,
      name: spec.name,
      color: spec.color,
      collapsed: false,
      auto: autoKindFromId(spec.id),
      order: nextGroupOrder([...byId.values()]),
    };
    byId.set(created.id, created);
    return created.id;
  };

  const nextTabs: T[] = [];
  let tabsChanged = false;
  for (const tab of list) {
    const current = tab?.groupId;
    let target: string | undefined;
    if (mode === "none") {
      target = current && manualIds.has(current) ? current : undefined;
    } else if (tab?.pinned === true && current && manualIds.has(current)) {
      target = current;
    } else if (tab?.pinned === true) {
      target = undefined;
    } else if (current && manualIds.has(current)) {
      target = current;
    } else {
      target = ensureAutoGroup(autoGroupSpecOf(tab, mode, ctxOf(tab)));
    }

    if (target ? current === target : !current) {
      nextTabs.push(tab);
      continue;
    }
    tabsChanged = true;
    if (!target) {
      nextTabs.push(withoutGroup(tab));
      continue;
    }
    const clone = { ...tab } as TabLike;
    clone.groupId = target;
    nextTabs.push(clone as T);
  }

  const used = new Set<string>();
  for (const tab of nextTabs) if (tab?.groupId) used.add(tab.groupId);

  const nextGroups: TabGroup[] = [];
  for (const group of byId.values()) {
    if (group.auto !== undefined && !used.has(group.id)) continue;
    nextGroups.push(group);
  }

  const groupsUnchanged =
    nextGroups.length === currentGroups.length && nextGroups.every((group, index) => group === currentGroups[index]);

  return { tabs: tabsChanged ? nextTabs : list, groups: groupsUnchanged ? currentGroups : nextGroups };
}

/** Убирает мусор, дубли id и перенумеровывает order в 0..n-1, сохраняя порядок массива. */
export function normalizeGroups(groups: TabGroup[]): TabGroup[] {
  const out: TabGroup[] = [];
  const seen = new Set<string>();
  for (const raw of (groups ?? []) as unknown[]) {
    if (!raw || typeof raw !== "object") continue;
    const group = raw as Partial<TabGroup>;
    const id = typeof group.id === "string" && group.id ? group.id : undefined;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const auto = isAutoGroupKind(group.auto) ? group.auto : undefined;
    const name = typeof group.name === "string" && group.name.trim() ? group.name.trim() : defaultGroupName(auto ?? "other");
    out.push({
      id,
      name,
      color: isGroupColor(group.color) ? group.color : "slate",
      collapsed: group.collapsed === true,
      ...(auto ? { auto } : {}),
      order: out.length,
    });
  }
  return out;
}

export function nextGroupOrder(groups: TabGroup[]): number {
  let max = -1;
  for (const group of groups ?? []) {
    const order = typeof group?.order === "number" && Number.isFinite(group.order) ? group.order : -1;
    if (order > max) max = order;
  }
  return max + 1;
}

/** Три полосы: обычная ширина, сжатая до минимума и «только иконка». */
export function tabWidthFor(availablePx: number, visibleTabCount: number): { width: number; iconOnly: boolean } {
  if (!Number.isFinite(availablePx) || !Number.isFinite(visibleTabCount)) return { width: TAB_WIDTH.max, iconOnly: false };
  if (availablePx <= 0 || visibleTabCount <= 0) return { width: TAB_WIDTH.max, iconOnly: false };
  const slot = availablePx / visibleTabCount;
  if (slot < TAB_WIDTH.min) return { width: TAB_WIDTH.icon, iconOnly: true };
  return { width: Math.min(TAB_WIDTH.max, Math.max(TAB_WIDTH.min, Math.round(slot))), iconOnly: false };
}

/**
 * Сколько ширины остаётся собственно вкладкам: из полосы вычитаются плашки групп
 * и закреплённые вкладки с их фиксированной шириной. Никогда не отрицательна.
 */
export function tabWidthBudget(navWidth: number, reservedChips: number, reservedPinned: number): number {
  if (!Number.isFinite(navWidth)) return 0;
  const chips = Number.isFinite(reservedChips) ? reservedChips : 0;
  const pinned = Number.isFinite(reservedPinned) ? reservedPinned : 0;
  return Math.max(0, navWidth - chips - pinned);
}

/**
 * Терпимо разбирает сохранённое в localStorage состояние вкладок: undefined, мусор,
 * старый формат {tabs:[...]} без версии и формат стор-обёртки {state:{tabs:[...]}}.
 * Вкладки без группы раскладываются по автоматическим группам, чтобы первый рендер был сгруппирован.
 */
export function migrateLegacyTabs(raw: unknown): { tabs: TabLike[]; groups: TabGroup[] } {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
  let listRaw: unknown;
  if (Array.isArray(raw)) {
    listRaw = raw;
  } else if (source) {
    if (Array.isArray(source.tabs)) listRaw = source.tabs;
    else if (source.state && typeof source.state === "object") {
      const nested = source.state as Record<string, unknown>;
      if (Array.isArray(nested.tabs)) listRaw = nested.tabs;
    }
  }

  const cleaned: TabLike[] = [];
  for (const item of Array.isArray(listRaw) ? listRaw : []) {
    const tab = coerceTab(item);
    if (tab) cleaned.push(tab);
  }
  const tabs = dedupeTabs(cleaned);
  if (tabs.length === 0) return { tabs: [], groups: [] };

  const groups = normalizeGroups(source && Array.isArray(source.groups) ? (source.groups as TabGroup[]) : []);
  const known = new Set(groups.map((group) => group.id));
  const byAuto = new Map<AutoGroupKind, TabGroup>();
  for (const group of groups) {
    if (group.auto && !byAuto.has(group.auto)) byAuto.set(group.auto, group);
  }

  const next: TabLike[] = [];
  for (const tab of tabs) {
    if (tab.groupId && known.has(tab.groupId)) {
      next.push(tab);
      continue;
    }
    const kind = autoGroupKindOf(tab);
    let group = byAuto.get(kind);
    if (!group) {
      group = {
        id: uniqueId(`auto-${kind}`, known),
        name: defaultGroupName(kind),
        color: GROUP_COLORS[AUTO_GROUP_KINDS.indexOf(kind) % GROUP_COLORS.length],
        collapsed: false,
        auto: kind,
        order: nextGroupOrder(groups),
      };
      groups.push(group);
      known.add(group.id);
      byAuto.set(kind, group);
    }
    next.push({ ...tab, groupId: group.id });
  }
  // Приветствие закреплено всегда: это первая вкладка и её нельзя закрыть пачкой
  const withPinnedWelcome = next.map((tab) =>
    tab.kind === "welcome" && tab.pinned !== true ? { ...tab, pinned: true } : tab,
  );
  return { tabs: withPinnedWelcome, groups: normalizeGroups(groups) };
}

function isGroupColor(value: unknown): value is GroupColor {
  return typeof value === "string" && (GROUP_COLORS as readonly string[]).includes(value);
}

/** Устойчивый хеш строки: цвет источника данных зависит только от его id. */
function hashOf(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) % 1000003;
  return hash;
}

/** Копия вкладки без группы. */
function withoutGroup<T extends TabLike>(tab: T): T {
  const clone = { ...tab } as TabLike;
  delete clone.groupId;
  return clone as T;
}

/** Вид автоматической группы по её id: auto-session -> session, ds-* и прочее -> other. */
function autoKindFromId(id: string): AutoGroupKind {
  const kind = typeof id === "string" && id.startsWith("auto-") ? id.slice(5) : "";
  return isAutoGroupKind(kind) ? kind : "other";
}

function isAutoGroupKind(value: unknown): value is AutoGroupKind {
  return typeof value === "string" && (AUTO_GROUP_KINDS as readonly string[]).includes(value);
}

function uniqueId(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

function coerceTab(raw: unknown): TabLike | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const kind = typeof source.kind === "string" ? source.kind : undefined;
  if (!kind || !TAB_KINDS.includes(kind)) return null;
  const id =
    typeof source.id === "string" && source.id
      ? source.id
      : typeof source.id === "number" && Number.isFinite(source.id)
        ? String(source.id)
        : undefined;
  if (ID_KINDS.includes(kind) && !id) return null;
  const tab: TabLike = { kind };
  if (id) tab.id = id;
  if (typeof source.title === "string" && source.title) tab.title = source.title;
  if (typeof source.groupId === "string" && source.groupId) tab.groupId = source.groupId;
  // Строго true: строка "true" из старых payload'ов закреплением не считается
  if (source.pinned === true) tab.pinned = true;
  return tab;
}
