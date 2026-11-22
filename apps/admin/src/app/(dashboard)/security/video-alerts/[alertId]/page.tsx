"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel, useAppDialog } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { useAdminUser } from "@/contexts/AdminUserContext";
import { ErrorNote, RiskBadge, SectionTitle, SignalList, Spinner, StatusBadge, type Signal } from "@/components/video-intelligence/shared";
import { fmtDateTime } from "@/lib/videoIntelligence";

interface Alert {
  alertId: string;
  studentId: string;
  studentName?: string;
  studentFuntId?: string;
  category: string;
  courseId?: string;
  moduleId?: string;
  severity: string;
  riskScore: number;
  peakScore: number;
  ruleVersion: number;
  status: string;
  active: boolean;
  assignedTo?: string;
  assignedToName?: string;
  detectedAt: string;
  lastSeenAt: string;
  closedAt?: string;
  closeReason?: string;
  signals: Signal[];
  videoTitles: Record<string, string>;
  history: Array<{ at: string; byName?: string; by: string; action: string; fromStatus?: string; toStatus?: string; note?: string; riskScore?: number }>;
}

const ACTION_LABEL: Record<string, string> = {
  CREATED: "Alert created",
  ESCALATED: "Severity increased",
  EVIDENCE_UPDATED: "Evidence updated",
  STATUS_CHANGED: "Status changed",
  NOTE: "Note",
  ASSIGNED: "Assignment",
};

