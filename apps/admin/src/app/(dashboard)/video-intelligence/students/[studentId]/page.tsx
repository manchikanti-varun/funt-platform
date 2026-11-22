"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { Heatmap } from "@/components/video-intelligence/Heatmap";
import { ErrorNote, RangeFilter, RiskBadge, SectionTitle, SignalList, Spinner, StatCard, StatusBadge, type Signal } from "@/components/video-intelligence/shared";
import {
  DEFAULT_RANGE,
  fmtDateTime,
  fmtDuration,
  fmtHours,
  fmtRelative,
  rangeQuery,
  type HeatmapData,
  type RangeKey,
  type RangeState,
} from "@/lib/videoIntelligence";

interface Detail {
  student: { id: string; name: string; funtId: string; username: string; status?: string };
  enrollments: Array<{ batchId: string; batchName: string; status: string; enrolledAt: string; courses: Array<{ courseId?: string; title?: string }> }>;
  courseSummaries: Array<{
    courseId: string; courseTitle: string; totalVideos: number; videosStarted: number; videosCompleted: number; fullViews: number; replayCount: number;
    watchHours: number; averageLessonCompletionPct: number; mostWatchedLesson: { moduleId: string; title: string; sessions: number } | null;
    lastActivityAt: string; courseCompletionPct: number;
  }>;
  videoHistory: Array<{
    moduleId: string; title: string; courseId: string; sessions: number; fullViews: number; fullReplays: number; partialViews: number; watchMinutes: number;
    uniqueCoveragePct: number; lastWatchedAt: string; repeatedSegments: Array<{ startSec: number; endSec: number; passes: number }>;
  }>;
  recentSessions: Array<{
    sessionId: string; moduleId: string; title: string; startedAt: string; endedAt: string | null; endReason: string | null; playMinutes: number; coveragePct: number;
    fullView: boolean; speedRange: number[] | null; pauses: number; seeks: number; deviceRef: string | null; deviceLabel: string | null;
  }>;
  daily: Array<{ date: string; watchMinutes: number; sessions: number }>;
  securityVisible: boolean;
  security: null | {
    risk: { score: number; level: string; signals: Signal[]; evaluatedAt: string | null; ruleVersion?: number };
    devices: Array<{ deviceRef: string; label: string; os: string; browser: string; firstSeenAt: string; lastSeenAt: string; sessionCount: number; networks: Array<{ network: string; at: string }> }>;
    alerts: Array<{ alertId: string; severity: string; status: string; riskScore: number; ruleIds: string[]; detectedAt: string; closedAt: string | null; closeReason: string | null; history: Array<{ at: string; byName?: string; action: string; note?: string; toStatus?: string; fromStatus?: string }> }>;
  };
  note: string;
}

