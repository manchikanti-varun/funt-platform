"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { ROLE } from "@funt-platform/constants";
import { AppPageShell } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAdminUser } from "@/contexts/AdminUserContext";
import { Freshness, Kpi, NavCard, Pill } from "@/components/analytics/ui";
import { ms, nf, TIMEZONE_NOTE, useApi } from "@/lib/analytics";

interface Overview {
  range: { from: string; to: string; timezone: string };
  marketing: { visitors: number; sessions: number; verifiedRegistrations: number; verifiedEnrollments: number; conversionRatePct: number };
  learning: { activeStudents7d: number; activeStudents30d: number; courseCompletionRatePct: number };
  platform: null | { uniqueActiveStudents: number; presenceSource: string; degraded: boolean; p95Ms: number | null; errorRate5xxPct: number; requestsLastHour: number; health: "healthy" | "degraded" };
}

/** Executive view. Each card links to the detailed section. */
export default function AnalyticsOverviewPage() {
  const router = useRouter();
  const { roles } = useAdminUser();
  const isTrainerOnly = roles.includes(ROLE.TRAINER) && !roles.includes(ROLE.ADMIN) && !roles.includes(ROLE.SUPER_ADMIN);
  const isSuper = roles.includes(ROLE.SUPER_ADMIN);
  const { data, error, loading, refreshedAt, refreshing } = useApi<Overview>(isTrainerOnly ? null : "/api/admin/analytics/overview", { refreshMs: 30_000 });

  useEffect(() => {
    if (isTrainerOnly) router.replace("/analytics/learning");
  }, [isTrainerOnly, router]);

  return (
    <AppPageShell>
      <PageHeader title="Analytics" subtitle={`Marketing, learning and platform at a glance (last 30 days). ${TIMEZONE_NOTE}`} actions={<Freshness at={refreshedAt} refreshing={refreshing} />} />
      {error && <div role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">{error}</div>}

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <NavCard href="/analytics/marketing" title="Marketing">
          <div className="grid grid-cols-2 gap-3">
            <Kpi label="Visitors" value={nf(data?.marketing.visitors)} loading={loading} hint="Browsers, not people" />
            <Kpi label="Verified registrations" value={nf(data?.marketing.verifiedRegistrations)} loading={loading} hint="Backend-confirmed" />
          </div>
        </NavCard>
        <NavCard href="/analytics/learning" title="Learning">
          <div className="grid grid-cols-2 gap-3">
            <Kpi label="Active students (7d)" value={nf(data?.learning.activeStudents7d)} loading={loading} />
            <Kpi label="Course completion" value={data ? `${data.learning.courseCompletionRatePct}%` : ""} loading={loading} hint="Completed / (active + completed)" />
          </div>
        </NavCard>
        {isSuper ? (
          <NavCard href="/analytics/platform" title="Platform">
            <div className="grid grid-cols-2 gap-3">
              <Kpi label="Active students now" value={nf(data?.platform?.uniqueActiveStudents)} loading={loading} tone={data?.platform?.degraded ? "warn" : "default"} hint={data?.platform?.degraded ? "Degraded: this instance only" : "Unique, deduplicated"} />
              <Kpi label="API P95 (1 h)" value={ms(data?.platform?.p95Ms)} loading={loading} />
              <Kpi label="5xx error rate" value={data?.platform ? `${data.platform.errorRate5xxPct}%` : ""} loading={loading} tone={(data?.platform?.errorRate5xxPct ?? 0) >= 2 ? "bad" : "default"} />
              <div className="flex items-center">{data?.platform && <Pill tone={data.platform.health === "healthy" ? "green" : "red"}>{data.platform.health === "healthy" ? "Backend healthy" : "Degraded"}</Pill>}</div>
            </div>
          </NavCard>
        ) : (
          <div className="rounded-2xl border border-dashed border-slate-300 p-5 text-sm text-slate-500">Platform monitoring is available to Super Admins.</div>
        )}
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <NavCard href="/video-intelligence" title="Video Intelligence">
          <p className="text-sm text-slate-600">Per-student and per-lesson video engagement, heatmaps and account activity alerts.</p>
        </NavCard>
        <NavCard href="/analytics/content" title="Content library">
          <p className="text-sm text-slate-600">Courses, batches, chapters and assignments (existing overview).</p>
        </NavCard>
      </div>
    </AppPageShell>
  );
}
