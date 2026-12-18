"use client";

/**
 * Shared modal / stepper / badge building blocks for the purchase and
 * transfer sections, mirroring the Orders detail drawer (same shell,
 * Jira-style stepper, status pills) so the three ops screens feel alike.
 * UIUX: text/dates left, money/quantity right + tabular-nums, badges
 * centered, label above input, primary button bottom-right.
 */

import { useEffect, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import { pick, textOf, type Row } from "@/lib/adminOps";

export type StatusOption = { value: string; label: string };

const STATUS_PILL: Record<string, string> = {
  DRAFT: "bg-white/10 text-emerald-100/75",
  ORDERED: "bg-violet-400/15 text-violet-300",
  RECEIVED: "bg-sky-400/15 text-sky-300",
  IN_TRANSIT: "bg-orange-500/20 text-orange-300",
  COMPLETED: "bg-emerald-400/15 text-emerald-300",
  CANCELLED: "bg-red-400/15 text-red-300",
};

export function statusCodeOf(row: Row): string {
  const v = pick(row, ["status_code", "status"]);
  if (v && typeof v === "object") {
    const o = v as Row;
    return String(o.code ?? o.name ?? "").toUpperCase();
  }
  return v ? String(v).toUpperCase() : "";
}

export function statusLabelOf(options: StatusOption[], row: Row): string {
  const code = statusCodeOf(row);
  const named = pick(row, ["status_name", "status_label"]);
  return (
    options.find((o) => o.value === code)?.label ??
    (named !== undefined ? textOf(named) : code || "—")
  );
}

export function StatusBadge({
  options,
  row,
}: {
  options: StatusOption[];
  row: Row;
}) {
  const code = statusCodeOf(row);
  return (
    <span
      className={`inline-flex rounded-full px-2.5 py-1 text-xs font-bold whitespace-nowrap ${
        STATUS_PILL[code] ?? "bg-white/10 text-emerald-100/70"
      }`}
    >
      {statusLabelOf(options, row)}
    </span>
  );
}

/** Transition codes the backend advertises, if any (orders-style). */
export function allowedTransitions(row: Row): string[] {
  const raw = pick(row, ["allowed_transitions", "transitions"]);
  if (!Array.isArray(raw)) return [];
  const codes = raw
    .map((t) => {
      if (typeof t === "string") return t.toUpperCase();
      if (t && typeof t === "object") {
        const o = t as Row;
        return String(pick(o, ["code", "status_code", "status", "to", "value"]) ?? "").toUpperCase();
      }
      return "";
    })
    .filter((c) => c && c !== statusCodeOf(row));
  return Array.from(new Set(codes));
}

export function OpsStepper({
  steps,
  code,
  cancelledText,
  ariaLabel,
}: {
  steps: StatusOption[];
  code: string;
  cancelledText: string;
  ariaLabel: string;
}) {
  if (code === "CANCELLED") {
    return (
      <p className="rounded-2xl border border-red-400/40 bg-red-400/10 px-4 py-3 text-sm font-bold text-red-200">
        {cancelledText}
      </p>
    );
  }
  const currentIdx = steps.findIndex((s) => s.value === code);
  return (
    <ol className="flex items-start" aria-label={ariaLabel}>
      {steps.map((step, idx) => {
        const done = currentIdx >= 0 && idx < currentIdx;
        const current = idx === currentIdx;
        return (
          <li key={step.value} className="relative flex flex-1 flex-col items-center">
            {idx > 0 && (
              <span
                aria-hidden
                className={`absolute top-4 right-1/2 left-[-50%] h-0.5 ${
                  done || current ? "bg-orange-500" : "bg-emerald-100/15"
                }`}
              />
            )}
            <span
              aria-current={current ? "step" : undefined}
              className={`relative z-10 flex size-8 items-center justify-center rounded-full border-2 text-xs font-black tabular-nums ${
                done
                  ? "border-orange-500 bg-orange-500 text-emerald-950"
                  : current
                    ? "border-orange-500 bg-[#0b1f13] text-orange-300 ring-4 ring-orange-500/20"
                    : "border-emerald-100/25 bg-[#0b1f13] text-emerald-100/45"
              }`}
            >
              {done ? <Check className="size-4" aria-hidden /> : idx + 1}
            </span>
            <span
              className={`mt-2 px-1 text-center text-[11px] leading-tight font-semibold sm:text-xs ${
                current ? "text-orange-300" : done ? "text-emerald-50" : "text-emerald-100/45"
              }`}
            >
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export function OpsModal({
  title,
  subtitle,
  badge,
  onClose,
  children,
  footer,
  maxWidth = "max-w-4xl",
}: {
  title: string;
  subtitle?: ReactNode;
  badge?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-6">
      <button
        type="button"
        aria-label="Đóng"
        onClick={onClose}
        className="absolute inset-0 bg-black/70"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`relative max-h-[92dvh] w-full max-w-full ${maxWidth} overflow-y-auto overscroll-contain rounded-t-3xl border border-emerald-400/20 bg-[#0b1f13] p-4 shadow-2xl shadow-black/60 sm:rounded-3xl sm:p-6`}
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-lg font-black tracking-tight text-white uppercase italic">
              {title}
              {badge && <span className="ml-3 align-middle normal-case not-italic">{badge}</span>}
            </h3>
            {subtitle && <div className="mt-1 text-sm text-emerald-100/60">{subtitle}</div>}
          </div>
          <button
            type="button"
            aria-label="Đóng"
            onClick={onClose}
            className="flex size-11 shrink-0 items-center justify-center rounded-full border border-emerald-100/20 text-emerald-50 hover:bg-white/5"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="mt-5">{children}</div>
        {footer && (
          <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:flex-wrap sm:justify-end [&>*]:w-full sm:[&>*]:w-auto">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function InfoGrid({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid gap-4 rounded-3xl border border-emerald-400/15 bg-black/25 p-5 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-xs font-semibold tracking-widest text-orange-400 uppercase">
            {item.label}
          </dt>
          <dd className="mt-1 text-left text-sm break-words text-emerald-50">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Right-aligned money summary block (tiền hàng / chiết khấu / tổng). */
export function TotalsBlock({
  rows,
}: {
  rows: { label: string; value: string; strong?: boolean }[];
}) {
  return (
    <dl className="ml-auto w-full max-w-sm space-y-2 rounded-2xl border border-emerald-400/15 bg-black/25 p-4">
      {rows.map((r) => (
        <div key={r.label} className="flex items-baseline justify-between gap-4">
          <dt className={`text-left text-sm ${r.strong ? "font-bold text-emerald-50" : "text-emerald-100/70"}`}>
            {r.label}
          </dt>
          <dd
            className={`text-right tabular-nums whitespace-nowrap ${
              r.strong ? "text-base font-black text-orange-200" : "text-sm text-emerald-50"
            }`}
          >
            {r.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export const cancelBtnCls =
  "inline-flex h-11 items-center justify-center gap-2 rounded-full border border-red-400/50 px-5 text-sm font-semibold whitespace-nowrap text-red-200 transition hover:bg-red-400/10 disabled:opacity-50";
