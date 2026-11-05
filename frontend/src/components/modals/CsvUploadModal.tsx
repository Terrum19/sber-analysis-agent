"use client";

/**
 * Окно загрузки CSV — как окно подключения БД: файлы CSV и необязательный
 * документ-описание (README, словарь колонок) уходят одним запросом, поэтому
 * таблица сразу описывается по документу. Не-CSV файл, выбранный вместе с CSV,
 * тоже считается описанием. Пока идёт загрузка — «Передаю файл: N%», затем
 * «Читаю и проверяю таблицу…»; после успеха окно закрывается и открывается сессия.
 */
import { useEffect, useRef, useState } from "react";
import DescriptionFileField from "@/components/modals/DescriptionFileField";
import Icon from "@/components/ui/Icon";
import { uploadLabel, useCsvUpload } from "@/hooks/useCsvUpload";
import { useT } from "@/i18n/useT";
import { useUiStore } from "@/store/uiStore";

const isCsv = (file: File) => /\.csv$/i.test(file.name);

export default function CsvUploadModal() {
  const t = useT();
  const open = useUiStore((s) => s.csvModalOpen);
  const setOpen = useUiStore((s) => s.setCsvModalOpen);
  const { isBusy, uploadPercent, errorMsg, setErrorMsg, upload } = useCsvUpload();
  const [files, setFiles] = useState<File[]>([]);
  const [description, setDescription] = useState<File | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setFiles([]);
    setDescription(null);
    setErrorMsg(null);
  }, [open, setErrorMsg]);

  if (!open) return null;

  function pickFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    const csv = picked.filter(isCsv);
    const other = picked.find((file) => !isCsv(file));
    if (csv.length) setFiles(csv);
    if (other) setDescription(other);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (await upload(files, description)) setOpen(false);
  }

  const fieldButton =
    "inline-flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-1.5 text-xs text-graphite-200 hover:border-graphite-500 disabled:opacity-50";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="w-full max-w-md rounded-xl border border-graphite-700 bg-graphite-900 p-5 shadow-2xl text-graphite-100 space-y-4">
        <div className="flex items-center justify-between border-b border-graphite-800 pb-3">
          <h3 className="font-semibold text-sm">{t("csvModal.title")}</h3>
          <button
            onClick={() => setOpen(false)}
            disabled={isBusy}
            className="text-graphite-400 hover:text-graphite-50 disabled:opacity-50"
            title={t("common.close")}
          >
            <Icon name="x" />
          </button>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="block text-xs text-graphite-400 mb-1">{t("csvModal.files")}</label>
            <input ref={filesInput} type="file" accept=".csv,text/csv,.md,.txt" multiple hidden onChange={pickFiles} />
            <button type="button" onClick={() => filesInput.current?.click()} disabled={isBusy} className={fieldButton}>
              <Icon name="upload" size={12} />
              {t("csvModal.pickFiles")}
            </button>
            {files.length > 0 && (
              <ul className="mt-1.5 space-y-0.5 text-xs text-graphite-300">
                {files.map((file) => (
                  <li key={file.name} className="truncate font-mono">
                    {file.name}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1 text-[11px] text-graphite-500">{t("csvModal.filesHint")}</p>
          </div>
          <DescriptionFileField file={description} onChange={setDescription} disabled={isBusy} />
          {isBusy && <p className="text-[11px] text-graphite-400 animate-pulse">{uploadLabel(t, uploadPercent)}</p>}
          {errorMsg && <div className="rounded-lg border border-bad/30 bg-bad/10 p-2 text-xs text-bad">{errorMsg}</div>}
          <div className="flex justify-end gap-2 pt-2 border-t border-graphite-800">
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={isBusy}
              className="rounded-lg border border-graphite-700 px-3 py-1.5 text-xs text-graphite-300 hover:bg-graphite-800 disabled:opacity-50"
            >
              {t("modal.cancel")}
            </button>
            <button
              type="submit"
              disabled={isBusy || files.length === 0}
              className="rounded-lg bg-graphite-100 px-4 py-1.5 text-xs font-medium text-graphite-950 hover:bg-graphite-50 disabled:opacity-50"
            >
              {t("csvModal.upload")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
