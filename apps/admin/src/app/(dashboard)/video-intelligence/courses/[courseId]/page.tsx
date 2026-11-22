"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { ErrorNote, RangeFilter, SectionTitle, Spinner, StatCard } from "@/components/video-intelligence/shared";
import { DEFAULT_RANGE, fmtHours, rangeQuery, type RangeState } from "@/lib/videoIntelligence";

interface CourseAnalytics {
  courseId: string;
  courseTitle: string;
  totals: { activeLearners: number; watchHours: number; lessonsTracked: number };
  lessons: Array<{ moduleId: string; title: string; students: number; completedStudents: number; sessions: number; fullViews: number; replayViews: number; watchHours: number; averageCompletionPct: number }>;
  daily: Array<{ date: string; watchHours: number; sessions: number }>;
}

/** Course-wide engagement by lesson. Reopening the course page is never counted: only real playback is. */
export default function CourseVideoAnalyticsPage() {
  const { courseId } = useParams<{ courseId: string }>();
  const [range, setRange] = useState<RangeState>(DEFAULT_RANGE);
  const [data, setData] = useState<CourseAnalytics | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const incomplete = range.range === "custom" && (!range.from || !range.to);

  useEffect(() => {
    if (incomplete) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    api<CourseAnalytics>(`/api/admin/video-analytics/courses/${encodeURIComponent(courseId)}?${rangeQuery(range)}`).then((r) => {
      if (cancelled) return;
      if (r.success && r.data) setData(r.data);
      else setError(r.message ?? "Could not load this course.");
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [courseId, range, incomplete]);

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER]} fallbackHref="/dashboard" />
      <PageHeader title={data?.courseTitle ?? "Course video analytics"} subtitle="Engagement by lesson" backHref="/video-intelligence" backLabel="Video Intelligence" actions={<RangeFilter value={range} onChange={setRange} />} />
      {loading && !data ? (
        <Spinner />
      ) : error ? (
        <div className="mt-6"><ErrorNote message={error} /></div>
      ) : data ? (
        <div className={`mt-6 space-y-6 ${loading ? "opacity-60" : ""}`}>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <StatCard label="Active learners" value={data.totals.activeLearners} />
            <StatCard label="Watch time" value={fmtHours(data.totals.watchHours)} />
            <StatCard label="Lessons with video" value={data.totals.lessonsTracked} />
          </div>
          <DataPanel className="p-5">
            <SectionTitle hint="Hours of playback per day (IST)">Watch time</SectionTitle>
            {data.daily.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No playback in this period.</p>
            ) : (
              <div className="h-56" role="img" aria-label="Watch hours per day">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.daily} margin={{ left: -16, right: 8, top: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                    <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(d: string) => d.slice(5)} />
                    <YAxis tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(v) => [`${v} h`, "Watch time"]} />
                    <Bar dataKey="watchHours" fill="#6366f1" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </DataPanel>
          <DataPanel className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/80">
                  <th className="th-compact">Lesson</th><th className="th-compact">Students</th><th className="th-compact">Completed</th><th className="th-compact">Sessions</th>
                  <th className="th-compact">Full views</th><th className="th-compact">Replays</th><th className="th-compact">Avg. completion</th><th className="th-compact">Watch time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.lessons.map((l) => (
                  <tr key={l.moduleId} className="hover:bg-slate-50/50">
                    <td className="px-4 py-2.5"><Link href={`/video-intelligence/lessons/${l.moduleId}`} className="font-medium text-indigo-700 hover:underline">{l.title}</Link></td>
                    <td className="px-4 py-2.5">{l.students}</td>
                    <td className="px-4 py-2.5">{l.completedStudents}</td>
                    <td className="px-4 py-2.5">{l.sessions}</td>
                    <td className="px-4 py-2.5">{l.fullViews}</td>
                    <td className="px-4 py-2.5">{l.replayViews}</td>
                    <td className="px-4 py-2.5">{l.averageCompletionPct}%</td>
                    <td className="px-4 py-2.5">{fmtHours(l.watchHours)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DataPanel>
        </div>
      ) : null}
    </AppPageShell>
  );
}
