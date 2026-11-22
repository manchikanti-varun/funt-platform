/**
 * Marketing reports.
 *
 * DEFINITIONS (also in docs/analytics/marketing-analytics.md)
 *  Page views        count of page_view events (raw views, includes repeats).
 *  Sessions          one browsing visit; a new session starts after 30 minutes of inactivity (decided in the browser).
 *  Unique visitors   distinct first-party random browser ids across sessions in range. A browser, not a person:
 *                    cleared storage or another device creates a new visitor, so this slightly OVERCOUNTS people.
 *  Engaged session   >= 10 s of active time, OR >= 2 page views, OR a key event (form success / registration redirect).
 *  Bounce rate       1 - engaged-session rate (GA4 convention).
 *  Avg session time  last event time - first event time. Sessions with a single event contribute 0.
 *  Conversion        session with a key event. Verified registrations / enrollments come from backend records only.
 */
import { MarketingConversionModel } from "../../models/MarketingConversion.model.js";
import { MarketingEventModel } from "../../models/MarketingEvent.model.js";
import { MarketingSessionModel } from "../../models/MarketingSession.model.js";
import { ANALYTICS_TZ, dayLabels, pct, type ResolvedRange } from "./common.js";

const engagedExpr = { $or: [{ $gte: ["$engagedMs", 10_000] }, { $gte: ["$pageViews", 2] }, { $gte: ["$keyEvents", 1] }] };
const match = (r: ResolvedRange) => ({ startedAt: { $gte: r.from, $lte: r.to } });
const durationSecExpr = { $max: [0, { $divide: [{ $subtract: ["$lastEventAt", "$startedAt"] }, 1000] }] };

export async function marketingOverview(r: ResolvedRange) {
  const [tot] = await MarketingSessionModel.aggregate([
    { $match: match(r) },
    {
      $group: {
        _id: null,
        sessions: { $sum: 1 },
        visitors: { $addToSet: "$visitorId" },
        pageViews: { $sum: "$pageViews" },
        engaged: { $sum: { $cond: [engagedExpr, 1, 0] } },
        converted: { $sum: { $cond: [{ $gte: ["$keyEvents", 1] }, 1, 0] } },
        newSessions: { $sum: { $cond: ["$isNewVisitor", 1, 0] } },
        durSum: { $sum: durationSecExpr },
      },
    },
    { $project: { sessions: 1, pageViews: 1, engaged: 1, converted: 1, newSessions: 1, durSum: 1, visitors: { $size: "$visitors" } } },
  ]).exec();
  const t = tot ?? { sessions: 0, visitors: 0, pageViews: 0, engaged: 0, converted: 0, newSessions: 0, durSum: 0 };

  const [regs, enrolls, topPages] = await Promise.all([
    MarketingConversionModel.countDocuments({ type: "REGISTRATION", at: { $gte: r.from, $lte: r.to } }).exec(),
    MarketingConversionModel.countDocuments({ type: "ENROLLMENT", at: { $gte: r.from, $lte: r.to } }).exec(),
    topPageList(r, 8),
  ]);
  return {
    visitors: t.visitors as number,
    sessions: t.sessions as number,
    pageViews: t.pageViews as number,
    engagementRatePct: pct(t.engaged, t.sessions),
    bounceRatePct: t.sessions ? Math.round((100 - pct(t.engaged, t.sessions)) * 10) / 10 : 0,
    avgSessionSeconds: t.sessions ? Math.round(t.durSum / t.sessions) : 0,
    newSessionsPct: pct(t.newSessions, t.sessions),
    keyEventSessions: t.converted as number,
    conversionRatePct: pct(t.converted, t.sessions),
    verifiedRegistrations: regs,
    verifiedEnrollments: enrolls,
    topPages,
  };
}

export async function topPageList(r: ResolvedRange, limit = 25) {
  return MarketingEventModel.aggregate([
    { $match: { type: "page_view", ts: { $gte: r.from, $lte: r.to } } },
    { $group: { _id: "$path", views: { $sum: 1 }, sessions: { $addToSet: "$sessionId" } } },
    { $project: { _id: 0, path: "$_id", views: 1, sessions: { $size: "$sessions" } } },
    { $sort: { views: -1 } },
    { $limit: limit },
  ]).exec();
}

async function groupBy(r: ResolvedRange, field: string, limit = 12) {
  const rows = await MarketingSessionModel.aggregate([
    { $match: match(r) },
    { $group: { _id: { $ifNull: [`$${field}`, ""] }, sessions: { $sum: 1 }, engaged: { $sum: { $cond: [engagedExpr, 1, 0] } }, converted: { $sum: { $cond: [{ $gte: ["$keyEvents", 1] }, 1, 0] } }, visitors: { $addToSet: "$visitorId" } } },
    { $project: { _id: 0, label: { $cond: [{ $eq: ["$_id", ""] }, "(unknown)", "$_id"] }, sessions: 1, visitors: { $size: "$visitors" }, engaged: 1, converted: 1 } },
    { $sort: { sessions: -1 } },
    { $limit: limit },
  ]).exec();
  return rows.map((x) => ({ ...x, engagementRatePct: pct(x.engaged, x.sessions), conversionRatePct: pct(x.converted, x.sessions) }));
}