export default function VideoAlertDetailPage() {
  const { alertId } = useParams<{ alertId: string }>();
  const me = useAdminUser();
  const dialog = useAppDialog();
  const [alert, setAlert] = useState<Alert | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async () => {
    const r = await api<Alert>(`/api/admin/security/video-alerts/${alertId}`);
    if (r.success && r.data) setAlert(r.data);
    else setError(r.message ?? "Could not load this alert.");
    setLoading(false);
  }, [alertId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function patch(body: Record<string, unknown>): Promise<boolean> {
    setBusy(true);
    setActionError("");
    const r = await api<Alert>(`/api/admin/security/video-alerts/${alertId}`, { method: "PATCH", body: JSON.stringify(body) });
    setBusy(false);
    if (r.success && r.data) {
      setAlert(r.data);
      return true;
    }
    setActionError(r.message ?? "The change could not be saved.");
    return false;
  }

  async function closeWith(status: "RESOLVED" | "FALSE_POSITIVE" | "DISMISSED", title: string, label: string) {
    const reason = await dialog.prompt({ title, label, confirmLabel: title });
    if (!reason || reason.trim().length < 3) return;
    await patch({ status, reason: reason.trim() });
  }

  async function addNote() {
    if (!note.trim()) return;
    if (await patch({ note: note.trim() })) setNote("");
  }

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN]} fallbackHref="/dashboard" />
      <PageHeader title={alert ? `Alert ${alert.alertId}` : "Alert"} subtitle="Review the evidence before taking any action." backHref="/security/video-alerts" backLabel="Alerts" />

      {loading ? (
        <Spinner />
      ) : error ? (
        <div className="mt-6"><ErrorNote message={error} /></div>
      ) : alert ? (
        <div className="mt-6 grid gap-6 lg:grid-cols-3">
          <div className="space-y-6 lg:col-span-2">
            <DataPanel className="p-5">
              <div className="flex flex-wrap items-center gap-3">
                <RiskBadge level={alert.severity} score={alert.riskScore} />
                <StatusBadge status={alert.status} />
                <span className="text-xs text-slate-400">Peak score {alert.peakScore} / rule version {alert.ruleVersion}</span>
              </div>
              <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-xs uppercase tracking-wider text-slate-500">Student</dt>
                  <dd className="font-medium text-slate-800">
                    <Link href={`/video-intelligence/students/${alert.studentId}?range=30d`} className="text-indigo-700 hover:underline">{alert.studentName ?? "Unknown"}</Link>{" "}
                    <span className="font-mono text-xs text-slate-400">{alert.studentFuntId}</span>
                  </dd>
                </div>
                {(alert.moduleId || alert.courseId) && (
                  <div>
                    <dt className="text-xs uppercase tracking-wider text-slate-500">Course / video context</dt>
                    <dd className="text-slate-800">
                      {alert.courseId && <Link href={`/video-intelligence/courses/${encodeURIComponent(alert.courseId)}`} className="text-indigo-700 hover:underline">Course {alert.courseId}</Link>}
                      {alert.moduleId && <> / <Link href={`/video-intelligence/lessons/${alert.moduleId}`} className="text-indigo-700 hover:underline">{alert.videoTitles[alert.moduleId] ?? "Lesson"}</Link></>}
                    </dd>
                  </div>
                )}
                <div><dt className="text-xs uppercase tracking-wider text-slate-500">Category</dt><dd className="text-slate-800">{alert.category === "ACCOUNT_ACTIVITY" ? "Account activity" : "Engagement anomaly"}</dd></div>
                <div><dt className="text-xs uppercase tracking-wider text-slate-500">Detected</dt><dd className="text-slate-800">{fmtDateTime(alert.detectedAt)}</dd></div>
                <div><dt className="text-xs uppercase tracking-wider text-slate-500">Last seen</dt><dd className="text-slate-800">{fmtDateTime(alert.lastSeenAt)}</dd></div>
                <div><dt className="text-xs uppercase tracking-wider text-slate-500">Reviewer</dt><dd className="text-slate-800">{alert.assignedToName ?? "Unassigned"}</dd></div>
                {alert.closedAt && <div><dt className="text-xs uppercase tracking-wider text-slate-500">Closed</dt><dd className="text-slate-800">{fmtDateTime(alert.closedAt)}{alert.closeReason ? `: ${alert.closeReason}` : ""}</dd></div>}
              </dl>
            </DataPanel>

            <section>
              <SectionTitle hint="Why this alert exists. Replaying a video many times is normal learning behaviour on its own.">Triggering rules and evidence</SectionTitle>
              <SignalList signals={alert.signals} titles={alert.videoTitles} />
              {alert.signals.length === 0 && alert.closedAt && <p className="mt-2 text-xs text-slate-400">Evidence is removed from closed alerts after the retention period.</p>}
            </section>

            <section>
              <SectionTitle>Review history</SectionTitle>
              <DataPanel className="p-4">
                <ol className="space-y-3">
                  {[...alert.history].reverse().map((h, i) => (
                    <li key={i} className="border-l-2 border-slate-200 pl-3 text-sm">
                      <p className="font-medium text-slate-800">
                        {ACTION_LABEL[h.action] ?? h.action}
                        {h.action === "STATUS_CHANGED" && <span className="font-normal text-slate-600">: {h.fromStatus} to {h.toStatus}</span>}
                      </p>
                      {h.note && <p className="text-slate-600">{h.note}</p>}
                      <p className="text-xs text-slate-400">{fmtDateTime(h.at)} / {h.byName ?? (h.by === "system" ? "Rule engine" : h.by)}{h.riskScore !== undefined ? ` / score ${h.riskScore}` : ""}</p>
                    </li>
                  ))}
                </ol>
              </DataPanel>
            </section>
          </div>

          <aside className="space-y-4">
            <DataPanel className="space-y-3 p-5">
              <SectionTitle>Actions</SectionTitle>
              {actionError && <ErrorNote message={actionError} />}
              {alert.active ? (
                <>
                  {alert.status === "OPEN" && (
                    <button type="button" disabled={busy} className="btn-primary w-full text-sm" onClick={() => void patch({ status: "UNDER_REVIEW" })}>Start review</button>
                  )}
                  {alert.assignedTo !== me.id && (
                    <button type="button" disabled={busy} className="btn-secondary w-full text-sm" onClick={() => void patch({ assignedTo: me.id })}>Assign to me</button>
                  )}
                  <button type="button" disabled={busy} className="btn-secondary w-full text-sm" onClick={() => void closeWith("RESOLVED", "Resolve", "What was found and done?")}>Resolve</button>
                  <button type="button" disabled={busy} className="btn-secondary w-full text-sm" onClick={() => void closeWith("FALSE_POSITIVE", "Mark as false positive", "Why is this not account sharing?")}>Mark as false positive</button>
                  <button type="button" disabled={busy} className="btn-ghost w-full text-sm" onClick={() => void closeWith("DISMISSED", "Dismiss", "Reason for dismissing")}>Dismiss</button>
                </>
              ) : (
                <p className="text-sm text-slate-600">This alert is closed. You can still add notes.</p>
              )}
            </DataPanel>

            <DataPanel className="space-y-2 p-5">
              <SectionTitle>Internal note</SectionTitle>
              <label htmlFor="alert-note" className="sr-only">Internal note</label>
              <textarea id="alert-note" value={note} onChange={(e) => setNote(e.target.value)} rows={4} maxLength={1000} className="input text-sm" placeholder="Visible to admins only" />
              <button type="button" disabled={busy || !note.trim()} className="btn-secondary w-full text-sm" onClick={() => void addNote()}>Add note</button>
            </DataPanel>

            <p className="text-xs leading-relaxed text-slate-400">Every action here is recorded in the audit log. No account is suspended or restricted automatically.</p>
          </aside>
        </div>
      ) : null}
    </AppPageShell>
  );
}
