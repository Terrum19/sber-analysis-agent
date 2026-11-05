"use client";

/**
 * Карточка паспорта таблицы (TableBrief): summary, сущности и метрики, размер,
 * период, виды колонок, статус описания колонок и замечания о данных.
 * Пока идёт фоновое описание (progress, #285) — этапы с галочками: профиль готов
 * сразу, затем названия колонок из документа (n из N) и описание таблицы, с
 * временем этапа и токенами (пока модель пишет — живая оценка). Описание
 * закончилось — строка «Описание готово за 2:34 · 2 972 токена», по клику этапы.
 * Упавший этап — с «Повторить», иначе — «Описать заново»; документ-описание можно
 * приложить к уже подключённой таблице. Перенесённые названия колонок — в
 * свёрнутом списке ограниченной высоты.
 * compact — строка под названием таблицы в модалке выбора.
 */
import { useEffect, useRef, useState } from "react";
import { Tokens } from "@/components/chat/StepProgress";
import Icon from "@/components/ui/Icon";
import { isDescribing } from "@/hooks/useTableBrief";
import { useDateLocale, useT, type Translate } from "@/i18n/useT";
import type { DescribeError, DescribeProgress, StageTokens, TableBrief } from "@/types/datasource";

const KIND_ORDER = ["numeric", "identifier", "temporal", "text", "bool", "other"] as const;

type StageState = "done" | "running" | "queued" | "failed";

function stageStates(brief: TableBrief, progress: DescribeProgress): { columns: StageState; summary: StageState } {
  const failed = progress.error?.stage;
  const order = ["queued", "columns", "summary", "done"];
  const at = order.indexOf(progress.stage);
  const state = (stage: "columns" | "summary"): StageState => {
    if (failed === stage) return "failed";
    const index = order.indexOf(stage);
    if (at > index) return "done";
    return at === index ? "running" : "queued";
  };
  return { columns: brief.description_status === "none" ? "done" : state("columns"), summary: state("summary") };
}

function errorText(t: Translate, error: DescribeError): string {
  if (error.reason === "unavailable") return t("brief.error.unavailable");
  if (error.reason === "unparsed") return t("brief.error.unparsed", { count: error.columns ?? 0 });
  return error.stage === "columns" ? t("brief.error.columns") : t("brief.error.summary");
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Сколько идёт этап: от elapsed_ms последнего ответа бэкенда, дальше — по часам браузера. */
function Elapsed({ elapsedMs }: { elapsedMs: number }) {
  const t = useT();
  const [start, setStart] = useState(() => Date.now() - elapsedMs);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => setStart(Date.now() - elapsedMs), [elapsedMs]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="shrink-0 tabular-nums text-graphite-500">{t("brief.elapsed", { time: clock(now - start) })}</span>;
}

function StageIcon({ state }: { state: StageState }) {
  if (state === "done") return <Icon name="check" size={12} className="text-good" />;
  if (state === "failed") return <Icon name="x" size={12} className="text-bad" />;
  if (state === "running") return <Icon name="refresh" size={12} className="animate-spin text-graphite-400" />;
  return <span className="inline-block h-[12px] w-[12px] rounded-full border border-graphite-600" />;
}

function StageRow({
  state,
  label,
  progress,
  stage,
}: {
  state: StageState;
  label: string;
  progress: DescribeProgress;
  stage?: "columns" | "summary";
}) {
  const t = useT();
  const tokens: StageTokens | undefined = stage ? progress.tokens[stage] : undefined;
  const took = stage ? progress.stage_ms?.[stage] : undefined;
  return (
    <li className="flex items-center gap-2">
      <span className="flex h-[12px] w-[12px] shrink-0 items-center justify-center">
        <StageIcon state={state} />
      </span>
      <span className={state === "queued" ? "text-graphite-500" : "text-graphite-300"}>{label}</span>
      {state === "running" && <Elapsed elapsedMs={progress.elapsed_ms} />}
      {state !== "running" && took !== undefined && (
        <span className="shrink-0 tabular-nums text-graphite-500">{t("brief.took", { time: clock(took) })}</span>
      )}
      {tokens && <Tokens tokens={tokens} separated />}
    </li>
  );
}

/** Сумма токенов этапов: для строки «Описание готово за …». */
function totalTokens(progress: DescribeProgress): StageTokens {
  return Object.values(progress.tokens).reduce<StageTokens>(
    (sum, tokens) => ({
      prompt_tokens: sum.prompt_tokens + (tokens?.prompt_tokens ?? 0),
      completion_tokens: sum.completion_tokens + (tokens?.completion_tokens ?? 0),
      live: sum.live || Boolean(tokens?.live),
    }),
    { prompt_tokens: 0, completion_tokens: 0, live: false },
  );
}

/** Скрытый выбор файла документа-описания: кнопка-ссылка открывает его. */
function UploadDescription({ label, onUpload }: { label: string; onUpload: (file: File) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="inline-flex items-center gap-1 rounded-md border border-graphite-700 px-2 py-0.5 text-[12px] text-graphite-200 transition hover:bg-graphite-800"
      >
        <Icon name="upload" size={12} />
        {label}
      </button>
      <input
        ref={input}
        type="file"
        accept=".txt,.md,.markdown,.json,.yaml,.yml,.csv"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onUpload(file);
        }}
      />
    </>
  );
}

