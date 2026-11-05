/**
 * Тесты модели групп вкладок. Запускаются напрямую через `node --test`:
 * модуль ../lib/tabGroups.ts не содержит импортов, поэтому алиасы путей не нужны.
 */
import test from "node:test";
import assert from "node:assert/strict";
// node --test подключает модуль по явному расширению .ts; проект tsc такого не разрешает
// @ts-expect-error TS5097 — явное расширение .ts нужно node --test
import { AUTO_GROUP_KINDS, AUTO_GROUP_MODES, COLLAPSE_ON_LOAD_MIN, DEFAULT_AUTO_GROUP_MODE, GROUP_CHIP_MIN, GROUP_COLORS, TAB_WIDTH, autoGroupKindOf, autoGroupSpecOf, buildStrip, collapseLargeGroupsOnLoad, dedupeTabs, defaultGroupName, flattenStrip, migrateLegacyTabs, moveTabsToGroup, nextGroupOrder, normalizeGroups, pinnedFirst, pruneMissing, regroupTabs, setTabGroup, shouldRenderGroup, tabKeyOf, tabWidthBudget, tabWidthFor, ungroupAll } from "../lib/tabGroups.ts";
import type { AutoGroupContext, DatasetRef, TabGroup, TabLike } from "../lib/tabGroups.ts";

function sampleGroups(): TabGroup[] {
  return [
    { id: "g-chat", name: "Чаты", color: "blue", collapsed: false, auto: "session", order: 0 },
    { id: "g-chart", name: "Графики", color: "green", collapsed: false, auto: "chart", order: 1 },
  ];
}

/** kind: welcome | session:s1 | artifact:a1 | artifact:a2 | dashboard:d1 */
function sampleTabs(): TabLike[] {
  return [
    { kind: "welcome" },
    { kind: "session", id: "s1", groupId: "g-chat" },
    { kind: "artifact", id: "a1", groupId: "g-chart" },
    { kind: "artifact", id: "a2", groupId: "g-chart" },
    { kind: "dashboard", id: "d1" },
  ];
}

test("tabKeyOf совпадает с правилом uiStore.tabKey", () => {
  assert.equal(tabKeyOf({ kind: "welcome" }), "welcome");
  assert.equal(tabKeyOf({ kind: "session", id: "s1" }), "session:s1");
  assert.equal(tabKeyOf({ kind: "artifact", id: "a1" }), "artifact:a1");
});

test("dedupeTabs оставляет первое вхождение и не трогает порядок", () => {
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", title: "первая" },
    { kind: "welcome" },
    { kind: "session", id: "s1", title: "вторая" },
    { kind: "welcome" },
    { kind: "artifact", id: "a1" },
  ];
  const out = dedupeTabs(tabs);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(tabKeyOf), ["session:s1", "welcome", "artifact:a1"]);
  assert.equal(out[0].title, "первая");
  assert.equal(dedupeTabs([]).length, 0);
});

test("openTab при повторном открытии той же вкладки оставляет одну запись (dedupeTabs — то, что зовёт openTab)", () => {
  // Ровно этот путь использует openTab: [...tabs, tab] -> dedupeTabs
  const base: TabLike[] = [{ kind: "welcome" }];
  const once = dedupeTabs<TabLike>([...base, { kind: "session", id: "s1", groupId: "g-chat" }]);
  const twice = dedupeTabs(once.concat([{ kind: "session", id: "s1", groupId: "g-chat" }]));
  assert.equal(once.length, 2);
  assert.equal(twice.length, 2);
  assert.deepEqual(twice.map(tabKeyOf), ["welcome", "session:s1"]);
});

test("buildStrip: группа из двух участников — одна плашка на месте первого", () => {
  const items = buildStrip(sampleTabs(), sampleGroups());
  assert.equal(items.length, 4);
  const types = items.map((item) => item.type);
  assert.deepEqual(types, ["tab", "tab", "group", "tab"]);

  const group = items[2];
  assert.equal(group.type, "group");
  if (group.type !== "group") return;
  assert.equal(group.group.id, "g-chart");
  assert.equal(group.firstIndex, 2);
  assert.equal(group.collapsed, false);
  assert.deepEqual(group.tabs.map(tabKeyOf), ["artifact:a1", "artifact:a2"]);

  // отдельных элементов для a1/a2 нет
  const tabKeys = items.filter((item) => item.type === "tab").map((item) => (item.type === "tab" ? tabKeyOf(item.tab) : ""));
  assert.deepEqual(tabKeys, ["welcome", "session:s1", "dashboard:d1"]);

  const first = items[0];
  assert.equal(first.type === "tab" ? first.index : -1, 0);
});

test("buildStrip: группа из одного участника рисуется обычной вкладкой", () => {
  const items = buildStrip(sampleTabs(), sampleGroups());
  const sessionItem = items[1];
  assert.equal(sessionItem.type, "tab");
  if (sessionItem.type !== "tab") return;
  // g-chat есть всего у одной вкладки, поэтому плашки нет
  assert.equal(sessionItem.inCollapsedGroup, false);
  assert.ok(items.every((item) => item.type !== "group" || item.group.id !== "g-chat"));
});

