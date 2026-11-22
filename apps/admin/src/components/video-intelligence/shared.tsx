"use client";
import { RANGE_OPTIONS, ALERT_STATUS_LABELS, RULE_LABELS, fmtDateTime, type RangeState, type RiskLevel } from "@/lib/videoIntelligence";

const RISK_STYLES: Record<RiskLevel, string> = {
  LOW: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  MEDIUM: "bg-amber-50 text-amber-800 ring-amber-200",
  HIGH: "bg-red-50 text-red-700 ring-red-200",
};

export function RiskBadge({ level, score }: { level: RiskLevel | string | null | undefined; score?: number | null }) {
  const key = (level === "MEDIUM" || level === "HIGH" ? level : "LOW") as RiskLevel;
  const label = key === "LOW" ? "Low" : key === "MEDIUM" ? "Medium" : "High";
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${RISK_STYLES[key]}`}>
      {label}
      {score !== undefined && score !== null && <span className="font-mono opacity-80">{score}</span>}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: string }) {
  return <RiskBadge level={severity} />;
}

const STATUS_STYLES: Record<string, string> = {
  OPEN: "bg-red-50 text-red-700 ring-red-200",
  UNDER_REVIEW: "bg-indigo-50 text-indigo-700 ring-indigo-200",
  RESOLVED: "bg-emerald-50 text-emerald-700 ring-emerald-200",
  FALSE_POSITIVE: "bg-slate-100 text-slate-700 ring-slate-200",
  DISMISSED: "bg-slate-100 text-slate-600 ring-slate-200",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${STATUS_STYLES[status] ?? STATUS_STYLES.DISMISSED}`}>
      {ALERT_STATUS_LABELS[status] ?? status}
    </span>
  );
}

export function StatCard({ label, value, hint, tone = "default" }: { label: string; value: React.ReactNode; hint?: string; tone?: "default" | "warn" | "danger" }) {
  const border = tone === "danger" ? "border-red-200 bg-red-50/40" : tone === "warn" ? "border-amber-200 bg-amber-50/40" : "border-slate-200 bg-white";
  return (
    <div className={`rounded-2xl border p-4 shadow-sm ${border}`}>
      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      <p className="mt-1.5 text-2xl font-bold tracking-tight text-slate-800">{value}</p>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function RangeFilter({ value, onChange }: { value: RangeState; onChange: (v: RangeState) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor="vi-range">Date range</label>
      <select
        id="vi-range"
        value={value.range}
        onChange={(e) => onChange({ ...value, range: e.target.value as RangeState["range"] })}
        className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium text-slate-700 shadow-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
      >
        {RANGE_OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      {value.range === "custom" && (
        <>
          <input type="date" aria-label="From date" value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm" />
          <span className="text-sm text-slate-400">to</span>
          <input type="date" aria-label="To date" value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm" />
        </>
      )}
    </div>
  );
}

export function SectionTitle({ children, hint }: { children: React.ReactNode; hint?: string }) {
  return (
    <div className="mb-3">
      <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700">{children}</h2>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function Spinner() {
  return (
    <div className="flex justify-center py-16" role="status" aria-label="Loading">
      <div className="spinner" />
    </div>
  );
}

export function ErrorNote({ message }: { message: string }) {
  return (
    <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
      {message}
    </div>
  );
}

export interface Signal {
  ruleId: string;
  label?: string;
  points: number;
  supportingOnly?: boolean;
  evidence: Record<string, any>;
}

/** Human readable evidence for each rule. Raw JSON stays available for reviewers who want it. */
export function SignalList({ signals, titles = {} }: { signals: Signal[]; titles?: Record<string, string> }) {
  if (!signals?.length) return <p className="text-sm text-slate-500">No active signals. Earlier signals have expired or none were detected.</p>;
  const title = (id: string) => titles[id] ?? `Video ${id.slice(-6)}`;
  return (
    <ul className="space-y-3">
      {signals.map((s) => {
        const e = s.evidence ?? {};
        return (
          <li key={s.ruleId} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-800">
                {s.label ?? RULE_LABELS[s.ruleId] ?? s.ruleId}
                {s.supportingOnly && <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Supporting evidence</span>}
              </p>
              <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700">+{s.points} points</span>
            </div>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-slate-600">
              {s.ruleId === "REPLAY" &&
                (e.videos ?? []).map((v: any) => (
                  <li key={v.moduleId}>{title(v.moduleId)}: fully watched {v.fullViews} times (rule: {e.threshold}+ within {e.windowDays} days)</li>
                ))}
              {s.ruleId === "DEVICES" && (
                <>
                  <li>{e.distinctDevices} distinct devices within {e.windowHours} hours (rule: {e.threshold}+)</li>
                  {(e.devices ?? []).map((d: any) => (
                    <li key={d.deviceRef}>Device {d.deviceRef}: {d.label || "Unknown"}, first seen {fmtDateTime(d.firstSeenAt)}</li>
                  ))}
                </>
              )}
              {s.ruleId === "CONCURRENT" && (
                <>
                  <li>{e.incidents} overlapping playback incident{e.incidents === 1 ? "" : "s"}, {e.totalOverlapSeconds}s in total (grace period {e.graceSeconds}s)</li>
                  {(e.pairs ?? []).map((p: any, i: number) => (
                    <li key={i}>
                      {p.devices?.[0]?.label} ({p.devices?.[0]?.deviceRef}) and {p.devices?.[1]?.label} ({p.devices?.[1]?.deviceRef}) played together for {p.overlapSeconds}s, {fmtDateTime(p.overlapStart)}.
                      <span className="block text-xs text-slate-400">Sessions {p.sessionIds?.join(", ")} / Videos {(p.videoIds ?? []).map(title).join(", ")}</span>
                    </li>
                  ))}
                </>
              )}
              {s.ruleId === "NETWORK" && (
                <>
                  <li>{e.distinctNetworks} distinct networks within {e.windowHours} hours (rule: {e.threshold}+)</li>
                  <li className="text-xs text-slate-400">{e.note}</li>
                </>
              )}
              {s.ruleId === "COURSE_REPLAY" &&
                (e.courses ?? []).map((c: any) => (
                  <li key={c.courseId}>Course {c.courseId}: {c.videosReplayed} lessons each fully watched {e.viewsPerVideo}+ times within {e.windowDays} days ({c.totalFullViews} full views)</li>
                ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}
