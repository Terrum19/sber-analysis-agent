"use client";

/**
 * Панель прогресса обучения: этапы с галочками и то, чего ждём прямо сейчас.
 * Пока идёт долгое событие (план, график), подсветки нет, и панель объясняет паузу.
 */
import Icon from "@/components/ui/Icon";
import { useT } from "@/i18n/useT";
import type { MessageKey } from "@/i18n/dictionary";
import type { TourPhase } from "@/store/tourStore";

const STAGES: Array<{ label: MessageKey; phases: TourPhase[] }> = [
  { label: "tour.stage.data", phases: ["data", "description", "open"] },
  { label: "tour.stage.question", phases: ["brief", "ask", "overview"] },
  { label: "tour.stage.plan", phases: ["answer", "tokens", "plan"] },
  { label: "tour.stage.chart", phases: ["chart", "finale"] },
];

export default function TourDock({
  phase,
  waiting,
  onSkip,
}: {
  phase: TourPhase;
  waiting: MessageKey | null;
  onSkip: () => void;
}) {
  const t = useT();
  const current = STAGES.findIndex((stage) => stage.phases.includes(phase));
  return (
    <div className="tour-dock pointer-events-auto fixed bottom-16 left-3 z-[71] hidden w-[230px] rounded-xl border border-graphite-700 p-3 md:block" data-tour-dock>
      <div className="flex items-center justify-between">
        <span className="tour-eyebrow">{t("tour.dock.title")}</span>
        <button type="button" onClick={onSkip} className="text-[11px] text-graphite-500 transition hover:text-graphite-200">
          {t("tour.dock.skip")}
        </button>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-graphite-800">
        <div className="tour-progress h-full rounded-full" style={{ width: `${((current + 0.5) / STAGES.length) * 100}%` }} />
      </div>
      <ol className="mt-2.5 space-y-1.5">
        {STAGES.map((stage, i) => (
          <li key={stage.label} className={`flex items-center gap-2 text-[12px] ${i === current ? "text-graphite-50" : i < current ? "text-graphite-400" : "text-graphite-600"}`}>
            <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[9px] ${i < current ? "border-good bg-good/20 text-good" : i === current ? "border-graphite-300" : "border-graphite-700"}`}>
              {i < current ? <Icon name="check" size={10} /> : i + 1}
            </span>
            {t(stage.label)}
          </li>
        ))}
      </ol>
      {waiting && <div className="tour-dots mt-2.5 border-t border-graphite-800 pt-2 text-[11.5px] leading-snug text-graphite-300">{t(waiting)}</div>}
    </div>
  );
}
