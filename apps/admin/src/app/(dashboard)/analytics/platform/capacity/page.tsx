"use client";
import { useState } from "react";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { DefinitionNote, Kpi, Panel, Pill, SimpleTable } from "@/components/analytics/ui";
import { ms, nf, useApi } from "@/lib/analytics";

interface Report {
  reportId: string; environmentType: "PRODUCTION" | "STAGING" | "LOCAL"; testEnvironment: string; deploymentConfig: string; testDate: string; workloadProfile: string; scenario?: string;
  virtualUsers: number; measuredActiveUsers: number; requestRate: number; p50Ms: number; p95Ms: number; p99Ms: number; errorRatePct: number; durationSec: number; thresholdsPassed: boolean; bottlenecks: string[]; notes?: string;
}
type Estimate = { status: "NOT_VERIFIED"; reason: string } | { status: "VERIFIED"; highestVerifiedStudents: number; recommendedSafeStudents: number; basedOn: string; testDate: string; safetyFactor: number; caveat: string };
interface Data { reports: Report[]; estimate: Estimate }

const SAMPLE = `{
  "environmentType": "STAGING",
  "testEnvironment": "staging API (Railway)",
  "deploymentConfig": "1 vCPU / 1 GB, 1 replica, Atlas M10, Upstash",
  "testStart": "2025-01-01T10:00:00Z",
  "testEnd": "2025-01-01T10:20:00Z",
  "workloadProfile": "mixed student workload",
  "scenario": "mixed-workload",
  "virtualUsers": 150,
  "requestRate": 80,
  "p50Ms": 90, "p95Ms": 400, "p99Ms": 900,
  "errorRatePct": 0.1,
  "thresholdsPassed": true,
  "bottlenecks": []
}`;

export default function CapacityPage() {
  const d = useApi<Data>("/api/admin/analytics/platform/capacity");
  const [json, setJson] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [open, setOpen] = useState(false);

  async function submit() {
    let body: unknown;
    try {
      body = JSON.parse(json);
    } catch {
      return setMsg({ ok: false, text: "That is not valid JSON." });
    }
    const r = await api("/api/admin/analytics/platform/capacity/reports", { method: "POST", body: JSON.stringify(body) });
    setMsg({ ok: r.success, text: r.success ? "Report saved. Active users were measured by the platform for the test window." : r.message ?? "The report was rejected." });
    if (r.success) {
      setJson("");
      d.reload();
    }
  }
  const est = d.data?.estimate;

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN]} fallbackHref="/dashboard" />
      <PageHeader title="Capacity" subtitle="How many concurrent students the platform can reliably support, based only on controlled load tests." />

      <div className="mt-6">
        {d.loading ? (
          <Kpi label="Verified capacity" value="" loading />
        ) : est?.status === "VERIFIED" ? (
          <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-5">
            <div className="flex flex-wrap items-center gap-2"><Pill tone="green">Verified</Pill><span className="text-xs text-slate-500">Report {est.basedOn} / {new Date(est.testDate).toLocaleDateString()}</span></div>
            <p className="mt-2 text-3xl font-bold text-slate-800">Up to {nf(est.recommendedSafeStudents)} concurrent students <span className="text-base font-medium text-slate-500">recommended</span></p>
            <p className="mt-1 text-sm text-slate-600">Highest level a passing, sustained test reached: {nf(est.highestVerifiedStudents)} students. Recommended range applies a {Math.round((1 - est.safetyFactor) * 100)}% safety margin.</p>
            <p className="mt-2 text-xs text-slate-500">{est.caveat}</p>
          </div>
        ) : (
          <div className="rounded-2xl border border-amber-200 bg-amber-50/50 p-5" role="status">
            <Pill tone="amber">Not verified</Pill>
            <p className="mt-2 text-2xl font-bold text-slate-800">Capacity not yet verified</p>
            <p className="mt-1 text-sm text-slate-600">{est?.reason}</p>
            <p className="mt-2 text-xs text-slate-500">A number is shown only after a load test that passed its thresholds, ran 10+ minutes against staging or production, and had its active students measured by the platform itself.</p>
          </div>
        )}
        {d.error && <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{d.error}</div>}
      </div>

      <Panel className="mt-6" title="Load test reports" hint="Newest first" loading={d.loading} error={d.error} empty={!d.data?.reports.length} emptyText="No load tests recorded yet. See tests/load/README.md.">
        <SimpleTable
          columns={[
            { key: "testDate", label: "Date", render: (r: Report) => new Date(r.testDate).toLocaleString() },
            { key: "environmentType", label: "Environment", render: (r: Report) => <Pill tone={r.environmentType === "LOCAL" ? "slate" : "indigo"}>{r.environmentType.toLowerCase()}</Pill> },
            { key: "workloadProfile", label: "Workload", render: (r: Report) => <div><p>{r.workloadProfile}</p><p className="text-xs text-slate-400">{r.deploymentConfig}</p></div> },
            { key: "virtualUsers", label: "Virtual users", align: "right" },
            { key: "measuredActiveUsers", label: "Measured students", align: "right", render: (r: Report) => nf(r.measuredActiveUsers) },
            { key: "requestRate", label: "Req/s", align: "right" },
            { key: "p50Ms", label: "P50", align: "right", render: (r: Report) => ms(r.p50Ms) },
            { key: "p95Ms", label: "P95", align: "right", render: (r: Report) => ms(r.p95Ms) },
            { key: "p99Ms", label: "P99", align: "right", render: (r: Report) => ms(r.p99Ms) },
            { key: "errorRatePct", label: "Errors", align: "right", render: (r: Report) => `${r.errorRatePct}%` },
            { key: "durationSec", label: "Duration", align: "right", render: (r: Report) => `${Math.round(r.durationSec / 60)} min` },
            { key: "thresholdsPassed", label: "Result", render: (r: Report) => <Pill tone={r.thresholdsPassed ? "green" : "red"}>{r.thresholdsPassed ? "passed" : "failed"}</Pill> },
            { key: "bottlenecks", label: "Bottlenecks", render: (r: Report) => (r.bottlenecks.length ? r.bottlenecks.join("; ") : "-") },
          ]}
          rows={d.data?.reports ?? []}
        />
      </Panel>

      <Panel className="mt-4" title="Add a test result" hint="Paste the JSON printed by tests/load/tools/report.mjs">
        <button type="button" className="mb-3 text-xs font-semibold text-indigo-700 hover:underline" onClick={() => { setOpen(!open); if (!json) setJson(SAMPLE); }} aria-expanded={open}>{open ? "Hide form" : "Show form"}</button>
        {open && (
          <div>
            <label htmlFor="cap-json" className="sr-only">Report JSON</label>
            <textarea id="cap-json" value={json} onChange={(e) => setJson(e.target.value)} rows={14} className="input font-mono text-xs" spellCheck={false} />
            <div className="mt-3 flex items-center gap-3"><button type="button" className="btn-primary text-sm" onClick={() => void submit()}>Save report</button>{msg && <span role="status" className={`text-sm ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</span>}</div>
          </div>
        )}
      </Panel>
      <div className="mt-4"><DefinitionNote>Measured students come from the platform's own presence snapshots during the test window, not from the load generator's virtual-user count. Reports from a local machine are stored but never produce a capacity figure.</DefinitionNote></div>
    </AppPageShell>
  );
}
