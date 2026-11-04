/**
 * Тесты кэша полосы вкладок. Запускаются напрямую через `node --test`:
 * модуль ../lib/tabStripCache.ts не содержит импортов, поэтому алиасы путей не нужны.
 */
import test from "node:test";
import assert from "node:assert/strict";
// node --test подключает модуль по явному расширению .ts; проект tsc такого не разрешает
// @ts-expect-error TS5097 — явное расширение .ts нужно node --test
import { forgetShown, getNavWidth, getScrollLeft, rememberShown, resetTabStripCache, setNavWidth, setScrollLeft, shouldAnimateIn } from "../lib/tabStripCache.ts";

test("новый id анимируется при входе", () => {
  resetTabStripCache();
  assert.equal(shouldAnimateIn("tab:welcome"), true);
});

test("после rememberShown id больше не анимируется", () => {
  resetTabStripCache();
  rememberShown(["tab:welcome", "group:g1"]);
  assert.equal(shouldAnimateIn("tab:welcome"), false);
  assert.equal(shouldAnimateIn("group:g1"), false);
});

test("shouldAnimateIn сам ничего не отмечает", () => {
  resetTabStripCache();
  assert.equal(shouldAnimateIn("tab:s1"), true);
  assert.equal(shouldAnimateIn("tab:s1"), true);
  rememberShown(["tab:s1"]);
  assert.equal(shouldAnimateIn("tab:s1"), false);
});

test("forgetShown возвращает анимацию удалённому id", () => {
  resetTabStripCache();
  rememberShown(["tab:a1", "tab:a2"]);
  forgetShown("tab:a1");
  assert.equal(shouldAnimateIn("tab:a1"), true);
  assert.equal(shouldAnimateIn("tab:a2"), false);
});

test("скролл и ширина полосы: по умолчанию 0 и переживают запись", () => {
  resetTabStripCache();
  assert.equal(getScrollLeft(), 0);
  assert.equal(getNavWidth(), 0);
  setScrollLeft(240);
  setNavWidth(1264);
  assert.equal(getScrollLeft(), 240);
  assert.equal(getNavWidth(), 1264);
});

test("resetTabStripCache очищает и показанные id, и геометрию", () => {
  resetTabStripCache();
  rememberShown(["tab:welcome"]);
  setScrollLeft(120);
  setNavWidth(900);
  resetTabStripCache();
  assert.equal(shouldAnimateIn("tab:welcome"), true);
  assert.equal(getScrollLeft(), 0);
  assert.equal(getNavWidth(), 0);
});
