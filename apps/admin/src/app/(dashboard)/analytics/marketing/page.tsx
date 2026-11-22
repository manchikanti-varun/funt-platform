"use client";
import { useState } from "react";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Download } from "lucide-react";
import { ROLE } from "@funt-platform/constants";
import { AppPageShell } from "@/components/ui";
import { PageHeader } from "@/components/ui/PageHeader";
import { RequireRoles } from "@/components/auth/RequireRoles";
import { DefinitionNote, Freshness, Kpi, Panel, RangeBar, SimpleTable } from "@/components/analytics/ui";
import { DEFAULT_RANGE, dur, downloadCsv, nf, rangeQs, rangeReady, useApi, type RangeState } from "@/lib/analytics";

interface Overview {
  visitors: number; sessions: number; pageViews: number; engagementRatePct: number; bounceRatePct: number; avgSessionSeconds: number; newSessionsPct: number;
  keyEventSessions: number; conversionRatePct: number; verifiedRegistrations: number; verifiedEnrollments: number; topPages: Array<{ path: string; views: number; sessions: number }>;
}
interface Group { label: string; sessions: number; visitors: number; engagementRatePct: number; conversionRatePct: number }
interface Traffic {
  trend: Array<{ date: string; sessions: number; visitors: number; pageViews: number }>;
  channels: Group[]; referrers: Group[]; landingPages: Group[]; devices: Group[]; browsers: Group[]; operatingSystems: Group[]; countries: Group[];
  campaigns: Array<{ source?: string; medium?: string; campaign: string; sessions: number; visitors: number; engaged: number; redirected: number; registrationsLastTouch: number; registrationsFirstTouch: number }>;
  unattributedRegistrations: { lastTouch: number; firstTouch: number };
}
interface Funnel { basis: string; stages: Array<{ stage: string; visitors: number; rateFromPreviousPct: number; rateFromStartPct: number; dropOffPct: number }>; registrationToEnrollmentPct: number }

const groupCols = [
  { key: "label", label: "Name" }, { key: "sessions", label: "Sessions", align: "right" as const }, { key: "visitors", label: "Visitors", align: "right" as const },
  { key: "engagementRatePct", label: "Engaged", align: "right" as const, render: (r: Group) => `${r.engagementRatePct}%` },
  { key: "conversionRatePct", label: "Converted", align: "right" as const, render: (r: Group) => `${r.conversionRatePct}%` },
];