test("shouldRenderGroup: пользовательская группа видна с одного участника, авто — с двух", () => {
  const user: TabGroup = { id: "g-user", name: "Моя", color: "rose", collapsed: false, order: 0 };
  const auto: TabGroup = { id: "auto-chart", name: "Графики", color: "green", collapsed: false, auto: "chart", order: 1 };
  assert.equal(shouldRenderGroup(user, 0), false);
  assert.equal(shouldRenderGroup(user, 1), true);
  assert.equal(shouldRenderGroup(user, 2), true);
  assert.equal(shouldRenderGroup(auto, 0), false);
  assert.equal(shouldRenderGroup(auto, 1), false);
  assert.equal(shouldRenderGroup(auto, GROUP_CHIP_MIN), true);
  assert.equal(shouldRenderGroup(undefined, 5), false);
});

test("buildStrip: пользовательская группа с одним участником — плашка с этим участником", () => {
  const groups: TabGroup[] = [{ id: "g-user", name: "Моя", color: "rose", collapsed: false, order: 0 }];
  const tabs: TabLike[] = [
    { kind: "welcome" },
    { kind: "session", id: "s1", groupId: "g-user" },
    { kind: "dashboard", id: "d1" },
  ];
  const items = buildStrip(tabs, groups);
  assert.deepEqual(items.map((item) => item.type), ["tab", "group", "tab"]);
  const group = items[1];
  assert.equal(group.type, "group");
  if (group.type !== "group") return;
  assert.equal(group.group.id, "g-user");
  assert.equal(group.firstIndex, 1);
  assert.deepEqual(group.tabs.map(tabKeyOf), ["session:s1"]);
  const tabKeys = items.filter((item) => item.type === "tab").map((item) => (item.type === "tab" ? tabKeyOf(item.tab) : ""));
  assert.deepEqual(tabKeys, ["welcome", "dashboard:d1"]);
});

test("buildStrip: автоматическая группа с одним участником — обычная вкладка", () => {
  const groups: TabGroup[] = [
    { id: "auto-session", name: "Чаты", color: "blue", collapsed: false, auto: "session", order: 0 },
  ];
  const tabs: TabLike[] = [{ kind: "session", id: "s1", groupId: "auto-session" }];
  const items = buildStrip(tabs, groups);
  assert.equal(items.length, 1);
  const only = items[0];
  assert.equal(only.type, "tab");
  if (only.type !== "tab") return;
  assert.equal(tabKeyOf(only.tab), "session:s1");
});

test("buildStrip: группа без участников не появляется ни для какого вида группы", () => {
  const groups: TabGroup[] = [
    { id: "g-user", name: "Пустая", color: "slate", collapsed: false, order: 0 },
    { id: "auto-chart", name: "Графики", color: "green", collapsed: false, auto: "chart", order: 1 },
  ];
  const items = buildStrip([{ kind: "welcome" }], groups);
  assert.deepEqual(items.map((item) => item.type), ["tab"]);
  assert.equal(items.filter((item) => item.type === "group").length, 0);
});

test("buildStrip: пользовательская группа из двух участников — как раньше, одна плашка", () => {
  const groups: TabGroup[] = [{ id: "g-user", name: "Моя", color: "cyan", collapsed: false, order: 0 }];
  const tabs: TabLike[] = [
    { kind: "artifact", id: "a1", groupId: "g-user" },
    { kind: "welcome" },
    { kind: "artifact", id: "a2", groupId: "g-user" },
  ];
  const items = buildStrip(tabs, groups);
  assert.deepEqual(items.map((item) => item.type), ["group", "tab"]);
  const group = items[0];
  assert.equal(group.type, "group");
  if (group.type !== "group") return;
  // участники собраны внутри плашки, даже если в списке они не подряд
  assert.deepEqual(group.tabs.map(tabKeyOf), ["artifact:a1", "artifact:a2"]);
  assert.equal(group.firstIndex, 0);
  const tabKeys = items.filter((item) => item.type === "tab").map((item) => (item.type === "tab" ? tabKeyOf(item.tab) : ""));
  assert.deepEqual(tabKeys, ["welcome"]);
});

test("buildStrip: свёрнутая группа по-прежнему перечисляет участников внутри плашки", () => {
  const groups = sampleGroups().map((group) => (group.id === "g-chart" ? { ...group, collapsed: true } : group));
  const items = buildStrip(sampleTabs(), groups);
  const group = items.find((item) => item.type === "group");
  assert.ok(group && group.type === "group");
  if (!group || group.type !== "group") return;
  assert.equal(group.collapsed, true);
  assert.equal(group.tabs.length, 2);
  assert.ok(items.filter((item) => item.type === "group").length === 1);
});

test("buildStrip: группа без участников не появляется, дублей плашек нет", () => {
  const groups = sampleGroups();
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", groupId: "g-chart" },
    { kind: "session", id: "s2", groupId: "g-chart" },
    { kind: "session", id: "s3", groupId: "g-chart" },
    { kind: "welcome" },
    { kind: "artifact", id: "a1", groupId: "missing" },
  ];
  const items = buildStrip(tabs, groups);
  const groupItems = items.filter((item) => item.type === "group");
  assert.equal(groupItems.length, 1);
  const group = groupItems[0];
  if (group.type !== "group") return;
  assert.deepEqual(group.tabs.map(tabKeyOf), ["session:s1", "session:s2", "session:s3"]);
  assert.equal(group.firstIndex, 0);
  // вкладка со ссылкой на несуществующую группу — обычная вкладка
  const keys = items.filter((item) => item.type === "tab").map((item) => (item.type === "tab" ? tabKeyOf(item.tab) : ""));
  assert.deepEqual(keys, ["welcome", "artifact:a1"]);
});

