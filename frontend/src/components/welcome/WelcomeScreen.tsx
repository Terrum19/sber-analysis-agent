"use client";

/**
 * Экран приветствия (по образцу Welcome в VS Code):
 * - Начало: загрузка CSV, подключение БД, реестр дашбордов
 * - Недавние базы данных: открыть новую сессию в базе
 * - Что умеет приложение и запуск обучения (#309)
 */
import { useRouter } from "next/navigation";
import { useSessionStore } from "@/store/sessionStore";
import { useUiStore } from "@/store/uiStore";
import { useStartSession } from "@/hooks/useStartSession";
import { useTourStore } from "@/store/tourStore";
import { sessionsLabel, useT } from "@/i18n/useT";
import type { MessageKey } from "@/i18n/dictionary";
import Icon, { type IconName } from "@/components/ui/Icon";

const CAPABILITIES: MessageKey[] = ["welcome.cap1", "welcome.cap2", "welcome.cap3", "welcome.cap4"];

function StartLink({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-2.5 py-1 text-[13px] text-graphite-200 hover:text-graphite-50 transition"
    >
      <Icon name={icon} className="text-graphite-400" />
      <span className="hover:underline underline-offset-4 decoration-graphite-500">{label}</span>
    </button>
  );
}

export default function WelcomeScreen() {
  const t = useT();
  const router = useRouter();
  const locale = useUiStore((s) => s.locale);
  const databases = useSessionStore((s) => s.databases);
  const setDbModalOpen = useUiStore((s) => s.setDbModalOpen);
  const setCsvModalOpen = useUiStore((s) => s.setCsvModalOpen);
  const startSession = useStartSession();
  const restartTour = useTourStore((s) => s.restart);

  const hasValidData = databases.some((d) => d.tables && d.tables.length > 0);
  const firstDbWithTables = databases.find((d) => d.tables && d.tables.length > 0);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-8 py-14 md:py-20">
        <h1 className="text-4xl font-light tracking-tight text-graphite-50 md:text-5xl">{t("welcome.title")}</h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-graphite-400">{t("welcome.intro")}</p>
        <button
          type="button"
          onClick={restartTour}
          title={t("tour.restartHint")}
          className="tour-btn mt-5 inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-[13px] font-semibold"
        >
          <Icon name="book" size={15} />
          {t("tour.restart")}
        </button>

        <div className="mt-12 grid gap-12 md:grid-cols-2">
          {/* Левая колонка */}
          <div className="space-y-10">
            <section>
              <h2 className="mb-3 text-[15px] font-medium text-graphite-100">{t("welcome.start")}</h2>
              <div className="flex flex-col items-start gap-0.5" data-tour="start-data">
                <button
                  type="button"
                  disabled={!hasValidData}
                  onClick={() => firstDbWithTables && startSession(firstDbWithTables)}
                  className="flex items-center gap-2.5 py-1 text-[13px] text-graphite-200 hover:text-graphite-50 transition disabled:opacity-40 disabled:cursor-not-allowed text-left"
                  title={!hasValidData ? t("welcome.noDataToStart") : t("sidebar.newSession")}
                >
                  <Icon name="plus" className="text-graphite-400 shrink-0" />
                  <span className={hasValidData ? "hover:underline underline-offset-4 decoration-graphite-500" : ""}>
                    {t("sidebar.newSession")}
                  </span>
                  {!hasValidData && (
                    <span className="text-[11px] text-graphite-500 font-normal">
                      ({t("welcome.noDataToStart")})
                    </span>
                  )}
                </button>
                <StartLink icon="upload" label={t("welcome.uploadCsv")} onClick={() => setCsvModalOpen(true)} />
                <StartLink icon="database" label={t("welcome.connectDb")} onClick={() => setDbModalOpen(true)} />
                <StartLink icon="layout" label={t("welcome.openRegistry")} onClick={() => router.push("/dashboards")} />
              </div>
            </section>

            <section>
              <h2 className="mb-3 text-[15px] font-medium text-graphite-100">{t("welcome.recent")}</h2>
              {databases.length === 0 ? (
                <p className="text-[13px] text-graphite-500">{t("welcome.noRecent")}</p>
              ) : (
                <div className="flex flex-col items-start">
                  {databases.slice(0, 5).map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      disabled={!d.tables || d.tables.length === 0}
                      onClick={() => d.tables?.length > 0 && startSession(d)}
                      className="flex max-w-full items-center gap-2.5 py-1 text-[13px] text-graphite-200 hover:text-graphite-50 disabled:opacity-40 disabled:cursor-not-allowed"
                      title={!d.tables || d.tables.length === 0 ? t("welcome.noDataToStart") : t("welcome.openSession")}
                    >
                      <Icon name="folder" className="shrink-0 text-graphite-400" />
                      <span className="truncate hover:underline underline-offset-4 decoration-graphite-500">{d.title}</span>
                      <span className="shrink-0 text-[12px] text-graphite-500">{sessionsLabel(locale, d.sessions.length)}</span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Правая колонка */}
          <div className="space-y-10">
            <section>
              <h2 className="mb-3 text-[15px] font-medium text-graphite-100">{t("welcome.whatCanDo")}</h2>
              <ul className="space-y-2.5">
                {CAPABILITIES.map((key) => (
                  <li key={key} className="flex gap-2.5 text-[13px] leading-relaxed text-graphite-300">
                    <Icon name="check" className="mt-0.5 shrink-0 text-graphite-500" />
                    <span>{t(key)}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
