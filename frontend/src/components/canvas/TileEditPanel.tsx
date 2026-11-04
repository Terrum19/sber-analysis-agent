"use client";

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useT } from "@/i18n/useT";
import Icon from "@/components/ui/Icon";
import type { TileEdit } from "@/api/client";
import type { DashboardTile } from "@/types/dashboard";

interface Column {
  field: string;
  title?: string;
  type?: string;
}

export interface TileEditPanelProps {
  tile: DashboardTile;
  anchorRect: DOMRect;
  busy?: boolean;
  onApply: (edit: TileEdit) => void;
  onReset: () => void;
  /** Мгновенное превью цвета и прозрачности до ответа бэкенда. */
  onPreview?: (edit: TileEdit) => void;
  onClose: () => void;
}

const MAX_FILTER_VALUES = 60;
const APPLY_DELAY_MS = 300;
const SORTS = ["", "value:descending", "value:ascending", "label:ascending", "label:descending"] as const;
const SORT_LABELS: Record<string, string> = {
  "value:descending": "tileEdit.sortValueDesc",
  "value:ascending": "tileEdit.sortValueAsc",
  "label:ascending": "tileEdit.sortLabelAsc",
  "label:descending": "tileEdit.sortLabelDesc",
};
const FORMATS: [string, string][] = [
  ["", "tileEdit.formatAuto"],
  [",.0f", "tileEdit.formatInt"],
  [",.2f", "tileEdit.formatDec"],
  [".1%", "tileEdit.formatPct"],
];
const AGGREGATES = ["sum", "mean", "min", "max"] as const;

const fieldClass =
  "w-full rounded-md border border-graphite-700 bg-graphite-950 px-2 py-1 text-xs text-graphite-100 outline-none focus:border-graphite-500";

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid grid-cols-[96px_1fr] items-center gap-2 text-xs text-graphite-300">
      <span className="truncate">{label}</span>
      {children}
    </label>
  );
}

