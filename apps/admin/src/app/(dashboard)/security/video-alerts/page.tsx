"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel, EmptyState, PageSizeSelect } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { ErrorNote, RiskBadge, Spinner, StatusBadge } from "@/components/video-intelligence/shared";
import { ALERT_STATUS_LABELS, fmtRelative, RULE_LABELS, type Paginated } from "@/lib/videoIntelligence";

interface AlertRow {
  alertId: string;
  studentId: string;
  studentName?: string;
  studentFuntId?: string;
  category: string;
  severity: string;
  riskScore: number;
  ruleIds: string[];
  status: string;
  assignedToName?: string;
  detectedAt: string;
  lastSeenAt: string;
}
type AlertList = Paginated<AlertRow> & { activeBySeverity: Record<string, number> };

const TABS = ["ACTIVE", "OPEN", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE", "DISMISSED", "ALL"] as const;
const TAB_LABEL: Record<string, string> = { ACTIVE: "Needs review", ALL: "All", ...ALERT_STATUS_LABELS };

export default function VideoAlertsPage() {
  const [status, setStatus] = useState<(typeof TABS)[number]>("ACTIVE");
  const [severity, setSeverity] = useState("");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [data, setData] = useState<AlertList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const p = new URLSearchParams({ status, page: String(page), limit: String(limit) });
    if (severity) p.set("severity", severity);
    if (q) p.set("q", q);
    const r = await api<AlertList>(`/api/admin/security/video-alerts?${p.toString()}`);
    if (r.success && r.data) setData(r.data);
    else setError(r.message ?? "Could not load alerts.");
    setLoading(false);
  }, [status, severity, q, page, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN]} fallbackHref="/dashboard" />
      <PageHeader
        title="Account Activity Alerts"
        subtitle="Signals from video playback that may need a human look. A signal is a reason to review, not proof of account sharing, and never suspends a student."
      />

      {data && (
        <div className="mt-4 flex flex-wrap gap-2 text-xs text-slate-600" aria-label="Active alerts by severity">
          <span className="rounded-full bg-red-50 px-3 py-1 font-semibold text-red-700 ring-1 ring-red-200">High {data.activeBySeverity.HIGH ?? 0}</span>
          <span className="rounded-full bg-amber-50 px-3 py-1 font-semibold text-amber-800 ring-1 ring-amber-200">Medium {data.activeBySeverity.MEDIUM ?? 0}</span>
          <span className="rounded-full bg-emerald-50 px-3 py-1 font-semibold text-emerald-700 ring-1 ring-emerald-200">Low {data.activeBySeverity.LOW ?? 0}</span>
        </div>
      )}

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-200 bg-white p-1" role="tablist" aria-label="Alert status">
          {TABS.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={status === t}
              onClick={() => { setStatus(t); setPage(1); }}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${status === t ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
            >
              {TAB_LABEL[t]}
            </button>
          ))}
        </div>
        <select aria-label="Filter by severity" value={severity} onChange={(e) => { setSeverity(e.target.value); setPage(1); }} className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm">
          <option value="">Any severity</option>
          <option value="HIGH">High</option>
          <option value="MEDIUM">Medium</option>
          <option value="LOW">Low</option>
        </select>
        <input type="search" aria-label="Search alerts" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search student, ID or alert" className="input max-w-xs text-sm" />
        <PageSizeSelect value={limit} onChange={(n) => { setLimit(n); setPage(1); }} className="ml-auto" />
      </div>

      <div className="mt-4">
        {error ? (
          <ErrorNote message={error} />
        ) : loading && !data ? (
          <Spinner />
        ) : data && data.docs.length === 0 ? (
          <EmptyState icon={<ShieldCheck className="h-8 w-8" />} title="No alerts" description={status === "ACTIVE" ? "Nothing needs review right now." : "No alerts match these filters."} />
        ) : data ? (
          <DataPanel className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
            <table className="w-full min-w-[960px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80">
                  <th className="th-compact">Alert</th><th className="th-compact">Student</th><th className="th-compact">Category</th><th className="th-compact">Severity</th>
                  <th className="th-compact">Triggered by</th><th className="th-compact">Status</th><th className="th-compact">Reviewer</th><th className="th-compact">Detected</th><th className="th-compact text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.docs.map((a) => (
                  <tr key={a.alertId} className="hover:bg-slate-50/50">
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">{a.alertId}</td>
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{a.studentName ?? "Unknown"}</p>
                      <p className="font-mono text-xs text-slate-400">{a.studentFuntId}</p>
                    </td>
                    <td className="px-4 py-3 text-slate-600">{a.category === "ACCOUNT_ACTIVITY" ? "Account activity" : "Engagement"}</td>
                    <td className="px-4 py-3"><RiskBadge level={a.severity} score={a.riskScore} /></td>
                    <td className="px-4 py-3 text-xs text-slate-600">{a.ruleIds.map((r) => RULE_LABELS[r] ?? r).join(", ")}</td>
                    <td className="px-4 py-3"><StatusBadge status={a.status} /></td>
                    <td className="px-4 py-3 text-slate-500">{a.assignedToName ?? "-"}</td>
                    <td className="px-4 py-3 text-slate-500">{fmtRelative(a.detectedAt)}</td>
                    <td className="px-4 py-3 text-right"><Link href={`/security/video-alerts/${a.alertId}`} className="text-sm font-semibold text-indigo-700 hover:underline">Review</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
              <span>{data.total.toLocaleString()} alert{data.total === 1 ? "" : "s"}</span>
              <div className="flex items-center gap-2">
                <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span>Page {data.page} of {Math.max(1, data.totalPages)}</span>
                <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </div>
          </DataPanel>
        ) : null}
      </div>
    </AppPageShell>
  );
}
