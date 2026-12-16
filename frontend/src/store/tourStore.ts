"use client";

/**
 * Состояние обучения (#309): статус, текущая фаза сквозного тура и показанные
 * контекстные подсказки. Хранится отдельно от uiStore (ключ quaestor_tour), чтобы не
 * трогать миграции интерфейса. «Первый запуск» = в хранилище нет статуса.
 */
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { createMigratingStorage } from "@/lib/storageMigration";

export type TourStatus = "unseen" | "running" | "done" | "skipped";

/** Шаги сквозного тура по порядку. */
export type TourPhase =
  | "data"
  | "description"
  | "open"
  | "brief"
  | "ask"
  | "answer"
  | "overview"
  | "tokens"
  | "plan"
  | "chart"
  | "finale";

/** Подсказки, которые показываются один раз при первом нажатии. */
export type HintId = "dashboard" | "autoGenerate" | "verify" | "research" | "share";

interface TourState {
  status: TourStatus;
  phase: TourPhase;
  seenHints: HintId[];
  /** Подсказка, которая показана сейчас (не сохраняется). */
  hint: HintId | null;
  start: () => void;
  /** Запуск с начала: сбрасывает и просмотренные подсказки. */
  restart: () => void;
  skip: () => void;
  finish: () => void;
  setPhase: (phase: TourPhase) => void;
  showHint: (id: HintId) => void;
  dismissHint: () => void;
}

export const useTourStore = create<TourState>()(
  persist(
    (set, get) => ({
      status: "unseen",
      phase: "data",
      seenHints: [],
      hint: null,
      start: () => set({ status: "running", phase: "data" }),
      restart: () => set({ status: "running", phase: "data", seenHints: [], hint: null }),
      skip: () => set({ status: "skipped", hint: null }),
      finish: () => set({ status: "done" }),
      setPhase: (phase) => set({ phase }),
      showHint: (id) => {
        const { status, seenHints } = get();
        // Подсказки включены, пока обучение идёт или пройдено; «Пропустить» их выключает
        if ((status !== "running" && status !== "done") || seenHints.includes(id)) return;
        set({ hint: id, seenHints: [...seenHints, id] });
      },
      dismissHint: () => set({ hint: null }),
    }),
    {
      name: "quaestor_tour",
      version: 2,
      // Набор шагов поменялся: незавершённый тур начинается с начала
      migrate: (persisted) => ({ ...(persisted as object), phase: "data" }) as TourState,
      storage: createJSONStorage(() => createMigratingStorage("sber_tour")),
      partialize: (s) => ({ status: s.status, phase: s.phase, seenHints: s.seenHints }),
    },
  ),
);
