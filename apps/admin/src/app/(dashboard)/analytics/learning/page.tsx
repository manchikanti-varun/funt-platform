"use client";
import { useState } from "react";
import Link from "next/link";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ROLE } from "@funt-platform/constants";
import { AppPageShell } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { useAdminUser } from "@/contexts/AdminUserContext";
import { DefinitionNote, Freshness, Kpi, Panel, RangeBar, SimpleTable } from "@/components/analytics/ui";
import { DEFAULT_RANGE, nf, rangeQs, rangeReady, useApi, type RangeState } from "@/lib/analytics";

interface Overview {
  definitions: string;
  activeLearners: { dau: number; wau: number; mau: number };
  enrollment: { active: number; completed: number; courseCompletionRatePct: number };
  inactiveLearners: { activeEnrolledStudents: number; inactiveLast7d: number; note: string };
  trend: Array<{ date: string; activeLearners: number }>;
  retention: Array<{ weekStart: string; active: number; retained: number; retentionPct: number }>;
}
interface Engagement {
  chapterCompletions: Array<{ date: string; count: number }>;
  assignmentSubmissions: Array<{ date: string; total: number }>;
  quizParticipation: Array<{ date: string; attempts: number; students: number }>;
  quizScoreDistribution: Array<{ range: string; attempts: number }>;
  attendanceTrend: Array<{ date: string; present: number; absent: number; presentPct: number }>;
  milestones: { unlocked: number; completed: number };
}
interface Courses { batches: Array<{ batchId: string; name: string; courses: string[]; enrolledActive: number; completed: number; completionRatePct: number; chapterCompletions: number; learnersCompletingChapters: number; learnersWatchingVideo: number; videoWatchHours: number }> }

const axis = { tick: { fontSize: 11 } };
const dateTick = (d: string) => d.slice(5);

