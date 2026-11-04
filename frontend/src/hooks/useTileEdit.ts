"use client";

import { useCallback, useRef, useState } from "react";
import { editTileSpec, updateDashboard, type TileEdit } from "@/api/client";
import type { DashboardTile } from "@/types/dashboard";
import { useT } from "@/i18n/useT";
import { previewPaint } from "@/lib/tileEditPreview";

export interface UseTileEditOptions {
  dashboardId: string | null;
  tiles: DashboardTile[];
  onTilesChange: (tiles: DashboardTile[]) => void;
  onNotify?: (message: string) => void;
}

/**
 * Правка готового графика (F-21): спеку по строкам плитки пересобирает
 * бэкенд без хода агента и LLM, правка сохраняется в дашборде (usermeta.edit)
 * и переживает пересчёт.
 */
export function useTileEdit({ dashboardId, tiles, onTilesChange, onNotify }: UseTileEditOptions) {
  const t = useT();
  const [editState, setEditState] = useState<{ tileIndex: number; anchorRect: DOMRect } | null>(null);
  const [busy, setBusy] = useState(false);
  const tilesRef = useRef(tiles);
  tilesRef.current = tiles;
  // Правка применяется по мере выбора: ответ на устаревший запрос не перетирает новый
  const seqRef = useRef(0);

  const openEdit = useCallback((tileIndex: number, anchorRect: DOMRect) => {
    setEditState((prev) => (prev?.tileIndex === tileIndex ? null : { tileIndex, anchorRect }));
  }, []);

  const closeEdit = useCallback(() => setEditState(null), []);

  const applyEdit = useCallback(
    async (tileIndex: number, change: { edit?: TileEdit; reset?: boolean }) => {
      const tile = tilesRef.current[tileIndex];
      if (!tile?.spec) return;
      const seq = ++seqRef.current;
      setBusy(true);
      try {
        const spec = await editTileSpec(tile.spec, change);
        if (seq !== seqRef.current) return;
        const next = tilesRef.current.map((item, i) =>
          i === tileIndex ? { ...item, spec, title: (spec.title as string | undefined) ?? item.title } : item,
        );
        onTilesChange(next);
        if (dashboardId) await updateDashboard(dashboardId, { tiles: next });
      } catch (err: any) {
        onNotify?.(t("tileEdit.error", { msg: err?.detail || err?.message || String(err) }));
      } finally {
        if (seq === seqRef.current) setBusy(false);
      }
    },
    [dashboardId, onNotify, onTilesChange, t],
  );

  /** Цвет и прозрачность — сразу на клиенте; старый ответ бэкенда превью не перетрёт. */
  const previewEdit = useCallback(
    (tileIndex: number, edit: TileEdit) => {
      const tile = tilesRef.current[tileIndex];
      if (!tile?.spec) return;
      seqRef.current++;
      onTilesChange(
        tilesRef.current.map((item, i) => (i === tileIndex ? { ...item, spec: previewPaint(tile.spec!, edit) } : item)),
      );
    },
    [onTilesChange],
  );

  return { editState, openEdit, closeEdit, applyEdit, previewEdit, busy };
}
