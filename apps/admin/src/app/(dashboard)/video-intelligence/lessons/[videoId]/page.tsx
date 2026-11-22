"use client";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { ROLE } from "@funt-platform/constants";
import { api } from "@/lib/api";
import { AppPageShell, DataPanel } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { Heatmap } from "@/components/video-intelligence/Heatmap";
import { ErrorNote, SectionTitle, Spinner, StatCard } from "@/components/video-intelligence/shared";
import { fmtDuration, type HeatmapData } from "@/lib/videoIntelligence";

/** Overall lesson heatmap: how all students watch this video. Helps trainers find difficult parts. */
export default function LessonHeatmapPage() {
  const { videoId } = useParams<{ videoId: string }>();
  const [data, setData] = useState<HeatmapData | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api<HeatmapData>(`/api/admin/video-analytics/videos/${videoId}/heatmap`).then((r) => {
      if (cancelled) return;
      if (r.success && r.data) setData(r.data);
      else setError(r.message ?? "Could not load the heatmap.");
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [videoId]);

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN, ROLE.TRAINER]} fallbackHref="/dashboard" />
      <PageHeader title={data?.title ?? "Lesson heatmap"} subtitle="Overall engagement across all students" backHref="/video-intelligence" backLabel="Video Intelligence" />
      {loading ? (
        <Spinner />
      ) : error ? (
        <div className="mt-6"><ErrorNote message={error} /></div>
      ) : data ? (
        <div className="mt-6 space-y-6">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCard label="Students" value={data.students ?? 0} />
            <StatCard label="Playback sessions" value={data.sessions} />
            <StatCard label="Full views" value={data.fullViews} />
            <StatCard label="Video length" value={fmtDuration(data.durationSec)} />
          </div>
          <DataPanel className="p-5">
            <SectionTitle hint="Darker cells are watched or rewatched more. Use it to spot concepts that need a clearer explanation.">Segment heatmap</SectionTitle>
            <Heatmap data={data} />
          </DataPanel>
        </div>
      ) : null}
    </AppPageShell>
  );
}