export default function LearningAnalyticsPage() {
  const { roles } = useAdminUser();
  const trainerOnly = roles.includes(ROLE.TRAINER) && !roles.includes(ROLE.ADMIN) && !roles.includes(ROLE.SUPER_ADMIN);
  const [range, setRange] = useState<RangeState>({ ...DEFAULT_RANGE, range: "30d" });
  const qs = rangeQs(range);
  const ready = rangeReady(range);
  const o = useApi<Overview>(ready ? `/api/admin/analytics/learning/overview?${qs}` : null);
  const e = useApi<Engagement>(ready ? `/api/admin/analytics/learning/engagement?${qs}` : null);
  const c = useApi<Courses>(ready ? `/api/admin/analytics/learning/courses?${qs}` : null);
  const d = o.data;

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER]} fallbackHref="/dashboard" />
      <PageHeader
        title="Learning analytics"
        subtitle={trainerOnly ? "Your batches only." : "Student activity, completion and engagement across batches."}
        actions={<div className="flex flex-col items-end gap-1"><RangeBar value={range} onChange={setRange} /><Freshness at={o.refreshedAt} refreshing={o.refreshing} /></div>}
      />
      <p className="mt-3 text-sm text-slate-600">For per-student and per-lesson video detail, open <Link href="/video-intelligence" className="font-semibold text-indigo-700 hover:underline">Video Intelligence</Link>.</p>

      <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Active today" value={nf(d?.activeLearners.dau)} loading={o.loading} hint="Learners with a learning action" />
        <Kpi label="Active (7 days)" value={nf(d?.activeLearners.wau)} loading={o.loading} />
        <Kpi label="Active (30 days)" value={nf(d?.activeLearners.mau)} loading={o.loading} />
        <Kpi label="Course completion" value={d ? `${d.enrollment.courseCompletionRatePct}%` : ""} loading={o.loading} hint={d ? `${d.enrollment.completed} of ${d.enrollment.active + d.enrollment.completed} enrollments` : ""} />
        <Kpi label="Inactive (7 days)" value={nf(d?.inactiveLearners.inactiveLast7d)} loading={o.loading} tone={(d?.inactiveLearners.inactiveLast7d ?? 0) > 0 ? "warn" : "default"} hint="Active enrollments with no activity" />
        <Kpi label="Milestones completed" value={nf(e.data?.milestones.completed)} loading={e.loading} hint={e.data ? `${e.data.milestones.unlocked} unlocked` : ""} />
      </div>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Panel title="Daily active learners" loading={o.loading} error={o.error} empty={!d || d.trend.every((x) => x.activeLearners === 0)}>
          <div className="h-60" role="img" aria-label="Daily active learners">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={d?.trend} margin={{ left: -16, right: 8 }}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="date" tickFormatter={dateTick} {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip /><Area type="monotone" dataKey="activeLearners" name="Active learners" stroke="#4f46e5" fill="#6366f133" strokeWidth={2} /></AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Week-over-week retention" hint="Share of one week's active learners who were active again the next week" loading={o.loading} error={o.error} empty={!d?.retention.length}>
          <SimpleTable columns={[{ key: "weekStart", label: "Week starting" }, { key: "active", label: "Active", align: "right" }, { key: "retained", label: "Active next week", align: "right" }, { key: "retentionPct", label: "Retention", align: "right", render: (r) => `${r.retentionPct}%` }]} rows={d?.retention ?? []} />
        </Panel>
        <Panel title="Chapter completions" loading={e.loading} error={e.error} empty={!e.data || e.data.chapterCompletions.every((x) => x.count === 0)}>
          <div className="h-56" role="img" aria-label="Chapter completions per day"><ResponsiveContainer width="100%" height="100%"><BarChart data={e.data?.chapterCompletions} margin={{ left: -16 }}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="date" tickFormatter={dateTick} {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip /><Bar dataKey="count" name="Completions" fill="#0d9488" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
        </Panel>
        <Panel title="Assignment submissions" loading={e.loading} error={e.error} empty={!e.data || e.data.assignmentSubmissions.every((x) => x.total === 0)}>
          <div className="h-56" role="img" aria-label="Assignment submissions per day"><ResponsiveContainer width="100%" height="100%"><BarChart data={e.data?.assignmentSubmissions} margin={{ left: -16 }}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="date" tickFormatter={dateTick} {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip /><Bar dataKey="total" name="Submissions" fill="#7c3aed" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
        </Panel>
        <Panel title="Quiz participation" loading={e.loading} error={e.error} empty={!e.data || e.data.quizParticipation.every((x) => x.attempts === 0)} emptyText="No graded quiz attempts in this period.">
          <div className="h-56" role="img" aria-label="Quiz attempts per day"><ResponsiveContainer width="100%" height="100%"><LineChart data={e.data?.quizParticipation} margin={{ left: -16 }}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="date" tickFormatter={dateTick} {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip /><Legend /><Line dataKey="attempts" name="Attempts" stroke="#d97706" dot={false} strokeWidth={2} /><Line dataKey="students" name="Students" stroke="#4f46e5" dot={false} /></LineChart></ResponsiveContainer></div>
        </Panel>
        <Panel title="Quiz score distribution" hint="Completed, non-practice attempts" loading={e.loading} error={e.error} empty={!e.data || e.data.quizScoreDistribution.every((x) => x.attempts === 0)}>
          <div className="h-56" role="img" aria-label="Quiz score distribution"><ResponsiveContainer width="100%" height="100%"><BarChart data={e.data?.quizScoreDistribution} margin={{ left: -16 }}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="range" {...axis} /><YAxis allowDecimals={false} {...axis} /><Tooltip /><Bar dataKey="attempts" name="Attempts" fill="#6366f1" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
        </Panel>
        <Panel title="Attendance" hint="Share marked present per day" loading={e.loading} error={e.error} empty={!e.data || e.data.attendanceTrend.every((x) => x.present + x.absent === 0)} emptyText="No attendance recorded in this period." className="lg:col-span-2">
          <div className="h-56" role="img" aria-label="Attendance percentage per day"><ResponsiveContainer width="100%" height="100%"><LineChart data={e.data?.attendanceTrend} margin={{ left: -16 }}><CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" /><XAxis dataKey="date" tickFormatter={dateTick} {...axis} /><YAxis domain={[0, 100]} {...axis} /><Tooltip formatter={(v) => `${v}%`} /><Line dataKey="presentPct" name="Present %" stroke="#059669" strokeWidth={2} connectNulls={false} dot /></LineChart></ResponsiveContainer></div>
        </Panel>
      </div>

      <Panel className="mt-4" title="Batches" hint="Enrollment, completion and activity in the selected period" loading={c.loading} error={c.error} empty={!c.data?.batches.length}>
        <SimpleTable
          columns={[
            { key: "name", label: "Batch", render: (r) => <div><p className="font-medium text-slate-800">{r.name}</p><p className="text-xs text-slate-400">{(r.courses as string[]).join(", ")}</p></div> },
            { key: "enrolledActive", label: "Active enrollments", align: "right" }, { key: "completed", label: "Completed", align: "right" },
            { key: "completionRatePct", label: "Completion", align: "right", render: (r) => `${r.completionRatePct}%` },
            { key: "learnersCompletingChapters", label: "Learners completing chapters", align: "right" }, { key: "chapterCompletions", label: "Chapter completions", align: "right" },
            { key: "learnersWatchingVideo", label: "Learners watching video", align: "right" }, { key: "videoWatchHours", label: "Video hours", align: "right" },
          ]}
          rows={c.data?.batches ?? []}
        />
      </Panel>
      <div className="mt-4"><DefinitionNote>{d?.definitions} {d?.inactiveLearners.note}</DefinitionNote></div>
    </AppPageShell>
  );
}
