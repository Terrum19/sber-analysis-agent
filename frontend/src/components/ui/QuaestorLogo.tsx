/**
 * Логотип Quaestor (буква «Q» с аналитическим графиком и стрелкой тренда).
 * Адаптируется к светлой и тёмной теме через CSS-переменные из globals.css.
 */
import type { SVGProps } from "react";

export default function QuaestorLogo({
  size = 28,
  className,
  title,
  ...rest
}: { size?: number; title?: string } & Omit<SVGProps<SVGSVGElement>, "width" | "height">) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 240 240"
      width={size}
      height={size}
      fill="none"
      aria-hidden={title ? undefined : "true"}
      className={className}
      {...rest}
    >
      {title && <title>{title}</title>}
      <path
        d="M 155.7 183.1 A 76 76 0 1 1 182.3 72.4 L 157.7 89.6 A 46 46 0 1 0 141.6 156.6 Z"
        style={{ fill: "var(--logo-primary)" }}
      />
      <path
        d="M 187.7 81.5 A 76 76 0 0 1 187.1 151.7 L 160.6 137.6 A 46 46 0 0 0 161.0 95.1 Z"
        fill="#10B981"
      />
      <rect x="93" y="122" width="13" height="22" rx="3.5" style={{ fill: "var(--logo-bar-1)" }} />
      <rect x="113.5" y="109" width="13" height="35" rx="3.5" style={{ fill: "var(--logo-bar-2)" }} />
      <rect x="134" y="94" width="13" height="50" rx="3.5" fill="#10B981" />
      <path
        d="M 96 113 L 118 100 L 141 82"
        style={{ stroke: "var(--logo-primary)" }}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 131.5 82 L 142 81 L 140 91.5"
        style={{ stroke: "var(--logo-primary)" }}
        strokeWidth="4.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 144 140 L 194 190"
        stroke="#10B981"
        strokeWidth="22"
        strokeLinecap="round"
      />
    </svg>
  );
}
