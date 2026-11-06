"use client";

/** Конфетти в финале обучения. Один залп, с учётом prefers-reduced-motion. */
import { useEffect, useRef } from "react";

const COLORS = ["#a99ff0", "#6ba7f0", "#3dbf8e", "#e3a52e", "#ec7ea0", "#4fc3d4"];

export default function Confetti() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    el.width = window.innerWidth;
    el.height = window.innerHeight;
    const pieces = Array.from({ length: 170 }, (_, i) => {
      const fromLeft = i % 2 === 0;
      const angle = (fromLeft ? -1 : -2.14) + (Math.random() - 0.5) * 0.7;
      const speed = 11 + Math.random() * 13;
      return {
        x: fromLeft ? 0 : el.width,
        y: el.height * 0.72,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 5 + Math.random() * 6,
        spin: Math.random() * 6,
        turn: (Math.random() - 0.5) * 0.35,
        color: COLORS[i % COLORS.length],
      };
    });
    let frame = 0;
    const started = performance.now();
    const draw = (now: number) => {
      ctx.clearRect(0, 0, el.width, el.height);
      const fade = Math.max(0, 1 - (now - started - 2200) / 1000);
      ctx.globalAlpha = Math.min(1, fade);
      for (const p of pieces) {
        p.vy += 0.26;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.spin += p.turn;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.spin);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 3, p.size, p.size * 0.66);
        ctx.restore();
      }
      if (fade > 0) frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return <canvas ref={canvas} className="pointer-events-none fixed inset-0" aria-hidden />;
}
