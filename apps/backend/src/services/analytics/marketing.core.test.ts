import { describe, it, expect } from "vitest";
import { classifyChannel, isBotUserAgent, normalizePath, parseUserAgent, signAttribution, signBody, verifyAttribution, verifySignature } from "./marketing.core.js";

const CHROME_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";

describe("bot filtering", () => {
  it("flags crawlers, headless browsers, tools and empty agents", () => {
    for (const ua of ["Googlebot/2.1", "Mozilla/5.0 HeadlessChrome/120", "curl/8.0.1", "python-requests/2.31", "", "x", "Mozilla/5.0 (compatible; bingbot/2.0)", "Lighthouse"]) expect(isBotUserAgent(ua)).toBe(true);
  });
  it("lets real browsers through", () => {
    expect(isBotUserAgent(CHROME_MAC)).toBe(false);
    expect(isBotUserAgent(IPHONE)).toBe(false);
  });
});

describe("user agent families", () => {
  it("classifies device, browser and OS coarsely", () => {
    expect(parseUserAgent(CHROME_MAC)).toEqual({ device: "desktop", browser: "Chrome", os: "macOS" });
    expect(parseUserAgent(IPHONE)).toEqual({ device: "mobile", browser: "Safari", os: "iOS" });
    expect(parseUserAgent("Mozilla/5.0 (Linux; Android 13; Pixel) Chrome/120 Mobile Safari/537.36").device).toBe("mobile");
    expect(parseUserAgent("Mozilla/5.0 (iPad; CPU OS 17_0) Safari/604.1").device).toBe("tablet");
  });
});

describe("channels and paths", () => {
  it("prioritises UTM medium, then referrer", () => {
    expect(classifyChannel("google.com", { medium: "cpc" })).toBe("paid");
    expect(classifyChannel(undefined, { medium: "email" })).toBe("email");
    expect(classifyChannel("www.google.com")).toBe("organic_search");
    expect(classifyChannel("l.instagram.com")).toBe("social");
    expect(classifyChannel("blog.example.org")).toBe("referral");
    expect(classifyChannel("www.funt.in")).toBe("direct");
    expect(classifyChannel("")).toBe("direct");
    expect(classifyChannel("", { source: "newsletter" })).toBe("campaign");
  });
  it("normalises paths", () => {
    expect(normalizePath("/courses/robo/?utm_source=x#top")).toBe("/courses/robo");
    expect(normalizePath("about")).toBe("/about");
    expect(normalizePath("")).toBe("/");
  });
});

describe("request signatures", () => {
  const secret = "s".repeat(32);
  const body = Buffer.from('{"events":[]}');
  it("accepts a fresh, correct signature", () => {
    expect(verifySignature(secret, signBody(secret, body), body)).toBe(true);
  });
  it("rejects tampered bodies, wrong secrets, malformed and stale headers", () => {
    const sig = signBody(secret, body);
    expect(verifySignature(secret, sig, Buffer.from('{"events":[1]}'))).toBe(false);
    expect(verifySignature("x".repeat(32), sig, body)).toBe(false);
    expect(verifySignature(secret, "garbage", body)).toBe(false);
    expect(verifySignature(secret, undefined, body)).toBe(false);
    const old = Math.floor(Date.now() / 1000) - 3600;
    expect(verifySignature(secret, signBody(secret, body, old), body)).toBe(false);
  });
});

describe("attribution tokens", () => {
  const secret = "a".repeat(32);
  const now = 1_800_000_000;
  const tok = signAttribution(secret, { v: "visitor-1", s: "session-1", iat: now });
  it("verifies and carries only random ids", () => {
    const p = verifyAttribution(secret, tok, 30, now + 60)!;
    expect(p).toEqual({ v: "visitor-1", s: "session-1", iat: now });
    expect(Buffer.from(tok.split(".")[0], "base64url").toString()).not.toMatch(/@|\+91|name/i);
  });
  it("rejects tampering, wrong secret and expiry", () => {
    expect(verifyAttribution(secret, tok.slice(0, -2) + "xx", 30, now)).toBeNull();
    expect(verifyAttribution("b".repeat(32), tok, 30, now)).toBeNull();
    expect(verifyAttribution(secret, tok, 30, now + 31 * 86400)).toBeNull();
    expect(verifyAttribution(secret, tok, 30, now - 3600)).toBeNull(); // issued in the future
    expect(verifyAttribution(secret, "x".repeat(500), 30, now)).toBeNull();
  });
});
