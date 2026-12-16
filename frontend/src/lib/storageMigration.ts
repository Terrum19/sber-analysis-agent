/**
 * Одноразовая миграция ключей localStorage / sessionStorage с префикса `sber_*`
 * на `quaestor_*`, чтобы после ребрендинга сохранились пользовательские настройки,
 * сессии, артефакты и прогресс обучения.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * Переносит значение из `legacyKey` в `nextKey`, если `nextKey` ещё не задан.
 * Удаляет `legacyKey` только после успешной записи `nextKey`.
 */
export function migrateStorageKey(
  storage: StorageLike | null | undefined,
  legacyKey: string,
  nextKey: string,
): void {
  if (!storage || legacyKey === nextKey) return;
  try {
    if (storage.getItem(nextKey) !== null) return;
    const legacyValue = storage.getItem(legacyKey);
    if (legacyValue === null) return;
    storage.setItem(nextKey, legacyValue);
    storage.removeItem(legacyKey);
  } catch {
    // Игнорируем ограничения доступа/квоты (например, приватный режим браузера).
  }
}

const NOOP_STORAGE: StorageLike = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

/**
 * Возвращает обёртку над Web Storage для `zustand/middleware` `createJSONStorage`,
 * выполняющую одноразовую миграцию с `legacyKey` перед чтением нового ключа.
 */
export function createMigratingStorage(
  legacyKey: string,
  area: "local" | "session" = "local",
): StorageLike {
  if (typeof window === "undefined") return NOOP_STORAGE;
  let target: Storage;
  try {
    target = area === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return NOOP_STORAGE;
  }
  return {
    getItem: (key) => {
      migrateStorageKey(target, legacyKey, key);
      try {
        return target.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        target.setItem(key, value);
      } catch {
        // Игнорируем ошибку записи, чтобы не ронять UI при заполнении квоты.
      }
    },
    removeItem: (key) => {
      try {
        target.removeItem(key);
      } catch {
        // Игнорируем ошибки доступа к Web Storage.
      }
    },
  };
}
