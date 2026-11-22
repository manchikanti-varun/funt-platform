/**
 * Marketing event ingestion. Idempotent and bounded:
 *  - events are upserted by eventId, and session counters are only advanced for events that were NEWLY inserted,
 *    so retries, double sends and React double-mounts cannot inflate numbers;
 *  - bots are dropped before anything is stored;
 *  - no raw IP, no form data and no person-identifying field is accepted (strict schema).
 */
import { MarketingEventModel } from "../../models/MarketingEvent.model.js";
import { MarketingSessionModel } from "../../models/MarketingSession.model.js";
import { appCounters } from "./instance.js";
import { getPlatformSettings } from "./platformSettings.service.js";
import { classifyChannel, isBotUserAgent, KEY_EVENTS, normalizePath, parseUserAgent } from "./marketing.core.js";
import type { z } from "zod";
import type { marketingBatchSchema } from "../../schemas/analytics.schema.js";

export type MarketingBatch = z.infer<typeof marketingBatchSchema>;
export interface IngestResult {
  accepted: number;
  duplicates: number;
  dropped: "bot" | "disabled" | null;
}

const MAX_PAST_MS = 24 * 3600_000;
const MAX_FUTURE_MS = 5 * 60_000;

export async function ingestMarketingBatch(batch: MarketingBatch, now = Date.now()): Promise<IngestResult> {
  const settings = await getPlatformSettings();
  if (!settings.marketingTrackingEnabled) return { accepted: 0, duplicates: 0, dropped: "disabled" };
  if (isBotUserAgent(batch.ctx.ua)) {
    appCounters.marketingBotsDropped += batch.events.length;
    return { accepted: 0, duplicates: 0, dropped: "bot" };
  }
  const ua = parseUserAgent(batch.ctx.ua);
  const country = (batch.ctx.country ?? "").toUpperCase().slice(0, 2);
  const region = batch.ctx.region ?? "";

  const events = batch.events
    .map((e) => ({ ...e, tsDate: new Date(Math.min(now + MAX_FUTURE_MS, Math.max(now - MAX_PAST_MS, e.ts))), path: normalizePath(e.path) }))
    .sort((a, b) => a.tsDate.getTime() - b.tsDate.getTime());

  const res = await MarketingEventModel.bulkWrite(
    events.map((e) => ({
      updateOne: {
        filter: { eventId: e.id },
        update: { $setOnInsert: { eventId: e.id, sessionId: e.sid, visitorId: e.vid, type: e.t, ts: e.tsDate, path: e.path, ...(e.p ? { props: e.p } : {}) } },
        upsert: true,
      },
    })) as never,
    { ordered: false }
  );
  const inserted = new Set(Object.keys(res.upsertedIds ?? {}).map(Number));
  const fresh = events.filter((_, i) => inserted.has(i));
  // upsertedIds is keyed by operation index in the ORIGINAL array order we passed (already sorted above).
  appCounters.marketingEventsAccepted += fresh.length;
  appCounters.marketingEventsDuplicate += events.length - fresh.length;
  if (fresh.length === 0) return { accepted: 0, duplicates: events.length, dropped: null };

  const bySession = new Map<string, typeof fresh>();
  for (const e of fresh) bySession.set(e.sid, [...(bySession.get(e.sid) ?? []), e]);

  const ops = [...bySession.entries()].map(([sid, evs]) => {
    const first = evs[0];
    const last = evs[evs.length - 1];
    const pageViews = evs.filter((e) => e.t === "page_view");
    const withUtm = evs.find((e) => e.utm && (e.utm.s || e.utm.m || e.utm.c));
    const withRef = evs.find((e) => e.ref !== undefined);
    const refDomain = (withRef?.ref ?? "").toLowerCase().slice(0, 120);
    const utm = withUtm?.utm ? { source: withUtm.utm.s, medium: withUtm.utm.m, campaign: withUtm.utm.c, content: withUtm.utm.ct, term: withUtm.utm.tm } : undefined;
    const has = (t: string) => evs.some((e) => e.t === t);
    const redirect = evs.find((e) => e.t === "registration_redirect");

    const set: Record<string, unknown> = {};
    if (pageViews.length) set.exitPath = pageViews[pageViews.length - 1].path;
    // Reaching a later stage implies the earlier ones, which keeps the funnel monotone by definition.
    if (has("course_explore_click") || has("course_interest") || has("registration_redirect")) set.explored = true;
    if (has("course_interest") || has("registration_redirect")) set.interested = true;
    if (redirect) {
      set.redirected = true;
      set.redirectedAt = redirect.tsDate;
    }
    const maxScroll = Math.max(0, ...evs.filter((e) => e.t === "scroll_depth").map((e) => e.p?.depth ?? 0));
    const engagedMs = Math.max(0, ...evs.map((e) => e.p?.ms ?? 0));

    const setOnInsert: Record<string, unknown> = {
      sessionId: sid,
      visitorId: first.vid,
      isNewVisitor: first.nv ?? true,
      device: ua.device,
      browser: ua.browser,
      os: ua.os,
      country,
      region,
      referrerDomain: refDomain,
      channel: classifyChannel(refDomain, utm ? { medium: utm.medium, source: utm.source } : undefined),
      schemaVersion: 1,
      ...(utm ? { utm } : {}),
      ...(pageViews.length ? { entryPath: pageViews[0].path } : {}),
    };

    return {
      updateOne: {
        filter: { sessionId: sid },
        update: {
          $setOnInsert: setOnInsert,
          $min: { startedAt: first.tsDate },
          $max: { lastEventAt: last.tsDate, maxScroll, engagedMs },
          $inc: { pageViews: pageViews.length, eventCount: evs.length, keyEvents: evs.filter((e) => KEY_EVENTS.has(e.t)).length },
          ...(Object.keys(set).length ? { $set: set } : {}),
        },
        upsert: true,
      },
    };
  });
  try {
    await MarketingSessionModel.bulkWrite(ops as never, { ordered: false });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) await MarketingSessionModel.bulkWrite(ops as never, { ordered: false }); // concurrent first insert
    else throw err;
  }
  return { accepted: fresh.length, duplicates: events.length - fresh.length, dropped: null };
}
