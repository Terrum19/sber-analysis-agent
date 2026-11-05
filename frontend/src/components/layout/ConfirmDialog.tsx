"use client";

/**
 * Подтверждение опасного действия: затемнение, карточка с заголовком, пояснением и
 * двумя кнопками. Escape и щелчок мимо карточки отменяют; фокус при открытии — на
 * «Отмена», чтобы Enter не подтвердил удаление. Своих зависимостей и текстов нет.
 */
import { useEffect, useRef } from "react";

export interface ConfirmDialogProps {
  title: string;
  body: string;
  /** Надпись на разрушительной кнопке. */
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmDialog({
  title,
  body,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Фокус на безопасном действии: случайный Enter не должен удалять данные
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }

    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [onCancel]);

  return (
    <div
      role="presentation"
      onClick={(e) => {
        // Мимо карточки — отмена
        if (e.target === e.currentTarget) onCancel();
      }}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        className="w-full max-w-sm space-y-3 rounded-xl border border-graphite-700 bg-graphite-900 p-4 text-graphite-100 shadow-2xl"
      >
        <h3 id="confirm-dialog-title" className="text-sm font-semibold">
          {title}
        </h3>
        <p className="text-xs leading-snug text-graphite-400">{body}</p>
        <div className="flex justify-end gap-2 pt-1">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            className="rounded-lg px-3 py-1.5 text-xs font-semibold text-graphite-300 transition hover:bg-graphite-800 hover:text-graphite-50 focus:outline-none focus-visible:ring-1 focus-visible:ring-graphite-500"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-danger px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-danger/90 focus:outline-none focus-visible:ring-1 focus-visible:ring-danger"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
