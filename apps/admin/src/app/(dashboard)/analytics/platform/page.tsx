"use client";
import { useEffect, useState } from "react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { DefinitionNote, Freshness, Kpi, Panel, Pill, RangeBar, SimpleTable } from "@/components/analytics/ui";
import { SelfTestButton } from "@/components/analytics/SelfTestButton";
import { DEFAULT_RANGE, dur, ms, nf, rangeQs, rangeReady, useApi, type RangeState } from "@/lib/analytics";

interface ApiSummary { requests: number; err4xx: number; err5xx: number; errorRate5xxPct: number; errorRate4xxPct: number; avgMs: number | null; p50Ms: number | null; p95Ms: number | null; p99Ms: number | null; requestsPerSecond: number; requestsPerMinute: number }
interface Dep { status: "ok" | "down" | "not_configured"; latencyMs: number | null; detail?: string }
interface Check { key: string; title: string; level: "ok" | "warning" | "high" | "critical"; measured: boolean; message: string }
interface Status {
  generatedAt: string;
  presence: { uniqueStudents: number; activeUsers: number; activeSessions: number; videoStreams: number; videoStudents: number; socketConnections: number; byApp: Record<string, number>; source: "redis" | "memory"; degraded: boolean; definition: string };
  peakUniqueStudentsToday: null | { value: number; at: string };
  api: { last5Minutes: ApiSummary; lastHour: ApiSummary; note: string };
  dependencies: { mongodb: Dep; redis: Dep };
  process: { instanceId: string; uptimeSec: number; rssMb: number; heapUsedMb: number; heapLimitMb: number; heapUsedPct: number; cpuPercent: number | null; eventLoopMeanMs: number; eventLoopP99Ms: number; eventLoopMaxMs: number; nodeVersion: string };
  counters: Record<string, number>;
  metricsBuffer: { pendingKeys: number; droppedRecords: number };
  checks: Check[];
  unavailable: string[];
}
interface Concurrency { stepMinutes: number; points: Array<{ ts: string; uniqueStudents: number; activeUsers: number; activeSessions: number; videoStreams: number; socketConnections: number }>; peakUniqueStudents: null | { value: number; at: string } }
interface ApiData { summary: ApiSummary; series: { stepMinutes: number; points: Array<ApiSummary & { ts: string }> }; routes: { slowest: Array<ApiSummary & { route: string }>; busiest: Array<ApiSummary & { route: string }>; errors: Array<ApiSummary & { route: string }> } }

const SETTING_FIELDS: Array<[string, string, string]> = [
  ["presenceHeartbeatSeconds", "Heartbeat interval", "seconds"], ["presenceWindowSeconds", "Active window", "seconds"], ["presenceIdleMinutes", "Idle limit", "minutes"],
  ["latencyP95WarnMs", "P95 warning", "ms"], ["latencyP95HighMs", "P95 high", "ms"], ["error5xxWarnPct", "5xx warning", "%"], ["error5xxHighPct", "5xx high", "%"],
  ["minRequests", "Min requests to alert", "requests"], ["sustainMinutes", "Evaluation window", "minutes"], ["eventLoopWarnMs", "Event-loop warning", "ms"], ["heapWarnPct", "Heap warning", "%"],
  ["capacityWarnStudents", "Capacity warning (0 = off)", "students"], ["recoverAfterChecks", "Healthy checks to recover", "checks"], ["notifyCooldownMinutes", "Notification cooldown", "minutes"],
  ["apiMetricsRetentionDays", "API metric retention", "days"], ["snapshotRetentionDays", "Concurrency retention", "days"], ["marketingEventRetentionDays", "Marketing event retention", "days"], ["marketingSessionRetentionDays", "Marketing session retention", "days"],
];

const levelTone = (l: Check["level"]) => (l === "ok" ? "green" : l === "warning" ? "amber" : "red");

