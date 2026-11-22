"use client";
import Link from "next/link";
import { RANGE_PRESETS, TIMEZONE_NOTE, type RangeState } from "@/lib/analytics";

export function Kpi({ label, value, hint, tone = "default", loading }: { label: string; value: React.ReactNode; hint?: string; tone?: "default" | "good" | "warn" | "bad"; loading?: boolean }) {
  const border = { default: "border-slate-200 bg-white", good: "border-emerald-200 bg-emerald-50/40", warn: "border-amber-200 bg-amber-50/40", bad: "border-red-200 bg-red-50/40" }[tone];
  return (
    <div className={`rounded-2xl border p-4 shadow-sm ${border}`}>
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      {loading ? <div className="mt-2 h-7 w-24 animate-pulse rounded bg-slate-200" aria-hidden /> : <p className="mt-1.5 text-2xl font-bold tracking-tight text-slate-800">{value}</p>}
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

/** A card with consistent loading (skeleton), error and empty states. */
export function Panel({ title, hint, loading, error, empty, emptyText = "No data for this period.", actions, children, className = "" }: {
  title: string; hint?: string; loading?: boolean; error?: string; empty?: boolean; emptyText?: string; actions?: React.ReactNode; children?: React.ReactNode; className?: string;
}) {
  return (
    <section className={`panel-data p-5 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700">{title}</h2>
          {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
        </div>
        {actions}
      </div>
      {loading ? (
        <div className="space-y-2" role="status" aria-label="Loading">
          <div className="h-4 w-1/3 animate-pulse rounded bg-slate-200" />
          <div className="h-32 animate-pulse rounded bg-slate-100" />
        </div>
      ) : error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>
      ) : empty ? (
        <p className="py-8 text-center text-sm text-slate-500">{emptyText}</p>
      ) : (
        children
      )}
    </section>
  );
}

export function RangeBar({ value, onChange }: { value: RangeState; onChange: (v: RangeState) => void }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="an-range" className="sr-only">Date range</label>
        <select id="an-range" value={value.range} onChange={(e) => onChange({ ...value, range: e.target.value as RangeState["range"] })} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25">
          {RANGE_PRESETS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        {value.range === "custom" && (
          <>
            <input type="date" aria-label="From date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm" />
            <span className="text-sm text-slate-400">to</span>
            <input type="date" aria-label="To date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm" />
          </>
        )}
      </div>
      <p className="text-[11px] text-slate-400">{TIMEZONE_NOTE}</p>
    </div>
  );
}

export function Freshness({ at, refreshing }: { at: Date | null; refreshing?: boolean }) {
  return <span className="text-xs text-slate-400" aria-live="polite">{refreshing ? "Refreshing..." : at ? `Updated ${at.toLocaleTimeString()}` : ""}</span>;
}

export function Pill({ children, tone = "slate" }: { children: React.ReactNode; tone?: "slate" | "green" | "amber" | "red" | "indigo" }) {
  const t = { slate: "bg-slate-100 text-slate-700 ring-slate-200", green: "bg-emerald-50 text-emerald-700 ring-emerald-200", amber: "bg-amber-50 text-amber-800 ring-amber-200", red: "bg-red-50 text-red-700 ring-red-200", indigo: "bg-indigo-50 text-indigo-700 ring-indigo-200" }[tone];
  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${t}`}>{children}</span>;
}

export function SimpleTable({ columns, rows, empty = "No rows." }: { columns: Array<{ key: string; label: string; render?: (row: any) => React.ReactNode; align?: "right" }>; rows: any[]; empty?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[420px] text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
            {columns.map((c) => <th key={c.key} className={`py-2 pr-3 font-semibold ${c.align === "right" ? "text-right" : ""}`}>{c.label}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.length === 0 ? (
            <tr><td colSpan={columns.length} className="py-4 text-center text-slate-500">{empty}</td></tr>
          ) : rows.map((r, i) => (
            <tr key={i}>
              {columns.map((c) => <td key={c.key} className={`py-2 pr-3 ${c.align === "right" ? "text-right" : ""}`}>{c.render ? c.render(r) : (r[c.key] ?? "-")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DefinitionNote({ children }: { children: React.ReactNode }) {
  return <p className="text-[11px] leading-relaxed text-slate-400">{children}</p>;
}

export function NavCard({ href, title, children }: { href: string; title: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="block rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-indigo-200 hover:shadow-md">
      <h3 className="text-sm font-bold uppercase tracking-wider text-slate-700">{title}</h3>
      <div className="mt-3">{children}</div>
      <p className="mt-3 text-xs font-semibold text-indigo-700">Open details</p>
    </Link>
  );
}