test("buildStrip: порядок некгруппированных вкладок сохраняется", () => {
  const tabs: TabLike[] = [
    { kind: "welcome" },
    { kind: "dashboard", id: "d1" },
    { kind: "session", id: "s1" },
  ];
  const items = buildStrip(tabs, []);
  assert.deepEqual(
    items.map((item) => (item.type === "tab" ? tabKeyOf(item.tab) : "group")),
    ["welcome", "dashboard:d1", "session:s1"],
  );
});

test("tabWidthFor: три полосы и вырожденные входы", () => {
  assert.deepEqual(tabWidthFor(900, 3), { width: TAB_WIDTH.max, iconOnly: false });
  assert.deepEqual(tabWidthFor(900, 5), { width: 180, iconOnly: false });
  assert.deepEqual(tabWidthFor(96, 1), { width: TAB_WIDTH.min, iconOnly: false });
  assert.deepEqual(tabWidthFor(300, 5), { width: TAB_WIDTH.icon, iconOnly: true });
  assert.deepEqual(tabWidthFor(0, 3), { width: TAB_WIDTH.max, iconOnly: false });
  assert.deepEqual(tabWidthFor(-50, 3), { width: TAB_WIDTH.max, iconOnly: false });
  assert.deepEqual(tabWidthFor(900, 0), { width: TAB_WIDTH.max, iconOnly: false });
  assert.deepEqual(tabWidthFor(900, -2), { width: TAB_WIDTH.max, iconOnly: false });
  assert.deepEqual(tabWidthFor(Number.NaN, 3), { width: TAB_WIDTH.max, iconOnly: false });
  assert.deepEqual(tabWidthFor(1000, 4), { width: TAB_WIDTH.max, iconOnly: false });
});

test("autoGroupKindOf: таксономия видов", () => {
  assert.equal(autoGroupKindOf({ kind: "session", id: "s1" }), "session");
  assert.equal(autoGroupKindOf({ kind: "dashboard", id: "d1" }), "dashboard");
  assert.equal(autoGroupKindOf({ kind: "dashboards" }), "dashboard");
  assert.equal(autoGroupKindOf({ kind: "welcome" }), "other");
  assert.equal(autoGroupKindOf({ kind: "artifact", id: "a1" }), "chart");
  assert.equal(autoGroupKindOf({ kind: "artifact", id: "a1" }, "kpi"), "chart");
  assert.equal(autoGroupKindOf({ kind: "artifact", id: "a1" }, "table"), "table");
  assert.equal(autoGroupKindOf({ kind: "что-то" }), "other");
  assert.equal(defaultGroupName("session"), "Чаты");
  assert.equal(defaultGroupName("chart"), "Графики");
  assert.equal(defaultGroupName("table"), "Таблицы");
  assert.equal(defaultGroupName("dashboard"), "Дашборды");
  assert.equal(defaultGroupName("other"), "Прочее");
  assert.equal(GROUP_COLORS.length, 8);
  assert.equal(AUTO_GROUP_KINDS.length, 5);
  assert.equal(GROUP_CHIP_MIN, 2);
});

test("setTabGroup меняет только группу и сохраняет порядок", () => {
  const tabs = sampleTabs();
  const out = setTabGroup(tabs, "session:s1", "g-chart");
  assert.deepEqual(out.map(tabKeyOf), tabs.map(tabKeyOf));
  assert.equal(out[1].groupId, "g-chart");
  assert.equal(tabs[1].groupId, "g-chat");

  const cleared = setTabGroup(out, "session:s1", undefined);
  assert.equal(cleared[1].groupId, undefined);
  assert.ok(!("groupId" in cleared[1]));
  assert.deepEqual(cleared.map(tabKeyOf), tabs.map(tabKeyOf));

  const untouched = setTabGroup(tabs, "nope:none", "g-chart");
  assert.equal(untouched, tabs);
});

test("pruneMissing, normalizeGroups, nextGroupOrder", () => {
  const tabs = sampleTabs();
  const kept = pruneMissing(tabs, (tab) => tab.kind !== "artifact");
  assert.deepEqual(kept.map(tabKeyOf), ["welcome", "session:s1", "dashboard:d1"]);

  const messy = normalizeGroups([
    { id: "b", name: "  ", color: "нет-такого" as never, collapsed: "да" as never, order: 7 },
    { id: "a", name: "Чаты", color: "blue", collapsed: true, auto: "session", order: 3 },
    { id: "b", name: "Дубль", color: "rose", collapsed: false, order: 9 },
    null as never,
  ]);
  assert.equal(messy.length, 2);
  assert.deepEqual(messy.map((group) => group.id), ["b", "a"]);
  assert.equal(messy[0].order, 0);
  assert.equal(messy[0].name, defaultGroupName("other"));
  assert.equal(messy[0].color, "slate");
  assert.equal(messy[0].collapsed, false);
  assert.equal(messy[1].order, 1);
  assert.equal(messy[1].auto, "session");
  assert.equal(messy[1].collapsed, true);

  assert.equal(nextGroupOrder([]), 0);
  assert.equal(nextGroupOrder(messy), 2);
  assert.equal(nextGroupOrder([{ id: "x", name: "x", color: "slate", collapsed: false, order: 4 }]), 5);
});