function SettingsEditor() {
  const s = useApi<Record<string, number | boolean>>("/api/admin/analytics/platform/settings");
  const [form, setForm] = useState<Record<string, number | boolean>>({});
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { if (s.data) setForm(s.data); }, [s.data]);
  async function save() {
    const changed: Record<string, unknown> = {};
    for (const [k] of SETTING_FIELDS) if (s.data && form[k] !== s.data[k]) changed[k] = form[k];
    if (s.data && form.marketingTrackingEnabled !== s.data.marketingTrackingEnabled) changed.marketingTrackingEnabled = form.marketingTrackingEnabled;
    if (Object.keys(changed).length === 0) return setMsg({ ok: true, text: "Nothing to save." });
    const r = await api("/api/admin/analytics/platform/settings", { method: "PATCH", body: JSON.stringify(changed) });
    setMsg({ ok: r.success, text: r.success ? "Saved." : r.message ?? "Could not save." });
    if (r.success) s.reload();
  }
  return (
    <Panel title="Monitoring configuration" hint="Thresholds, presence and retention. Super Admin only; changes are audited." loading={s.loading} error={s.error}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {SETTING_FIELDS.map(([k, label, unit]) => (
          <label key={k} className="block text-xs font-semibold text-slate-600">{label}
            <span className="mt-1 flex items-center gap-2"><input type="number" className="input !py-2 text-sm" value={Number(form[k] ?? 0)} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} /><span className="shrink-0 font-normal text-slate-400">{unit}</span></span>
          </label>
        ))}
        <label className="flex items-center gap-2 pt-5 text-sm font-medium text-slate-700"><input type="checkbox" checked={!!form.marketingTrackingEnabled} onChange={(e) => setForm({ ...form, marketingTrackingEnabled: e.target.checked })} className="h-4 w-4 rounded border-slate-300 text-indigo-600" /> Marketing tracking enabled</label>
      </div>
      <div className="mt-4 flex items-center gap-3"><button type="button" className="btn-primary text-sm" onClick={() => void save()}>Save settings</button>{msg && <span role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</span>}</div>
    </Panel>
  );
}

