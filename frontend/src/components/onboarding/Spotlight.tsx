"use client";

/**
 * Подсветка элемента для обучения (#309): затемнение с вырезом вокруг цели, который
 * плавно перелетает между шагами, пульсирующая рамка и карточка со стрелкой.
 * Затемнение не перехватывает клики: пользователь работает как обычно.
 *
 * Цели задаются строками: "name" — первый видимый [data-tour~=name];
 * "^name" — последний; "^a>b" — первый b внутри последнего a. Запасной цели в чужом
 * месте быть не должно: пока цели нет на экране, не рисуется ничего.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const PAD = 6;
const GAP = 16;
const MARGIN = 12;

type Side = "top" | "bottom" | "left" | "right";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const visible = (el: Element | null | undefined): el is HTMLElement =>
  Boolean(el) && (el as HTMLElement).getClientRects().length > 0;

function query(spec: string): HTMLElement | null {
  const last = spec.startsWith("^");
  const [outer, inner] = (last ? spec.slice(1) : spec).split(">");
  const all = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour~="${outer}"]`)).filter(visible);
  const scope = last ? all[all.length - 1] : all[0];
  if (!scope || !inner) return scope ?? null;
  return Array.from(scope.querySelectorAll<HTMLElement>(`[data-tour~="${inner}"]`)).find(visible) ?? null;
}

export function findTarget(specs: string[]): HTMLElement | null {
  for (const spec of specs) {
    const el = query(spec);
    if (el) return el;
  }
  return null;
}

/** Рамка цели, обрезанная по экрану; следит за прокруткой и перестройкой вёрстки. */
function useTargetBox(specs: string[]): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  const key = specs.join("|");
  useEffect(() => {
    let frame = 0;
    let last = "";
    let scrolled = false;
    const list = key.split("|");
    const tick = () => {
      const el = findTarget(list);
      let next: Box | null = null;
      if (el) {
        if (!scrolled) {
          el.scrollIntoView({ block: "nearest" });
          scrolled = true;
        }
        const r = el.getBoundingClientRect();
        const x = Math.max(r.left, 0);
        const y = Math.max(r.top, 0);
        next = { x, y, w: Math.min(r.right, window.innerWidth) - x, h: Math.min(r.bottom, window.innerHeight) - y };
      }
      const signature = next ? `${next.x}:${next.y}:${next.w}:${next.h}` : "";
      if (signature !== last) {
        last = signature;
        setBox(next);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [key]);
  return box;
}

function pickSide(box: Box, card: { w: number; h: number }, vw: number, vh: number, prefer?: Side): Side {
  const room: Record<Side, number> = {
    bottom: vh - (box.y + box.h) - card.h - GAP - MARGIN,
    top: box.y - card.h - GAP - MARGIN,
    right: vw - (box.x + box.w) - card.w - GAP - MARGIN,
    left: box.x - card.w - GAP - MARGIN,
  };
  if (prefer && room[prefer] >= 0) return prefer;
  return (Object.keys(room) as Side[]).sort((a, b) => room[b] - room[a])[0];
}

const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), Math.max(min, max));

export interface SpotlightProps {
  targets: string[];
  /** Надпись над заголовком: о чём этот шаг. */
  eyebrow?: string;
  title: string;
  body: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  prefer?: Side;
  width?: number;
  /** Зазор между целью и карточкой. */
  gap?: number;
  onEscape?: () => void;
  /** Цель была на экране и исчезла (например, закрылось меню). */
  onLost?: () => void;
  /** Метка на <body>: показывает кнопки, скрытые до наведения. */
  reveal?: string;
  /** Пульс-приглашение нажать на цель. */
  clickCue?: boolean;
  /** false — без затемнения: пользователь открыл меню и работает с ним. */
  dim?: boolean;
  /** Дополнительные слои поверх затемнения (маркеры на кнопках). */
  overlay?: ReactNode;
  /** Карточка встаёт один раз и не следует за целью, которая растёт или едет при прокрутке. */
  pinned?: boolean;
}

