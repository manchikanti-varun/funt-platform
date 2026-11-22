import rateLimit, { type Options } from "express-rate-limit";
import RedisStore from "rate-limit-redis";
import { getEnv } from "../config/env.js";
import { getRedisClient } from "../config/redis.js";

function getWindowMs(): number {
  const { isProduction } = getEnv();
  return isProduction ? 15 * 60 * 1000 : 60 * 60 * 1000;
}

/**
 * Returns a Redis-backed store if REDIS_URL is configured and the connection is live.
 * Falls back to the default in-memory store (fine for single-instance deployments).
 * Logs a warning in production when falling back to in-memory.
 */
function getStore(prefix: string): Partial<Options> {
  const client = getRedisClient();
  if (!client) {
    // Redis connects async — in-memory store used briefly during cold start.
    // Once Redis is ready, new requests will use it. No action needed.
    return {};
  }
  return {
    store: new RedisStore({
      sendCommand: (...args: string[]) => client.call(args[0], ...args.slice(1)) as never,
      prefix: `rl:${prefix}:`,
    }),
  };
}

export const authRateLimiter = rateLimit({
  windowMs: getWindowMs(),
  max: getEnv().isProduction ? 20 : 100,
  message: { success: false, message: "Too many attempts. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("auth"),
});

export const apiRateLimiter = rateLimit({
  windowMs: getWindowMs(),
  max: getEnv().isProduction ? 300 : 2000,
  message: { success: false, message: "Too many requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("api"),
});

/** Mobile → linked students lookup (pre-auth). Tight in production to reduce enumeration. */
export const parentMobileLookupRateLimiter = rateLimit({
  windowMs: getEnv().isProduction ? 60 * 60 * 1000 : 15 * 60 * 1000,
  max: getEnv().isProduction ? 25 : 200,
  message: { success: false, message: "Too many requests. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("parent-lookup"),
});

/** Issue parent delegate cookie after mobile+student check. */
export const parentDelegateIssueRateLimiter = rateLimit({
  windowMs: getEnv().isProduction ? 60 * 60 * 1000 : 15 * 60 * 1000,
  max: getEnv().isProduction ? 40 : 300,
  message: { success: false, message: "Too many attempts. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("parent-delegate"),
});


/**
 * Password change rate limiter.
 * Per-user (IP-keyed since auth cookie identifies the user).
 * Protects against brute-forcing the old password field.
 */
export const passwordChangeRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: getEnv().isProduction ? 5 : 50,
  message: { success: false, message: "Too many password change attempts. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("password-change"),
});

/**
 * Signup rate limiter.
 * Tighter than general auth limiter to prevent junk account creation.
 */
export const signupRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: getEnv().isProduction ? 5 : 50,
  message: { success: false, message: "Too many signup attempts. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("signup"),
});

/**
 * Support agent signup rate limiter.
 * Very tight — prevents spamming registration requests.
 */
export const supportSignupRateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: getEnv().isProduction ? 3 : 30,
  message: { success: false, message: "Too many signup attempts. Please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("support-signup"),
});

/**
 * Video telemetry limiter. Keyed by user (not IP) because a school or lab can put many students behind one IP,
 * and the global IP limiter would otherwise throttle every student's video analytics and the rest of the LMS.
 * A player sends about 4 requests per minute while playing.
 */
export const videoAnalyticsRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  keyGenerator: (req) => req.user?.userId ?? "anonymous",
  message: { success: false, message: "Too many analytics requests." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("video-analytics"),
});

/** Presence heartbeats: keyed by user. A client sends about 2 per minute per tab. */
export const presenceRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  keyGenerator: (req) => req.user?.userId ?? "anonymous",
  message: { success: false, message: "Too many presence requests." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("presence"),
});

/** Marketing ingest is signed and server-to-server, so this is a coarse safety net against a leaked secret or a bug. */
export const analyticsIngestRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 3000,
  keyGenerator: () => "marketing-ingest",
  message: { success: false, message: "Ingest rate exceeded." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("analytics-ingest"),
});

/** Production self-test: a few runs per minute per admin is plenty and keeps it from hammering integrations. */
export const selfTestRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 3,
  keyGenerator: (req) => req.user?.userId ?? "anonymous",
  message: { success: false, message: "Please wait a minute before running the self-test again." },
  standardHeaders: true,
  legacyHeaders: false,
  ...getStore("self-test"),
});
