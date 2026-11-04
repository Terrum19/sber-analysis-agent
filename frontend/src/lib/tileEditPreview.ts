/**
 * Мгновенное превью цвета и прозрачности (F-21) на клиенте — то же, что делает
 * бэкенд (core/viz/tile_edit.py: _paint), чтобы ползунок не ждал запроса.
 * Сохраняет правку по-прежнему бэкенд.
 */
import type { TileEdit } from "@/api/client";

type Spec = Record<string, any>;

function jsString(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function conditions(column: string, values: Record<string, unknown>) {
  const datum = `'' + datum[${jsString(column.replace(/\\/g, ""))}]`;
  return Object.entries(values).map(([key, value]) => ({ test: `${datum} === ${jsString(key)}`, value }));
}

/** Колонка, которую красят: серия цвета, иначе категория (ось без чисел). */
export function paintTarget(spec: Spec | undefined): string | undefined {
  const encoding = spec?.encoding ?? {};
  if (encoding.color?.field) return encoding.color.field;
  const axis = [encoding.x, encoding.y].find((channel: any) => channel?.field && channel.type !== "quantitative");
  return axis?.field;
}

export function previewPaint(spec: Spec, edit: TileEdit): Spec {
  const encoding: Spec = { ...(spec.encoding ?? {}) };
  const target = paintTarget(spec);
  const color = encoding.color;
  if (target && color?.field) {
    if (edit.colors && Object.keys(edit.colors).length) {
      const key = target.replace(/\\/g, "");
      const rows: Spec[] = Array.isArray(spec.data?.values) ? spec.data.values : [];
      const domain = Array.from(new Map(rows.map((row) => [String(row[key]), row[key]])).values()).sort((a, b) =>
        a < b ? -1 : a > b ? 1 : 0,
      );
      const previous: unknown[] = Array.isArray(color.scale?.range) ? color.scale.range : [];
      encoding.color = {
        ...color,
        scale: { domain, range: domain.map((value, i) => edit.colors?.[String(value)] ?? previous[i] ?? null) },
      };
    }
  } else if (target && edit.colors && Object.keys(edit.colors).length) {
    encoding.color = { condition: conditions(target, edit.colors) };
  } else if (!color?.field && color?.condition && !edit.colors) {
    delete encoding.color;
  }
  const opacities = target && edit.opacities && Object.keys(edit.opacities).length ? edit.opacities : null;
  if (edit.opacity !== undefined || opacities) {
    encoding.opacity = {
      ...(opacities ? { condition: conditions(target as string, opacities) } : {}),
      value: edit.opacity ?? 1,
    };
  } else {
    delete encoding.opacity;
  }
  return { ...spec, encoding, usermeta: { ...(spec.usermeta ?? {}), edit } };
}
