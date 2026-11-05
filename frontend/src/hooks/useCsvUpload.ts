"use client";

import { useState } from "react";
import { attachCsv } from "@/api/client";
import { useSessionStore } from "@/store/sessionStore";
import { useStartSession } from "@/hooks/useStartSession";
import { useT, type Translate } from "@/i18n/useT";

/** Строка загрузки CSV: файлы ещё передаются (проценты) или бэкенд читает и проверяет таблицы. */
export function uploadLabel(t: Translate, percent: number | null): string {
  return percent !== null && percent < 100 ? t("upload.sending", { percent }) : t("upload.reading");
}

/**
 * Загрузка CSV из окна загрузки: файлы и необязательный документ-описание одним
 * запросом, затем папка источника и новая сессия. upload — true, если подключено.
 */
export function useCsvUpload() {
  const t = useT();
  const [isBusy, setIsBusy] = useState(false);
  /** Сколько процентов файлов передано; 100 — бэкенд читает и проверяет таблицы; null — загрузки нет. */
  const [uploadPercent, setUploadPercent] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const addDatabase = useSessionStore((s) => s.addDatabase);
  const startSession = useStartSession();

  async function upload(files: File[], description: File | null): Promise<boolean> {
    if (!files.length) return false;
    setIsBusy(true);
    setUploadPercent(0);
    setErrorMsg(null);
    try {
      const ds = await attachCsv(files, description, setUploadPercent);
      const title = files.map((f) => f.name.replace(/\.csv$/i, "")).join(", ");
      const folder = addDatabase(ds, title);
      await startSession(folder);
      return true;
    } catch (err: any) {
      setErrorMsg(err.message || t("sidebar.csvError"));
      return false;
    } finally {
      setIsBusy(false);
      setUploadPercent(null);
    }
  }

  return { isBusy, uploadPercent, errorMsg, setErrorMsg, upload };
}