test("migrateLegacyTabs: undefined, мусор и неверные записи", () => {
  assert.deepEqual(migrateLegacyTabs(undefined), { tabs: [], groups: [] });
  assert.deepEqual(migrateLegacyTabs(null), { tabs: [], groups: [] });
  assert.deepEqual(migrateLegacyTabs("не json"), { tabs: [], groups: [] });
  assert.deepEqual(migrateLegacyTabs({ tabs: "nope" }), { tabs: [], groups: [] });
  assert.deepEqual(migrateLegacyTabs({ tabs: [null, 42, { kind: "unknown" }, { kind: "session" }] }), {
    tabs: [],
    groups: [],
  });
});

test("migrateLegacyTabs: v1 (только tabs) раскладывается по автоматическим группам", () => {
  const migrated = migrateLegacyTabs({
    tabs: [
      { kind: "welcome" },
      { kind: "session", id: "s1", title: "Чат 1" },
      { kind: "session", id: "s2" },
      { kind: "artifact", id: "a1", title: "Выручка" },
      { kind: "dashboard", id: "d1" },
    ],
  });
  assert.deepEqual(migrated.tabs.map(tabKeyOf), ["welcome", "session:s1", "session:s2", "artifact:a1", "dashboard:d1"]);
  for (const tab of migrated.tabs) assert.equal(typeof tab.groupId, "string");

  const byAuto = new Map(migrated.groups.map((group) => [group.auto, group]));
  assert.ok(byAuto.has("session"));
  assert.ok(byAuto.has("chart"));
  assert.ok(byAuto.has("dashboard"));
  assert.ok(byAuto.has("other"));
  // вкладки одного вида попали в одну группу
  assert.equal(migrated.tabs[1].groupId, migrated.tabs[2].groupId);
  assert.equal(byAuto.get("session")?.name, "Чаты");
  assert.equal(migrated.groups.every((group) => group.collapsed === false), true);

  // повторный прогон стабилен: id автоматических групп не меняются
  const again = migrateLegacyTabs({ tabs: migrated.tabs, groups: migrated.groups });
  assert.deepEqual(again.groups.map((group) => group.id), migrated.groups.map((group) => group.id));
  assert.deepEqual(again.tabs.map(tabKeyOf), migrated.tabs.map(tabKeyOf));
});

test("migrateLegacyTabs: дубли ключей схлопываются", () => {
  const migrated = migrateLegacyTabs({
    tabs: [
      { kind: "session", id: "s1", title: "первая" },
      { kind: "session", id: "s1", title: "вторая" },
      { kind: "welcome" },
      { kind: "welcome" },
    ],
  });
  assert.deepEqual(migrated.tabs.map(tabKeyOf), ["session:s1", "welcome"]);
  assert.equal(migrated.tabs[0].title, "первая");
});

test("migrateLegacyTabs: обёртка persist {state:{tabs}} тоже читается", () => {
  const migrated = migrateLegacyTabs({ version: 1, state: { tabs: [{ kind: "session", id: "s7" }] } });
  assert.deepEqual(migrated.tabs.map(tabKeyOf), ["session:s7"]);
  assert.equal(migrated.tabs[0].groupId, migrated.groups[0].id);
});

/** n вкладок сессии в одной группе. */
function tabsInGroup(groupId: string, n: number): TabLike[] {
  const out: TabLike[] = [];
  for (let i = 0; i < n; i++) out.push({ kind: "session", id: `s${i}`, groupId });
  return out;
}

function groupWith(id: string, collapsed: boolean, auto?: TabGroup["auto"]): TabGroup {
  return { id, name: id, color: "blue", collapsed, ...(auto ? { auto } : {}), order: 0 };
}

test("collapseLargeGroupsOnLoad: 5 участников — группа остаётся развёрнутой", () => {
  assert.equal(COLLAPSE_ON_LOAD_MIN, 6);
  const groups = [groupWith("g", false)];
  const out = collapseLargeGroupsOnLoad(tabsInGroup("g", 5), groups);
  assert.equal(out[0].collapsed, false);
  // менять нечего — вернулся тот же массив и тот же объект группы
  assert.equal(out, groups);
  assert.equal(out[0], groups[0]);
});

test("collapseLargeGroupsOnLoad: 6 участников — группа сворачивается", () => {
  const groups = [groupWith("g", false, "session"), groupWith("small", false)];
  const tabs = tabsInGroup("g", 6).concat(tabsInGroup("small", 2));
  const out = collapseLargeGroupsOnLoad(tabs, groups);
  assert.notEqual(out, groups);
  assert.equal(out[0].collapsed, true);
  assert.equal(out[0].name, "g");
  assert.equal(out[0].auto, "session");
  // маленькая группа не пересоздана: та же ссылка
  assert.equal(out[1], groups[1]);
});

