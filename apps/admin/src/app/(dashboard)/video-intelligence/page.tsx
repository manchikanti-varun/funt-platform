"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Activity, Search } from "lucide-react";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel, EmptyState, PageSizeSelect } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { SortableTh } from "@/components/ui/SortableTh";
import { ErrorNote, RangeFilter, RiskBadge, SectionTitle, Spinner, StatCard } from "@/components/video-intelligence/shared";
import {
  DEFAULT_RANGE,
  fmtDuration,
  fmtHours,
  fmtRelative,
  rangeQuery,
  type Paginated,
  type RangeState,
} from "@/lib/videoIntelligence";

interface Overview {
  totals: { sessions: number; watchHours: number; activeLearners: number; averageCompletionPct: number; repeatViewers: number };
  mostReplayedLessons: Array<{ moduleId: string; title: string; students: number; sessions: number; fullViews: number; replayViews: number; watchHours: number }>;
  mostRevisitedSegments: Array<{ moduleId: string; title: string; startSec: number; endSec: number; replayPasses: number; passes: number }>;
  daily: Array<{ date: string; watchHours: number; sessions: number }>;
  security: null | { unusualEngagement: number; needsReview: number; openAlerts: number; riskDistribution: Record<string, number> };
  filters: { courses: Array<{ courseId: string; title: string }>; batches: Array<{ batchId: string; name: string }> };
}

interface StudentRow {
  studentId: string;
  name: string;
  funtId: string;
  courseId: string;
  courseTitle: string;
  videosStarted: number;
  videosCompleted: number;
  fullViews: number;
  fullReplays: number;
  watchHours: number;
  distinctDevices: number | null;
  riskScore: number | null;
  riskLevel: string | null;
  lastActiveAt: string;
}

type SortKey = "watchTime" | "replays" | "risk" | "lastActive";
const RISK_COLORS: Record<string, string> = { LOW: "#10b981", MEDIUM: "#f59e0b", HIGH: "#dc2626" };

