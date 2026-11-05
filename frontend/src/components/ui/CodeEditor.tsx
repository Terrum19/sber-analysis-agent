"use client";

import { useRef, type ChangeEvent, type KeyboardEvent, type ReactNode } from "react";

const SQL_KEYWORDS = new Set(
  (
    "select from where group by order having limit offset as and or not in is null join left right inner outer full cross on using " +
    "with case when then else end distinct union all over partition rows between preceding following current row asc desc " +
    "cast like ilike exists true false interval filter qualify create table insert into values describe show alter drop"
  ).split(" "),
);

const PYTHON_KEYWORDS = new Set(
  (
    "import from as def return if elif else for while in not and or is None True False with try except finally raise " +
    "lambda class pass break continue yield global nonlocal assert del match case async await"
  ).split(" "),
);

const PYTHON_SPECIAL_VARS = new Set(["df", "pd", "result", "np", "self"]);

const COMMON_DATA_TYPES = new Set(
  (
    "int float str bool list dict set tuple object datetime date timestamp varchar text integer bigint numeric decimal double"
  ).split(" "),
);

const TOKEN_PATTERN =
  /(--[^\n]*|#[^\n]*|'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|\{[a-zA-Z0-9_]+\}|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|<=|>=|!=|<>|==|->|::|\*\*|\/\/|[+\-*/%=&|^~<>(),;:\.\[\]{}])/g;

/**
 * Мягкая, гармоничная подсветка синтаксиса (в духе GitHub Dark Dimmed / One Dark):
 * - Ключевые слова: мягкий пастельный лиловый (text-purple-300)
 * - Функции и методы (включая .isna(), .dropna(), SUM(), NULLIF()): мягкий небесно-голубой (text-sky-300)
 * - Свойства и атрибуты (.columns, .shape, .dt): мягкая мята (text-teal-300)
 * - Специальные переменные (df, result, pd): мягкий коралл (text-rose-300)
 * - Строки: мягкий шалфейный зелёный (text-emerald-300/90)
 * - Числа: мягкий тёплый абрикосовый (text-amber-200)
 * - Плейсхолдеры ({input_table}, {параметры}): мягкий бейдж (text-sky-200 bg-sky-500/15)
 * - Комментарии: мягкий приглушённый графит курсивом (text-graphite-400 italic)
 * - Операторы: приглушённый циан (text-sky-200/70)
 * - Пунктуация и скобки: сдержанный графит (text-graphite-400)
 */
function highlight(code: string, language: "sql" | "python"): ReactNode[] {
  const keywords = language === "sql" ? SQL_KEYWORDS : PYTHON_KEYWORDS;
  const out: ReactNode[] = [];
  const matches = [...code.matchAll(TOKEN_PATTERN)];
  let last = 0;

  for (let i = 0; i < matches.length; i++) {
    const match = matches[i];
    const token = match[0];
    const at = match.index ?? 0;
    const prevToken = i > 0 ? matches[i - 1][0] : null;
    const nextToken = i + 1 < matches.length ? matches[i + 1][0] : null;

    let className: string | null = null;

    if (token.startsWith("--") || token.startsWith("#")) {
      // Комментарии
      className = "text-graphite-400 italic";
    } else if (token.startsWith("'") || token.startsWith('"')) {
      // Строковые литералы
      className = "text-emerald-300/90";
    } else if (token.startsWith("{") && token.endsWith("}")) {
      // Плейсхолдеры шаблонов {input_table}, {arg}
      className = "text-sky-200 bg-sky-500/15 border border-sky-500/30 px-1 py-0.5 rounded font-medium";
    } else if (/^\d/.test(token)) {
      // Числа
      className = "text-amber-200 font-mono";
    } else if (/^[A-Za-z_]/.test(token)) {
      const lower = token.toLowerCase();

      if (language === "python" && PYTHON_SPECIAL_VARS.has(token)) {
        // Переменные данных аналитика: df, pd, result
        className = "text-rose-300 font-medium";
      } else if (keywords.has(language === "sql" ? lower : token)) {
        // Ключевые слова языка
        className = "text-purple-300 font-medium";
      } else if (nextToken === "(") {
        // Вызовы любых методов и функций (isna(), dropna(), sum(), round(), NULLIF() и т.д.)
        className = "text-sky-300 font-medium";
      } else if (prevToken === ".") {
        // Доступ к свойствам и полям (.columns, .shape, .dtypes)
        className = "text-teal-300";
      } else if (COMMON_DATA_TYPES.has(lower)) {
        // Типы данных (int, float, str, VARCHAR, etc.)
        className = "text-amber-300";
      } else {
        // Обычные идентификаторы (имена колонок, аргументы)
        className = "text-graphite-200";
      }
    } else if (/^[+\-*/%=&|^~<>!]+$/.test(token) || token === "::" || token === "->") {
      // Операторы
      className = "text-sky-200/70 font-mono";
    } else if (/^[(),;:.\[\]{}]+$/.test(token)) {
      // Пунктуация и скобки
      className = "text-graphite-400";
    }

    if (!className) continue;

    if (at > last) {
      out.push(code.slice(last, at));
    }

    out.push(
      <span key={at} className={className}>
        {token}
      </span>,
    );
    last = at + token.length;
  }

  if (last < code.length) {
    out.push(code.slice(last));
  }

  return out;
}

interface CodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: "sql" | "python";
  placeholder?: string;
  minHeight?: string;
  className?: string;
}

export default function CodeEditor({
  value,
  onChange,
  language,
  placeholder,
  minHeight = "160px",
  className = "",
}: CodeEditorProps) {
  const preRef = useRef<HTMLPreElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const handleScroll = () => {
    if (preRef.current && textareaRef.current) {
      preRef.current.scrollTop = textareaRef.current.scrollTop;
      preRef.current.scrollLeft = textareaRef.current.scrollLeft;
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = e.currentTarget.selectionStart;
      const end = e.currentTarget.selectionEnd;
      const next = value.substring(0, start) + "  " + value.substring(end);
      onChange(next);
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.selectionStart = textareaRef.current.selectionEnd = start + 2;
        }
      });
    }
  };

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    onChange(e.target.value);
  };

  return (
    <div
      className={`relative rounded-lg border border-graphite-700 bg-graphite-950 font-mono text-xs focus-within:border-graphite-400 overflow-hidden shadow-inner ${className}`}
      style={{ minHeight }}
    >
      {/* Слой подсветки синтаксиса */}
      <pre
        ref={preRef}
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 m-0 overflow-hidden p-3 font-mono text-xs leading-[20px] text-graphite-200 whitespace-pre-wrap break-words"
      >
        <code>
          {highlight(value, language)}
          {value.endsWith("\n") ? "\n" : ""}
        </code>
      </pre>

      {/* Прозрачный редактор ввода поверх подсветки */}
      <textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onScroll={handleScroll}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        className="relative z-10 m-0 block h-full w-full resize-y bg-transparent p-3 font-mono text-xs leading-[20px] text-transparent caret-graphite-50 outline-none placeholder-graphite-600 selection:bg-graphite-700/50 whitespace-pre-wrap break-words"
        style={{ minHeight }}
      />
    </div>
  );
}
