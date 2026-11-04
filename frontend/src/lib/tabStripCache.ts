/**
 * Кэш полосы вкладок, переживающий перемонтирование шапки.
 *
 * Каждая страница рендерит свой WorkspaceShell, поэтому переход по вкладке — это новый
 * экземпляр TopHeader: без кэша каждая вкладка заново проигрывает вход, а полоса начинает
 * с scrollLeft = 0 и нулевой ширины. Модульные переменные живут дольше экземпляра и хранят
 * «уже показывали» и геометрию между ними. Импортов здесь нет: модуль читается тестом через
 * node --test напрямую, поэтому только стираемый TypeScript и никаких алиасов путей.
 */

const shown = new Set<string>();
let scrollLeft = 0;
let navWidth = 0;

/** Чистый вопрос: true только при первой встрече id. Сам ничего не отмечает. */
export function shouldAnimateIn(id: string): boolean {
  return !shown.has(id);
}

export function rememberShown(ids: readonly string[]): void {
  for (const id of ids) shown.add(id);
}

/** Удалённый id должен ожить, если его вкладку откроют снова. */
export function forgetShown(id: string): void {
  shown.delete(id);
}

export function getScrollLeft(): number {
  return scrollLeft;
}

export function setScrollLeft(px: number): void {
  scrollLeft = px;
}

export function getNavWidth(): number {
  return navWidth;
}

export function setNavWidth(px: number): void {
  navWidth = px;
}

/** Для тестов: состояние как в новой странице. */
export function resetTabStripCache(): void {
  shown.clear();
  scrollLeft = 0;
  navWidth = 0;
}