function ColumnNotes({ brief }: { brief: TableBrief }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const notes = brief.column_notes ?? [];
  if (notes.length === 0) return null;
  return (
    <div className="text-[12px]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex items-center gap-1 text-graphite-400 transition hover:text-graphite-200"
      >
        <Icon name={open ? "chevronDown" : "chevronRight"} size={12} />
        {t("brief.columnNotes", { count: notes.length, total: brief.columns })}
      </button>
      {open && (
        <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto rounded-md border border-graphite-800 px-2 py-1.5">
          {notes.map((note) => (
            <li key={note.column} className="flex gap-2" title={note.description ?? undefined}>
              <span className="max-w-[45%] shrink-0 truncate font-mono text-graphite-400">{note.column}</span>
              <span className="truncate text-graphite-300">{note.title || note.description}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function TableBriefCard({
  brief,
  compact = false,
  stalled = false,
  onRetry,
  onUpload,
  retryError,
}: {
  brief: TableBrief;
  compact?: boolean;
  /** Опрос сводки закончился, а описание ещё идёт. */
  stalled?: boolean;
  /** force=false — «Повторить» то, что не удалось; true — «Описать заново». */
  onRetry?: (force?: boolean) => void;
  onUpload?: (file: File) => void;
  retryError?: string | null;
}) {
  const t = useT();
  const locale = useDateLocale();
  const progress = brief.progress ?? null;
  const describing = isDescribing(brief);
  const [stagesOpen, setStagesOpen] = useState(false);
  const showStages = !compact && progress !== null;
  const stagesVisible = describing || stagesOpen;
  const states = progress ? stageStates(brief, progress) : null;
  const total = progress ? totalTokens(progress) : null;

  const status =
    compact && progress && describing
      ? progress.stage === "columns" && progress.columns_total > 0
        ? t("brief.compactColumns", { done: progress.columns_done, total: progress.columns_total })
        : progress.stage === "queued"
          ? t("brief.compactQueued")
          : t("brief.compactSummary")
      : showStages
        ? null
        : brief.description_status === "pending"
          ? t("brief.descriptionPending")
          : brief.description_status === "failed"
            ? t("brief.descriptionFailed")
            : null;
  const meta = [
    t("brief.size", { rows: brief.rows.toLocaleString(locale), columns: brief.columns.toLocaleString(locale) }),
    brief.period_from && brief.period_to ? t("brief.period", { from: brief.period_from, to: brief.period_to }) : null,
  ].filter(Boolean);
  const kinds = KIND_ORDER.filter((kind) => brief.column_kinds?.[kind]).map((kind) =>
    t(`brief.kind.${kind}`, { count: brief.column_kinds![kind] }),
  );

  const keyColumns = [
    { label: t("brief.entities"), names: brief.entities ?? [] },
    { label: t("brief.metrics"), names: brief.metrics ?? [] },
  ].filter((row) => row.names.length > 0);

  const failed = Boolean(progress?.error) || brief.description_status === "failed";
  const noDocument = brief.description_status === "none";

  return (
    <div className={compact ? "space-y-1" : "space-y-2 rounded-xl border border-graphite-800 bg-graphite-950/50 px-3.5 py-3"}>
      {!compact && <div className="font-mono text-[12px] text-graphite-200">{brief.table}</div>}
      {!compact && brief.summary && <p className="text-[13px] text-graphite-300">{brief.summary}</p>}
      {!compact &&
        keyColumns.map((row) => (
          <div key={row.label} className="text-[12px] text-graphite-300">
            <span className="text-graphite-500">{row.label}:</span> {row.names.join(", ")}
          </div>
        ))}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-graphite-400">
        <span>{meta.join(" · ")}</span>
        {status && (
          <span
            className={`rounded-md border px-1.5 py-px ${
              brief.description_status === "failed" && !describing
                ? "border-bad/30 bg-bad/10 text-bad"
                : "border-warn/30 bg-warn/10 text-warn"
            }`}
          >
            {status}
          </span>
        )}
      </div>
      {!compact && kinds.length > 0 && <div className="text-[11px] text-graphite-500">{kinds.join(" · ")}</div>}
      {showStages && progress && states && total && (
        <div className="space-y-1.5 border-t border-graphite-800 pt-2 text-[12px]">
          {!describing && (
            <button
              type="button"
              onClick={() => setStagesOpen((v) => !v)}
              className="flex items-center gap-1 text-graphite-400 transition hover:text-graphite-200"
            >
              <Icon name={stagesOpen ? "chevronDown" : "chevronRight"} size={12} />
              <span>
                {t(progress.error ? "brief.finishedWithError" : "brief.finished", { time: clock(progress.total_ms) })}
              </span>
              <Tokens tokens={total} separated />
            </button>
          )}
          {stagesVisible && (
            <ul className="space-y-1">
              <StageRow state="done" label={t("brief.stage.profile")} progress={progress} />
              {!noDocument && (
                <StageRow
                  state={states.columns}
                  label={
                    progress.columns_total > 0
                      ? t("brief.stage.columnsCount", { done: progress.columns_done, total: progress.columns_total })
                      : t("brief.stage.columns")
                  }
                  progress={progress}
                  stage="columns"
                />
              )}
              <StageRow state={states.summary} label={t("brief.stage.summary")} progress={progress} stage="summary" />
            </ul>
          )}
          {progress.error && <p className="text-[11px] text-bad">{errorText(t, progress.error)}</p>}
          {describing && <p className="text-[11px] text-graphite-500">{t("brief.askNow")}</p>}
          {describing && stalled && <p className="text-[11px] text-warn">{t("brief.stalled")}</p>}
        </div>
      )}
      {!compact && noDocument && <div className="text-[12px] text-graphite-500">{t("brief.noDocument")}</div>}
      {!compact && !describing && (onRetry || onUpload) && (
        <div className="flex flex-wrap items-center gap-2">
          {onRetry && (
            <button
              type="button"
              onClick={() => onRetry(!failed)}
              className="inline-flex items-center gap-1 rounded-md border border-graphite-700 px-2 py-0.5 text-[12px] text-graphite-200 transition hover:bg-graphite-800"
            >
              <Icon name="refresh" size={12} />
              {t(failed ? "brief.retry" : "brief.describeAgain")}
            </button>
          )}
          {onUpload && (
            <UploadDescription label={t(noDocument ? "brief.uploadDocument" : "brief.replaceDocument")} onUpload={onUpload} />
          )}
          {retryError && <span className="text-[11px] text-bad">{retryError}</span>}
        </div>
      )}
      {!compact && <ColumnNotes brief={brief} />}
      {brief.warnings.length > 0 && (
        <div className="flex gap-1.5 text-[11px] text-warn">
          <Icon name="alertTriangle" size={12} className="mt-px shrink-0" />
          <div>
            {!compact && <div className="font-medium">{t("brief.warnings")}</div>}
            {brief.warnings.map((warning) => (
              <div key={warning}>{warning}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