export default function VideoIntelligencePage() {
  const [range, setRange] = useState<RangeState>(DEFAULT_RANGE);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewError, setOverviewError] = useState("");
  const [loadingOverview, setLoadingOverview] = useState(true);

  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [courseId, setCourseId] = useState("");
  const [batchId, setBatchId] = useState("");
  const [sort, setSort] = useState<SortKey>("watchTime");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(20);
  const [rows, setRows] = useState<Paginated<StudentRow> | null>(null);
  const [loadingRows, setLoadingRows] = useState(true);
  const [rowsError, setRowsError] = useState("");

  const rangeKey = rangeQuery(range);
  const customIncomplete = range.range === "custom" && (!range.from || !range.to);

  // Debounce the search box.
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(search.trim());
      setPage(1);
    }, 350);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (customIncomplete) return;
    let cancelled = false;
    setLoadingOverview(true);
    setOverviewError("");
    api<Overview>(`/api/admin/video-analytics/overview?${rangeKey}`).then((r) => {
      if (cancelled) return;
      if (r.success && r.data) setOverview(r.data);
      else setOverviewError(r.message ?? "Could not load the overview.");
      setLoadingOverview(false);
    });
    return () => {
      cancelled = true;
    };
  }, [rangeKey, customIncomplete]);

  const loadRows = useCallback(async () => {
    if (customIncomplete) return;
    setLoadingRows(true);
    setRowsError("");
    const p = new URLSearchParams(rangeKey);
    p.set("sort", sort);
    p.set("dir", dir);
    p.set("page", String(page));
    p.set("limit", String(limit));
    if (q) p.set("q", q);
    if (courseId) p.set("courseId", courseId);
    if (batchId) p.set("batchId", batchId);
    const r = await api<Paginated<StudentRow>>(`/api/admin/video-analytics/students?${p.toString()}`);
    if (r.success && r.data) setRows(r.data);
    else setRowsError(r.message ?? "Could not load students.");
    setLoadingRows(false);
  }, [rangeKey, customIncomplete, sort, dir, page, limit, q, courseId, batchId]);

  useEffect(() => {
    void loadRows();
  }, [loadRows]);

  function onSort(key: string) {
    const k = key as SortKey;
    if (k === sort) setDir(dir === "desc" ? "asc" : "desc");
    else {
      setSort(k);
      setDir("desc");
    }
    setPage(1);
  }

  const showSecurity = rows?.docs.some((d) => d.riskScore !== null) ?? overview?.security !== null;
  const riskData = useMemo(
    () => (overview?.security ? Object.entries(overview.security.riskDistribution).map(([name, value]) => ({ name, value })) : []),
    [overview]
  );
  const riskTotal = riskData.reduce((a, b) => a + b.value, 0);

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER]} fallbackHref="/dashboard" />
      <PageHeader
        title="Video Intelligence"
        subtitle="How students watch course videos: watch time, replays, difficult segments and unusual account activity."
        actions={<RangeFilter value={range} onChange={(v) => { setRange(v); setPage(1); }} />}
      />

      {customIncomplete && <p className="mt-4 text-sm text-slate-500">Choose both dates to apply the custom range.</p>}

      {loadingOverview && !overview ? (
        <Spinner />
      ) : overviewError ? (
        <div className="mt-6"><ErrorNote message={overviewError} /></div>
      ) : overview ? (
        <div className="mt-6 space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <StatCard label="Playback sessions" value={overview.totals.sessions.toLocaleString()} />
            <StatCard label="Watch time" value={fmtHours(overview.totals.watchHours)} hint="Actual playing time" />
            <StatCard label="Avg. completion" value={`${overview.totals.averageCompletionPct}%`} hint="Unique coverage per session" />
            <StatCard label="Active learners" value={overview.totals.activeLearners.toLocaleString()} />
            <StatCard label="Repeat viewers" value={overview.totals.repeatViewers.toLocaleString()} hint="Fully watched a video 2+ times" />
            {overview.security && (
              <StatCard
                label="Needs security review"
                value={overview.security.needsReview}
                hint={`${overview.security.unusualEngagement} with unusual engagement`}
                tone={overview.security.needsReview > 0 ? "warn" : "default"}
              />
            )}
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <DataPanel className="p-5 lg:col-span-2">
              <SectionTitle hint="Hours of actual playback per day (IST)">Watch time</SectionTitle>
              {overview.daily.length === 0 ? (
                <p className="py-10 text-center text-sm text-slate-500">No playback in this period.</p>
              ) : (
                <div className="h-60" role="img" aria-label="Watch hours per day">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={overview.daily} margin={{ left: -16, right: 8, top: 8 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(d: string) => d.slice(5)} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => [`${v} h`, "Watch time"]} />
                      <Area type="monotone" dataKey="watchHours" stroke="#4f46e5" fill="#6366f133" strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              )}
            </DataPanel>

            {overview.security && (
              <DataPanel className="p-5">
                <SectionTitle hint="Students with an active risk signal">Risk distribution</SectionTitle>
                {riskTotal === 0 ? (
                  <p className="py-10 text-center text-sm text-slate-500">No students currently carry a risk signal.</p>
                ) : (
                  <div className="h-60" role="img" aria-label="Risk distribution">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={riskData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={80} paddingAngle={2}>
                          {riskData.map((d) => (
                            <Cell key={d.name} fill={RISK_COLORS[d.name] ?? "#94a3b8"} />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                )}
                <div className="mt-2 flex justify-center gap-4 text-xs text-slate-600">
                  {riskData.map((d) => (
                    <span key={d.name} className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: RISK_COLORS[d.name] }} />
                      {d.name.charAt(0) + d.name.slice(1).toLowerCase()} {d.value}
                    </span>
                  ))}
                </div>
              </DataPanel>
            )}
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <DataPanel className="overflow-x-auto p-5">
              <SectionTitle hint="Lessons students return to most. Open one to see where.">Most replayed lessons</SectionTitle>
              {overview.mostReplayedLessons.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">No data yet.</p>
              ) : (
                <table className="w-full min-w-[420px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                      <th className="py-2 pr-3 font-semibold">Lesson</th>
                      <th className="py-2 pr-3 font-semibold">Students</th>
                      <th className="py-2 pr-3 font-semibold">Full views</th>
                      <th className="py-2 font-semibold">Replays</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overview.mostReplayedLessons.map((l) => (
                      <tr key={l.moduleId}>
                        <td className="py-2 pr-3">
                          <Link href={`/video-intelligence/lessons/${l.moduleId}`} className="font-medium text-indigo-700 hover:underline">{l.title}</Link>
                        </td>
                        <td className="py-2 pr-3">{l.students}</td>
                        <td className="py-2 pr-3">{l.fullViews}</td>
                        <td className="py-2">{l.replayViews}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </DataPanel>

            <DataPanel className="overflow-x-auto p-5">
              <SectionTitle hint="Segments students rewatch the most, across the top lessons">Most revisited segments</SectionTitle>
              {overview.mostRevisitedSegments.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">No rewatched segments yet.</p>
              ) : (
                <table className="w-full min-w-[420px] text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
                      <th className="py-2 pr-3 font-semibold">Lesson</th>
                      <th className="py-2 pr-3 font-semibold">Segment</th>
                      <th className="py-2 font-semibold">Rewatches</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {overview.mostRevisitedSegments.map((s, i) => (
                      <tr key={`${s.moduleId}-${s.startSec}-${i}`}>
                        <td className="py-2 pr-3">
                          <Link href={`/video-intelligence/lessons/${s.moduleId}`} className="font-medium text-indigo-700 hover:underline">{s.title}</Link>
                        </td>
                        <td className="py-2 pr-3 font-mono text-slate-700">{fmtDuration(s.startSec)} - {fmtDuration(s.endSec)}</td>
                        <td className="py-2">{s.replayPasses}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </DataPanel>
          </div>
        </div>
      ) : null}

      <div className="mt-8">
        <SectionTitle hint="One row per student and course. Watch time is real playing time, not time with the page open.">Student analytics</SectionTitle>
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or student ID"
              aria-label="Search students"
              className="input pl-9 text-sm"
            />
          </div>
          <select aria-label="Filter by course" value={courseId} onChange={(e) => { setCourseId(e.target.value); setPage(1); }} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm shadow-sm">
            <option value="">All courses</option>
            {overview?.filters.courses.map((c) => (
              <option key={c.courseId} value={c.courseId}>{c.title}</option>
            ))}
          </select>
          <select aria-label="Filter by batch" value={batchId} onChange={(e) => { setBatchId(e.target.value); setPage(1); }} className="rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm shadow-sm">
            <option value="">All batches</option>
            {overview?.filters.batches.map((b) => (
              <option key={b.batchId} value={b.batchId}>{b.name}</option>
            ))}
          </select>
          <PageSizeSelect value={limit} onChange={(n) => { setLimit(n); setPage(1); }} className="ml-auto" />
        </div>

        {rowsError ? (
          <ErrorNote message={rowsError} />
        ) : loadingRows && !rows ? (
          <Spinner />
        ) : rows && rows.docs.length === 0 ? (
          <EmptyState icon={<Activity className="h-8 w-8" />} title="No video activity found" description="Try a wider date range or clear the filters." />
        ) : rows ? (
          <DataPanel className={`overflow-x-auto ${loadingRows ? "opacity-60" : ""}`}>
            <table className="w-full min-w-[1000px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80">
                  <th className="th-compact">Student</th>
                  <th className="th-compact">Course</th>
                  <th className="th-compact">Videos completed</th>
                  <SortableTh label="Full replays" columnKey="replays" currentSortKey={sort} sortDir={dir} onSort={onSort} className="!px-4 !py-2.5" />
                  <SortableTh label="Watch time" columnKey="watchTime" currentSortKey={sort} sortDir={dir} onSort={onSort} className="!px-4 !py-2.5" />
                  {showSecurity && <th className="th-compact">Devices</th>}
                  {showSecurity && <SortableTh label="Risk" columnKey="risk" currentSortKey={sort} sortDir={dir} onSort={onSort} className="!px-4 !py-2.5" />}
                  <SortableTh label="Last active" columnKey="lastActive" currentSortKey={sort} sortDir={dir} onSort={onSort} className="!px-4 !py-2.5" />
                  <th className="th-compact text-right">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.docs.map((r) => (
                  <tr key={`${r.studentId}-${r.courseId}`} className="hover:bg-slate-50/50">
                    <td className="px-4 py-3">
                      <p className="font-medium text-slate-800">{r.name}</p>
                      <p className="font-mono text-xs text-slate-400">{r.funtId}</p>
                    </td>
                    <td className="px-4 py-3"><Link href={`/video-intelligence/courses/${encodeURIComponent(r.courseId)}`} className="text-slate-700 hover:text-indigo-700 hover:underline">{r.courseTitle}</Link></td>
                    <td className="px-4 py-3">{r.videosCompleted} <span className="text-slate-400">/ {r.videosStarted} started</span></td>
                    <td className="px-4 py-3">{r.fullReplays}</td>
                    <td className="px-4 py-3">{fmtHours(r.watchHours)}</td>
                    {showSecurity && <td className="px-4 py-3">{r.distinctDevices ?? "-"}</td>}
                    {showSecurity && <td className="px-4 py-3"><RiskBadge level={r.riskLevel} score={r.riskScore} /></td>}
                    <td className="px-4 py-3 text-slate-500">{fmtRelative(r.lastActiveAt)}</td>
                    <td className="px-4 py-3 text-right">
                      <Link href={`/video-intelligence/students/${r.studentId}?${rangeKey}`} className="text-sm font-semibold text-indigo-700 hover:underline">View details</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
              <span>{rows.total.toLocaleString()} result{rows.total === 1 ? "" : "s"}</span>
              <div className="flex items-center gap-2">
                <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
                <span>Page {rows.page} of {Math.max(1, rows.totalPages)}</span>
                <button type="button" className="btn-secondary !px-3 !py-1.5 text-xs" disabled={page >= rows.totalPages} onClick={() => setPage(page + 1)}>Next</button>
              </div>
            </div>
          </DataPanel>
        ) : null}
      </div>
    </AppPageShell>
  );
}
