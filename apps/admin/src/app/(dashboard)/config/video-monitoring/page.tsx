"use client";
import { useEffect, useMemo, useState } from "react";
import { Save } from "lucide-react";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { useAdminUser } from "@/contexts/AdminUserContext";
import { ErrorNote, SectionTitle, Spinner } from "@/components/video-intelligence/shared";

type RuleKey = "REPLAY" | "DEVICES" | "CONCURRENT" | "NETWORK" | "COURSE_REPLAY";
interface Settings {
  enabled: boolean;
  fullViewThreshold: number;
  heatmapBucketSeconds: number;
  replayThreshold: number;
  replayWindowDays: number;
  maxDistinctDevices: number;
  deviceWindowHours: number;
  concurrentPolicy: "DETECT_ONLY" | "SINGLE_STREAM";
  concurrentGraceSeconds: number;
  concurrentWindowHours: number;
  networkChangeThreshold: number;
  networkWindowHours: number;
  courseReplayMinVideos: number;
  courseReplayViewsPerVideo: number;
  courseReplayWindowDays: number;
  weights: Record<RuleKey, number>;
  rulesEnabled: Record<RuleKey, boolean>;
  mediumThreshold: number;
  highThreshold: number;
  notificationRoles: string[];
  notificationUserIds: string[];
  notificationCooldownMinutes: number;
  alertSuppressionDays: number;
  retentionDays: number;
  aggregationIntervalMinutes: number;
  flushIntervalSeconds: number;
  ruleVersion: number;
}

const RULES: Array<{ key: RuleKey; title: string; description: string }> = [
  { key: "REPLAY", title: "A. Excessive full-video replays", description: "A student fully watches the same video many times. Low severity on its own: this is normal revision." },
  { key: "DEVICES", title: "B. Multiple devices", description: "Several distinct devices play video in a short period. Never suspends anyone." },
  { key: "CONCURRENT", title: "C. Concurrent playback", description: "Two different devices play at the same time. The strongest signal." },
  { key: "NETWORK", title: "D. Unusual network changes", description: "Supporting evidence only. It adds points only when another signal is present." },
  { key: "COURSE_REPLAY", title: "E. Course-wide rewatching", description: "Many lessons in a course are each fully watched several times." },
];

function NumberField({ label, value, onChange, min, max, step = 1, suffix, disabled, hint }: {
  label: string; value: number; onChange: (n: number) => void; min: number; max: number; step?: number; suffix?: string; disabled: boolean; hint?: string;
}) {
  const id = label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-semibold text-slate-600">{label}</label>
      <div className="flex items-center gap-2">
        <input id={id} type="number" value={Number.isFinite(value) ? value : ""} min={min} max={max} step={step} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} className="input !py-2 text-sm" />
        {suffix && <span className="shrink-0 text-xs text-slate-500">{suffix}</span>}
      </div>
      {hint && <p className="mt-1 text-[11px] text-slate-400">{hint}</p>}
    </div>
  );
}

function Toggle({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled: boolean }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500" />
      {label}
    </label>
  );
}