/** Панель правки графика у плитки (F-21): оси, сортировка, топ-N, фильтр, подписи. */
export default function TileEditPanel({ tile, anchorRect, busy, onApply, onReset, onPreview, onClose }: TileEditPanelProps) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const usermeta = (tile.spec?.usermeta ?? {}) as Record<string, any>;
  const columns: Column[] = Array.isArray(usermeta.columns) ? usermeta.columns : [];
  const rows = useMemo(() => {
    const values = (tile.spec?.data as { values?: unknown } | undefined)?.values;
    return Array.isArray(values) ? (values as Record<string, unknown>[]) : [];
  }, [tile.spec]);
  const [edit, setEdit] = useState<TileEdit>(() => ({ ...(usermeta.edit ?? {}) }));
  const [touched, setTouched] = useState(false);
  // Пока тянут ползунок прозрачности, панель почти прозрачна: виден график под ней
  const [dragging, setDragging] = useState(false);
  const startDrag = () => setDragging(true);
  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    document.addEventListener("pointerup", stop);
    document.addEventListener("pointercancel", stop);
    return () => {
      document.removeEventListener("pointerup", stop);
      document.removeEventListener("pointercancel", stop);
    };
  }, [dragging]);

  // Правка применяется сразу по мере выбора; ввод текста — после короткой паузы
  const applyRef = useRef({ onApply, onReset, onPreview });
  applyRef.current = { onApply, onReset, onPreview };
  // Цвет и прозрачность видны сразу; ползунок сохраняется, когда его отпустят
  const paintKey = JSON.stringify([edit.colors, edit.opacity, edit.opacities]);
  useEffect(() => {
    if (touched) applyRef.current.onPreview?.(edit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paintKey, touched]);
  useEffect(() => {
    if (!touched || dragging) return;
    const timer = setTimeout(() => {
      if (Object.keys(edit).length) applyRef.current.onApply(edit);
      else applyRef.current.onReset();
    }, APPLY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [edit, touched, dragging]);
  const [pos, setPos] = useState({ top: anchorRect.bottom + 4, left: anchorRect.left });

  useLayoutEffect(() => {
    if (!ref.current) return;
    const pad = 8;
    const { offsetWidth: w, offsetHeight: h } = ref.current;
    const left = Math.max(pad, Math.min(anchorRect.left, window.innerWidth - w - pad));
    let top = anchorRect.bottom + 4;
    if (top + h > window.innerHeight - pad) top = Math.max(pad, anchorRect.top - h - 4);
    setPos({ top, left });
  }, [anchorRect]);

  useEffect(() => {
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const change = (update: (prev: TileEdit) => TileEdit) => {
    setTouched(true);
    setEdit(update);
  };

  const set = <K extends keyof TileEdit>(key: K, value: TileEdit[K] | "" | undefined) =>
    change((prev) => {
      const next = { ...prev };
      if (value === "" || value === undefined || value === null) delete next[key];
      else next[key] = value as TileEdit[K];
      return next;
    });

  const label = (c: Column) => c.title || c.field;
  const temporal = columns.filter((c) => c.type === "temporal");
  const categorical = columns.filter((c) => c.type !== "quantitative" || rows.length <= MAX_FILTER_VALUES);
  const distinct = useMemo(() => {
    if (!edit.filter_field) return [];
    const seen = new Map<string, unknown>();
    for (const row of rows) {
      const value = row[edit.filter_field];
      if (!seen.has(String(value))) seen.set(String(value), value);
      if (seen.size > MAX_FILTER_VALUES) break;
    }
    return Array.from(seen.values());
  }, [edit.filter_field, rows]);
  // Границы дат в данных: стоят в полях по умолчанию, фильтр — только если их сдвинули
  const dateField = edit.date_range?.field ?? temporal[0]?.field;
  const dateBounds = useMemo(() => {
    if (!dateField) return { start: "", end: "" };
    const days = rows
      .map((row) => String(row[dateField] ?? "").slice(0, 10))
      .filter((day) => /^\d{4}-\d{2}-\d{2}$/.test(day))
      .sort();
    return { start: days[0] ?? "", end: days[days.length - 1] ?? "" };
  }, [dateField, rows]);
  // Что красится: серия цвета, иначе категория (ось без чисел)
  const paintField = useMemo(() => {
    const encoding = (tile.spec?.encoding ?? {}) as Record<string, { field?: string; type?: string } | undefined>;
    if (encoding.color?.field) return encoding.color.field;
    const axis = [encoding.x, encoding.y].find((channel) => channel?.field && channel.type !== "quantitative");
    return axis?.field;
  }, [tile.spec]);
  const paintValues = useMemo(() => {
    if (!paintField) return [];
    const key = paintField.replace(/\\/g, "");
    return Array.from(new Set(rows.map((row) => String(row[key] ?? "")))).slice(0, MAX_FILTER_VALUES);
  }, [paintField, rows]);
  const setIn = (key: "colors" | "opacities", item: string, value: string | number | undefined) =>
    change((prev) => {
      const map: Record<string, string | number> = { ...(prev[key] ?? {}) };
      if (value === undefined) delete map[item];
      else map[item] = value;
      const next = { ...prev, [key]: map } as TileEdit;
      if (!Object.keys(map).length) delete next[key];
      return next;
    });
  const chosen = new Set((edit.filter_values ?? []).map(String));
  const sortKey = edit.sort_by ? `${edit.sort_by}:${edit.sort_order ?? "descending"}` : "";

  const columnSelect = (role: "x" | "y" | "color") => (
    <select className={fieldClass} value={edit[role] ?? ""} onChange={(e) => set(role, e.target.value)}>
      <option value="">{t("tileEdit.auto")}</option>
      {columns.map((c) => (
        <option key={c.field} value={c.field}>
          {label(c)}
        </option>
      ))}
    </select>
  );

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={t("tileEdit.title")}
      style={{ top: pos.top, left: pos.left }}
      onClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      className={`fixed z-50 w-[320px] max-w-[calc(100vw-16px)] max-h-[80vh] overflow-y-auto rounded-xl border border-graphite-700 p-3 shadow-2xl text-graphite-100 space-y-2.5 transition-[opacity,background-color] duration-150 ${
        dragging ? "bg-graphite-900/20 opacity-30" : "bg-graphite-900/80 backdrop-blur-md"
      }`}
    >
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-graphite-400">
          {t("tileEdit.title")}
        </span>
        <button type="button" onClick={onClose} className="text-graphite-400 hover:text-graphite-100">
          <Icon name="x" size={14} />
        </button>
      </div>

      <Row label={t("tileEdit.x")}>{columnSelect("x")}</Row>
      <Row label={t("tileEdit.y")}>{columnSelect("y")}</Row>
      <Row label={t("tileEdit.color")}>{columnSelect("color")}</Row>

      <Row label={t("tileEdit.sort")}>
        <select
          className={fieldClass}
          value={sortKey}
          onChange={(e) => {
            const [by, order] = e.target.value.split(":");
            change((prev) => {
              const next = { ...prev };
              delete next.sort_by;
              delete next.sort_order;
              if (by) Object.assign(next, { sort_by: by, sort_order: order });
              return next;
            });
          }}
        >
          {SORTS.map((key) => (
            <option key={key} value={key}>
              {key ? t(SORT_LABELS[key] as any) : t("tileEdit.auto")}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t("tileEdit.topN")}>
        <input
          type="number"
          min={1}
          max={500}
          className={fieldClass}
          value={edit.top_n ?? ""}
          onChange={(e) => set("top_n", e.target.value ? Math.max(1, Number(e.target.value)) : "")}
        />
      </Row>
      <Row label={t("tileEdit.aggregate")}>
        <select className={fieldClass} value={edit.aggregate ?? ""} onChange={(e) => set("aggregate", e.target.value as any)}>
          <option value="">{t("tileEdit.auto")}</option>
          {AGGREGATES.map((op) => (
            <option key={op} value={op}>
              {t(`tileEdit.${op}` as any)}
            </option>
          ))}
        </select>
      </Row>

      <div className="border-t border-graphite-800 pt-2 space-y-2">
        <Row label={t("tileEdit.filter")}>
          <select
            className={fieldClass}
            value={edit.filter_field ?? ""}
            onChange={(e) =>
              change((prev) => {
                const next = { ...prev };
                delete next.filter_values;
                if (e.target.value) next.filter_field = e.target.value;
                else delete next.filter_field;
                return next;
              })
            }
          >
            <option value="">{t("tileEdit.none")}</option>
            {categorical.map((c) => (
              <option key={c.field} value={c.field}>
                {label(c)}
              </option>
            ))}
          </select>
        </Row>
        {edit.filter_field && distinct.length > 0 && (
          <div className="max-h-32 overflow-y-auto rounded-md border border-graphite-800 p-1.5 grid grid-cols-2 gap-x-2 gap-y-0.5">
            {distinct.map((value) => (
              <label key={String(value)} className="flex items-center gap-1.5 text-xs text-graphite-300 min-w-0">
                <input
                  type="checkbox"
                  checked={chosen.has(String(value))}
                  onChange={(e) => {
                    const rest = (edit.filter_values ?? []).filter((v) => String(v) !== String(value));
                    const next = e.target.checked ? [...rest, value] : rest;
                    set("filter_values", next.length ? next : "");
                  }}
                />
                <span className="truncate">{String(value)}</span>
              </label>
            ))}
          </div>
        )}
        {temporal.length > 0 && (
          <Row label={t("tileEdit.dates")}>
            <div className="flex gap-1">
              {(["start", "end"] as const).map((bound) => (
                <input
                  key={bound}
                  type="date"
                  aria-label={t(bound === "start" ? "tileEdit.from" : "tileEdit.to")}
                  className={fieldClass}
                  min={dateBounds.start || undefined}
                  max={dateBounds.end || undefined}
                  value={edit.date_range?.[bound] ?? dateBounds[bound]}
                  onChange={(e) => {
                    const range: { field: string; start?: string; end?: string } = {
                      ...edit.date_range,
                      field: dateField as string,
                    };
                    // Пусто или граница данных — по этой стороне не фильтруем
                    if (e.target.value && e.target.value !== dateBounds[bound]) range[bound] = e.target.value;
                    else delete range[bound];
                    set("date_range", range.start || range.end ? range : "");
                  }}
                />
              ))}
            </div>
          </Row>
        )}
      </div>

      {paintValues.length > 0 && (
        <div className="border-t border-graphite-800 pt-2 space-y-2">
          <Row label={t("tileEdit.opacityAll")}>
            <input
              type="range"
              className="tile-range"
              onPointerDown={startDrag}
              min={5}
              max={100}
              value={Math.round((edit.opacity ?? 1) * 100)}
              onChange={(e) => set("opacity", Number(e.target.value) === 100 ? "" : Number(e.target.value) / 100)}
            />
          </Row>
          <div className="text-[11px] text-graphite-400">{t("tileEdit.colors")}</div>
          <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
            {paintValues.map((value) => {
              const color = edit.colors?.[value];
              const alpha = edit.opacities?.[value];
              return (
                <div key={value} className="grid grid-cols-[22px_1fr_72px_16px] items-center gap-2 text-xs text-graphite-300">
                  <input
                    type="color"
                    aria-label={value}
                    value={color ?? "#888888"}
                    onChange={(e) => setIn("colors", value, e.target.value)}
                    className={`h-5 w-5 cursor-pointer rounded border-0 bg-transparent p-0 ${color ? "" : "opacity-40"}`}
                  />
                  <span className="truncate" title={value}>{value || "—"}</span>
                  <input
                    type="range"
                    className="tile-range"
                    onPointerDown={startDrag}
                    min={5}
                    max={100}
                    title={t("tileEdit.opacity")}
                    value={Math.round((alpha ?? edit.opacity ?? 1) * 100)}
                    onChange={(e) => setIn("opacities", value, Number(e.target.value) / 100)}
                  />
                  {color !== undefined || alpha !== undefined ? (
                    <button
                      type="button"
                      title={t("tileEdit.reset")}
                      onClick={() => {
                        setIn("colors", value, undefined);
                        setIn("opacities", value, undefined);
                      }}
                      className="text-graphite-500 hover:text-graphite-100"
                    >
                      <Icon name="x" size={12} />
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="border-t border-graphite-800 pt-2 space-y-2">
        <Row label={t("tileEdit.chartTitle")}>
          <input className={fieldClass} value={edit.title ?? ""} onChange={(e) => set("title", e.target.value)} />
        </Row>
        <Row label={t("tileEdit.xTitle")}>
          <input className={fieldClass} value={edit.x_title ?? ""} onChange={(e) => set("x_title", e.target.value)} />
        </Row>
        <Row label={t("tileEdit.yTitle")}>
          <input className={fieldClass} value={edit.y_title ?? ""} onChange={(e) => set("y_title", e.target.value)} />
        </Row>
        <Row label={t("tileEdit.format")}>
          <select
            className={fieldClass}
            value={edit.number_format ?? ""}
            onChange={(e) => set("number_format", e.target.value)}
          >
            {FORMATS.map(([value, key]) => (
              <option key={value} value={value}>
                {t(key as any)}
              </option>
            ))}
          </select>
        </Row>
      </div>

      <div className="flex justify-between gap-2 pt-1">
        <button
          type="button"
          disabled={!usermeta.edit && !Object.keys(edit).length}
          onClick={() => change(() => ({}))}
          className="rounded-md px-2.5 py-1 text-xs text-graphite-300 hover:bg-graphite-800 disabled:opacity-40"
        >
          {t("tileEdit.reset")}
        </button>
        {busy && <span className="self-center text-[11px] text-graphite-500">…</span>}
      </div>
    </div>
  );
}