export default function StudentVideoDetailPage() {
  const params = useParams<{ studentId: string }>();
  const studentId = params.studentId;
  const [range, setRange] = useState<RangeState>(DEFAULT_RANGE);
  const [ready, setReady] = useState(false);
  const [courseId, setCourseId] = useState("");
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [heat, setHeat] = useState<HeatmapData | null>(null);
  const [heatLoading, setHeatLoading] = useState(false);
  const [heatVideo, setHeatVideo] = useState("");

  // Pick up the range chosen on the dashboard (passed in the query string).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const r = p.get("range") as RangeKey | null;
    if (r) setRange({ range: r, from: p.get("from") ?? "", to: p.get("to") ?? "" });
    setReady(true);
  }, []);

  const customIncomplete = range.range === "custom" && (!range.from || !range.to);
  const query = rangeQuery(range);

  useEffect(() => {
    if (!ready || customIncomplete) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    const p = new URLSearchParams(query);
    if (courseId) p.set("courseId", courseId);
    api<Detail>(`/api/admin/video-analytics/students/${studentId}?${p.toString()}`).then((r) => {
      if (cancelled) return;
      if (r.success && r.data) setData(r.data);
      else setError(r.message ?? "Could not load this student.");
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [ready, customIncomplete, query, courseId, studentId]);

  async function openHeatmap(moduleId: string) {
    setHeatVideo(moduleId);
    setHeatLoading(true);
    const r = await api<HeatmapData>(`/api/admin/video-analytics/videos/${moduleId}/heatmap?studentId=${studentId}`);
    setHeat(r.success && r.data ? r.data : null);
    setHeatLoading(false);
  }

  const titles = useMemo(() => Object.fromEntries((data?.videoHistory ?? []).map((v) => [v.moduleId, v.title])), [data]);

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER]} fallbackHref="/dashboard" />
      <PageHeader
        title={data ? data.student.name : "Student video analytics"}
        subtitle={data ? `${data.student.funtId || data.student.username}` : undefined}
        backHref="/video-intelligence"
        backLabel="Video Intelligence"
        actions={<RangeFilter value={range} onChange={setRange} />}
      />

      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <div className="mt-6"><ErrorNote message={error} /></div>
      ) : data ? (
        <div className={`mt-6 space-y-8 ${loading ? "opacity-60" : ""}`}>
          {/* 1-2. Student and enrollment */}
          <DataPanel className="p-5">
            <SectionTitle>Student and enrollment</SectionTitle>
            <dl className="grid gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-xs uppercase tracking-wider text-slate-500">Name</dt><dd className="font-medium text-slate-800">{data.student.name}</dd></div>
              <div><dt className="text-xs uppercase tracking-wider text-slate-500">Student ID</dt><dd className="font-mono text-slate-800">{data.student.funtId || "-"}</dd></div>
              <div><dt className="text-xs uppercase tracking-wider text-slate-500">Account status</dt><dd className="text-slate-800">{data.student.status ?? "-"}</dd></div>
            </dl>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <thead><tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500"><th className="py-2 pr-3 font-semibold">Batch</th><th className="py-2 pr-3 font-semibold">Courses</th><th className="py-2 pr-3 font-semibold">Status</th><th className="py-2 font-semibold">Enrolled</th></tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {data.enrollments.length === 0 ? (
                    <tr><td className="py-3 text-slate-500" colSpan={4}>No enrollments in your scope.</td></tr>
                  ) : data.enrollments.map((e) => (
                    <tr key={e.batchId}>
                      <td className="py-2 pr-3 font-medium text-slate-800">{e.batchName}</td>
                      <td className="py-2 pr-3 text-slate-600">{e.courses.map((c) => c.title).filter(Boolean).join(", ") || "-"}</td>
                      <td className="py-2 pr-3">{e.status}</td>
                      <td className="py-2 text-slate-500">{fmtDateTime(e.enrolledAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataPanel>

          {/* 3. Engagement summary */}
          <section>
            <SectionTitle hint="Follows the selected date range">Course engagement</SectionTitle>
            {data.courseSummaries.length === 0 ? (
              <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">No video activity in this period.</p>
            ) : (
              <div className="space-y-4">
                {data.courseSummaries.map((c) => (
                  <DataPanel key={c.courseId} className="p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-semibold text-slate-800"><Link href={`/video-intelligence/courses/${encodeURIComponent(c.courseId)}`} className="hover:text-indigo-700 hover:underline">{c.courseTitle}</Link></h3>
                      <button type="button" className="text-xs font-semibold text-indigo-700 hover:underline" onClick={() => setCourseId(courseId === c.courseId ? "" : c.courseId)}>
                        {courseId === c.courseId ? "Show all courses" : "Filter to this course"}
                      </button>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
                      <StatCard label="Videos in course" value={c.totalVideos} />
                      <StatCard label="Started" value={c.videosStarted} />
                      <StatCard label="Completed" value={c.videosCompleted} />
                      <StatCard label="Full views" value={c.fullViews} />
                      <StatCard label="Replays" value={c.replayCount} />
                      <StatCard label="Watch time" value={fmtHours(c.watchHours)} />
                      <StatCard label="Avg. lesson completion" value={`${c.averageLessonCompletionPct}%`} />
                      <StatCard label="Course completion" value={`${c.courseCompletionPct}%`} />
                      <StatCard label="Last activity" value={<span className="text-base">{fmtRelative(c.lastActivityAt)}</span>} />
                    </div>
                    {c.mostWatchedLesson && <p className="mt-3 text-sm text-slate-600">Most watched lesson: <span className="font-medium">{c.mostWatchedLesson.title}</span> ({c.mostWatchedLesson.sessions} sessions)</p>}
                  </DataPanel>
                ))}
              </div>
            )}
          </section>

          <DataPanel className="p-5">
            <SectionTitle hint="Minutes of actual playback per day (IST)">Watch time trend</SectionTitle>
            {data.daily.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No playback in this period.</p>
            ) : (
              <div className="h-56" role="img" aria-label="Watch minutes per day">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data.daily} margin={{ left: -16, right: 8, top: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(v) => [`${v} min`, "Watch time"]} />
                    <Line type="monotone" dataKey="watchMinutes" stroke="#4f46e5" strokeWidth={2} dot={false} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </DataPanel>

          {/* 4-6. Watch history, replays, heatmaps */}
          <section>
            <SectionTitle hint="Lifetime figures per lesson. Open a heatmap to see which parts were watched or rewatched.">Video watch history</SectionTitle>
            <DataPanel className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80">
                    <th className="th-compact">Lesson</th><th className="th-compact">Sessions</th><th className="th-compact">Full views</th><th className="th-compact">Full replays</th>
                    <th className="th-compact">Partial views</th><th className="th-compact">Coverage</th><th className="th-compact">Watch time</th><th className="th-compact">Last watched</th><th className="th-compact text-right">Heatmap</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.videoHistory.length === 0 ? (
                    <tr><td className="px-4 py-6 text-center text-slate-500" colSpan={9}>No videos watched.</td></tr>
                  ) : data.videoHistory.map((v) => (
                    <tr key={v.moduleId} className="hover:bg-slate-50/50">
                      <td className="px-4 py-3">
                        <Link href={`/video-intelligence/lessons/${v.moduleId}`} className="font-medium text-indigo-700 hover:underline">{v.title}</Link>
                        {v.repeatedSegments.length > 0 && (
                          <p className="text-xs text-slate-400">Rewatched: {v.repeatedSegments.map((s) => `${fmtDuration(s.startSec)}-${fmtDuration(s.endSec)} (${s.passes}x)`).join(", ")}</p>
                        )}
                      </td>
                      <td className="px-4 py-3">{v.sessions}</td>
                      <td className="px-4 py-3">{v.fullViews}</td>
                      <td className="px-4 py-3">{v.fullReplays}</td>
                      <td className="px-4 py-3">{v.partialViews}</td>
                      <td className="px-4 py-3">{v.uniqueCoveragePct}%</td>
                      <td className="px-4 py-3">{v.watchMinutes} min</td>
                      <td className="px-4 py-3 text-slate-500">{fmtRelative(v.lastWatchedAt)}</td>
                      <td className="px-4 py-3 text-right">
                        <button type="button" className="text-sm font-semibold text-indigo-700 hover:underline" onClick={() => void openHeatmap(v.moduleId)} aria-expanded={heatVideo === v.moduleId}>
                          {heatVideo === v.moduleId ? "Refresh" : "View"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataPanel>
            {heatVideo && (
              <DataPanel className="mt-4 p-5">
                <SectionTitle>{heat?.title ?? titles[heatVideo] ?? "Heatmap"} (this student)</SectionTitle>
                {heatLoading ? <Spinner /> : heat ? <Heatmap data={heat} /> : <ErrorNote message="Could not load the heatmap." />}
              </DataPanel>
            )}
          </section>

          {/* 7. Sessions and devices */}
          <section>
            <SectionTitle hint="Most recent playback sessions">Session activity</SectionTitle>
            <DataPanel className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80">
                    <th className="th-compact">Lesson</th><th className="th-compact">Started</th><th className="th-compact">Played</th><th className="th-compact">Coverage</th>
                    <th className="th-compact">Speed</th><th className="th-compact">Pauses / seeks</th>{data.securityVisible && <th className="th-compact">Device</th>}<th className="th-compact">Result</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.recentSessions.length === 0 ? (
                    <tr><td className="px-4 py-6 text-center text-slate-500" colSpan={8}>No sessions in this period.</td></tr>
                  ) : data.recentSessions.map((s) => (
                    <tr key={s.sessionId}>
                      <td className="px-4 py-2.5 font-medium text-slate-800">{s.title}</td>
                      <td className="px-4 py-2.5 text-slate-500">{fmtDateTime(s.startedAt)}</td>
                      <td className="px-4 py-2.5">{s.playMinutes} min</td>
                      <td className="px-4 py-2.5">{s.coveragePct}%</td>
                      <td className="px-4 py-2.5">{s.speedRange ? (s.speedRange[0] === s.speedRange[1] ? `${s.speedRange[0]}x` : `${s.speedRange[0]}x-${s.speedRange[1]}x`) : "-"}</td>
                      <td className="px-4 py-2.5">{s.pauses} / {s.seeks}</td>
                      {data.securityVisible && <td className="px-4 py-2.5 text-slate-600">{s.deviceLabel} <span className="font-mono text-xs text-slate-400">{s.deviceRef}</span></td>}
                      <td className="px-4 py-2.5">{s.fullView ? <span className="badge-success">Full view</span> : <span className="text-slate-500">Partial</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataPanel>
          </section>

          {/* 8-10. Security */}
          {data.securityVisible && data.security ? (
            <>
              <section>
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <SectionTitle hint="A score is a prompt for review, never proof of account sharing">Risk signals and evidence</SectionTitle>
                  <RiskBadge level={data.security.risk.level} score={data.security.risk.score} />
                  {data.security.risk.evaluatedAt && <span className="text-xs text-slate-400">Evaluated {fmtRelative(data.security.risk.evaluatedAt)}</span>}
                </div>
                <SignalList signals={data.security.risk.signals} titles={titles} />
              </section>

              <section>
                <SectionTitle hint="Random per-browser identifiers, not hardware fingerprints">Devices</SectionTitle>
                <DataPanel className="overflow-x-auto">
                  <table className="w-full min-w-[700px] text-sm">
                    <thead><tr className="border-b border-slate-200 bg-slate-50/80"><th className="th-compact">Device</th><th className="th-compact">Reference</th><th className="th-compact">First seen</th><th className="th-compact">Last seen</th><th className="th-compact">Sessions</th><th className="th-compact">Recent networks</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.security.devices.length === 0 ? (
                        <tr><td className="px-4 py-6 text-center text-slate-500" colSpan={6}>No devices recorded.</td></tr>
                      ) : data.security.devices.map((d) => (
                        <tr key={d.deviceRef}>
                          <td className="px-4 py-2.5 font-medium text-slate-800">{d.label || `${d.os} ${d.browser}`}</td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{d.deviceRef}</td>
                          <td className="px-4 py-2.5 text-slate-500">{fmtDateTime(d.firstSeenAt)}</td>
                          <td className="px-4 py-2.5 text-slate-500">{fmtDateTime(d.lastSeenAt)}</td>
                          <td className="px-4 py-2.5">{d.sessionCount}</td>
                          <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{d.networks.map((n) => n.network).filter((v, i, a) => a.indexOf(v) === i).join(", ") || "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </DataPanel>
              </section>

              <section>
                <SectionTitle>Security alert history and admin reviews</SectionTitle>
                {data.security.alerts.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">No alerts for this student.</p>
                ) : (
                  <div className="space-y-3">
                    {data.security.alerts.map((a) => (
                      <DataPanel key={a.alertId} className="p-4">
                        <div className="flex flex-wrap items-center gap-3">
                          <Link href={`/security/video-alerts/${a.alertId}`} className="font-mono text-sm font-semibold text-indigo-700 hover:underline">{a.alertId}</Link>
                          <RiskBadge level={a.severity} score={a.riskScore} />
                          <StatusBadge status={a.status} />
                          <span className="text-xs text-slate-400">Detected {fmtDateTime(a.detectedAt)}</span>
                        </div>
                        {a.closeReason && <p className="mt-2 text-sm text-slate-600">Closed: {a.closeReason}</p>}
                        <ul className="mt-2 space-y-1 text-xs text-slate-500">
                          {a.history.filter((h) => h.action === "STATUS_CHANGED" || h.action === "NOTE").map((h, i) => (
                            <li key={i}>{fmtDateTime(h.at)} - {h.byName ?? "System"}: {h.action === "NOTE" ? "note" : `${h.fromStatus} to ${h.toStatus}`}{h.note ? ` - ${h.note}` : ""}</li>
                          ))}
                        </ul>
                      </DataPanel>
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : (
            <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">Device, risk and alert information is limited to Admins and Super Admins.</p>
          )}
          <p className="text-xs text-slate-400">{data.note}</p>
        </div>
      ) : null}
    </AppPageShell>
  );
}
