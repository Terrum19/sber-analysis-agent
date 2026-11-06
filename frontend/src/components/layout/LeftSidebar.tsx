"use client";

/**
 * Левая боковая панель:
 * 1. Загрузка CSV и подключение базы данных
 * 2. Вкладка реестра дашбордов и воспоминания для всех сессий (F-13)
 * 3. Загруженные базы данных — папки, внутри которых создаются сессии
 *    (клик по названию или «+» открывает пустое окно новой сессии)
 * 4. Внизу — переключатели темы и языка
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, usePathname, useRouter } from "next/navigation";
import {
  attachDb,
  deleteDashboard,
  deleteDatasourceApi,
  deleteSessionApi,
  fetchDashboards,
  listSessions,
  listUserMemories,
  renameSessionApi,
  SESSIONS_PAGE,
} from "@/api/client";
import { useSessionStore, type DatabaseFolder, type SessionItem } from "@/store/sessionStore";
import { useCanvasStore } from "@/store/canvasStore";
import { forgetRuns, useChatRunStore } from "@/store/chatRunStore";
import { useArtifactStore } from "@/store/artifactStore";
import { tabHref, useUiStore } from "@/store/uiStore";
import { useTourStore } from "@/store/tourStore";
import { useStartSession } from "@/hooks/useStartSession";
import CsvUploadModal from "@/components/modals/CsvUploadModal";
import DescriptionFileField from "@/components/modals/DescriptionFileField";
import { useSessionFileImport } from "@/hooks/useSessionFileImport";
import { useT } from "@/i18n/useT";
import { describeDatabase } from "@/lib/describeDatabase";
import Icon, { type IconName } from "@/components/ui/Icon";
import type { DbKind, MemoryItem } from "@/types/datasource";
import ItemActionMenu from "./ItemActionMenu";
import RecentDashboards from "./RecentDashboards";
import RunDot from "./RunDot";
import AdvancedSettingsModal from "@/components/settings/AdvancedSettingsModal";
import MemoriesModal from "@/components/memories/MemoriesModal";

const DSN_PLACEHOLDER: Record<DbKind, string> = {
  postgres: "postgresql://analyst:pass@host:5432/db",
  clickhouse: "clickhouse://analyst:pass@host:9000/db",
};

function SidebarAction({
  icon,
  label,
  onClick,
  href,
  disabled,
  title,
  badge,
}: {
  icon: IconName;
  label: string;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  title?: string;
  badge?: number;
}) {
  const className = `flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px] text-graphite-300 hover:bg-graphite-900 hover:text-graphite-100 transition disabled:opacity-50 ${
    disabled ? "pointer-events-none opacity-50 cursor-not-allowed" : ""
  }`;
  const content = (
    <>
      <Icon name={icon} className="shrink-0 text-graphite-400" />
      <span className="truncate">{label}</span>
      {badge ? (
        <span className="ml-auto rounded-full bg-graphite-800 px-1.5 text-[11px] tabular-nums text-graphite-300">
          {badge}
        </span>
      ) : null}
    </>
  );
  return href ? (
    <Link
      href={disabled ? "#" : href}
      className={className}
      title={title}
      onClick={(e) => {
        if (disabled) e.preventDefault();
      }}
    >
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onClick} disabled={disabled} title={title} className={className}>
      {content}
    </button>
  );
}

function DatabaseRow({
  database,
  currentSessionId,
  onDeleteSession,
  onDeleteDatabase,
}: {
  database: DatabaseFolder;
  currentSessionId?: string;
  onDeleteSession: (sessionId: string) => void;
  onDeleteDatabase: (databaseId: string) => void;
}) {
  const t = useT();
  const collapsed = useSessionStore((s) => Boolean(s.collapsedDatabases[database.id]));
  const toggleDatabase = useSessionStore((s) => s.toggleDatabase);
  const renameDatabase = useSessionStore((s) => s.renameDatabase);
  const togglePinDatabase = useSessionStore((s) => s.togglePinDatabase);
  const renameSession = useSessionStore((s) => s.renameSession);
  const togglePinSession = useSessionStore((s) => s.togglePinSession);

  /** Оптимистичное переименование: стор сразу, затем PATCH; при ошибке — откат. */
  async function handleRenameSession(session: SessionItem, newTitle: string) {
    const previousTitle = session.title;
    renameSession(session.id, newTitle);
    const optimisticTitle = newTitle.trim() || previousTitle;
    try {
      await renameSessionApi(session.id, optimisticTitle);
    } catch {
      // Откатываем, только если имя с тех пор не меняли ещё раз.
      const current = useSessionStore
        .getState()
        .databases.flatMap((d) => d.sessions)
        .find((x) => x.id === session.id);
      if (current?.title === optimisticTitle) {
        renameSession(session.id, previousTitle);
      }
    }
  }

  const router = useRouter();
  const startSession = useStartSession();
  const isCurrent = useSessionStore((s) => (currentSessionId ? s.sessionDatabase[currentSessionId] === database.id : false));
  const runs = useChatRunStore((s) => s.runs);
  const imported = database.kind === "imported";
  const title = imported ? t("sidebar.imported") : database.title;
  const description = imported ? t("sidebar.importedHint") : describeDatabase(database, t);

  const [menuAnchor, setMenuAnchor] = useState<
    | { type: "db"; rect: DOMRect }
    | { type: "session"; session: SessionItem; rect: DOMRect }
    | null
  >(null);

  const sortedSessions = useMemo(() => {
    return [...database.sessions].sort((a, b) => {
      if (Boolean(a.pinned) === Boolean(b.pinned)) return 0;
      return a.pinned ? -1 : 1;
    });
  }, [database.sessions]);

  const hasTables = Boolean(database.tables && database.tables.length > 0);

  return (
    <div>
      <div
        className={`group flex items-center gap-1 rounded-lg pr-1 transition hover:bg-graphite-900 ${
          isCurrent ? "text-graphite-100" : "text-graphite-300"
        }`}
      >
        <button
          type="button"
          onClick={() => toggleDatabase(database.id)}
          className="flex h-7 w-6 shrink-0 items-center justify-center self-start text-graphite-500 hover:text-graphite-200"
          title={collapsed ? t("sidebar.expand") : t("sidebar.collapse")}
        >
          <Icon name={collapsed ? "chevronRight" : "chevronDown"} size={14} />
        </button>
        <button
          type="button"
          onClick={() => (imported ? toggleDatabase(database.id) : hasTables && startSession(database))}
          disabled={!hasTables && !imported}
          className="flex min-w-0 flex-1 items-start gap-2 py-1.5 text-left text-[13px] disabled:opacity-50 disabled:cursor-not-allowed"
          title={
            imported
              ? description
              : !hasTables
              ? t("welcome.noDataToStart")
              : [
                  t("sidebar.openNewSession", { title: database.title }),
                  description,
                  database.fileName !== database.title ? database.fileName : null,
                ]
                  .filter(Boolean)
                  .join("\n")
          }
        >
          <Icon name={collapsed ? "folder" : "folderOpen"} className="mt-0.5 shrink-0 text-graphite-400" />
          <span className="min-w-0">
            <span className="flex items-center gap-1.5">
              <span className="block truncate">{title}</span>
              {database.pinned && (
                <Icon
                  name="pin"
                  size={11}
                  className="shrink-0 text-graphite-400"
                  title={database.kind === "csv" ? t("sidebar.pinCsv") : t("sidebar.pinDb")}
                />
              )}
            </span>
            <span className="block truncate text-[11px] leading-4 text-graphite-500">{description}</span>
          </span>
        </button>
        {!imported && (
        <button
          type="button"
          onClick={() => hasTables && startSession(database)}
          disabled={!hasTables}
          className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center self-start rounded-md text-graphite-500 hover:bg-graphite-800 hover:text-graphite-100 disabled:opacity-30 disabled:cursor-not-allowed"
          title={!hasTables ? t("welcome.noDataToStart") : t("sidebar.newSession")}
        >
          <Icon name="plus" size={14} />
        </button>
        )}
        {!imported && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            setMenuAnchor((prev) => (prev?.type === "db" ? null : { type: "db", rect }));
          }}
          className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center self-start rounded-md transition ${
            menuAnchor?.type === "db"
              ? "bg-graphite-800 text-graphite-100 opacity-100"
              : "text-graphite-500 hover:bg-graphite-800 hover:text-graphite-100 opacity-0 group-hover:opacity-100 focus:opacity-100"
          }`}
          title={t("sidebar.moreActions")}
        >
          <Icon name="moreHorizontal" size={14} />
        </button>
        )}
      </div>

      {!collapsed && (
        <div className="ml-[22px] border-l border-graphite-800 pl-1.5">
          {sortedSessions.length === 0 ? (
            <p className="px-2 py-1.5 text-[12px] text-graphite-500">{t("sidebar.noSessions")}</p>
          ) : (
            sortedSessions.map((s) => {
              const isActive = s.id === currentSessionId;
              const run = runs[s.id];
              const isSessionMenuOpen = menuAnchor?.type === "session" && menuAnchor.session.id === s.id;
              return (
                <div
                  key={s.id}
                  className={`group/session flex items-center justify-between rounded-lg pr-1 transition ${
                    isActive
                      ? "bg-graphite-800 text-graphite-50"
                      : "text-graphite-400 hover:bg-graphite-900 hover:text-graphite-200"
                  }`}
                >
                  <Link
                    href={`/session/${s.id}`}
                    className="flex min-w-0 flex-1 items-center gap-1.5 px-2 py-1.5 text-[12.5px]"
                  >
                    <RunDot run={run} />
                    <span className="truncate">{s.title}</span>
                    {s.pinned && (
                      <Icon
                        name="pin"
                        size={11}
                        className="shrink-0 text-graphite-400"
                        title={t("sidebar.pinSession")}
                      />
                    )}
                  </Link>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      const rect = e.currentTarget.getBoundingClientRect();
                      useTourStore.getState().showHint("share");
                      setMenuAnchor((prev) =>
                        prev?.type === "session" && prev.session.id === s.id
                          ? null
                          : { type: "session", session: s, rect },
                      );
                    }}
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded transition ${
                      isSessionMenuOpen
                        ? "bg-graphite-700 text-graphite-100 opacity-100"
                        : "text-graphite-500 hover:bg-graphite-800 hover:text-graphite-100 opacity-0 group-hover/session:opacity-100 focus:opacity-100"
                    }`}
                    title={t("sidebar.moreActions")}
                  >
                    <Icon name="moreHorizontal" size={13} />
                  </button>
                </div>
              );
            })
          )}
        </div>
      )}

      {menuAnchor?.type === "db" && (
        <ItemActionMenu
          target={database.kind === "csv" ? "csv" : "db"}
          title={database.title}
          isPinned={Boolean(database.pinned)}
          anchorRect={menuAnchor.rect}
          onClose={() => setMenuAnchor(null)}
          onTogglePin={() => togglePinDatabase(database.id)}
          onRename={(newTitle) => renameDatabase(database.id, newTitle)}
          onDelete={() => onDeleteDatabase(database.id)}
        />
      )}

      {menuAnchor?.type === "session" && (
        <ItemActionMenu
          target="session"
          title={menuAnchor.session.title}
          isPinned={Boolean(menuAnchor.session.pinned)}
          anchorRect={menuAnchor.rect}
          onClose={() => setMenuAnchor(null)}
          onTogglePin={() => togglePinSession(menuAnchor.session.id)}
          onRename={(newTitle) => void handleRenameSession(menuAnchor.session, newTitle)}
          onShare={() => {
            useUiStore.getState().setShareRequest(menuAnchor.session.id);
            router.push(`/session/${menuAnchor.session.id}`);
          }}
          onDelete={() => onDeleteSession(menuAnchor.session.id)}
        />
      )}
    </div>
  );
}

