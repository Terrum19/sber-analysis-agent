"use client";

/**
 * Вкладка артефакта (/artifact/[id]): одна плитка — график или KPI — на весь экран.
 * Плитка берётся из artifactStore, куда её кладёт клик по ней на панели или в дашборде.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import WorkspaceShell from "@/components/layout/WorkspaceShell";
import DashboardTile from "@/components/canvas/DashboardTile";
import TileEditPanel from "@/components/canvas/TileEditPanel";
import { useTileEdit } from "@/hooks/useTileEdit";
import AnswerExport from "@/components/chat/AnswerExport";
import Icon from "@/components/ui/Icon";
import { useAskAgent } from "@/hooks/useAskAgent";
import { drillQuestion } from "@/lib/chartSelection";
import { chartTypeOf } from "@/lib/chartTypes";
import { useArtifactStore } from "@/store/artifactStore";
import { useT } from "@/i18n/useT";

export default function ArtifactPage({ params }: { params: { id: string } }) {
  const t = useT();
  const router = useRouter();
  const artifact = useArtifactStore((s) => s.artifacts[params.id]);
  const askAgent = useAskAgent();
  const sessionId = artifact?.sessionId;
  // Артефакты лежат в localStorage: до монтирования сервер их не видит
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  // Правка графика на весь экран (F-21): плитка артефакта живёт в браузере
  const updateArtifactTile = useArtifactStore((s) => s.updateArtifactTile);
  const { editState, openEdit, closeEdit, applyEdit, previewEdit, busy } = useTileEdit({
    dashboardId: null,
    tiles: artifact ? [artifact.tile] : [],
    onTilesChange: ([tile]) => tile && updateArtifactTile(params.id, tile),
  });

  return (
    <WorkspaceShell
      tab={{ kind: "artifact", id: params.id, title: artifact?.title }}
      chartType={artifact ? chartTypeOf(artifact.tile) : undefined}
    >
      {!mounted ? null : artifact ? (
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 md:p-6">
          <div className="flex flex-wrap items-center gap-3">
            {artifact.dashboardId ? (
              <Link
                href={`/dashboard/${artifact.dashboardId}`}
                className="flex w-fit items-center gap-1 text-[12px] text-graphite-400 hover:text-graphite-100 transition"
              >
                ← {t("artifact.toDashboard")}
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined" && window.history.length > 1) {
                    router.back();
                  } else if (sessionId) {
                    router.push(`/session/${sessionId}`);
                  } else {
                    router.push("/dashboards");
                  }
                }}
                className="flex w-fit items-center gap-1 text-[12px] text-graphite-400 hover:text-graphite-100 transition"
              >
                ← {t("welcome.back")}
              </button>
            )}
            {sessionId && (
              <>
                <span className="text-graphite-600">·</span>
                <Link
                  href={`/session/${sessionId}`}
                  className="flex w-fit items-center gap-1.5 text-[12px] text-graphite-400 hover:text-graphite-100 transition"
                >
                  <Icon name="chat" size={13} />
                  {t("dashboard.toSession")}
                </Link>
                <button
                  onClick={() => askAgent(sessionId, drillQuestion(t, artifact.tile.title))}
                  className="flex w-fit items-center gap-1.5 rounded-md border border-graphite-700 px-2 py-1 text-[12px] text-graphite-300 hover:bg-graphite-800 hover:text-graphite-50 transition"
                  title={t("drill.hint")}
                >
                  <Icon name="sparkle" size={13} />
                  {t("drill.menu")}
                </button>
                <AnswerExport
                  sessionId={sessionId}
                  title={artifact.tile.title}
                  headline={artifact.tile.insight || undefined}
                  details={artifact.tile.insight ? [artifact.tile.insight] : undefined}
                  spec={artifact.tile.spec}
                  resultTable={artifact.tile.result_table}
                  compact
                />
              </>
            )}
          </div>
          <div className="min-h-0 flex-1">
            <DashboardTile
              tile={artifact.tile}
              large
              onEditChart={(rect) => openEdit(0, rect)}
            />
            {editState && (
              <TileEditPanel
                tile={artifact.tile}
                anchorRect={editState.anchorRect}
                busy={busy}
                onApply={(edit) => void applyEdit(0, { edit })}
                onReset={() => void applyEdit(0, { reset: true })}
          onPreview={(edit) => previewEdit(0, edit)}
                onClose={closeEdit}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
          <Icon name="chart" size={24} className="text-graphite-500" />
          <h1 className="text-lg font-medium text-graphite-100">{t("artifact.notFound")}</h1>
          <p className="max-w-sm text-[13px] text-graphite-400">{t("artifact.notFoundText")}</p>
        </div>
      )}
    </WorkspaceShell>
  );
}