test("collapseLargeGroupsOnLoad: явно сохранённая collapsed:true остаётся true", () => {
  const groups = [groupWith("g", true)];
  const out = collapseLargeGroupsOnLoad(tabsInGroup("g", 9), groups);
  assert.equal(out[0].collapsed, true);
  assert.equal(out, groups);
  // и группа, свёрнутая вручную при малом числе вкладок, тоже не разворачивается
  const handCollapsed = [groupWith("h", true)];
  assert.equal(collapseLargeGroupsOnLoad(tabsInGroup("h", 1), handCollapsed)[0].collapsed, true);
});

test("collapseLargeGroupsOnLoad: группы без участников и с одним участником не трогаются", () => {
  const groups = [groupWith("empty", false), groupWith("one", false)];
  const out = collapseLargeGroupsOnLoad(tabsInGroup("one", 1), groups);
  assert.equal(out, groups);
  assert.equal(out[0], groups[0]);
  assert.equal(out[1], groups[1]);
  assert.equal(out[0].collapsed, false);
  assert.equal(out[1].collapsed, false);
});

test("collapseLargeGroupsOnLoad: нет изменений — тот же массив (===), изменения — новый", () => {
  const groups = [groupWith("g", false)];
  assert.equal(collapseLargeGroupsOnLoad([], groups), groups);
  assert.equal(collapseLargeGroupsOnLoad([{ kind: "welcome" }], groups), groups);
  const changed = collapseLargeGroupsOnLoad(tabsInGroup("g", 6), groups);
  assert.notEqual(changed, groups);
  // исходный массив не мутируется
  assert.equal(groups[0].collapsed, false);
});

test("collapseLargeGroupsOnLoad: мусор на входе не бросает", () => {
  assert.doesNotThrow(() => collapseLargeGroupsOnLoad(undefined as never, undefined as never));
  assert.deepEqual(collapseLargeGroupsOnLoad(undefined as never, undefined as never), []);
  assert.deepEqual(collapseLargeGroupsOnLoad(null as never, null as never), []);
  assert.deepEqual(collapseLargeGroupsOnLoad("мусор" as never, "мусор" as never), []);
  const withJunk = [null as never, groupWith("g", false)];
  const out = collapseLargeGroupsOnLoad(tabsInGroup("g", 7), withJunk);
  assert.equal(out[1].collapsed, true);
  assert.equal(out[0], null);
});

// --- Закреплённые вкладки, режимы автогруппировки и массовые операции ---

test("buildStrip: закреплённая вкладка с groupId входит в группу и идёт первой среди её участников", () => {
  const groups: TabGroup[] = [{ id: "g-chat", name: "Чаты", color: "blue", collapsed: false, auto: "session", order: 0 }];
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", groupId: "g-chat" },
    { kind: "session", id: "s0", pinned: true, groupId: "g-chat" },
    { kind: "session", id: "s2", groupId: "g-chat" },
  ];
  const strip = buildStrip(tabs, groups);
  assert.equal(strip.length, 1);
  const [groupItem] = strip;
  if (groupItem.type !== "group") assert.fail("ожидалась плашка группы");
  assert.equal(groupItem.group.id, "g-chat");
  // закреплённый участник отсортирован первым внутри группы
  assert.deepEqual(groupItem.tabs.map(tabKeyOf), ["session:s0", "session:s1", "session:s2"]);
  assert.equal(groupItem.tabs[0].pinned, true);
});

test("buildStrip: закреплённая вкладка без groupId — одиночная вкладка в начале полосы", () => {
  const groups: TabGroup[] = [{ id: "g-chat", name: "Чаты", color: "blue", collapsed: false, auto: "session", order: 0 }];
  const tabs: TabLike[] = [
    { kind: "welcome", pinned: true },
    { kind: "session", id: "s1", groupId: "g-chat" },
    { kind: "session", id: "s2", groupId: "g-chat" },
  ];
  const strip = buildStrip(tabs, groups);
  assert.equal(strip.length, 2);
  const [first, second] = strip;
  if (first.type !== "tab" || second.type !== "group") assert.fail("ожидались вкладка и плашка группы");
  assert.equal(first.tab.pinned, true);
  assert.equal(second.group.id, "g-chat");
});

test("buildStrip: закреплённая вкладка добивает автоматическую группу до плашки", () => {
  const groups: TabGroup[] = [
    { id: "auto-session", name: "Чаты", color: "blue", collapsed: false, auto: "session", order: 0 },
  ];
  const tabs: TabLike[] = [
    { kind: "session", id: "s0", pinned: true, groupId: "auto-session" },
    { kind: "session", id: "s1", groupId: "auto-session" },
  ];
  // 2 участника (включая закреплённую) — плашка появляется
  const strip = buildStrip(tabs, groups);
  assert.equal(strip.length, 1);
  assert.equal(strip[0].type, "group");
});

test("pinnedFirst: стабильная перестановка, закреплённые вперёд", () => {
  const welcome: TabLike = { kind: "welcome" };
  const chat: TabLike = { kind: "session", id: "s1" };
  const pinnedChat: TabLike = { kind: "session", id: "s2", pinned: true };
  const pinnedArtifact: TabLike = { kind: "artifact", id: "a1", pinned: true };
  const out = pinnedFirst([welcome, chat, pinnedChat, pinnedArtifact]);
  assert.deepEqual(out.map(tabKeyOf), ["session:s2", "artifact:a1", "welcome", "session:s1"]);
  assert.equal(out[0], pinnedChat);
  assert.equal(out[1], pinnedArtifact);
  assert.equal(out[2], welcome);
  assert.equal(out[3], chat);
  // уже разложено — тот же массив
  assert.equal(pinnedFirst(out), out);
  const nothingPinned: TabLike[] = [welcome, chat];
  assert.equal(pinnedFirst(nothingPinned), nothingPinned);
  assert.deepEqual(pinnedFirst([]), []);
});

