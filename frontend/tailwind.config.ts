import type { Config } from "tailwindcss";

// Цвета темы берутся из CSS-переменных (globals.css): у тёмной и светлой темы
// свои значения, а классы компонентов (bg-graphite-900, text-good…) одни и те же.
const themed = (name: string) => `rgb(var(--${name}) / <alpha-value>)`;

const config: Config = {
  content: [
    "./src/pages/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/components/**/*.{js,ts,jsx,tsx,mdx}",
    "./src/app/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // Нейтральная шкала интерфейса: 950 — фон сайдбара, 900 — рабочая область,
        // 50 — самый контрастный текст. В светлой теме шкала зеркальна.
        graphite: Object.fromEntries(
          ["50", "100", "200", "300", "400", "500", "600", "700", "800", "850", "900", "950"].map((step) => [
            step,
            themed(`g-${step}`),
          ]),
        ),
        // Статусы: текст и метки (good/warn/bad), KPI-бейдж, заливка опасных кнопок
        good: themed("good"),
        warn: themed("warn"),
        bad: themed("bad"),
        kpi: themed("kpi"),
        danger: themed("danger"),
        // Палитра групп вкладок: bg-tab-blue, text-tab-blue, border-tab-blue/40,
        // bg-tab-blue/15. Значения — в globals.css, отдельные для каждой темы.
        tab: Object.fromEntries(
          ["slate", "blue", "green", "amber", "rose", "violet", "cyan", "orange"].map((name) => [
            name,
            themed(`tab-${name}`),
          ]),
        ),
      },
      // Анимации появления/ухода вкладки и группы вкладок.
      // Ширину вкладки анимация берёт из --tab-w (его ставит компонент инлайном),
      // при отсутствии переменной — 220px.
      keyframes: {
        "tab-in": {
          from: { opacity: "0", transform: "scale(0.96) translateY(2px)", maxWidth: "0px" },
          to: { opacity: "1", transform: "scale(1) translateY(0)", maxWidth: "var(--tab-w, 220px)" },
        },
        "tab-out": {
          from: { opacity: "1", transform: "scale(1) translateY(0)", maxWidth: "var(--tab-w, 220px)" },
          to: { opacity: "0", transform: "scale(0.96) translateY(2px)", maxWidth: "0px" },
        },
        "group-in": {
          from: { opacity: "0", transform: "translateX(-4px)" },
          to: { opacity: "1", transform: "translateX(0)" },
        },
        "group-out": {
          from: { opacity: "1", transform: "translateX(0)" },
          to: { opacity: "0", transform: "translateX(-4px)" },
        },
      },
      animation: {
        "tab-in": "tab-in 180ms ease-out",
        "tab-out": "tab-out 150ms ease-in forwards",
        "group-in": "group-in 200ms ease-out",
        "group-out": "group-out 160ms ease-in forwards",
      },
    },
  },
  plugins: [],
};
export default config;
