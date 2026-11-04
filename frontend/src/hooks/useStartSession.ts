"use client";

/**
 * Открыть пустое окно новой сессии внутри базы данных.
 * В список сессий базы она попадёт при первом вопросе (registerSession).
 * Требует обязательного выбора таблицы (автовыбор при 1 таблице, модалка при > 1).
 *
 * Повторный клик по кнопке не создаёт новую сессию: если у этой же базы уже есть
 * открытая и ещё пустая (свежая) сессия, открывается она.
 */
import { useRouter } from "next/navigation";
import { createSession } from "@/api/client";
import { useSessionStore, type DatabaseFolder } from "@/store/sessionStore";
import { useUiStore } from "@/store/uiStore";

export function useStartSession() {
  const router = useRouter();
  const bindSession = useSessionStore((s) => s.bindSession);
  const setTableModalTarget = useUiStore((s) => s.setTableModalTarget);

  return async function startSession(database: DatabaseFolder, preferredTable?: string) {
    const reusable = findFreshSession(database.id, preferredTable);
    if (reusable) {
      router.push(`/session/${reusable}`);
      return;
    }

    if (preferredTable) {
      const { session_id } = await createSession(preferredTable, database.id);
      bindSession(session_id, database.id, preferredTable);
      router.push(`/session/${session_id}`);
      return;
    }

    const tables = database.tables || [];
    if (tables.length === 1) {
      const table = tables[0];
      const { session_id } = await createSession(table, database.id);
      bindSession(session_id, database.id, table);
      router.push(`/session/${session_id}`);
      return;
    }

    if (tables.length > 1) {
      setTableModalTarget(database);
      return;
    }

    // Если таблиц нет, создать сессию без таблицы нельзя
    return;
  };
}

/**
 * Открытая свежая сессия этой же базы, которую можно переиспользовать.
 * Сессия другой базы не подходит никогда; при явно выбранной таблице
 * переиспользуется только сессия с той же таблицей.
 */
function findFreshSession(databaseId: string, preferredTable?: string): string | undefined {
  const { freshSessions, sessionDatabase, sessionActiveTable } = useSessionStore.getState();
  const tabs = useUiStore.getState().tabs;
  for (const sessionId of Object.keys(freshSessions)) {
    if (freshSessions[sessionId] !== true) continue;
    if (sessionDatabase[sessionId] !== databaseId) continue;
    if (preferredTable && sessionActiveTable[sessionId] !== preferredTable) continue;
    if (!tabs.some((tab) => tab.kind === "session" && tab.id === sessionId)) continue;
    return sessionId;
  }
  return undefined;
}
