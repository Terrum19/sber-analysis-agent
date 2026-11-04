"use client";

/**
 * Свежая сводка активной таблицы с бэкенда (GET /api/datasources/tables/{table}).
 * Описание колонок, описание и название таблицы строятся в фоне после подключения
 * (progress, #285), поэтому пока оно идёт, сводка перезапрашивается каждые POLL_MS,
 * но не дольше POLL_LIMIT_MS (5 мин): qwen3.8-27b с reasoning строит описание около
 * 2 мин, локальная модель на CPU — дольше. Не уложилось — stalled: карточка
 * говорит, что описание ещё идёт.
 * Описание не строится (готово, сбой, таблица подключена до перезапуска) — один
 * запрос, без опроса.
 * Ход описания (время, токены) меняется в каждом ответе, поэтому последняя сводка
 * отдаётся карточке напрямую (brief), а в стор идёт первый ответ и затем только те,
 * где изменилось что-то, кроме хода: каждое обновление стора перезапрашивает
 * другие данные сайдбара.
 * retry — «Повторить» (force — «Описать заново»), upload — приложить документ-описание;
 * после обоих сводка опрашивается заново.
 */
import { useCallback, useEffect, useState } from "react";
import { getTableBrief, retryDescribeTable, uploadTableDescription } from "@/api/client";
import { useSessionStore } from "@/store/sessionStore";
import type { TableBrief } from "@/types/datasource";

const POLL_MS = 2000;
const POLL_LIMIT_MS = 5 * 60 * 1000;

/** Идёт ли фоновое описание: по ходу описания, а у старого бэкенда — по summary_pending. */
export function isDescribing(brief: TableBrief): boolean {
  if (brief.progress) return brief.progress.stage !== "done";
  return !brief.summary && Boolean(brief.summary_pending);
}

function withoutProgress(brief: TableBrief): string {
  return JSON.stringify({ ...brief, progress: brief.progress?.stage === "done" ? brief.progress.stage : null });
}

export function useTableBrief(databaseId: string | undefined, table: string | undefined) {
  const updateBrief = useSessionStore((s) => s.updateBrief);
  const [round, setRound] = useState(0);
  const [brief, setBrief] = useState<TableBrief | null>(null);
  const [stalled, setStalled] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

  useEffect(() => setRetryError(null), [table]);

  useEffect(() => {
    if (!databaseId || !table) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + POLL_LIMIT_MS;
    let last: string | null = null;
    setStalled(false);

    function store(next: TableBrief) {
      setBrief(next);
      const key = withoutProgress(next);
      if (key === last) return;
      last = key;
      updateBrief(databaseId!, next);
    }

    async function refresh() {
      try {
        const next = await getTableBrief(table!);
        if (cancelled) return;
        store(next);
        if (!isDescribing(next)) return;
      } catch (err: any) {
        if (cancelled || err?.status === 404) return;
      }
      if (Date.now() < deadline) timer = setTimeout(refresh, POLL_MS);
      else setStalled(true);
    }

    refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [databaseId, table, updateBrief, round]);

  const restart = useCallback(
    async (request: (table: string) => Promise<TableBrief>) => {
      if (!databaseId || !table) return;
      setRetryError(null);
      try {
        const next = await request(table);
        setBrief(next);
        updateBrief(databaseId, next);
      } catch (err: any) {
        setRetryError(err?.detail || err?.message || String(err));
      }
      setRound((n) => n + 1);
    },
    [databaseId, table, updateBrief],
  );
  const retry = useCallback((force = false) => restart((name) => retryDescribeTable(name, force)), [restart]);
  const upload = useCallback((file: File) => restart((name) => uploadTableDescription(name, file)), [restart]);

  return { brief: brief?.table === table ? brief : null, stalled, retry, upload, retryError };
}
