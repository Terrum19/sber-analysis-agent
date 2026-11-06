"use client";

/**
 * Шаг про график: номера стоят на настоящих кнопках плитки, в карточке только те
 * функции, что есть на этой плитке. Наведение на строку подсвечивает кнопку,
 * нажатие на кнопку отмечает строку галочкой; затемнение при этом убирается,
 * чтобы открывшимся меню было удобно пользоваться.
 */
import { useEffect, useState } from "react";
import Spotlight, { findTarget, primaryBtn, type Box } from "@/components/onboarding/Spotlight";
import { useT } from "@/i18n/useT";
import type { MessageKey } from "@/i18n/dictionary";

export type SpotKey = "type" | "edit" | "export" | "add" | "drill" | "open" | "resize";

const SPOTS: Array<{ key: SpotKey; targets: string[]; selector?: string; label: MessageKey }> = [
  { key: "type", targets: ["tile-chart>spot-type"], label: "tour.chart.type" },
  { key: "edit", targets: ["tile-chart>spot-edit"], label: "tour.chart.edit" },
  { key: "export", targets: ["tile-chart>spot-export", "canvas-export"], label: "tour.chart.export" },
  { key: "add", targets: ["tile-chart>spot-add"], label: "tour.chart.add" },
  { key: "drill", targets: ["tile-chart>spot-drill"], label: "tour.chart.drill" },
  { key: "open", targets: ["tile-chart>spot-open"], label: "tour.chart.open" },
  { key: "resize", targets: ["panel-splitter"], selector: ".react-resizable-handle-se", label: "tour.chart.resize" },
];

function spotElement(spot: (typeof SPOTS)[number]): HTMLElement | null {
  if (spot.selector) {
    const item = findTarget(["tile-chart"])?.closest(".react-grid-item");
    const handle = item?.querySelector<HTMLElement>(spot.selector);
    if (handle && handle.getClientRects().length > 0) return handle;
  }
  return findTarget(spot.targets);
}

export default function ChartSpots({
  tried,
  onTried,
  onEscape,
  onDone,
}: {
  tried: ReadonlySet<SpotKey>;
  onTried: (next: ReadonlySet<SpotKey>) => void;
  onEscape: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [boxes, setBoxes] = useState<Partial<Record<SpotKey, Box>>>({});
  const [hovered, setHovered] = useState<SpotKey | null>(null);

  useEffect(() => {
    let frame = 0;
    let last = "";
    const tick = () => {
      const next: Partial<Record<SpotKey, Box>> = {};
      for (const spot of SPOTS) {
        const r = spotElement(spot)?.getBoundingClientRect();
        if (r) next[spot.key] = { x: r.left, y: r.top, w: r.width, h: r.height };
      }
      const signature = JSON.stringify(next);
      if (signature !== last) {
        last = signature;
        setBoxes(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      for (const spot of SPOTS) {
        const el = spotElement(spot);
        if (el && el.contains(e.target as Node) && !tried.has(spot.key)) onTried(new Set(tried).add(spot.key));
      }
    };
    document.addEventListener("mousedown", onDown, true);
    return () => document.removeEventListener("mousedown", onDown, true);
  }, [tried, onTried]);

  // Номера идут слева направо, как кнопки на экране
  const present = SPOTS.filter((spot) => boxes[spot.key]).sort((a, b) => boxes[a.key]!.x - boxes[b.key]!.x);
  const hoverBox = hovered ? boxes[hovered] : undefined;

  return (
    <Spotlight
      targets={["tile-chart"]}
      eyebrow={t("tour.chart.eyebrow")}
      title={t("tour.chart.title")}
      prefer="left"
      width={330}
      gap={32}
      reveal="chart"
      dim={tried.size === 0}
      onEscape={onEscape}
      overlay={
        <>
          {hoverBox && (
            <span className="tour-spot-ring" style={{ left: hoverBox.x, top: hoverBox.y, width: hoverBox.w, height: hoverBox.h }} />
          )}
          {present.map((spot, i) => {
            const box = boxes[spot.key]!;
            return (
              <span
                key={spot.key}
                className={`tour-spot ${tried.has(spot.key) ? "tour-spot-done" : ""}`}
                style={{ left: box.x + box.w, top: box.h > 60 ? box.y + box.h / 2 : box.y }}
              >
                {tried.has(spot.key) ? "✓" : i + 1}
              </span>
            );
          })}
        </>
      }
      body={
        <>
          <span>{t("tour.chart.text")}</span>
          <ul className="mt-2 space-y-0.5">
            {present.map((spot, i) => (
              <li
                key={spot.key}
                onMouseEnter={() => setHovered(spot.key)}
                onMouseLeave={() => setHovered(null)}
                className={`flex cursor-default items-start gap-2 rounded-md px-1.5 py-1 transition ${hovered === spot.key ? "bg-graphite-800 text-graphite-50" : ""}`}
              >
                <span className={`tour-spot !static !m-0 mt-px shrink-0 !animate-none ${tried.has(spot.key) ? "tour-spot-done" : ""}`}>
                  {tried.has(spot.key) ? "✓" : i + 1}
                </span>
                <span className={tried.has(spot.key) ? "text-graphite-500 line-through decoration-graphite-600" : ""}>{t(spot.label)}</span>
              </li>
            ))}
          </ul>
        </>
      }
      actions={
        <button type="button" onClick={onDone} className={primaryBtn}>
          {t("tour.next")}
        </button>
      }
    />
  );
}