export default function MarketingAnalyticsPage() {
  const [range, setRange] = useState<RangeState>(DEFAULT_RANGE);
  const [exportError, setExportError] = useState("");
  const ready = rangeReady(range);
  const qs = rangeQs(range);
  const o = useApi<Overview>(ready ? `/api/admin/analytics/marketing/overview?${qs}` : null);
  const t = useApi<Traffic>(ready ? `/api/admin/analytics/marketing/traffic?${qs}` : null);
  const f = useApi<Funnel>(ready ? `/api/admin/analytics/marketing/funnel?${qs}` : null);

  async function exportCsv(report: string) {
    setExportError((await downloadCsv(`/api/admin/analytics/marketing/export?report=${report}&${qs}`, `funt-marketing-${report}.csv`)) ?? "");
  }
  const csvBtn = (report: string) => (
    <button type="button" onClick={() => void exportCsv(report)} className="btn-secondary inline-flex items-center gap-1.5 !px-3 !py-1.5 text-xs"><Download className="h-3.5 w-3.5" aria-hidden /> CSV</button>
  );
  const d = o.data;

  return (
    <AppPageShell>
      <RequireRoles roles={[ROLE.SUPER_ADMIN, ROLE.ADMIN]} fallbackHref="/dashboard" />
      <PageHeader title="Marketing analytics" subtitle="First-party website traffic, campaigns and backend-verified conversions." actions={<div className="flex flex-col items-end gap-1"><RangeBar value={range} onChange={setRange} /><Freshness at={o.refreshedAt} refreshing={o.refreshing} /></div>} />
      {exportError && <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{exportError}</div>}

      <div className="mt-6 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-5">
        <Kpi label="Visitors" value={nf(d?.visitors)} loading={o.loading} hint="Distinct browsers (approximate)" />
        <Kpi label="Sessions" value={nf(d?.sessions)} loading={o.loading} />
        <Kpi label="Page views" value={nf(d?.pageViews)} loading={o.loading} hint="Raw views, repeats included" />
        <Kpi label="Engagement rate" value={d ? `${d.engagementRatePct}%` : ""} loading={o.loading} hint="10 s+, 2+ pages, or a key event" />
        <Kpi label="Bounce rate" value={d ? `${d.bounceRatePct}%` : ""} loading={o.loading} />
        <Kpi label="Avg. session" value={d ? dur(d.avgSessionSeconds) : ""} loading={o.loading} />
        <Kpi label="Conversion rate" value={d ? `${d.conversionRatePct}%` : ""} loading={o.loading} hint="Sessions with a key event" />
        <Kpi label="Verified registrations" value={nf(d?.verifiedRegistrations)} loading={o.loading} tone="good" hint="Confirmed by backend records" />
        <Kpi label="Verified enrollments" value={nf(d?.verifiedEnrollments)} loading={o.loading} tone="good" hint="Verified payment or license" />
        <Kpi label="New-visitor sessions" value={d ? `${d.newSessionsPct}%` : ""} loading={o.loading} />
      </div>
      {o.error && <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{o.error}</div>}

      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Panel title="Traffic" hint="Daily sessions, visitors and page views" loading={t.loading} error={t.error} empty={!t.data || t.data.trend.every((x) => x.sessions === 0)} actions={csvBtn("traffic")} className="lg:col-span-2">
          <div className="h-64" role="img" aria-label="Daily traffic trend">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={t.data?.trend} margin={{ left: -16, right: 8, top: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 11 }} tickFormatter={(x: string) => x.slice(5)} />
                <YAxis tick={{ fontSize: 11 }} allowDecimals={false} />
                <Tooltip />
                <Legend />
                <Area type="monotone" dataKey="pageViews" name="Page views" stroke="#94a3b8" fill="#94a3b822" />
                <Area type="monotone" dataKey="sessions" name="Sessions" stroke="#4f46e5" fill="#6366f133" strokeWidth={2} />
                <Area type="monotone" dataKey="visitors" name="Visitors" stroke="#0d9488" fill="#14b8a622" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Top pages" hint="By page views" loading={o.loading} error={o.error} empty={!d?.topPages.length} actions={csvBtn("pages")}>
          <SimpleTable columns={[{ key: "path", label: "Page" }, { key: "views", label: "Views", align: "right" }, { key: "sessions", label: "Sessions", align: "right" }]} rows={d?.topPages ?? []} />
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Panel title="Acquisition channels" loading={t.loading} error={t.error} empty={!t.data?.channels.length} actions={csvBtn("sources")}>
          <SimpleTable columns={groupCols} rows={t.data?.channels ?? []} />
        </Panel>
        <Panel title="Referring domains" loading={t.loading} error={t.error} empty={!t.data?.referrers.length} emptyText="No referred traffic yet.">
          <SimpleTable columns={groupCols} rows={t.data?.referrers ?? []} />
        </Panel>
      </div>

      <Panel className="mt-4" title="Campaigns (UTM)" hint="Registrations are backend-verified, by last touch and first touch" loading={t.loading} error={t.error} empty={!t.data?.campaigns.length} emptyText="No UTM-tagged traffic in this period." actions={csvBtn("campaigns")}>
        <SimpleTable
          columns={[
            { key: "campaign", label: "Campaign" }, { key: "source", label: "Source" }, { key: "medium", label: "Medium" },
            { key: "sessions", label: "Sessions", align: "right" }, { key: "visitors", label: "Visitors", align: "right" }, { key: "redirected", label: "Registration redirects", align: "right" },
            { key: "registrationsLastTouch", label: "Registrations (last touch)", align: "right" }, { key: "registrationsFirstTouch", label: "Registrations (first touch)", align: "right" },
          ]}
          rows={t.data?.campaigns ?? []}
        />
        {t.data && <DefinitionNote>Registrations without campaign data: {t.data.unattributedRegistrations.lastTouch} (last touch), {t.data.unattributedRegistrations.firstTouch} (first touch).</DefinitionNote>}
      </Panel>

      <Panel className="mt-4" title="Conversion funnel" hint={f.data?.basis} loading={f.loading} error={f.error} empty={!f.data || f.data.stages[0].visitors === 0} actions={csvBtn("funnel")}>
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="h-64" role="img" aria-label="Funnel stages">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={f.data?.stages} layout="vertical" margin={{ left: 40, right: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis type="number" tick={{ fontSize: 11 }} allowDecimals={false} />
                <YAxis type="category" dataKey="stage" tick={{ fontSize: 11 }} width={130} />
                <Tooltip />
                <Bar dataKey="visitors" fill="#6366f1" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <SimpleTable
            columns={[
              { key: "stage", label: "Stage" }, { key: "visitors", label: "Visitors", align: "right" },
              { key: "rateFromPreviousPct", label: "From previous", align: "right", render: (r) => `${r.rateFromPreviousPct}%` },
              { key: "dropOffPct", label: "Drop-off", align: "right", render: (r) => `${r.dropOffPct}%` },
            ]}
            rows={f.data?.stages ?? []}
          />
        </div>
        {f.data && <DefinitionNote>Registration to enrollment: {f.data.registrationToEnrollmentPct}%. A redirect is never counted as a registration.</DefinitionNote>}
      </Panel>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <Panel title="Landing pages" loading={t.loading} error={t.error} empty={!t.data?.landingPages.length}><SimpleTable columns={groupCols.slice(0, 3)} rows={t.data?.landingPages ?? []} /></Panel>
        <Panel title="Devices" loading={t.loading} error={t.error} empty={!t.data?.devices.length}><SimpleTable columns={groupCols.slice(0, 3)} rows={t.data?.devices ?? []} /></Panel>
        <Panel title="Browsers" loading={t.loading} error={t.error} empty={!t.data?.browsers.length}><SimpleTable columns={groupCols.slice(0, 3)} rows={t.data?.browsers ?? []} /></Panel>
        <Panel title="Operating systems" loading={t.loading} error={t.error} empty={!t.data?.operatingSystems.length}><SimpleTable columns={groupCols.slice(0, 3)} rows={t.data?.operatingSystems ?? []} /></Panel>
        <Panel title="Countries" hint="From the hosting provider's network location, approximate" loading={t.loading} error={t.error} empty={!t.data?.countries.length || t.data.countries.every((c) => c.label === "(unknown)")} emptyText="No location data available."><SimpleTable columns={groupCols.slice(0, 3)} rows={t.data?.countries ?? []} /></Panel>
      </div>
      <div className="mt-4"><DefinitionNote>Visitors are first-party random browser ids, so one person on two devices counts twice. Device, browser and location come from the browser and network and are not perfectly reliable. Only visitors who accepted analytics cookies are measured, so totals understate overall traffic.</DefinitionNote></div>
    </AppPageShell>
  );
}
