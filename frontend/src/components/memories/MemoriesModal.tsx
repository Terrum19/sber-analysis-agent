"use client";

/**
 * Воспоминания для всех сессий (F-13): список, добавление, правка текста,
 * включение и выключение, удаление с подтверждением. Включённые записи агент
 * учитывает в каждом ходе любой сессии (GET/POST/PATCH/DELETE /api/memories).
 * Список хранит владелец окна — по нему же считается счётчик на кнопке.
 */
import { useEffect, useState } from "react";
import { addUserMemory, deleteUserMemory, listUserMemories, patchUserMemory, ApiError } from "@/api/client";
import ConfirmDialog from "@/components/layout/ConfirmDialog";
import Icon from "@/components/ui/Icon";
import { useDateLocale, useT, type Translate } from "@/i18n/useT";
import type { MemoryItem } from "@/types/datasource";

/** Предел текста записи, как NOTE_LIMIT на бэкенде. */
const MAX_TEXT = 500;

function errorText(err: unknown, t: Translate): string {
  if (err instanceof ApiError && err.status === 409) return t("memories.duplicate");
  return err instanceof ApiError ? err.detail : String((err as Error)?.message ?? err);
}

export default function MemoriesModal({
  items,
  onItemsChange,
  onClose,
}: {
  items: MemoryItem[];
  onItemsChange: (update: (prev: MemoryItem[]) => MemoryItem[]) => void;
  onClose: () => void;
}) {
  const t = useT();
  const dateLocale = useDateLocale();
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<MemoryItem | null>(null);

  useEffect(() => {
    listUserMemories()
      .then((fresh) => onItemsChange(() => fresh))
      .catch((err) => setListError(t("memories.loadError", { error: errorText(err, t) })));
  }, [onItemsChange, t]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  function replace(item: MemoryItem) {
    onItemsChange((prev) =>
      prev.some((m) => m.memory_id === item.memory_id)
        ? prev.map((m) => (m.memory_id === item.memory_id ? item : m))
        : [...prev, item]
    );
  }

  async function handleAdd() {
    const text = draft.trim();
    if (!text || adding) return;
    setAdding(true);
    setAddError(null);
    try {
      replace(await addUserMemory(text));
      setDraft("");
    } catch (err) {
      setAddError(t("memories.error", { error: errorText(err, t) }));
    } finally {
      setAdding(false);
    }
  }

  async function handleToggle(item: MemoryItem) {
    setListError(null);
    replace({ ...item, enabled: !item.enabled });
    try {
      replace(await patchUserMemory(item.memory_id, { enabled: !item.enabled }));
    } catch (err) {
      replace(item);
      setListError(t("memories.error", { error: errorText(err, t) }));
    }
  }

  async function handleSaveEdit(item: MemoryItem) {
    const text = editText.trim();
    if (!text) return;
    if (text === item.text) {
      setEditingId(null);
      return;
    }
    setEditError(null);
    try {
      replace(await patchUserMemory(item.memory_id, { text }));
      setEditingId(null);
    } catch (err) {
      setEditError(errorText(err, t));
    }
  }

  async function handleDelete(item: MemoryItem) {
    setDeleting(null);
    setListError(null);
    try {
      await deleteUserMemory(item.memory_id);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) {
        setListError(t("memories.error", { error: errorText(err, t) }));
        return;
      }
    }
    onItemsChange((prev) => prev.filter((m) => m.memory_id !== item.memory_id));
  }

  const sorted = [...items.filter((m) => m.enabled), ...items.filter((m) => !m.enabled)];

  return (
    <div
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="memories-title"
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-graphite-700 bg-graphite-900 text-graphite-100 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3 border-b border-graphite-800 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-graphite-700 bg-graphite-800 text-graphite-200">
              <Icon name="history" size={18} />
            </span>
            <div>
              <h2 id="memories-title" className="text-base font-semibold leading-tight">
                {t("memories.title")}
              </h2>
              <p className="mt-1 text-xs text-graphite-400">{t("memories.subtitle")}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-graphite-400 transition hover:bg-graphite-800 hover:text-graphite-100"
            title={t("common.close")}
          >
            <Icon name="x" size={20} />
          </button>
        </div>

        <div className="space-y-1.5 border-b border-graphite-800 px-5 py-4">
          <div className="flex items-start gap-2">
            <textarea
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                setAddError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleAdd();
                }
              }}
              maxLength={MAX_TEXT}
              rows={2}
              placeholder={t("memories.placeholder")}
              className="min-h-[44px] flex-1 resize-none rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-2 text-sm text-graphite-100 placeholder:text-graphite-500 focus:border-graphite-500 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleAdd}
              disabled={!draft.trim() || adding}
              className="flex items-center gap-1.5 rounded-lg bg-graphite-100 px-3 py-2 text-sm font-medium text-graphite-950 transition hover:bg-white disabled:opacity-40"
            >
              <Icon name="plus" size={14} />
              {t("memories.add")}
            </button>
          </div>
          <div className="flex justify-between text-[11px]">
            <span className="text-bad">{addError}</span>
            <span className="text-graphite-500">
              {draft.length}/{MAX_TEXT}
            </span>
          </div>
        </div>

        <div className="flex-1 space-y-2 overflow-y-auto px-5 py-4">
          {listError && <p className="text-xs text-bad">{listError}</p>}
          {sorted.length === 0 ? (
            <p className="py-6 text-center text-sm text-graphite-500">{t("memories.empty")}</p>
          ) : (
            sorted.map((item) => (
              <div
                key={item.memory_id}
                className={`rounded-xl border border-graphite-800 bg-graphite-950/60 p-3 transition ${
                  item.enabled ? "" : "opacity-55"
                }`}
              >
                {editingId === item.memory_id ? (
                  <div className="space-y-2">
                    <textarea
                      autoFocus
                      value={editText}
                      onChange={(e) => {
                        setEditText(e.target.value);
                        setEditError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey) {
                          e.preventDefault();
                          handleSaveEdit(item);
                        }
                        if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingId(null);
                        }
                      }}
                      maxLength={MAX_TEXT}
                      rows={3}
                      className="w-full resize-none rounded-lg border border-graphite-700 bg-graphite-950 px-3 py-2 text-sm text-graphite-100 focus:border-graphite-500 focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-bad">{editError}</span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingId(null)}
                          className="rounded-lg border border-graphite-700 px-2.5 py-1 text-xs text-graphite-300 transition hover:bg-graphite-800"
                        >
                          {t("common.cancel")}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEdit(item)}
                          disabled={!editText.trim()}
                          className="rounded-lg bg-graphite-100 px-2.5 py-1 text-xs font-medium text-graphite-950 transition hover:bg-white disabled:opacity-40"
                        >
                          {t("memories.save")}
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <p className="whitespace-pre-wrap break-words text-sm text-graphite-100">{item.text}</p>
                      <p className="mt-1 text-[11px] text-graphite-500">
                        {new Date(item.created_at).toLocaleString(dateLocale, {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.enabled}
                        onClick={() => handleToggle(item)}
                        className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                          item.enabled
                            ? "border-good/40 bg-good/10 text-good hover:bg-good/20"
                            : "border-graphite-700 bg-graphite-800 text-graphite-400 hover:text-graphite-200"
                        }`}
                      >
                        <span className={`h-2 w-2 rounded-full ${item.enabled ? "bg-good" : "bg-graphite-500"}`} />
                        <span>{item.enabled ? t("memories.enabled") : t("memories.disabled")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(item.memory_id);
                          setEditText(item.text);
                          setEditError(null);
                        }}
                        className="rounded-lg border border-graphite-800 p-1.5 text-graphite-400 transition hover:bg-graphite-800 hover:text-graphite-100"
                        title={t("memories.edit")}
                      >
                        <Icon name="pencil" size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleting(item)}
                        className="rounded-lg border border-graphite-800 p-1.5 text-graphite-400 transition hover:border-bad/40 hover:bg-bad/10 hover:text-bad"
                        title={t("common.delete")}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>

      {deleting && (
        <ConfirmDialog
          title={t("memories.deleteTitle")}
          body={t("memories.deleteBody")}
          confirmLabel={t("common.delete")}
          cancelLabel={t("common.cancel")}
          onConfirm={() => handleDelete(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}
