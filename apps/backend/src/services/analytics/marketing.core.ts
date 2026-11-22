/** Pure helpers for marketing analytics: user-agent classification, bots, referrer channels, signatures. */
import crypto from "node:crypto";

const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pingdom|uptime|monitor|curl\/|wget|python-requests|python-urllib|axios|node-fetch|go-http|java\/|okhttp|facebookexternalhit|preview|scrapy|phantom|selenium|puppeteer|playwright|httpclient|libwww|postman|insomnia/i;

export function isBotUserAgent(ua: string | undefined | null): boolean {
  if (!ua || ua.trim().length < 10) return true;
  return BOT_RE.test(ua);
}

export interface UaInfo {
  device: "desktop" | "mobile" | "tablet";
  browser: string;
  os: string;
}

/** Coarse families only. User agents are client-supplied and not perfectly reliable. */
export function parseUserAgent(ua: string): UaInfo {
  const u = ua || "";
  const device: UaInfo["device"] = /iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(u) ? "tablet" : /Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(u) ? "mobile" : "desktop";
  const browser = /SamsungBrowser/i.test(u) ? "Samsung Internet" : /Edg\//i.test(u) ? "Edge" : /OPR\/|Opera/i.test(u) ? "Opera" : /Firefox|FxiOS/i.test(u) ? "Firefox" : /Chrome|CriOS/i.test(u) ? "Chrome" : /Safari/i.test(u) ? "Safari" : "Other";
  const os = /Windows/i.test(u) ? "Windows" : /Android/i.test(u) ? "Android" : /iPhone|iPad|iPod|iOS/i.test(u) ? "iOS" : /Mac OS X|Macintosh/i.test(u) ? "macOS" : /CrOS/i.test(u) ? "ChromeOS" : /Linux/i.test(u) ? "Linux" : "Other";
  return { device, browser, os };
}

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia|brave)\./i;
const SOCIAL = /(^|\.)(facebook|instagram|twitter|x|t|linkedin|youtube|youtu|whatsapp|wa|pinterest|reddit|telegram|lnkd)\.(com|be|me|in|co)$/i;
const OWN = /(^|\.)funt\.in$/i;

export type Channel = "direct" | "organic_search" | "social" | "referral" | "email" | "paid" | "campaign";

export function classifyChannel(referrerDomain: string | undefined, utm?: { medium?: string; source?: string }): Channel {
  const medium = (utm?.medium ?? "").toLowerCase();
  if (/^(cpc|ppc|paid|paidsearch|paid_social|display|cpm)$/.test(medium)) return "paid";
  if (medium === "email" || medium === "newsletter") return "email";
  if (medium === "social" || medium === "social-media") return "social";
  if (medium === "organic") return "organic_search";
  if (utm && (utm.source || utm.medium)) return "campaign";
  const ref = (referrerDomain ?? "").toLowerCase();
  if (!ref || OWN.test(ref)) return "direct";
  if (SEARCH.test(ref)) return "organic_search";
  if (SOCIAL.test(ref)) return "social";
  return "referral";
}

/** Strip query/hash, force a leading slash, collapse ids so paths stay low-cardinality. */
export function normalizePath(p: string): string {
  let out = (p || "/").split("#")[0].split("?")[0].trim();
  if (!out.startsWith("/")) out = `/${out}`;
  return (out.length > 1 ? out.replace(/\/+$/, "") : out).slice(0, 200) || "/";
}

export const KEY_EVENTS = new Set(["contact_form_success", "registration_redirect"]);

// ─── HMAC signatures (server to server) ─────────────────────────────────────────

const TOLERANCE_SEC = 300;

export function signBody(secret: string, body: string | Buffer, tSec = Math.floor(Date.now() / 1000)): string {
  const h = crypto.createHmac("sha256", secret).update(`${tSec}.`).update(body).digest("hex");
  return `t=${tSec},v1=${h}`;
}

export function verifySignature(secret: string, header: string | undefined, body: Buffer, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!header || !secret) return false;
  const m = /^t=(\d{9,12}),v1=([a-f0-9]{64})$/.exec(header.trim());
  if (!m) return false;
  const t = Number(m[1]);
  if (Math.abs(nowSec - t) > TOLERANCE_SEC) return false;
  const expected = crypto.createHmac("sha256", secret).update(`${t}.`).update(body).digest();
  const given = Buffer.from(m[2], "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

// ─── Attribution tokens ─────────────────────────────────────────────────────────

export interface AttributionPayload {
  v: string; // visitor id
  s: string; // session id
  iat: number; // issued at (sec)
}
const b64 = (s: string) => Buffer.from(s).toString("base64url");

export function signAttribution(secret: string, p: AttributionPayload): string {
  const body = b64(JSON.stringify(p));
  return `${body}.${crypto.createHmac("sha256", secret).update(body).digest("base64url")}`;
}

export function verifyAttribution(secret: string, token: string, maxAgeDays: number, nowSec = Math.floor(Date.now() / 1000)): AttributionPayload | null {
  if (typeof token !== "string" || token.length > 400) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = crypto.createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as AttributionPayload;
    if (typeof p.v !== "string" || typeof p.s !== "string" || typeof p.iat !== "number") return null;
    if (p.iat > nowSec + 300 || nowSec - p.iat > maxAgeDays * 86400) return null;
    return p;
  } catch {
    return null;
  }
}