export async function marketingTraffic(r: ResolvedRange) {
  const [daily, channels, referrers, campaigns, landing, devices, browsers, oses, countries] = await Promise.all([
    MarketingSessionModel.aggregate([
      { $match: match(r) },
      { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: "$startedAt", timezone: ANALYTICS_TZ } }, sessions: { $sum: 1 }, visitors: { $addToSet: "$visitorId" }, pageViews: { $sum: "$pageViews" } } },
      { $project: { _id: 0, date: "$_id", sessions: 1, pageViews: 1, visitors: { $size: "$visitors" } } },
    ]).exec(),
    groupBy(r, "channel"),
    groupBy(r, "referrerDomain"),
    MarketingSessionModel.aggregate([
      { $match: { ...match(r), "utm.campaign": { $exists: true, $ne: "" } } },
      { $group: { _id: { source: "$utm.source", medium: "$utm.medium", campaign: "$utm.campaign" }, sessions: { $sum: 1 }, engaged: { $sum: { $cond: [engagedExpr, 1, 0] } }, redirected: { $sum: { $cond: ["$redirected", 1, 0] } }, visitors: { $addToSet: "$visitorId" } } },
      { $project: { _id: 0, source: "$_id.source", medium: "$_id.medium", campaign: "$_id.campaign", sessions: 1, engaged: 1, redirected: 1, visitors: { $size: "$visitors" } } },
      { $sort: { sessions: -1 } },
      { $limit: 30 },
    ]).exec(),
    groupBy(r, "entryPath", 15),
    groupBy(r, "device"),
    groupBy(r, "browser"),
    groupBy(r, "os"),
    groupBy(r, "country", 15),
  ]);

  const byDay = new Map<string, { sessions: number; visitors: number; pageViews: number }>(daily.map((d) => [d.date as string, d]));
  const trend = dayLabels(r).map((date) => ({ date, sessions: byDay.get(date)?.sessions ?? 0, visitors: byDay.get(date)?.visitors ?? 0, pageViews: byDay.get(date)?.pageViews ?? 0 }));

  // Verified registrations per campaign (last touch and first touch), from backend records.
  const conv = await MarketingConversionModel.aggregate([
    { $match: { type: "REGISTRATION", at: { $gte: r.from, $lte: r.to } } },
    { $group: { _id: { first: "$firstTouch.campaign", last: "$lastTouch.campaign" }, n: { $sum: 1 } } },
  ]).exec();
  const last = new Map<string, number>();
  const first = new Map<string, number>();
  for (const c of conv) {
    const l = (c._id.last as string) || "(none)";
    const f = (c._id.first as string) || "(none)";
    last.set(l, (last.get(l) ?? 0) + c.n);
    first.set(f, (first.get(f) ?? 0) + c.n);
  }
  return {
    trend,
    channels,
    referrers: referrers.filter((x) => x.label !== "(unknown)"),
    campaigns: campaigns.map((c) => ({ ...c, registrationsLastTouch: last.get(c.campaign) ?? 0, registrationsFirstTouch: first.get(c.campaign) ?? 0 })),
    unattributedRegistrations: { lastTouch: last.get("(none)") ?? 0, firstTouch: first.get("(none)") ?? 0 },
    landingPages: landing,
    devices,
    browsers,
    operatingSystems: oses,
    countries,
  };
}

export async function marketingFunnel(r: ResolvedRange) {
  const [s] = await MarketingSessionModel.aggregate([
    { $match: match(r) },
    {
      $group: {
        _id: null,
        visitors: { $addToSet: "$visitorId" },
        explored: { $addToSet: { $cond: ["$explored", "$visitorId", "$$REMOVE"] } },
        interested: { $addToSet: { $cond: ["$interested", "$visitorId", "$$REMOVE"] } },
        redirected: { $addToSet: { $cond: ["$redirected", "$visitorId", "$$REMOVE"] } },
      },
    },
    { $project: { visits: { $size: "$visitors" }, explored: { $size: "$explored" }, interested: { $size: "$interested" }, redirected: { $size: "$redirected" } } },
  ]).exec();
  // Cohort basis: conversions whose redirect session started inside the range (joined through sessionId).
  const conv = await MarketingConversionModel.aggregate([
    { $lookup: { from: MarketingSessionModel.collection.name, localField: "sessionId", foreignField: "sessionId", as: "sess" } },
    { $unwind: "$sess" },
    { $match: { "sess.startedAt": { $gte: r.from, $lte: r.to } } },
    { $group: { _id: "$type", visitors: { $addToSet: "$visitorId" } } },
    { $project: { visitors: { $size: "$visitors" } } },
  ]).exec();
  const get = (t: string) => (conv.find((c) => c._id === t)?.visitors as number | undefined) ?? 0;
  const raw = [
    { stage: "Marketing visit", visitors: s?.visits ?? 0 },
    { stage: "Course exploration", visitors: s?.explored ?? 0 },
    { stage: "Course interest", visitors: s?.interested ?? 0 },
    { stage: "Registration redirect", visitors: s?.redirected ?? 0 },
    { stage: "Verified registration", visitors: get("REGISTRATION") },
    { stage: "Verified enrollment", visitors: get("ENROLLMENT") },
  ];
  const first = raw[0].visitors;
  return {
    basis: "Visitors whose session started in the selected range. Verified stages count backend-confirmed outcomes later attributed to those sessions.",
    stages: raw.map((x, i) => ({
      ...x,
      rateFromPreviousPct: i === 0 ? 100 : pct(x.visitors, raw[i - 1].visitors),
      rateFromStartPct: pct(x.visitors, first),
      dropOffPct: i === 0 ? 0 : raw[i - 1].visitors ? Math.max(0, Math.round((100 - pct(x.visitors, raw[i - 1].visitors)) * 10) / 10) : 0,
    })),
    registrationToEnrollmentPct: pct(get("ENROLLMENT"), get("REGISTRATION")),
  };
}
