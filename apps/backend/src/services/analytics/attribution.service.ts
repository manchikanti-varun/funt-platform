/**
 * Secure marketing-to-platform attribution.
 *
 * A redirect never counts as a conversion. The flow is:
 *  1. The marketing site asks (server to server, signed) for a short token containing only random ids
 *     (visitor id, session id, issue time). No personal data is ever placed in a URL.
 *  2. The LMS keeps the token and, AFTER the student is authenticated, posts it to /attribution/claim.
 *  3. The backend verifies the signature and age, then counts a REGISTRATION only if the user account was created
 *     AFTER the token was issued. An existing user logging in is not a registration.
 *  4. An ENROLLMENT is counted only when a verified payment / license grant exists for a registered, attributed user.
 */
import crypto from "node:crypto";
import { getEnv } from "../../config/env.js";
import { MarketingConversionModel } from "../../models/MarketingConversion.model.js";
import { MarketingSessionModel } from "../../models/MarketingSession.model.js";
import { UserModel } from "../../models/User.model.js";
import { getPlatformSettings } from "./platformSettings.service.js";
import { signAttribution, verifyAttribution } from "./marketing.core.js";

export function attributionSecret(): string {
  const configured = process.env.ANALYTICS_ATTRIBUTION_SECRET?.trim();
  if (configured && configured.length >= 16) return configured;
  // Deterministic fallback so the feature works without extra configuration; set the env var to rotate independently.
  return crypto.createHmac("sha256", getEnv().jwtSecret).update("funt-attribution-v1").digest("hex");
}

export const mintAttributionToken = (vid: string, sid: string): string =>
  signAttribution(attributionSecret(), { v: vid, s: sid, iat: Math.floor(Date.now() / 1000) });

type Touch = { at?: Date; landing?: string; channel?: string; referrerDomain?: string; source?: string; medium?: string; campaign?: string; content?: string; term?: string };
const touchOf = (s: Record<string, any> | null): Touch | undefined =>
  s ? { at: s.startedAt, landing: s.entryPath, channel: s.channel, referrerDomain: s.referrerDomain, source: s.utm?.source, medium: s.utm?.medium, campaign: s.utm?.campaign, content: s.utm?.content, term: s.utm?.term } : undefined;

export type ClaimResult = { counted: true; created: boolean } | { counted: false; reason: "invalid_token" | "existing_account" | "not_a_student" | "outside_window" };

export async function claimAttribution(userId: string, token: string): Promise<ClaimResult> {
  const settings = await getPlatformSettings();
  const payload = verifyAttribution(attributionSecret(), token, settings.attributionWindowDays);
  if (!payload) return { counted: false, reason: "invalid_token" };

  const user = await UserModel.findById(userId).select("createdAt roles").lean().exec();
  if (!user || !(user.roles as string[]).includes("STUDENT")) return { counted: false, reason: "not_a_student" };
  const createdMs = new Date((user as { createdAt?: Date }).createdAt ?? 0).getTime();
  // The account must have been created after the marketing visit (60 s clock-skew allowance).
  if (createdMs < payload.iat * 1000 - 60_000) return { counted: false, reason: "existing_account" };
  if (createdMs - payload.iat * 1000 > settings.attributionWindowDays * 86400_000) return { counted: false, reason: "outside_window" };

  const [first, last] = await Promise.all([
    MarketingSessionModel.findOne({ visitorId: payload.v }).sort({ startedAt: 1 }).lean().exec(),
    MarketingSessionModel.findOne({ sessionId: payload.s }).lean().exec(),
  ]);
  const r = await MarketingConversionModel.updateOne(
    { userId, type: "REGISTRATION", courseId: "", batchId: "" },
    { $setOnInsert: { userId, type: "REGISTRATION", courseId: "", batchId: "", at: new Date(createdMs), visitorId: payload.v, sessionId: payload.s, firstTouch: touchOf(first), lastTouch: touchOf(last ?? first), via: "claim", schemaVersion: 1 } },
    { upsert: true }
  ).exec();
  return { counted: true, created: r.upsertedCount > 0 };
}

/** Fire-and-forget hook for verified payments and license grants. Never throws. */
export async function recordEnrollmentConversion(input: { studentId: string; courseId?: string; batchId?: string; via: string }): Promise<void> {
  try {
    const reg = await MarketingConversionModel.findOne({ userId: input.studentId, type: "REGISTRATION" }).lean().exec();
    if (!reg) return;
    const settings = await getPlatformSettings();
    if (Date.now() - new Date(reg.at).getTime() > settings.attributionWindowDays * 86400_000 * 2) return;
    await MarketingConversionModel.updateOne(
      { userId: input.studentId, type: "ENROLLMENT", courseId: input.courseId ?? "", batchId: input.batchId ?? "" },
      { $setOnInsert: { userId: input.studentId, type: "ENROLLMENT", courseId: input.courseId ?? "", batchId: input.batchId ?? "", at: new Date(), visitorId: reg.visitorId, sessionId: reg.sessionId, firstTouch: reg.firstTouch, lastTouch: reg.lastTouch, via: input.via, schemaVersion: 1 } },
      { upsert: true }
    ).exec();
  } catch {
    /* attribution must never affect payments or enrollment */
  }
}