export default function PlatformAnalyticsPage() {
  const [range, setRange] = useState<RangeState>({ ...DEFAULT_RANGE, range: "today" });
  const ready = rangeReady(range);
  const qs = rangeQs(range);
  // Live panel: polled (Socket.IO push is not used; polling keeps the admin socket surface unchanged).
  const st = useApi<Status>("/api/admin/analytics/platform/status", { refreshMs: 10_000 });
  const cc = useApi<Concurrency>(ready ? `/api/admin/analytics/platform/concurrency?${qs}` : null, { refreshMs: 60_000 });
  const ap = useApi<ApiData>(ready ? `/api/admin/analytics/platform/api?${qs}` : null, { refreshMs: 60_000 });
  const p = st.data?.presence;
  const a5 = st.data?.api.last5Minutes;
  const worst = st.data?.checks.filter((c) => c.measured).reduce<Check["level"]>((w, c) => (["ok", "warning", "high", "critical"].indexOf(c.level) > ["ok", "warning", "high", "critical"].indexOf(w) ? c.level : w), "ok");

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN]} fallbackHref="/dashboard" />
      <PageHeader title="Platform intelligence" subtitle="Live usage, API performance and infrastructure health. Measured values are labelled; unavailable data is stated, never invented." actions={<div className="flex flex-col items-end gap-2"><RangeBar value={range} onChange={setRange} /><Freshness at={st.refreshedAt} refreshing={st.refreshing} /></div>} />

      <div className="mt-6"><SelfTestButton /></div>

      {st.error && <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{st.error}</div>}
      {p?.degraded && <div role="alert" className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Redis is configured but unreachable. Presence numbers below only cover this one backend instance and may be too low.</div>}

      <section aria-label="Concurrent usage" className="mt-6">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700">Right now</h2>
          {worst && <Pill tone={levelTone(worst)}>{worst === "ok" ? "All checks healthy" : `Worst check: ${worst}`}</Pill>}
          {p && <Pill tone="slate">Source: {p.source === "redis" ? "Redis (all instances)" : "Memory (this instance only)"}</Pill>}
        </div>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Kpi label="Unique active students" value={nf(p?.uniqueStudents)} loading={st.loading} hint="Distinct students; tabs and devices count once" tone="good" />
          <Kpi label="Active sessions" value={nf(p?.activeSessions)} loading={st.loading} hint="Browser tabs sending heartbeats" />
          <Kpi label="Active video streams" value={nf(p?.videoStreams)} loading={st.loading} hint={p ? `${p.videoStudents} student${p.videoStudents === 1 ? "" : "s"} playing` : ""} />
          <Kpi label="Socket connections" value={nf(p?.socketConnections)} loading={st.loading} hint="Live chat only, all instances" />
          <Kpi label="Active users (all roles)" value={nf(p?.activeUsers)} loading={st.loading} hint={p ? `LMS ${p.byApp.lms} / Admin ${p.byApp.admin} / Support ${p.byApp.support}` : ""} />
          <Kpi label="Peak students today" value={nf(st.data?.peakUniqueStudentsToday?.value)} loading={st.loading} hint={st.data?.peakUniqueStudentsToday ? `at ${new Date(st.data.peakUniqueStudentsToday.at).toLocaleTimeString()}` : "No readings yet"} />
          <Kpi label="Peak in selected period" value={nf(cc.data?.peakUniqueStudents?.value)} loading={cc.loading} hint={cc.data?.peakUniqueStudents ? new Date(cc.data.peakUniqueStudents.at).toLocaleString() : "No readings yet"} />
        </div>
        {p && <div className="mt-2"><DefinitionNote>{p.definition} These are four different measurements and are not interchangeable.</DefinitionNote></div>}
      </section>

      <Panel className="mt-6" title="Concurrency over time" hint="Peak value per interval" loading={cc.loading} error={cc.error} empty={!cc.data?.points.length} emptyText="No concurrency readings in this period yet. A reading is recorded every minute.">
        <div className="h-64" role="img" aria-label="Concurrency over time">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={cc.data?.points} margin={{ left: -16, right: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="ts" tick={{ fontSize: 11 }} tickFormatter={(t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} />
              <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
              <Tooltip labelFormatter={(t) => new Date(String(t)).toLocaleString()} />
              <Legend />
              <Line dataKey="uniqueStudents" name="Unique students" stroke="#059669" strokeWidth={2} dot={false} />
              <Line dataKey="activeSessions" name="Sessions" stroke="#4f46e5" dot={false} />
              <Line dataKey="videoStreams" name="Video streams" stroke="#d97706" dot={false} />
              <Line dataKey="socketConnections" name="Sockets" stroke="#94a3b8" dot={false} />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </Panel>

      <section aria-label="API performance" className="mt-6">
        <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-700">API performance (last 5 minutes)</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
          <Kpi label="Requests / sec" value={a5?.requestsPerSecond ?? "n/a"} loading={st.loading} hint={a5 ? `${a5.requestsPerMinute} per minute` : ""} />
          <Kpi label="P50 latency" value={ms(a5?.p50Ms)} loading={st.loading} />
          <Kpi label="P95 latency" value={ms(a5?.p95Ms)} loading={st.loading} />
          <Kpi label="P99 latency" value={ms(a5?.p99Ms)} loading={st.loading} />
          <Kpi label="5xx rate" value={a5 ? `${a5.errorRate5xxPct}%` : ""} loading={st.loading} tone={(a5?.errorRate5xxPct ?? 0) >= 2 ? "bad" : "default"} />
          <Kpi label="4xx rate" value={a5 ? `${a5.errorRate4xxPct}%` : ""} loading={st.loading} />
        </div>
        <div className="mt-2"><DefinitionNote>{st.data?.api.note} Monitoring and telemetry endpoints are excluded.</DefinitionNote></div>
      </section>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Latency and traffic" hint="Selected period" loading={ap.loading} error={ap.error} empty={!ap.data?.series.points.length}>
          <div className="h-60" role="img" aria-label="API latency over time">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={ap.data?.series.points} margin={{ left: -8, right: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="ts" tick={{ fontSize: 11 }} tickFormatter={(t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} />
                <YAxis yAxisId="l" tick={{ fontSize: 11 }} /><YAxis yAxisId="r" orientation="right" tick={{ fontSize: 11 }} />
                <Tooltip labelFormatter={(t) => new Date(String(t)).toLocaleString()} /><Legend />
                <Line yAxisId="l" dataKey="p95Ms" name="P95 ms" stroke="#dc2626" dot={false} strokeWidth={2} />
                <Line yAxisId="l" dataKey="p50Ms" name="P50 ms" stroke="#4f46e5" dot={false} />
                <Line yAxisId="r" dataKey="requests" name="Requests" stroke="#94a3b8" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Error trend" hint="5xx and 4xx counts per interval" loading={ap.loading} error={ap.error} empty={!ap.data?.series.points.length}>
          <div className="h-60" role="img" aria-label="API errors over time">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={ap.data?.series.points} margin={{ left: -16, right: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="ts" tick={{ fontSize: 11 }} tickFormatter={(t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} /><Tooltip labelFormatter={(t) => new Date(String(t)).toLocaleString()} /><Legend />
                <Line dataKey="err5xx" name="5xx" stroke="#dc2626" dot={false} strokeWidth={2} /><Line dataKey="err4xx" name="4xx" stroke="#d97706" dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Slowest routes" hint="By P95 (5+ requests)" loading={ap.loading} error={ap.error} empty={!ap.data?.routes.slowest.length}>
          <SimpleTable columns={[{ key: "route", label: "Route" }, { key: "requests", label: "Requests", align: "right" }, { key: "p95Ms", label: "P95", align: "right", render: (r) => ms(r.p95Ms) }, { key: "p99Ms", label: "P99", align: "right", render: (r) => ms(r.p99Ms) }]} rows={ap.data?.routes.slowest ?? []} />
        </Panel>
        <Panel title="Highest-traffic routes" loading={ap.loading} error={ap.error} empty={!ap.data?.routes.busiest.length}>
          <SimpleTable columns={[{ key: "route", label: "Route" }, { key: "requests", label: "Requests", align: "right" }, { key: "p50Ms", label: "P50", align: "right", render: (r) => ms(r.p50Ms) }, { key: "errorRate5xxPct", label: "5xx", align: "right", render: (r) => `${r.errorRate5xxPct}%` }]} rows={ap.data?.routes.busiest ?? []} />
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Dependencies" loading={st.loading} error={st.error}>
          <ul className="space-y-2 text-sm">
            {st.data && (["mongodb", "redis"] as const).map((k) => {
              const d = st.data!.dependencies[k];
              return <li key={k} className="flex items-center justify-between"><span className="font-medium text-slate-700">{k === "mongodb" ? "MongoDB" : "Redis"}</span><span className="flex items-center gap-2 text-slate-500">{d.latencyMs !== null && `${d.latencyMs} ms`}<Pill tone={d.status === "ok" ? "green" : d.status === "down" ? "red" : "slate"}>{d.status === "not_configured" ? "not configured" : d.status}</Pill></span></li>;
            })}
          </ul>
        </Panel>
        <Panel title="Backend process" hint={st.data ? `Instance ${st.data.process.instanceId.slice(0, 18)}` : ""} loading={st.loading} error={st.error}>
          {st.data && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
              {[["Uptime", dur(st.data.process.uptimeSec)], ["Memory (RSS)", `${st.data.process.rssMb} MB`], ["Heap", `${st.data.process.heapUsedMb} / ${st.data.process.heapLimitMb} MB (${st.data.process.heapUsedPct}%)`], ["CPU", st.data.process.cpuPercent === null ? "n/a" : `${st.data.process.cpuPercent}%`], ["Event-loop P99", `${st.data.process.eventLoopP99Ms} ms`], ["Event-loop max", `${st.data.process.eventLoopMaxMs} ms`], ["Node", st.data.process.nodeVersion]].map(([k, v]) => (
                <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd className="text-right font-medium text-slate-800">{v}</dd></div>
              ))}
            </dl>
          )}
          <div className="mt-2"><DefinitionNote>Only the instance that answered this request. CPU is a percentage of one core since the previous reading.</DefinitionNote></div>
        </Panel>
        <Panel title="Application counters" hint="Since this instance started" loading={st.loading} error={st.error}>
          {st.data && (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
              {[["R2 presign OK", st.data.counters.r2PresignOk], ["R2 presign failed", st.data.counters.r2PresignFailed], ["Metric flush failures", st.data.counters.metricFlushFailures], ["Metric records dropped", st.data.counters.metricRecordsDropped], ["Presence Redis failures", st.data.counters.presenceRedisFailures], ["Marketing events kept", st.data.counters.marketingEventsAccepted], ["Marketing bots dropped", st.data.counters.marketingBotsDropped]].map(([k, v]) => (
                <div key={String(k)} className="contents"><dt className="text-slate-500">{k}</dt><dd className="text-right font-medium text-slate-800">{nf(Number(v))}</dd></div>
              ))}
            </dl>
          )}
          <div className="mt-2"><DefinitionNote>R2 figures count presigned-URL generation by this app, not bandwidth.</DefinitionNote></div>
        </Panel>
      </div>

      <Panel className="mt-4" title="Health checks" hint="Evaluated every 30 seconds. Incidents open when a check stays unhealthy." loading={st.loading} error={st.error}>
        <ul className="divide-y divide-slate-100">
          {st.data?.checks.map((c) => (
            <li key={c.key} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span><span className="font-medium text-slate-800">{c.title}</span><span className="ml-2 text-slate-500">{c.message}</span></span>
              {c.measured ? <Pill tone={levelTone(c.level)}>{c.level}</Pill> : <Pill>not measured</Pill>}
            </li>
          ))}
        </ul>
      </Panel>

      <Panel className="mt-4" title="Not available" hint="These need credentials or tooling this deployment does not have yet" loading={st.loading} error={st.error}>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">{st.data?.unavailable.map((u) => <li key={u}>{u}</li>)}</ul>
      </Panel>

      <div className="mt-4"><SettingsEditor /></div>
    </AppPageShell>
  );
}