export default function VideoMonitoringSettingsPage() {
  const me = useAdminUser();
  const canEdit = me.roles.includes(ROLE.SUPER_ADMIN);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [form, setForm] = useState<Settings | null>(null);
  const [userIdsText, setUserIdsText] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    api<Settings>("/api/admin/video-monitoring/settings").then((r) => {
      if (r.success && r.data) {
        setSaved(r.data);
        setForm(r.data);
        setUserIdsText(r.data.notificationUserIds.join(", "));
      } else setMessage({ type: "err", text: r.message ?? "Could not load settings." });
      setLoading(false);
    });
  }, []);

  const changed = useMemo(() => {
    if (!saved || !form) return {} as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(form) as Array<keyof Settings>) {
      if (key === "ruleVersion") continue;
      if (JSON.stringify(form[key]) !== JSON.stringify(saved[key])) out[key] = form[key];
    }
    return out;
  }, [saved, form]);
  const dirty = Object.keys(changed).length > 0;

  function set<K extends keyof Settings>(key: K, value: Settings[K]) {
    setForm((f) => (f ? { ...f, [key]: value } : f));
  }
  function setRule<K extends "weights" | "rulesEnabled">(group: K, rule: RuleKey, value: Settings[K][RuleKey]) {
    setForm((f) => (f ? { ...f, [group]: { ...f[group], [rule]: value } } : f));
  }

  async function save() {
    if (!form || !dirty) return;
    const payload: Record<string, unknown> = { ...changed };
    const ids = userIdsText.split(/[\s,]+/).filter(Boolean);
    if (JSON.stringify(ids) !== JSON.stringify(saved?.notificationUserIds)) payload.notificationUserIds = ids;
    if (Object.values(payload).some((v) => typeof v === "number" && Number.isNaN(v))) {
      setMessage({ type: "err", text: "Fill in every number field before saving." });
      return;
    }
    setSaving(true);
    setMessage(null);
    const r = await api<Settings>("/api/admin/video-monitoring/settings", { method: "PATCH", body: JSON.stringify(payload) });
    setSaving(false);
    if (r.success && r.data) {
      setSaved(r.data);
      setForm(r.data);
      setUserIdsText(r.data.notificationUserIds.join(", "));
      setMessage({ type: "ok", text: "Settings saved. New rule version applies to the next evaluation." });
    } else setMessage({ type: "err", text: r.message ?? "Settings could not be saved." });
  }

  const ro = !canEdit;

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN]} fallbackHref="/dashboard" />
      <PageHeader
        title="Video Monitoring & Security"
        subtitle={canEdit ? "Thresholds, scoring and notifications for video analytics. Changes apply without a deploy." : "Read-only. Only a Super Admin can change these settings."}
        actions={
          canEdit && (
            <button type="button" className="btn-primary inline-flex items-center gap-2 text-sm" onClick={() => void save()} disabled={saving || !dirty}>
              <Save className="h-4 w-4" aria-hidden /> {saving ? "Saving..." : "Save changes"}
            </button>
          )
        }
      />

      {loading ? (
        <Spinner />
      ) : !form ? (
        <div className="mt-6"><ErrorNote message={message?.text ?? "Could not load settings."} /></div>
      ) : (
        <div className="mt-6 space-y-6">
          {message && (message.type === "err" ? <ErrorNote message={message.text} /> : <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800">{message.text}</div>)}
          <p className="text-xs text-slate-500">Rule version {saved?.ruleVersion}. Each risk evaluation records the version it used.</p>

          <DataPanel className="space-y-4 p-5">
            <SectionTitle>General</SectionTitle>
            <Toggle label="Video analytics enabled" checked={form.enabled} onChange={(v) => set("enabled", v)} disabled={ro} />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <NumberField label="Full-view threshold" value={form.fullViewThreshold} onChange={(n) => set("fullViewThreshold", n)} min={0.5} max={1} step={0.01} disabled={ro} hint="Share of the unique timeline watched in one session (0.9 = 90%)" />
              <NumberField label="Heatmap segment size" value={form.heatmapBucketSeconds} onChange={(n) => set("heatmapBucketSeconds", n)} min={2} max={60} suffix="seconds" disabled={ro} hint="Applies to videos first watched after the change" />
              <NumberField label="Telemetry interval" value={form.flushIntervalSeconds} onChange={(n) => set("flushIntervalSeconds", n)} min={10} max={60} suffix="seconds" disabled={ro} />
              <NumberField label="Aggregation schedule" value={form.aggregationIntervalMinutes} onChange={(n) => set("aggregationIntervalMinutes", n)} min={5} max={1440} suffix="minutes" disabled={ro} hint="How often risk is re-evaluated and old data is cleaned" />
            </div>
          </DataPanel>

          {RULES.map((rule) => (
            <DataPanel key={rule.key} className="space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <SectionTitle hint={rule.description}>{rule.title}</SectionTitle>
                </div>
                <Toggle label="Rule enabled" checked={form.rulesEnabled[rule.key]} onChange={(v) => setRule("rulesEnabled", rule.key, v)} disabled={ro} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <NumberField label="Risk points" value={form.weights[rule.key]} onChange={(n) => setRule("weights", rule.key, n)} min={0} max={100} disabled={ro} />
                {rule.key === "REPLAY" && (<>
                  <NumberField label="Full views to flag" value={form.replayThreshold} onChange={(n) => set("replayThreshold", n)} min={2} max={100} disabled={ro} />
                  <NumberField label="Observation window" value={form.replayWindowDays} onChange={(n) => set("replayWindowDays", n)} min={1} max={90} suffix="days" disabled={ro} />
                </>)}
                {rule.key === "DEVICES" && (<>
                  <NumberField label="Distinct devices to flag" value={form.maxDistinctDevices} onChange={(n) => set("maxDistinctDevices", n)} min={2} max={20} disabled={ro} />
                  <NumberField label="Observation window" value={form.deviceWindowHours} onChange={(n) => set("deviceWindowHours", n)} min={1} max={720} suffix="hours" disabled={ro} />
                </>)}
                {rule.key === "CONCURRENT" && (<>
                  <NumberField label="Grace period" value={form.concurrentGraceSeconds} onChange={(n) => set("concurrentGraceSeconds", n)} min={5} max={600} suffix="seconds" disabled={ro} hint="Overlap shorter than this is ignored" />
                  <NumberField label="Observation window" value={form.concurrentWindowHours} onChange={(n) => set("concurrentWindowHours", n)} min={1} max={720} suffix="hours" disabled={ro} />
                  <div>
                    <label htmlFor="policy" className="mb-1 block text-xs font-semibold text-slate-600">Playback policy</label>
                    <select id="policy" value={form.concurrentPolicy} disabled={ro} onChange={(e) => set("concurrentPolicy", e.target.value as Settings["concurrentPolicy"])} className="input !py-2 text-sm">
                      <option value="DETECT_ONLY">Detect and alert only</option>
                      <option value="SINGLE_STREAM">One active stream per student</option>
                    </select>
                    <p className="mt-1 text-[11px] text-slate-400">With one stream, a second device is told to stop while the first is playing.</p>
                  </div>
                </>)}
                {rule.key === "NETWORK" && (<>
                  <NumberField label="Distinct networks to flag" value={form.networkChangeThreshold} onChange={(n) => set("networkChangeThreshold", n)} min={2} max={20} disabled={ro} />
                  <NumberField label="Observation window" value={form.networkWindowHours} onChange={(n) => set("networkWindowHours", n)} min={1} max={720} suffix="hours" disabled={ro} />
                </>)}
                {rule.key === "COURSE_REPLAY" && (<>
                  <NumberField label="Lessons replayed" value={form.courseReplayMinVideos} onChange={(n) => set("courseReplayMinVideos", n)} min={2} max={100} disabled={ro} />
                  <NumberField label="Full views per lesson" value={form.courseReplayViewsPerVideo} onChange={(n) => set("courseReplayViewsPerVideo", n)} min={2} max={50} disabled={ro} />
                  <NumberField label="Observation window" value={form.courseReplayWindowDays} onChange={(n) => set("courseReplayWindowDays", n)} min={1} max={180} suffix="days" disabled={ro} />
                </>)}
              </div>
            </DataPanel>
          ))}

          <DataPanel className="space-y-4 p-5">
            <SectionTitle hint="Initial defaults are not validated fraud probabilities. Tune them to your students.">Risk levels</SectionTitle>
            <div className="grid gap-4 sm:grid-cols-3">
              <NumberField label="Medium starts at" value={form.mediumThreshold} onChange={(n) => set("mediumThreshold", n)} min={1} max={99} disabled={ro} hint="Below this is Low" />
              <NumberField label="High starts at" value={form.highThreshold} onChange={(n) => set("highThreshold", n)} min={2} max={100} disabled={ro} />
              <NumberField label="Suppress repeat alerts" value={form.alertSuppressionDays} onChange={(n) => set("alertSuppressionDays", n)} min={0} max={90} suffix="days" disabled={ro} hint="After an alert is closed, the same signals will not re-alert for this long" />
            </div>
          </DataPanel>

          <DataPanel className="space-y-4 p-5">
            <SectionTitle hint="Medium and High alerts create an in-app notification. Low alerts go to the review queue only.">Notifications</SectionTitle>
            <fieldset className="flex flex-wrap gap-4" disabled={ro}>
              <legend className="sr-only">Notification recipients by role</legend>
              {["SUPER_ADMIN", "ADMIN"].map((role) => (
                <Toggle
                  key={role}
                  label={role === "SUPER_ADMIN" ? "All Super Admins" : "All Admins"}
                  checked={form.notificationRoles.includes(role)}
                  disabled={ro}
                  onChange={(v) => set("notificationRoles", v ? [...form.notificationRoles, role] : form.notificationRoles.filter((r) => r !== role))}
                />
              ))}
            </fieldset>
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField label="Notification cooldown" value={form.notificationCooldownMinutes} onChange={(n) => set("notificationCooldownMinutes", n)} min={1} max={10080} suffix="minutes" disabled={ro} hint="Stops repeat notifications for the same ongoing incident. A higher severity always notifies." />
              <div>
                <label htmlFor="extra-recipients" className="mb-1 block text-xs font-semibold text-slate-600">Extra recipient user IDs</label>
                <input id="extra-recipients" value={userIdsText} disabled={ro} onChange={(e) => setUserIdsText(e.target.value)} placeholder="Comma separated user IDs (optional)" className="input !py-2 font-mono text-xs" />
              </div>
            </div>
          </DataPanel>

          <DataPanel className="space-y-4 p-5">
            <SectionTitle hint="Raw playback sessions, device records and closed-alert evidence are deleted after this period. Aggregated analytics are kept.">Data retention and privacy</SectionTitle>
            <div className="max-w-xs">
              <NumberField label="Event retention" value={form.retentionDays} onChange={(n) => set("retentionDays", n)} min={30} max={1095} suffix="days" disabled={ro} />
            </div>
            <p className="text-xs text-slate-500">Students see a notice under protected videos. Only a coarse network (IPv4 /24) and a random per-browser identifier are stored, never the full IP or a hardware fingerprint.</p>
          </DataPanel>
        </div>
      )}
    </AppPageShell>
  );
}