/** Нижняя строка: расширенные настройки и тема оформления интерфейса. */
function PreferencesBar({ onOpenSettings }: { onOpenSettings: () => void }) {
  const t = useT();
  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);

  return (
    <div className="flex items-center justify-between border-t border-graphite-800 px-3 py-2.5 gap-2">
      <button
        type="button"
        onClick={onOpenSettings}
        className="flex items-center justify-center rounded-lg p-2 text-graphite-400 hover:bg-graphite-900 hover:text-graphite-100 transition shrink-0"
        title={t("sidebar.advancedSettings")}
        aria-label={t("sidebar.advancedSettings")}
      >
        <Icon name="settings" size={16} />
      </button>

      <button
        type="button"
        onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
        className="flex flex-1 items-center justify-center gap-2 rounded-lg px-2 py-1.5 text-[12px] text-graphite-300 hover:bg-graphite-900 hover:text-graphite-100 transition"
        title={theme === "dark" ? t("sidebar.themeLight") : t("sidebar.themeDark")}
      >
        <Icon name={theme === "dark" ? "moon" : "sun"} size={16} />
        <span>{theme === "dark" ? t("sidebar.themeDark") : t("sidebar.themeLight")}</span>
      </button>
    </div>
  );
}

// Сохраняем позицию скролла сайдбара и время последней синхронизации, чтобы переключение
// между вкладками не сбрасывало скролл и не спамило запросами syncSessions
let cachedSidebarScrollTop = 0;
let lastSessionsSyncTime = 0;
const SESSIONS_SYNC_THROTTLE_MS = 30_000;

