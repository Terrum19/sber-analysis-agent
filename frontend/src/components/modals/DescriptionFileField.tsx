"use client";

/**
 * Поле «Описание данных (необязательно)» в окнах загрузки CSV и подключения БД:
 * документ-описание (README, словарь колонок) выбирается файлом; выбранный можно убрать.
 */
import { useRef } from "react";
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";

export const DESCRIPTION_ACCEPT = ".txt,.md,.markdown,.json,.yaml,.yml";

export default function DescriptionFileField({
  file,
  onChange,
  disabled = false,
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  disabled?: boolean;
}) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div data-tour="description-field">
      <label className="block text-xs text-graphite-400 mb-1">{t("modal.description")}</label>
      <input
        ref={input}
        type="file"
        accept={DESCRIPTION_ACCEPT}
        hidden
        onChange={(e) => {
          const picked = e.target.files?.[0];
          e.target.value = "";
          if (picked) onChange(picked);
        }}
      />
      {file ? (
        <div className="flex items-center gap-2 text-xs text-graphite-300">
          <span className="truncate font-mono">{file.name}</span>
          <button
            type="button"
            onClick={() => onChange(null)}
            disabled={disabled}
            className="text-graphite-500 hover:text-graphite-200"
            title={t("csvModal.removeDescription")}
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => input.current?.click()}
          disabled={disabled}
          className="inline-flex items-center gap-1.5 rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-1.5 text-xs text-graphite-200 hover:border-graphite-500 disabled:opacity-50"
        >
          <Icon name="book" size={12} />
          {t("csvModal.pickDescription")}
        </button>
      )}
      <p className="mt-1 text-[11px] text-graphite-500">{t("modal.descriptionHint")}</p>
    </div>
  );
}
