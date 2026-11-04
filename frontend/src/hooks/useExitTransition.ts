"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Удержание элемента в DOM на время анимации выхода.
 * present === false → элемент остаётся смонтированным durationMs с exiting: true,
 * затем размонтируется. Повторные переключения сбрасывают таймер, размонтирование
 * компонента таймер тоже снимает — setState после unmount не вызывается.
 */
export function useExitTransition(
  present: boolean,
  durationMs = 160,
): { mounted: boolean; exiting: boolean } {
  const [mounted, setMounted] = useState(present);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (present) {
      setMounted(true);
      return;
    }

    if (!mounted) return;

    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setMounted(false);
    }, durationMs);

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [present, durationMs, mounted]);

  return { mounted, exiting: mounted && !present };
}
