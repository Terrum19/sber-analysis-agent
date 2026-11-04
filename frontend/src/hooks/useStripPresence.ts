"use client";

/**
 * Удержание ушедших элементов полосы вкладок на время анимации выхода.
 * Закрытая вкладка и вкладки свёрнутой группы остаются в списке ещё durationMs
 * с id в exiting — компонент успевает проиграть animate-tab-out.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

interface Ghost<T> {
  id: string;
  item: T;
  /** Позиция в списке на момент исчезновения: по ней призрак возвращается на своё место. */
  index: number;
}

// На сервере useLayoutEffect не нужен и не должен ругаться: берём useEffect
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function useStripPresence<T extends { id: string }>(
  items: T[],
  durationMs = 160,
): { items: T[]; exiting: Set<string> } {
  const [ghosts, setGhosts] = useState<Ghost<T>[]>([]);
  const ghostsRef = useRef<Ghost<T>[]>([]);
  const prevRef = useRef<T[]>(items);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useIsomorphicLayoutEffect(() => {
    const prev = prevRef.current;
    prevRef.current = items;

    if (durationMs <= 0) {
      for (const timer of timersRef.current.values()) clearTimeout(timer);
      timersRef.current.clear();
      if (ghostsRef.current.length > 0) {
        ghostsRef.current = [];
        setGhosts([]);
      }
      return;
    }

    const live = new Set(items.map((item) => item.id));

    // Вернувшийся элемент призраком быть не должен, истёкший таймер снимаем
    const kept = ghostsRef.current.filter((ghost) => {
      if (!live.has(ghost.id)) return true;
      const timer = timersRef.current.get(ghost.id);
      if (timer !== undefined) {
        clearTimeout(timer);
        timersRef.current.delete(ghost.id);
      }
      return false;
    });

    const known = new Set(kept.map((ghost) => ghost.id));
    const added: Ghost<T>[] = [];
    prev.forEach((item, index) => {
      if (live.has(item.id) || known.has(item.id)) return;
      known.add(item.id);
      added.push({ id: item.id, item, index });

      // Повторное исчезновение того же id перезапускает таймер, а не вешает второй
      const pending = timersRef.current.get(item.id);
      if (pending !== undefined) {
        clearTimeout(pending);
        timersRef.current.delete(item.id);
      }
      const timer = setTimeout(() => {
        timersRef.current.delete(item.id);
        const next = ghostsRef.current.filter((ghost) => ghost.id !== item.id);
        ghostsRef.current = next;
        setGhosts(next);
      }, durationMs);
      timersRef.current.set(item.id, timer);
    });

    if (added.length > 0 || kept.length !== ghostsRef.current.length) {
      const next = [...kept, ...added];
      ghostsRef.current = next;
      setGhosts(next);
    }
  }, [items, durationMs]);

  // Таймеры снимаются при размонтировании: setState после unmount не вызывается
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  return useMemo(() => {
    if (ghosts.length === 0) return { items, exiting: new Set<string>() };
    const merged = items.slice();
    for (const ghost of [...ghosts].sort((a, b) => a.index - b.index)) {
      merged.splice(Math.min(ghost.index, merged.length), 0, ghost.item);
    }
    return { items: merged, exiting: new Set(ghosts.map((ghost) => ghost.id)) };
  }, [items, ghosts]);
}
