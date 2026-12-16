/**
 * Тесты миграции ключей браузерного хранилища (sber_* -> quaestor_*).
 * Запускаются напрямую через `node --test`: модуль ../lib/storageMigration.ts
 * не использует алиасы путей.
 */
import test from "node:test";
import assert from "node:assert/strict";
// node --test подключает модуль по явному расширению .ts; проект tsc такого не разрешает
// @ts-expect-error TS5097 — явное расширение .ts нужно node --test
import { migrateStorageKey, type StorageLike } from "../lib/storageMigration.ts";

class MemoryStorage implements StorageLike {
  data = new Map<string, string>();
  failOnSet = false;

  getItem(key: string): string | null {
    return this.data.has(key) ? (this.data.get(key) as string) : null;
  }

  setItem(key: string, value: string): void {
    if (this.failOnSet) throw new Error("QuotaExceededError");
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    this.data.delete(key);
  }
}

test("переносит значение из sber_* в quaestor_* и удаляет старый ключ", () => {
  const storage = new MemoryStorage();
  storage.setItem("sber_ui", '{"state":{"theme":"light"}}');

  migrateStorageKey(storage, "sber_ui", "quaestor_ui");

  assert.equal(storage.getItem("quaestor_ui"), '{"state":{"theme":"light"}}');
  assert.equal(storage.getItem("sber_ui"), null);
});

test("не перезаписывает уже существующий ключ quaestor_*", () => {
  const storage = new MemoryStorage();
  storage.setItem("sber_databases", '{"old":true}');
  storage.setItem("quaestor_databases", '{"new":true}');

  migrateStorageKey(storage, "sber_databases", "quaestor_databases");

  assert.equal(storage.getItem("quaestor_databases"), '{"new":true}');
  assert.equal(storage.getItem("sber_databases"), '{"old":true}');
});

test("сохраняет старый ключ при ошибке записи нового", () => {
  const storage = new MemoryStorage();
  storage.setItem("sber_artifacts", '{"artifacts":{}}');
  storage.failOnSet = true;

  migrateStorageKey(storage, "sber_artifacts", "quaestor_artifacts");

  assert.equal(storage.getItem("quaestor_artifacts"), null);
  assert.equal(storage.getItem("sber_artifacts"), '{"artifacts":{}}');
});

test("безопасно переживает null и undefined вместо storage", () => {
  assert.doesNotThrow(() => {
    migrateStorageKey(null, "sber_tour", "quaestor_tour");
    migrateStorageKey(undefined, "sber_tour", "quaestor_tour");
  });
});
