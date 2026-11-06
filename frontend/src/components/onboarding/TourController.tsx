"use client";

/**
 * Обучение (#309): окно приветствия, сквозной тур и подсказки на кнопках.
 * Каждый шаг опирается на то, что реально происходит: подсветка появляется, когда её
 * цель есть на экране и событие случилось. Пока ждём событие, не подсвечиваем ничего
 * и пишем в панели прогресса, чего именно ждём.
 *
 * «Что передо мной?» идёт маршрутом обзора таблицы: сразу, без LLM, плана и графика.
 * Поэтому токены, план и график показываются на втором, настоящем вопросе.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import ChartSpots, { type SpotKey } from "@/components/onboarding/ChartSpots";
import Confetti from "@/components/onboarding/Confetti";
import Spotlight, { ghostBtn, primaryBtn } from "@/components/onboarding/Spotlight";
import TourDock from "@/components/onboarding/TourDock";
import { isKpiTile } from "@/components/canvas/DashboardTile";
import { isDescribing } from "@/hooks/useTableBrief";
import { useCanvasStore } from "@/store/canvasStore";
import { useChatRunStore } from "@/store/chatRunStore";
import { useSessionDatabase, useSessionStore } from "@/store/sessionStore";
import { useTourStore, type HintId } from "@/store/tourStore";
import { useUiStore, type WorkspaceTab } from "@/store/uiStore";
import { sumTokens } from "@/types/chat";
import { useT } from "@/i18n/useT";
import type { MessageKey } from "@/i18n/dictionary";

const HINT_TARGET: Record<HintId, string> = {
  dashboard: "mode-dashboard",
  autoGenerate: "auto-generate",
  verify: "mode-verify",
  research: "mode-research",
  share: "menu-share",
};

function WelcomeDialog() {
  const t = useT();
  const start = useTourStore((s) => s.start);
  const skip = useTourStore((s) => s.skip);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && skip();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [skip]);
  const stages: MessageKey[] = ["tour.welcome.s1", "tour.welcome.s2", "tour.welcome.s3", "tour.welcome.s4"];
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
      <div role="dialog" aria-label={t("tour.welcome.title")} className="tour-card w-full max-w-lg rounded-2xl p-7 text-graphite-100">
        <div className="tour-eyebrow">{t("tour.welcome.eyebrow")}</div>
        <h2 className="mt-2 text-2xl font-light tracking-tight text-graphite-50">{t("tour.welcome.title")}</h2>
        <p className="mt-3 text-[13.5px] leading-relaxed text-graphite-300">{t("tour.welcome.text")}</p>
        <ol className="mt-5 grid grid-cols-2 gap-2">
          {stages.map((key, i) => (
            <li key={key} className="flex items-center gap-2 rounded-lg border border-graphite-800 bg-graphite-950/50 px-3 py-2 text-[12.5px] text-graphite-200">
              <span className="tour-spot !static !m-0 shrink-0 !animate-none">{i + 1}</span>
              {t(key)}
            </li>
          ))}
        </ol>
        <div className="mt-6 flex items-center justify-end gap-2">
          <button type="button" onClick={skip} className={ghostBtn}>
            {t("tour.welcome.skip")}
          </button>
          <button type="button" onClick={start} className={primaryBtn} autoFocus>
            {t("tour.welcome.start")}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function TourController({ tab }: { tab: WorkspaceTab }) {
  const t = useT();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);

  const status = useTourStore((s) => s.status);
  const phase = useTourStore((s) => s.phase);
  const hint = useTourStore((s) => s.hint);
  const setPhase = useTourStore((s) => s.setPhase);
  const skip = useTourStore((s) => s.skip);
  const finish = useTourStore((s) => s.finish);
  const dismissHint = useTourStore((s) => s.dismissHint);

  const databases = useSessionStore((s) => s.databases);
  const queueQuestion = useSessionStore((s) => s.queueQuestion);
  const messages = useSessionStore((s) => s.messages);
  const csvModalOpen = useUiStore((s) => s.csvModalOpen);
  const dbModalOpen = useUiStore((s) => s.dbModalOpen);
  const tableModal = useUiStore((s) => s.tableModalTarget);
  const canvasOpen = useUiStore((s) => s.canvasOpen);
  const setCanvasOpen = useUiStore((s) => s.setCanvasOpen);
  const tiles = useCanvasStore((s) => s.tiles);

  const sessionId = tab.kind === "session" ? tab.id : null;
  const database = useSessionDatabase(sessionId);
  const activeTable = useSessionStore((s) => (sessionId ? s.sessionActiveTable[sessionId] : undefined));
  const brief = database?.profiles?.find((p) => p.table === activeTable);
  const describing = brief ? isDescribing(brief) : false;
  const running = useChatRunStore((s) => (sessionId ? s.runs[sessionId]?.status === "running" : false));

  // Настоящее состояние хода: последняя реплика агента после последнего вопроса
  const userCount = useMemo(() => messages.filter((m) => m.role === "user").length, [messages]);
  const last = messages[messages.length - 1];
  const turn = useMemo(() => {
    // После хода может идти реплика без прогресса («Сформирован график»): ход ищем до вопроса
    if (last?.role !== "agent") return undefined;
    for (let i = messages.length - 1; i >= 0 && messages[i].role === "agent"; i -= 1) {
      if (messages[i].progress) return messages[i];
    }
    return last;
  }, [messages, last]);
  const progress = turn?.progress;
  const steps = progress?.steps.length ?? 0;
  const finished = progress?.finished_at !== undefined;
  const turnTokens = progress?.tokens
    ? progress.tokens.prompt_tokens + progress.tokens.completion_tokens
    : (() => {
        const sum = sumTokens(progress?.usage);
        return sum ? sum.prompt_tokens + sum.completion_tokens : 0;
      })();
  const needsReply = Boolean(last?.clarification || last?.clarify);
  const hasChart = tiles.some((tile) => !isKpiTile(tile));

  const active = status === "running";
  const baseline = useRef<number | null>(null);
  const asked = useRef(0);
  const shown = useRef({ tokens: false, plan: false });
  const [descAck, setDescAck] = useState(false);
  const [planOpened, setPlanOpened] = useState(false);
  const [tried, setTried] = useState<ReadonlySet<SpotKey>>(() => new Set());

  // Новый запуск: всё с начала
  useEffect(() => {
    if (active) return;
    baseline.current = null;
    shown.current = { tokens: false, plan: false };
    setDescAck(false);
    setPlanOpened(false);
    setTried(new Set());
  }, [active]);

  useEffect(() => {
    if (active && baseline.current === null) baseline.current = databases.length;
  }, [active, databases.length]);

  // Раскрытие строки плана: реальное нажатие пользователя
  useEffect(() => {
    if (!active || phase !== "plan") return;
    const onClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest?.('[data-tour~="step-row"]')) setPlanOpened(true);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [active, phase]);

  // Шаги двигаются только по событиям приложения
  useEffect(() => {
    if (!ready || !active) return;
    const modal = csvModalOpen || dbModalOpen;
    switch (phase) {
      case "data":
      case "description":
      case "open":
        if (sessionId) setPhase(messages.length > 0 ? "ask" : "brief");
        else if (phase !== "open" && baseline.current !== null && databases.length > baseline.current) setPhase("open");
        else if (phase === "data" && modal && !descAck) setPhase("description");
        else if (phase === "description" && !modal) setPhase("data");
        break;
      case "brief":
        if (messages.length > 0 || !brief) setPhase("ask");
        break;
      case "ask":
      case "overview":
        if (userCount > asked.current) {
          asked.current = userCount;
          setPhase("answer");
        }
        break;
      case "answer":
        // Реплика агента этого вопроса ещё не появилась
        if (!turn) break;
        if (needsReply) break;
        if (steps > 0 || (turnTokens > 0 && !finished)) {
          if (!shown.current.tokens && turnTokens > 0) setPhase("tokens");
          else if (!shown.current.plan && steps > 0) setPhase("plan");
          else if (shown.current.plan) setPhase("chart");
        } else if (finished || !running) {
          setPhase("overview");
        }
        break;
      case "chart":
        if (!canvasOpen && hasChart) setCanvasOpen(true);
        if (userCount > asked.current) asked.current = userCount;
        break;
    }
  }, [ready, active, phase, sessionId, databases.length, csvModalOpen, dbModalOpen, descAck, messages.length, brief, userCount, turn, needsReply, steps, turnTokens, finished, running, canvasOpen, hasChart, setPhase, setCanvasOpen]);

  // Вопрос считаем с момента входа на шаг, чтобы старые реплики сессии не сдвинули тур
  useEffect(() => {
    if (phase === "ask") asked.current = userCount;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  if (!ready) return null;

  if (status === "unseen") {
    return databases.length === 0 && tab.kind === "welcome" ? <WelcomeDialog /> : null;
  }

  const hintView = hint ? (
    <Spotlight
      targets={[HINT_TARGET[hint]]}
      eyebrow={t("tour.hint.eyebrow")}
      title={t(`tour.hint.${hint}.title` as MessageKey)}
      body={t(`tour.hint.${hint}.text` as MessageKey)}
      prefer={hint === "share" ? "right" : "top"}
      onEscape={dismissHint}
      onLost={dismissHint}
      actions={
        <button type="button" onClick={dismissHint} className={primaryBtn}>
          {t("tour.gotIt")}
        </button>
      }
    />
  ) : null;

  if (!active) return hintView;

  const button = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} className={primaryBtn}>
      {label}
    </button>
  );
  const common = { onEscape: skip };
  // Первый ещё не заданный вопрос: стартовые вопросы начинаются с того же «Что передо мной?»
  const askedTexts = new Set(messages.filter((m) => m.role === "user").map((m) => m.content.trim()));
  askedTexts.add(t("tour.ask.example"));
  const suggested =
    brief?.suggested_questions?.find((q) => !askedTexts.has(q.trim())) ?? t("tour.nochart.example");
  const askSuggested = () => {
    if (sessionId) queueQuestion(sessionId, suggested);
  };
  const quote = (text: string) => (
    <span className="mt-2 block rounded-lg border border-graphite-700 bg-graphite-950/60 px-2.5 py-1.5 text-[12.5px] text-graphite-100">
      {text}
    </span>
  );

  let step: React.ReactNode = null;
  let waiting: MessageKey | null = null;

  switch (phase) {
    case "data":
      step = (
        <Spotlight
          {...common}
          targets={["start-data", "sidebar-data"]}
          eyebrow={t("tour.data.eyebrow")}
          title={t("tour.data.title")}
          body={t("tour.data.text")}
          clickCue
          actions={databases.length > 0 ? button(t("tour.data.existing"), () => setPhase("open")) : undefined}
        />
      );
      break;
    case "description":
      step = (
        <Spotlight
          {...common}
          targets={["description-field"]}
          eyebrow={t("tour.data.eyebrow")}
          title={t("tour.desc.title")}
          body={t("tour.desc.text")}
          prefer="right"
          actions={button(t("tour.gotIt"), () => {
            setDescAck(true);
            setPhase("data");
          })}
        />
      );
      break;
    case "open":
      // После загрузки сессия открывается сама; просим выбрать, только если выбор и правда нужен
      if (tableModal) {
        step = (
          <Spotlight
            {...common}
            targets={["table-select"]}
            eyebrow={t("tour.data.eyebrow")}
            title={t("tour.open.tableTitle")}
            body={t("tour.open.tableText")}
            prefer="right"
          />
        );
      } else if (baseline.current !== null && databases.length > baseline.current) {
        waiting = "tour.wait.session";
      } else {
        step = (
          <Spotlight
            {...common}
            targets={["sidebar-dbs"]}
            eyebrow={t("tour.data.eyebrow")}
            title={t("tour.open.title")}
            body={t("tour.open.text")}
            prefer="right"
            clickCue
          />
        );
      }
      break;
    case "brief":
      step = (
        <Spotlight
          {...common}
          targets={["table-brief"]}
          eyebrow={t("tour.brief.eyebrow")}
          title={t(describing ? "tour.brief.title" : "tour.brief.doneTitle")}
          body={
            describing ? (
              t("tour.brief.text")
            ) : (
              <>
                {t("tour.brief.doneText")}
                {brief?.summary && quote(brief.summary.length > 170 ? `${brief.summary.slice(0, 170)}…` : brief.summary)}
              </>
            )
          }
          actions={button(t(describing ? "tour.brief.next" : "tour.next"), () => setPhase("ask"))}
        />
      );
      break;
    case "ask":
      step = (
        <Spotlight
          {...common}
          targets={["composer"]}
          eyebrow={t("tour.ask.eyebrow")}
          title={t("tour.ask.title")}
          body={<>{t("tour.ask.text")}{quote(t("tour.ask.example"))}</>}
          prefer="top"
          actions={sessionId ? button(t("tour.ask.send"), () => queueQuestion(sessionId, t("tour.ask.example"))) : undefined}
        />
      );
      break;
    case "answer":
      waiting = needsReply ? "tour.wait.reply" : "tour.wait.plan";
      break;
    case "overview":
      step = (
        <Spotlight
          {...common}
          targets={["^agent-answer"]}
          eyebrow={t("tour.ask.eyebrow")}
          title={t(turn?.failed ? "tour.overview.failedTitle" : "tour.overview.title")}
          body={<>{t(turn?.failed ? "tour.overview.failedText" : "tour.overview.text")}{quote(suggested)}</>}
          actions={button(t("tour.overview.send"), askSuggested)}
        />
      );
      break;
    case "tokens":
      step = (
        <Spotlight
          {...common}
          targets={["^run-progress>tokens-turn", "^run-progress"]}
          prefer="right"
          gap={56}
          pinned
          eyebrow={t("tour.tokens.eyebrow")}
          title={t("tour.tokens.title")}
          body={
            <>
              <span className="mb-1.5 block text-2xl font-light tabular-nums text-graphite-50">
                {!finished && "~"}
                {turnTokens.toLocaleString()}
              </span>
              {t("tour.tokens.text")}
            </>
          }
          actions={button(t("tour.gotIt"), () => {
            shown.current.tokens = true;
            setPhase("answer");
          })}
        />
      );
      break;
    case "plan":
      step = (
        <Spotlight
          {...common}
          targets={planOpened ? ["^run-progress"] : ["^run-progress>step-row", "^run-progress"]}
          eyebrow={t("tour.plan.eyebrow")}
          title={t(planOpened ? "tour.plan.openedTitle" : "tour.plan.title", { n: steps })}
          body={t(planOpened ? "tour.plan.openedText" : finished ? "tour.plan.collapsedText" : "tour.plan.text")}
          clickCue={!planOpened}
          actions={
            planOpened
              ? button(t("tour.next"), () => {
                  shown.current.plan = true;
                  setPhase("chart");
                })
              : undefined
          }
          footer={
            planOpened ? undefined : (
              <button
                type="button"
                onClick={() => {
                  shown.current.plan = true;
                  setPhase("chart");
                }}
                className="underline-offset-2 hover:text-graphite-300 hover:underline"
              >
                {t("tour.later")}
              </button>
            )
          }
        />
      );
      break;
    case "chart":
      if (hasChart) {
        step = <ChartSpots tried={tried} onTried={setTried} onEscape={skip} onDone={() => setPhase("finale")} />;
      } else if (running || !finished) {
        waiting = "tour.wait.chart";
      } else {
        step = (
          <Spotlight
            {...common}
            targets={["composer"]}
            eyebrow={t("tour.chart.eyebrow")}
            title={t("tour.nochart.title")}
            body={<>{t("tour.nochart.text")}{quote(t("tour.nochart.example"))}</>}
            prefer="top"
            actions={
              sessionId
                ? button(t("tour.nochart.send"), () => queueQuestion(sessionId, t("tour.nochart.example")))
                : undefined
            }
            footer={
              <button type="button" onClick={() => setPhase("finale")} className="underline-offset-2 hover:text-graphite-300 hover:underline">
                {t("tour.later")}
              </button>
            }
          />
        );
      }
      break;
    case "finale":
      return (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]">
          <Confetti />
          <div role="dialog" aria-label={t("tour.finale.title")} className="tour-card relative w-full max-w-md rounded-2xl p-7 text-graphite-100">
            <div className="tour-eyebrow">{t("tour.finale.eyebrow")}</div>
            <h2 className="mt-2 text-2xl font-light tracking-tight text-graphite-50">{t("tour.finale.title")}</h2>
            <p className="mt-2 text-[13.5px] leading-relaxed text-graphite-300">{t("tour.finale.text")}</p>
            {steps > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-2 text-center">
                <div className="rounded-lg border border-graphite-800 bg-graphite-950/50 py-2.5">
                  <div className="text-xl font-light tabular-nums text-graphite-50">{steps}</div>
                  <div className="text-[11px] text-graphite-500">{t("tour.finale.steps")}</div>
                </div>
                <div className="rounded-lg border border-graphite-800 bg-graphite-950/50 py-2.5">
                  <div className="text-xl font-light tabular-nums text-graphite-50">{turnTokens.toLocaleString()}</div>
                  <div className="text-[11px] text-graphite-500">{t("tour.finale.tokens")}</div>
                </div>
              </div>
            )}
            <div className="mt-6 flex items-center justify-end gap-2">
              <button type="button" onClick={finish} className={ghostBtn}>
                {t("tour.finish")}
              </button>
              {sessionId && (
                <button
                  type="button"
                  onClick={() => {
                    queueQuestion(sessionId, t("tour.finale.question"));
                    finish();
                  }}
                  className={primaryBtn}
                >
                  {t("tour.finale.dashboard")}
                </button>
              )}
            </div>
          </div>
        </div>
      );
  }

  return (
    <>
      {hintView ?? step}
      <TourDock phase={phase} waiting={waiting} onSkip={skip} />
    </>
  );
}
