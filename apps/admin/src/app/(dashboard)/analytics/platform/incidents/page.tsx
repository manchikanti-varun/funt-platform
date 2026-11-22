"use client";
import { useState } from "react";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, useAppDialog } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { DefinitionNote, Freshness, Panel, Pill } from "@/components/analytics/ui";
import { useApi } from "@/lib/analytics";

interface Incident {
  incidentId: string; key: string; title: string; severity: "WARNING" | "HIGH" | "CRITICAL"; status: "OPEN" | "ACKNOWLEDGED" | "RESOLVED"; active: boolean;
  openedAt: string; lastSeenAt: string; resolvedAt?: string; resolvedBy?: string; autoResolved?: boolean; occurrences: number; details?: { message?: string };
  events: Array<{ at: string; by: string; action: string; note?: string }>;
}
interface List { docs: Incident[]; total: number; page: number; totalPages: number }

const TABS = ["ACTIVE", "OPEN", "ACKNOWLEDGED", "RESOLVED", "ALL"] as const;
const sevTone = (s: Incident["severity"]) => (s === "CRITICAL" ? "red" : s === "HIGH" ? "red" : "amber");
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString() : "-");

export default function IncidentsPage() {
  const dialog = useAppDialog();
  const [status, setStatus] = useState<(typeof TABS)[number]>("ACTIVE");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const list = useApi<List>(`/api/admin/analytics/platform/incidents?status=${status}&page=${page}&limit=20`, { refreshMs: 30_000 });

  async function act(id: string, action: "acknowledge" | "resolve") {
    setError("");
    const note = await dialog.prompt({ title: action === "resolve" ? "Resolve incident" : "Acknowledge incident", label: action === "resolve" ? "What was done? (required)" : "Note (optional)", optional: action === "acknowledge", confirmLabel: action === "resolve" ? "Resolve" : "Acknowledge" });
    if (note === null || (action === "resolve" && note.trim().length < 3)) return;
    const r = await api(`/api/admin/analytics/platform/incidents/${id}/${action}`, { method: "POST", body: JSON.stringify(note.trim() ? { note: note.trim() } : {}) });
    if (!r.success) setError(r.message ?? "The action could not be completed.");
    list.reload();
  }

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN]} fallbackHref="/dashboard" />
      <PageHeader title="Platform incidents" subtitle="Alerts opened by the monitoring checks. One incident per ongoing problem; it recovers by itself after consecutive healthy checks." actions={<Freshness at={list.refreshedAt} refreshing={list.refreshing} />} />
      <div className="mt-4 flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-1 w-fit" role="tablist" aria-label="Incident status">
        {TABS.map((t) => (
          <button key={t} role="tab" aria-selected={status === t} type="button" onClick={() => { setStatus(t); setPage(1); }} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${status === t ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}>{t === "ACTIVE" ? "Active" : t.charAt(0) + t.slice(1).toLowerCase()}</button>
        ))}
      </div>
      {error && <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      <Panel className="mt-4" title="Incidents" loading={list.loading} error={list.error} empty={!list.data?.docs.length} emptyText={status === "ACTIVE" ? "No active incidents. All monitored checks are healthy." : "No incidents match."}>
        <ul className="divide-y divide-slate-100">
          {list.data?.docs.map((i) => (
            <li key={i.incidentId} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Pill tone={sevTone(i.severity)}>{i.severity}</Pill>
                  <Pill tone={i.status === "RESOLVED" ? "green" : i.status === "ACKNOWLEDGED" ? "indigo" : "red"}>{i.status.toLowerCase()}</Pill>
                  <span className="font-medium text-slate-800">{i.title}</span>
                  <span className="font-mono text-xs text-slate-400">{i.incidentId}</span>
                </div>
                <div className="flex items-center gap-2">
                  {i.status === "OPEN" && <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" onClick={() => void act(i.incidentId, "acknowledge")}>Acknowledge</button>}
                  {i.active && <button type="button" className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => void act(i.incidentId, "resolve")}>Resolve</button>}
                  <button type="button" className="text-xs font-semibold text-indigo-700 hover:underline" aria-expanded={open === i.incidentId} onClick={() => setOpen(open === i.incidentId ? null : i.incidentId)}>{open === i.incidentId ? "Hide" : "History"}</button>
                </div>
              </div>
              <p className="mt-1 text-sm text-slate-600">{i.details?.message}</p>
              <p className="mt-0.5 text-xs text-slate-400">Opened {when(i.openedAt)} / last seen {when(i.lastSeenAt)} / {i.occurrences} check{i.occurrences === 1 ? "" : "s"}{i.resolvedAt ? ` / resolved ${when(i.resolvedAt)} by ${i.autoResolved ? "recovery" : i.resolvedBy}` : ""}</p>
              {open === i.incidentId && (
                <ol className="mt-2 space-y-1 border-l-2 border-slate-200 pl-3 text-sm">
                  {i.events.map((e, n) => <li key={n}><span className="font-medium text-slate-700">{e.action.replace("_", " ").toLowerCase()}</span> <span className="text-slate-500">{e.note}</span> <span className="text-xs text-slate-400">{when(e.at)} / {e.by === "system" ? "system" : "admin"}</span></li>)}
                </ol>
              )}
            </li>
          ))}
        </ul>
        {list.data && list.data.totalPages > 1 && (
          <div className="mt-3 flex items-center justify-end gap-2 text-sm text-slate-600">
            <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
            <span>Page {list.data.page} of {list.data.totalPages}</span>
            <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={page >= list.data.totalPages} onClick={() => setPage(page + 1)}>Next</button>
          </div>
        )}
      </Panel>
      <div className="mt-4"><DefinitionNote>Notifications go to active Super Admins, with a cooldown, and again only when severity increases or the incident recovers. A manual resolve pauses re-opening of the same check for a short time. A completely unreachable backend cannot report itself: use an external uptime probe on GET /health/deep.</DefinitionNote></div>
    </AppPageShell>
  );
}