export default function Spotlight({
  targets,
  eyebrow,
  title,
  body,
  actions,
  footer,
  prefer,
  width = 340,
  gap = GAP,
  onEscape,
  onLost,
  reveal,
  clickCue,
  dim = true,
  overlay,
  pinned = false,
}: SpotlightProps) {
  const box = useTargetBox(targets);
  const found = box !== null;
  const card = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: width, h: 180 });
  const [vp, setVp] = useState({ w: 1280, h: 800 });
  const measured = useRef(false);
  const pin = useRef<{ key: string; left: number; top: number; side: Side } | null>(null);

  const seen = useRef(false);
  useEffect(() => {
    if (found) seen.current = true;
    else if (seen.current) {
      seen.current = false;
      onLost?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [found]);

  useLayoutEffect(() => {
    const measure = () => {
      setVp({ w: window.innerWidth, h: window.innerHeight });
      if (card.current) {
        measured.current = true;
        setSize({ w: card.current.offsetWidth, h: card.current.offsetHeight });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (card.current) observer.observe(card.current);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [found]);

  useEffect(() => {
    if (!onEscape) return;
    // Esc в открытом окне приложения относится к окну, а не к обучению
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".fixed.inset-0.z-50")) onEscape();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onEscape]);

  useEffect(() => {
    if (!reveal) return;
    document.body.dataset.tourReveal = reveal;
    return () => {
      delete document.body.dataset.tourReveal;
    };
  }, [reveal]);

  // Вырез летит к новой цели только при смене шага; за прокруткой следует без задержки
  const [flying, setFlying] = useState(false);
  const stepKey = targets.join("|");
  useEffect(() => {
    setFlying(true);
    const timer = setTimeout(() => setFlying(false), 450);
    return () => clearTimeout(timer);
  }, [stepKey]);

  if (!box || typeof document === "undefined") return null;

  const hole = { x: box.x - PAD, y: box.y - PAD, w: box.w + PAD * 2, h: box.h + PAD * 2 };
  const pinKey = `${stepKey}|${vp.w}x${vp.h}`;
  const kept = pinned && pin.current?.key === pinKey ? pin.current : null;
  let side = kept?.side ?? pickSide(hole, size, vp.w, vp.h, prefer);
  let left: number;
  let top: number;
  if (side === "bottom" || side === "top") {
    left = clamp(hole.x + hole.w / 2 - size.w / 2, MARGIN, vp.w - size.w - MARGIN);
    top = side === "bottom" ? hole.y + hole.h + gap : hole.y - size.h - gap;
  } else {
    top = clamp(hole.y + hole.h / 2 - size.h / 2, MARGIN, vp.h - size.h - MARGIN);
    left = side === "right" ? hole.x + hole.w + gap : hole.x - size.w - gap;
  }
  top = clamp(top, MARGIN, vp.h - size.h - MARGIN);
  left = clamp(left, MARGIN, vp.w - size.w - MARGIN);
  // Карточка не заезжает на панель прогресса в левом нижнем углу
  const dock = document.querySelector("[data-tour-dock]")?.getBoundingClientRect();
  if (dock && top + size.h > dock.top - MARGIN && left < dock.right + MARGIN) {
    left = clamp(dock.right + MARGIN, MARGIN, vp.w - size.w - MARGIN);
  }
  if (kept) ({ left, top, side } = kept);
  else if (pinned && measured.current) pin.current = { key: pinKey, left, top, side };

  const nub = 12;
  const nubStyle: React.CSSProperties =
    side === "bottom" || side === "top"
      ? { left: clamp(hole.x + hole.w / 2 - left - nub / 2, 18, size.w - 30), [side === "bottom" ? "top" : "bottom"]: -nub / 2 - 1 }
      : { top: clamp(hole.y + hole.h / 2 - top - nub / 2, 18, size.h - 30), [side === "right" ? "left" : "right"]: -nub / 2 - 1 };

  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[70] overflow-hidden" data-tour-layer>
      <div
        className={`tour-hole ${flying ? "tour-hole-fly" : ""} ${dim ? "" : "tour-hole-clear"}`}
        style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }}
        aria-hidden
      >
        {clickCue && <span className="tour-ripple" />}
      </div>
      {overlay}
      <div
        key={title}
        ref={card}
        role="dialog"
        aria-label={title}
        style={{ left, top, width }}
        className="tour-card pointer-events-auto absolute rounded-2xl p-4 text-graphite-100"
      >
        <span style={nubStyle} className="tour-nub absolute h-3 w-3 rotate-45" aria-hidden />
        <div className="relative">
          {eyebrow && <div className="tour-eyebrow mb-1.5">{eyebrow}</div>}
          <div className="text-[15px] font-semibold leading-snug text-graphite-50">{title}</div>
          <div className="mt-1.5 text-[12.5px] leading-relaxed text-graphite-300">{body}</div>
          {(actions || footer) && (
            <div className="mt-3.5 flex items-center justify-between gap-2">
              <div className="min-w-0 text-[12px] text-graphite-500">{footer}</div>
              <div className="flex shrink-0 items-center gap-2">{actions}</div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export const primaryBtn = "tour-btn rounded-lg px-3.5 py-1.5 text-[12.5px] font-semibold";
export const ghostBtn = "rounded-lg px-2.5 py-1.5 text-[12px] text-graphite-400 transition hover:text-graphite-100";