export default function LeftSidebar() {
  const t = useT();
  const router = useRouter();
  const pathname = usePathname();
  const params = useParams();
  const currentSessionId = pathname?.startsWith("/session/") ? (params?.id as string | undefined) : undefined;

  const databases = useSessionStore((s) => s.databases);
  const addDatabase = useSessionStore((s) => s.addDatabase);
  const deleteDatabase = useSessionStore((s) => s.deleteDatabase);
  const deleteSession = useSessionStore((s) => s.deleteSession);
  const startSession = useStartSession();

  const dbModalOpen = useUiStore((s) => s.dbModalOpen);
  const setDbModalOpen = useUiStore((s) => s.setDbModalOpen);
  const [advancedSettingsOpen, setAdvancedSettingsOpen] = useState(false);
  const [memoriesOpen, setMemoriesOpen] = useState(false);
  const [memories, setMemories] = useState<MemoryItem[]>([]);

  useEffect(() => {
    listUserMemories()
      .then(setMemories)
      .catch(() => {});
  }, []);

  const availableTables = useMemo(() => {
    return Array.from(new Set(databases.flatMap((d) => d.tables || [])));
  }, [databases]);

  const sortedDatabases = useMemo(() => {
    return [...databases].sort((a, b) => {
      if (Boolean(a.pinned) === Boolean(b.pinned)) return 0;
      return a.pinned ? -1 : 1;
    });
  }, [databases]);

  async function handleDeleteSession(sessionId: string) {
    let dashboardIds: string[] = [];
    try {
      const allDashboards = await fetchDashboards();
      dashboardIds = allDashboards
        .filter((d) => d.session_id === sessionId)
        .map((d) => d.id);
    } catch {
      // Игнорируем сетевые ошибки
    }

    const artStore = useArtifactStore.getState();
    const artIdsToRemove = Object.values(artStore.artifacts)
      .filter((a) => a.sessionId === sessionId)
      .map((a) => a.id);
    artStore.removeArtifactsBySessionIds([sessionId]);
    const nextTab = useUiStore.getState().closeTabsForSessions([sessionId], artIdsToRemove, dashboardIds);

    const canvasStore = useCanvasStore.getState();
    if (
      (canvasStore.dashboardId && dashboardIds.includes(canvasStore.dashboardId)) ||
      useSessionStore.getState().sessionId === sessionId
    ) {
      canvasStore.clearCanvas();
    }

    forgetRuns([sessionId]);
    deleteSession(sessionId);
    Promise.allSettled([
      deleteSessionApi(sessionId),
      ...dashboardIds.map((did) => deleteDashboard(did)),
    ]).finally(() => {
      window.dispatchEvent(new Event("dashboards:changed"));
    });

    const isCurrentSession = currentSessionId === sessionId;
    const isCurrentDashboard = Boolean(params?.id && dashboardIds.includes(params.id as string));
    if (isCurrentSession || isCurrentDashboard) {
      router.push(nextTab ? tabHref(nextTab) : "/");
    }
  }

  async function handleDeleteDatabase(databaseId: string) {
    const db = databases.find((d) => d.id === databaseId);
    const sessionIds = db ? db.sessions.map((s) => s.id) : [];
    const sSet = new Set(sessionIds);

    let dashboardIds: string[] = [];
    try {
      const allDashboards = await fetchDashboards();
      dashboardIds = allDashboards
        .filter((d) => sSet.has(d.session_id))
        .map((d) => d.id);
    } catch {
      // Игнорируем сетевые ошибки
    }

    const artStore = useArtifactStore.getState();
    const artIdsToRemove = Object.values(artStore.artifacts)
      .filter((a) => a.sessionId && sSet.has(a.sessionId))
      .map((a) => a.id);
    artStore.removeArtifactsBySessionIds(sessionIds);
    const nextTab = useUiStore.getState().closeTabsForSessions(sessionIds, artIdsToRemove, dashboardIds);

    const canvasStore = useCanvasStore.getState();
    if (
      (canvasStore.dashboardId && dashboardIds.includes(canvasStore.dashboardId)) ||
      (currentSessionId && sSet.has(currentSessionId))
    ) {
      canvasStore.clearCanvas();
    }

    forgetRuns(sessionIds);
    deleteDatabase(databaseId);
    // Сначала сессии и дашборды источника, затем сам источник: его таблицы уходят из DuckDB,
    // список таблиц в шапке чата перечитывается и сайдбар обновляет дашборды.
    Promise.allSettled([
      ...sessionIds.map((sid) => deleteSessionApi(sid)),
      ...dashboardIds.map((did) => deleteDashboard(did)),
    ])
      .then(() => deleteDatasourceApi(databaseId))
      .catch(() => undefined)
      .finally(() => {
        useUiStore.getState().refreshTables();
        window.dispatchEvent(new Event("dashboards:changed"));
      });

    const isCurrentSessionDeleted = Boolean(currentSessionId && sSet.has(currentSessionId));
    const isCurrentDashboardDeleted = Boolean(params?.id && dashboardIds.includes(params.id as string));
    if (isCurrentSessionDeleted || isCurrentDashboardDeleted) {
      router.push(nextTab ? tabHref(nextTab) : "/");
    }
  }

  const setCsvModalOpen = useUiStore((s) => s.setCsvModalOpen);
  const sessionFile = useSessionFileImport();
  const sessionFileRef = useRef<HTMLInputElement>(null);

  const [dbKind, setDbKind] = useState<DbKind>("postgres");
  const [dsn, setDsn] = useState("");
  const [schema, setSchema] = useState("");
  const [dbDescription, setDbDescription] = useState<File | null>(null);
  const [isDbBusy, setIsDbBusy] = useState(false);
  const [dbErrorMsg, setDbErrorMsg] = useState<string | null>(null);

  const isBusy = isDbBusy;
  const errorMsg = dbErrorMsg;

  // Синхронизация сессий с бэкендом (с троттлингом 30 сек, чтобы не спамить при переключении вкладок)
  useEffect(() => {
    if (Date.now() - lastSessionsSyncTime < SESSIONS_SYNC_THROTTLE_MS) {
      return;
    }
    lastSessionsSyncTime = Date.now();
    let cancelled = false;
    async function syncSessions() {
      try {
        let offset = 0;
        const allSessions = [];
        for (;;) {
          const page = await listSessions(offset);
          if (cancelled || !page || page.length === 0) break;
          allSessions.push(...page);
          if (page.length < SESSIONS_PAGE) break;
          offset += page.length;
        }
        if (!cancelled && allSessions.length > 0) {
          useSessionStore.getState().mergeSessions(allSessions);
        }
      } catch {
        // Фоновая синхронизация не блокирует UI при сетевых сбоях
      }
    }
    syncSessions();
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleDbConnect(e: React.FormEvent) {
    e.preventDefault();
    if (!dsn.trim()) return;

    setIsDbBusy(true);
    setDbErrorMsg(null);
    try {
      const ds = await attachDb({
        kind: dbKind,
        dsn: dsn.trim(),
        schema: dbKind === "postgres" ? schema.trim() : undefined,
        description: (await dbDescription?.text())?.trim() || undefined,
      });
      const host = dsn.trim().split("@")[1]?.split("/")[0];
      const dbName = dsn.trim().split("/").pop()?.split("?")[0];
      const folder = addDatabase(ds, `${dbName || host || dbKind} (${dbKind === "postgres" ? "PostgreSQL" : "ClickHouse"})`);
      setDbModalOpen(false);
      setDsn("");
      setSchema("");
      setDbDescription(null);
      await startSession(folder);
    } catch (err: any) {
      setDbErrorMsg(err.message || t("sidebar.dbError"));
    } finally {
      setIsDbBusy(false);
    }
  }

  return (
    <aside className="flex h-full w-full flex-col bg-graphite-950 text-graphite-300 select-none">
      {/* Логотип */}
      <Link href="/" className="flex h-12 shrink-0 items-center gap-2 px-4 text-sm font-semibold text-graphite-100">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-graphite-700 text-xs font-bold text-graphite-50">
          S
        </span>
        <span>{t("brand")}</span>
      </Link>

      {/* Действия */}
      <div className="space-y-0.5 px-2 pb-3" data-tour="sidebar-data">
        <SidebarAction icon="upload" label={t("sidebar.uploadCsv")} onClick={() => setCsvModalOpen(true)} />
        <SidebarAction
          icon="database"
          label={t("sidebar.connectDb")}
          onClick={() => {
            setDbErrorMsg(null);
            setDbModalOpen(true);
          }}
          disabled={isBusy}
        />
        <input
          ref={sessionFileRef}
          type="file"
          accept=".session"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) sessionFile.importFile(file);
          }}
        />
        <SidebarAction
          icon="folder"
          label={t("sidebar.openSessionFile")}
          title={t("sidebar.openSessionFileHint")}
          onClick={() => sessionFileRef.current?.click()}
          disabled={isBusy || sessionFile.busy}
        />
        <SidebarAction
          icon="layout"
          label={t("sidebar.allDashboards")}
          href="/dashboards"
        />
        <SidebarAction
          icon="history"
          label={t("sidebar.memories")}
          title={t("sidebar.memoriesHint")}
          badge={memories.filter((m) => m.enabled).length}
          onClick={() => setMemoriesOpen(true)}
        />
        <RecentDashboards />
        {(isBusy || sessionFile.busy) && (
          <p className="px-2.5 pt-1 text-[11px] text-graphite-400 animate-pulse">
            {isDbBusy ? t("upload.connecting") : t("sidebar.processing")}
          </p>
        )}
        {sessionFile.error && <p className="px-2.5 pt-1 text-[11px] leading-tight text-bad">{sessionFile.error}</p>}
        {errorMsg && !dbModalOpen && <p className="px-2.5 pt-1 text-[11px] leading-tight text-bad">{errorMsg}</p>}
      </div>

      {/* Загруженные базы данных и их сессии */}
      <div
        ref={(el) => {
          if (el && cachedSidebarScrollTop > 0) {
            el.scrollTop = cachedSidebarScrollTop;
          }
        }}
        onScroll={(e) => {
          cachedSidebarScrollTop = e.currentTarget.scrollTop;
        }}
        className="flex-1 overflow-y-auto px-2 pb-3"
        data-tour="sidebar-dbs"
      >
        <span className="block px-2.5 pb-1.5 text-[11px] font-medium text-graphite-500">{t("sidebar.databases")}</span>
        {sortedDatabases.length === 0 ? (
          <p className="px-2.5 text-[12px] text-graphite-500">{t("sidebar.noDatabases")}</p>
        ) : (
          <div className="space-y-0.5">
            {sortedDatabases.map((d) => (
              <DatabaseRow
                key={d.id}
                database={d}
                currentSessionId={currentSessionId}
                onDeleteSession={handleDeleteSession}
                onDeleteDatabase={handleDeleteDatabase}
              />
            ))}
          </div>
        )}
      </div>

      <PreferencesBar onOpenSettings={() => setAdvancedSettingsOpen(true)} />

      {/* Модальное окно расширенных настроек */}
      {advancedSettingsOpen && (
        <AdvancedSettingsModal
          availableTables={availableTables}
          onClose={() => setAdvancedSettingsOpen(false)}
        />
      )}

      {memoriesOpen && (
        <MemoriesModal items={memories} onItemsChange={setMemories} onClose={() => setMemoriesOpen(false)} />
      )}

      <CsvUploadModal />

      {/* Модальное окно подключения БД */}
      {dbModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-xl border border-graphite-700 bg-graphite-900 p-5 shadow-2xl text-graphite-100 space-y-4">
            <div className="flex items-center justify-between border-b border-graphite-800 pb-3">
              <h3 className="font-semibold text-sm">{t("modal.title")}</h3>
              <button
                onClick={() => setDbModalOpen(false)}
                className="text-graphite-400 hover:text-graphite-50"
                title={t("common.close")}
              >
                <Icon name="x" />
              </button>
            </div>
            <form onSubmit={handleDbConnect} className="space-y-3">
              <div>
                <label className="block text-xs text-graphite-400 mb-2">{t("modal.dbms")}</label>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-2 cursor-pointer text-xs text-graphite-100">
                    <input
                      type="radio"
                      name="dbKind"
                      value="postgres"
                      checked={dbKind === "postgres"}
                      onChange={() => setDbKind("postgres")}
                      className="accent-graphite-100"
                    />
                    <span>PostgreSQL</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-xs text-graphite-100">
                    <input
                      type="radio"
                      name="dbKind"
                      value="clickhouse"
                      checked={dbKind === "clickhouse"}
                      onChange={() => setDbKind("clickhouse")}
                      className="accent-graphite-100"
                    />
                    <span>ClickHouse</span>
                  </label>
                </div>
              </div>
              <div>
                <label className="block text-xs text-graphite-400 mb-1">{t("modal.dsn")}</label>
                <input
                  type="text"
                  value={dsn}
                  onChange={(e) => setDsn(e.target.value)}
                  placeholder={DSN_PLACEHOLDER[dbKind]}
                  className="w-full rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-2 text-xs text-graphite-50 placeholder-graphite-500 outline-none focus:border-graphite-400"
                  required
                />
              </div>
              {dbKind === "postgres" && (
                <div>
                  <label className="block text-xs text-graphite-400 mb-1">{t("modal.schema")}</label>
                  <input
                    type="text"
                    value={schema}
                    onChange={(e) => setSchema(e.target.value)}
                    placeholder="public"
                    className="w-full rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-2 text-xs text-graphite-50 placeholder-graphite-500 outline-none focus:border-graphite-400"
                  />
                </div>
              )}
              <DescriptionFileField file={dbDescription} onChange={setDbDescription} disabled={isDbBusy} />
              {dbErrorMsg && (
                <div className="rounded-lg border border-bad/30 bg-bad/10 p-2 text-xs text-bad">{dbErrorMsg}</div>
              )}
              <div className="flex justify-end gap-2 pt-2 border-t border-graphite-800">
                <button
                  type="button"
                  onClick={() => setDbModalOpen(false)}
                  className="rounded-lg border border-graphite-700 px-3 py-1.5 text-xs text-graphite-300 hover:bg-graphite-800"
                >
                  {t("modal.cancel")}
                </button>
                <button
                  type="submit"
                  disabled={isBusy}
                  className="rounded-lg bg-graphite-100 px-4 py-1.5 text-xs font-medium text-graphite-950 hover:bg-graphite-50 disabled:opacity-50"
                >
                  {t("modal.connect")}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </aside>
  );
}