test("moveTabsToGroup: пачка одним действием, снятие группы и идентичность без изменений", () => {
  const tabs: TabLike[] = [
    { kind: "welcome" },
    { kind: "session", id: "s1" },
    { kind: "artifact", id: "a1" },
    { kind: "session", id: "s2", groupId: "g-old" },
  ];
  const moved = moveTabsToGroup(tabs, ["session:s1", "artifact:a1", "session:s2"], "g-x");
  assert.notEqual(moved, tabs);
  assert.deepEqual(moved.map(tabKeyOf), ["welcome", "session:s1", "artifact:a1", "session:s2"]);
  assert.deepEqual(moved.map((tab) => tab.groupId), [undefined, "g-x", "g-x", "g-x"]);
  // исходный массив не мутирован
  assert.equal(tabs[1].groupId, undefined);
  assert.equal(tabs[3].groupId, "g-old");

  const cleared = moveTabsToGroup(moved, ["session:s1", "artifact:a1"], undefined);
  assert.deepEqual(cleared.map((tab) => tab.groupId), [undefined, undefined, undefined, "g-x"]);
  // менять нечего — тот же массив
  assert.equal(moveTabsToGroup(moved, ["session:s1"], "g-x"), moved);
  assert.equal(moveTabsToGroup(tabs, [], "g-x"), tabs);
});

test("ungroupAll: снимает группу у всех, при расформировании статус закрепления спадает", () => {
  const tabs: TabLike[] = [
    { kind: "welcome", pinned: true, groupId: "g" },
    { kind: "session", id: "s1", groupId: "g" },
    { kind: "session", id: "s2" },
  ];
  const out = ungroupAll(tabs);
  assert.deepEqual(out.map((tab) => tab.groupId), [undefined, undefined, undefined]);
  assert.equal(out[0].pinned, undefined);
  assert.equal(ungroupAll(out), out);
});

test("tabWidthBudget: за плашки и закреплённые отвели фиксированную ширину", () => {
  assert.equal(tabWidthBudget(1000, 200, 88), 712);
  assert.equal(tabWidthBudget(100, 200, 88), 0);
  assert.equal(tabWidthBudget(Number.NaN, 10, 10), 0);
});

test("autoGroupSpecOf: режимы, источник данных и запасной путь в «Прочее»", () => {
  assert.deepEqual(AUTO_GROUP_MODES, ["type", "dataset", "none"]);
  assert.equal(DEFAULT_AUTO_GROUP_MODE, "none");

  assert.deepEqual(autoGroupSpecOf({ kind: "session", id: "s1" }, "type"), {
    id: "auto-session",
    name: "Чаты",
    color: GROUP_COLORS[AUTO_GROUP_KINDS.indexOf("session")],
  });
  assert.deepEqual(autoGroupSpecOf({ kind: "artifact", id: "a1" }, "type", { chartType: "table" }), {
    id: "auto-table",
    name: "Таблицы",
    color: GROUP_COLORS[AUTO_GROUP_KINDS.indexOf("table")],
  });

  const sales: DatasetRef = { id: "sales", title: "Продажи" };
  const fromDataset = autoGroupSpecOf({ kind: "session", id: "s1" }, "dataset", { dataset: sales });
  assert.equal(fromDataset.id, "ds-sales");
  assert.equal(fromDataset.name, "Продажи");
  // цвет источника не зависит от вкладки, через которую он пришёл
  assert.equal(fromDataset.color, autoGroupSpecOf({ kind: "artifact", id: "a9" }, "dataset", { dataset: sales }).color);

  // вкладка без источника в режиме dataset — в «Прочее»
  assert.deepEqual(autoGroupSpecOf({ kind: "session", id: "s1" }, "dataset"), {
    id: "auto-other",
    name: "Прочее",
    color: GROUP_COLORS[AUTO_GROUP_KINDS.indexOf("other")],
  });
  assert.equal(autoGroupSpecOf({ kind: "dashboard", id: "d1" }, "dataset").id, "auto-other");
});

test("regroupTabs: режим type раскладывает по видам, пользовательская группа не тронута", () => {
  const manual: TabGroup = { id: "g-manual", name: "Моя группа", color: "rose", collapsed: true, order: 0 };
  const tabs: TabLike[] = [
    { kind: "welcome", pinned: true },
    { kind: "session", id: "s1" },
    { kind: "session", id: "s2", groupId: "g-manual" },
    { kind: "artifact", id: "a1" },
  ];
  const out = regroupTabs(tabs, [manual], "type", () => ({}));
  const groupOf = (key: string) => out.tabs.find((tab) => tabKeyOf(tab) === key)?.groupId;
  assert.equal(groupOf("welcome"), undefined);
  assert.equal(groupOf("session:s1"), "auto-session");
  assert.equal(groupOf("session:s2"), "g-manual");
  assert.equal(groupOf("artifact:a1"), "auto-chart");
  // пользовательская группа — тот же объект, с теми же настройками
  assert.equal(out.groups[0], manual);
  assert.equal(out.groups[0].collapsed, true);
  assert.deepEqual(out.groups.map((group) => group.id), ["g-manual", "auto-session", "auto-chart"]);
  assert.deepEqual(out.groups.map((group) => group.order), [0, 1, 2]);
  assert.equal(out.groups.every((group) => group.auto !== undefined || group === manual), true);

  // повторный прогон идемпотентен: те же массивы
  const again = regroupTabs(out.tabs, out.groups, "type", () => ({}));
  assert.equal(again.tabs, out.tabs);
  assert.equal(again.groups, out.groups);
});

