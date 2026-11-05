"use client";

/**
 * Ширина одной вкладки по ширине полосы: считает доступное место, вычитая плашки групп
 * и закреплённые вкладки, и отдаёт решение tabWidthFor (обычная ширина -> сжатие до
 * минимума -> только иконки). Никаких порогов по количеству вкладок здесь нет.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { TAB_WIDTH, tabWidthBudget, tabWidthFor } from "@/lib/tabGroups";
import { setNavWidth as persistNavWidth } from "@/lib/tabStripCache";

/** Ширина одной плашки группы: ровно столько она занимает в полосе и столько же вычитается. */
export const CHIP_W = 176;

/**
 * Порог, ниже которого кнопки вкладки убираются из потока и всплывают поверх при наведении.
 * В обычном режиме они занимают 96px: отступы 12+6, иконка 14, две кнопки по 20 и три зазора по 8.
 * На 150px вкладке остаётся 54px названия (≈8 знаков) — это ещё читаемо; ниже название
 * сжимается до 1-2 знаков, и кнопки отнимают место у единственного, что несёт смысл.
 * С кнопками поверх бюджета названия = width - 40 (иконка 14, зазор 8, отступы 12+6).
 */
export const COMPACT_ACTIONS_BELOW = 150;

/**
 * Ширина контента без внутренних отступов: ResizeObserver отдаёт contentRect в тех же
 * единицах. Правый отступ полосы (под панель сессии и кнопку глобального меню) уже
 * исключён здесь — поэтому он больше нигде не вычитается и учитывается ровно один раз.
 */
function contentWidth(el: HTMLElement): number {
  if (typeof window === "undefined") return 0;
  const style = window.getComputedStyle(el);
  const padding = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  return Math.max(0, Math.round(el.clientWidth - padding));
}

// На сервере useLayoutEffect не нужен: берём useEffect
const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * @param visibleTabCount только НЕзакреплённые вкладки: закреплённые не сжимаются
 * @param chipCount плашки групп
 * @param pinnedCount закреплённые вкладки: у каждой фиксированная ширина TAB_WIDTH.icon
 * @param initialWidth ширина, измеренная до перемонтирования: с нуля полоса на кадр
 *   показала бы максимальную ширину
 */
export function useTabStripMetrics(
  navRef: RefObject<HTMLElement>,
  visibleTabCount: number,
  chipCount: number,
  pinnedCount: number,
  initialWidth = 0,
): { width: number; iconOnly: boolean } {
  const [navWidth, setNavWidth] = useState(initialWidth);

  // Меряем до первой отрисовки, иначе полоса на один кадр показывает максимальную ширину
  useIsomorphicLayoutEffect(() => {
    const el = navRef.current;
    if (!el) return;

    const apply = (next: number) => {
      const value = Math.max(0, Math.round(next));
      // Измеренное запоминаем вне компонента: полоса переживает перемонтирование
      persistNavWidth(value);
      setNavWidth((prev) => (prev === value ? prev : value));
    };

    apply(contentWidth(el));
    if (typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver(() => apply(contentWidth(el)));
    observer.observe(el);
    return () => observer.disconnect();
  }, [navRef]);

  // Закреплённые вкладки резервируют свою фиксированную ширину и в сжатии не участвуют
  const available = tabWidthBudget(navWidth, chipCount * CHIP_W, pinnedCount * TAB_WIDTH.icon);
  return tabWidthFor(available, visibleTabCount);
}
