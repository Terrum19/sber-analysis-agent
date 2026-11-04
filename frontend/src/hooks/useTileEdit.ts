"use client";

import { useCallback, useRef, useState } from "react";
import { editTileSpec, updateDashboard, type TileEdit } from "@/api/client";
import type { DashboardTile } from "@/types/dashboard";
import { useT } from "@/i18n/useT";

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

  const openEdit = useCallback((tileIndex: number, anchorRect: DOMRect) => {
    setEditState((prev) => (prev?.tileIndex === tileIndex ? null : { tileIndex, anchorRect }));
  }, []);

  const closeEdit = useCallback(() => setEditState(null), []);

  const applyEdit = useCallback(
    async (tileIndex: number, change: { edit?: TileEdit; reset?: boolean }) => {
      const tile = tilesRef.current[tileIndex];
      if (!tile?.spec) return;
      setBusy(true);
      try {
        const spec = await editTileSpec(tile.spec, change);
        const next = tilesRef.current.map((item, i) =>
          i === tileIndex ? { ...item, spec, title: (spec.title as string | undefined) ?? item.title } : item,
        );
        onTilesChange(next);
        if (dashboardId) await updateDashboard(dashboardId, { tiles: next });
      } catch (err: any) {
        onNotify?.(t("tileEdit.error", { msg: err?.detail || err?.message || String(err) }));
      } finally {
        setBusy(false);
      }
    },
    [dashboardId, onNotify, onTilesChange, t],
  );

  return { editState, openEdit, closeEdit, applyEdit, busy };
}