test("regroupTabs: режим dataset — по одному источнику на группу, с его названием", () => {
  const sales: DatasetRef = { id: "sales", title: "Продажи" };
  const hr: DatasetRef = { id: "hr", title: "Кадры" };
  const ctxOf = (tab: TabLike): AutoGroupContext => {
    if (tab.id === "s1" || tab.id === "a1") return { dataset: sales, chartType: "table" };
    if (tab.id === "s2") return { dataset: hr };
    return {};
  };
  const tabs: TabLike[] = [
    { kind: "session", id: "s1" },
    { kind: "session", id: "s2" },
    { kind: "artifact", id: "a1" },
    { kind: "dashboard", id: "d1" },
  ];
  const out = regroupTabs(tabs, [], "dataset", ctxOf);
  const groupOf = (key: string) => out.tabs.find((tab) => tabKeyOf(tab) === key)?.groupId;
  // две вкладки одного источника — одна группа
  assert.equal(groupOf("session:s1"), "ds-sales");
  assert.equal(groupOf("artifact:a1"), "ds-sales");
  // другой источник — своя группа
  assert.equal(groupOf("session:s2"), "ds-hr");
  // дашборд без источника — «Прочее»
  assert.equal(groupOf("dashboard:d1"), "auto-other");
  assert.deepEqual(out.groups.map((group) => group.id), ["ds-sales", "ds-hr", "auto-other"]);
  assert.deepEqual(out.groups.map((group) => group.name), ["Продажи", "Кадры", "Прочее"]);
  assert.equal(out.groups[0].color, autoGroupSpecOf({ kind: "session", id: "s1" }, "dataset", { dataset: sales }).color);

  const again = regroupTabs(out.tabs, out.groups, "dataset", ctxOf);
  assert.equal(again.tabs, out.tabs);
  assert.equal(again.groups, out.groups);

  // переключение обратно на type: группы источников распадаются, вкладки идут по видам
  const typed = regroupTabs(out.tabs, out.groups, "type", ctxOf);
  assert.deepEqual(typed.groups.map((group) => group.id), ["auto-session", "auto-table", "auto-dashboard"]);
  assert.equal(typed.tabs.find((tab) => tabKeyOf(tab) === "artifact:a1")?.groupId, "auto-table");
});

test("regroupTabs: закреплённые в пользовательских группах сохраняются, опустевшие авто исчезают", () => {
  const manual: TabGroup = { id: "g-manual", name: "Моя", color: "blue", collapsed: false, order: 0 };
  const autoChart: TabGroup = { id: "auto-chart", name: "Графики", color: "green", collapsed: false, auto: "chart", order: 1 };
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", pinned: true, groupId: "g-manual" },
    { kind: "session", id: "s2", groupId: "g-manual" },
  ];
  const out = regroupTabs(tabs, [manual, autoChart], "type", () => ({}));
  assert.equal(out.tabs[0].groupId, "g-manual");
  assert.equal(out.tabs[0].pinned, true);
  assert.equal(out.tabs[1].groupId, "g-manual");
  // auto-chart остался без участников — исчез; пользовательская группа на месте
  assert.deepEqual(out.groups.map((group) => group.id), ["g-manual"]);
});

test("migrateLegacyTabs: закрепляет приветствие и сохраняет группы версии 2", () => {
  const migrated = migrateLegacyTabs({
    version: 2,
    tabs: [
      { kind: "welcome" },
      { kind: "session", id: "s1", groupId: "g-mine" },
      { kind: "artifact", id: "a1", pinned: true, groupId: "g-mine" },
    ],
    groups: [{ id: "g-mine", name: "Моя группа", color: "rose", collapsed: false, order: 0 }],
  });
  assert.equal(migrated.tabs.find((tab) => tab.kind === "welcome")?.pinned, true);
  assert.deepEqual(
    migrated.groups.find((group) => group.id === "g-mine"),
    { id: "g-mine", name: "Моя группа", color: "rose", collapsed: false, order: 0 },
  );
  assert.equal(migrated.tabs.find((tab) => tabKeyOf(tab) === "session:s1")?.groupId, "g-mine");
  assert.equal(migrated.tabs.find((tab) => tabKeyOf(tab) === "artifact:a1")?.pinned, true);

  // закреплением считается только строгое true
  const junk = migrateLegacyTabs({
    tabs: [
      { kind: "session", id: "s1", pinned: "true" },
      { kind: "welcome", pinned: false },
    ],
  });
  assert.equal(junk.tabs.find((tab) => tabKeyOf(tab) === "session:s1")?.pinned, undefined);
  assert.equal(junk.tabs.find((tab) => tab.kind === "welcome")?.pinned, true);
});

test("buildStrip: группа только из закреплённых вкладок создаёт плашку и содержит участников", () => {
  const manual: TabGroup = { id: "g-pinned", name: "Закреплённые", color: "amber", collapsed: false, order: 0 };
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", pinned: true, groupId: "g-pinned" },
    { kind: "session", id: "s2", pinned: true, groupId: "g-pinned" },
  ];
  const strip = buildStrip(tabs, [manual]);
  assert.equal(strip.length, 1);
  assert.equal(strip[0].type, "group");
  if (strip[0].type === "group") {
    assert.equal(strip[0].group.id, "g-pinned");
    assert.equal(strip[0].tabs.length, 2);
    assert.equal(strip[0].tabs[0].pinned, true);
    assert.equal(strip[0].tabs[1].pinned, true);
  }
});

test("moveTabsToGroup: закреплённые вкладки можно переместить в группу, сохраняя статус pinned", () => {
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", pinned: true },
    { kind: "session", id: "s2", pinned: true },
    { kind: "artifact", id: "a1" },
  ];
  const moved = moveTabsToGroup(tabs, ["session:s1", "session:s2"], "g-new");
  assert.equal(moved[0].groupId, "g-new");
  assert.equal(moved[0].pinned, true);
  assert.equal(moved[1].groupId, "g-new");
  assert.equal(moved[1].pinned, true);
  assert.equal(moved[2].groupId, undefined);
});

test("regroupTabs: режим none убирает автоматические группы, сохраняя пользовательские", () => {
  const manual: TabGroup = { id: "g-manual", name: "Моя", color: "blue", collapsed: false, order: 0 };
  const autoSession: TabGroup = { id: "auto-session", name: "Чаты", color: "green", collapsed: false, auto: "session", order: 1 };
  const tabs: TabLike[] = [
    { kind: "session", id: "s1", groupId: "auto-session" },
    { kind: "session", id: "s2", groupId: "auto-session" },
    { kind: "artifact", id: "a1", groupId: "g-manual" },
  ];
  const out = regroupTabs(tabs, [manual, autoSession], "none", () => ({}));
  // вкладки из auto-session вышли из группы
  assert.equal(out.tabs[0].groupId, undefined);
  assert.equal(out.tabs[1].groupId, undefined);
  // вкладка из пользовательской группы осталась в ней
  assert.equal(out.tabs[2].groupId, "g-manual");
  // автоматическая группа исчезла, пользовательская осталась
  assert.deepEqual(out.groups.map((group) => group.id), ["g-manual"]);
});

test("flattenStrip: если группа свернута, но в ней есть активная вкладка — эта вкладка вылазит из группы", () => {
  const group: TabGroup = { id: "g-chat", name: "Чаты", color: "blue", collapsed: true, order: 0 };
  const tab1: TabLike = { kind: "session", id: "s1", groupId: "g-chat" };
  const tab2: TabLike = { kind: "session", id: "s2", groupId: "g-chat" };
  const tabs = [tab1, tab2];

  // Активна tab2 — она должна вылазить из свёрнутой группы
  const entriesActive2 = flattenStrip(tabs, [group], tab2);
  assert.equal(entriesActive2.length, 2);
  assert.equal(entriesActive2[0].type, "group");
  assert.equal(entriesActive2[0].id, "group:g-chat");
  assert.equal(entriesActive2[1].type, "tab");
  assert.equal(entriesActive2[1].id, "tab:session:s2");

  // Активна tab1 — теперь вылазит tab1
  const entriesActive1 = flattenStrip(tabs, [group], tab1);
  assert.equal(entriesActive1.length, 2);
  assert.equal(entriesActive1[0].type, "group");
  assert.equal(entriesActive1[0].id, "group:g-chat");
  assert.equal(entriesActive1[1].type, "tab");
  assert.equal(entriesActive1[1].id, "tab:session:s1");
});

test("flattenStrip: если группа свернута, и активная вкладка вне группы — вкладки группы не вылазят", () => {
  const group: TabGroup = { id: "g-chat", name: "Чаты", color: "blue", collapsed: true, order: 0 };
  const tab1: TabLike = { kind: "session", id: "s1", groupId: "g-chat" };
  const tab2: TabLike = { kind: "session", id: "s2", groupId: "g-chat" };
  const welcomeTab: TabLike = { kind: "welcome", pinned: true };
  const tabs = [welcomeTab, tab1, tab2];

  const entries = flattenStrip(tabs, [group], welcomeTab);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].type, "tab");
  assert.equal(entries[0].id, "tab:welcome");
  assert.equal(entries[1].type, "group");
  assert.equal(entries[1].id, "group:g-chat");
});

test("flattenStrip: если группа развернута — все участники показаны", () => {
  const group: TabGroup = { id: "g-chat", name: "Чаты", color: "blue", collapsed: false, order: 0 };
  const tab1: TabLike = { kind: "session", id: "s1", groupId: "g-chat" };
  const tab2: TabLike = { kind: "session", id: "s2", groupId: "g-chat" };
  const tabs = [tab1, tab2];

  const entries = flattenStrip(tabs, [group], tab2);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].type, "group");
  assert.equal(entries[1].type, "tab");
  assert.equal(entries[1].id, "tab:session:s1");
  assert.equal(entries[2].type, "tab");
  assert.equal(entries[2].id, "tab:session:s2");
});


