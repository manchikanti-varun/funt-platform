/**
 * Authenticated presence ("who is using FUNT right now").
 *
 * DEFINITION: a user is ACTIVE if the server received a heartbeat for them inside the active window
 * (default 90 s). The client only sends heartbeats while the tab is visible AND the user has interacted
 * within the idle limit (default 5 minutes), so an abandoned open tab stops counting.
 *
 * Distinct measurements, never interchangeable:
 *   uniqueStudents  distinct STUDENT user ids (tabs and devices of one student count once)
 *   activeUsers     distinct user ids of any role
 *   activeSessions  distinct browser sessions (one per tab / client session id)
 *   videoStreams    playback sessions that reported playing in the last 45 s (Mongo, from Video Intelligence)
 *   socketConnections  Socket.IO connections summed across instances
 *
 * Redis keys (all prefixed funt:presence:, ZSET member -> last heartbeat ms):
 *   students, users, sessions (userId:sessionId), app:<lms|admin|support>, sockets (instances), sockets:<instanceId>
 * Without Redis (or during an outage) an in-memory store is used: correct for ONE instance only, and flagged degraded.
 */
import { getRedisClient } from "../../config/redis.js";
import { appCounters, INSTANCE_ID } from "./instance.js";
import { getPlatformSettings } from "./platformSettings.service.js";

export type PresenceApp = "lms" | "admin" | "support";
export interface PresenceEntry {
  userId: string;
  sessionId: string;
  isStudent: boolean;
  app: PresenceApp;
}
export interface PresenceCounts {
  uniqueStudents: number;
  activeUsers: number;
  activeSessions: number;
  byApp: Record<PresenceApp, number>;
  socketConnections: number;
  source: "redis" | "memory";
  /** Redis is configured but unreachable, so these numbers only cover this instance. */
  degraded: boolean;
}

/** The subset of ioredis this module uses. Lets tests inject a fake. */
export interface RedisLike {
  pipeline(): { zadd(...a: unknown[]): unknown; pexpire(...a: unknown[]): unknown; zremrangebyscore(...a: unknown[]): unknown; zcount(...a: unknown[]): unknown; exec(): Promise<Array<[Error | null, unknown]> | null> };
  zrangebyscore(key: string, min: number | string, max: number | string): Promise<string[]>;
  mget(...keys: string[]): Promise<Array<string | null>>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  zadd(key: string, score: number, member: string): Promise<unknown>;
}

const P = "funt:presence:";
const KEYS = { students: `${P}students`, users: `${P}users`, sessions: `${P}sessions`, sockets: `${P}sockets` };
const appKey = (a: PresenceApp) => `${P}app:${a}`;
const APPS: PresenceApp[] = ["lms", "admin", "support"];
/** Entries older than this multiple of the window are pruned so sets stay bounded. */
const PRUNE_FACTOR = 6;

// ─── In-memory fallback ─────────────────────────────────────────────────────────

class MemoryPresence {
  private z = new Map<string, Map<string, number>>();
  sockets = 0;
  touch(e: PresenceEntry, now: number): void {
    const put = (k: string, m: string) => {
      let s = this.z.get(k);
      if (!s) this.z.set(k, (s = new Map()));
      s.set(m, now);
    };
    put(KEYS.users, e.userId);
    put(KEYS.sessions, `${e.userId}:${e.sessionId}`);
    put(appKey(e.app), e.userId);
    if (e.isStudent) put(KEYS.students, e.userId);
  }
  count(key: string, now: number, windowMs: number): number {
    const s = this.z.get(key);
    if (!s) return 0;
    let n = 0;
    for (const [m, t] of s) {
      if (t >= now - windowMs) n++;
      else if (t < now - windowMs * PRUNE_FACTOR) s.delete(m);
    }
    return n;
  }
}
const memory = new MemoryPresence();

// ─── Public API ─────────────────────────────────────────────────────────────────

let redisOverride: RedisLike | null | undefined;
/** Test hook. `undefined` restores the real client. */
export function __setRedisForTests(r: RedisLike | null | undefined): void {
  redisOverride = r;
}
function redis(): RedisLike | null {
  if (redisOverride !== undefined) return redisOverride;
  return getRedisClient() as unknown as RedisLike | null;
}
const redisConfigured = (): boolean => redisOverride !== undefined ? redisOverride !== null : !!process.env.REDIS_URL?.trim();

export async function recordHeartbeat(entry: PresenceEntry, now = Date.now()): Promise<void> {
  const { presenceWindowSeconds } = await getPlatformSettings();
  const windowMs = presenceWindowSeconds * 1000;
  memory.touch(entry, now);
  const r = redis();
  if (!r) return;
  try {
    const p = r.pipeline();
    const ttl = windowMs * PRUNE_FACTOR;
    const targets: Array<[string, string]> = [
      [KEYS.users, entry.userId],
      [KEYS.sessions, `${entry.userId}:${entry.sessionId}`],
      [appKey(entry.app), entry.userId],
    ];
    if (entry.isStudent) targets.push([KEYS.students, entry.userId]);
    for (const [k, m] of targets) {
      p.zadd(k, now, m);
      p.pexpire(k, ttl);
      if (Math.random() < 0.05) p.zremrangebyscore(k, "-inf", now - ttl);
    }
    const res = await p.exec();
    if (!res || res.some(([err]) => err)) throw new Error("presence pipeline failed");
  } catch {
    appCounters.presenceRedisFailures++;
  }
}

export async function reportSocketCount(count: number, now = Date.now()): Promise<void> {
  memory.sockets = count;
  const r = redis();
  if (!r) return;
  try {
    await r.set(`${KEYS.sockets}:${INSTANCE_ID}`, String(count), "EX", 150);
    await r.zadd(KEYS.sockets, now, INSTANCE_ID);
  } catch {
    appCounters.presenceRedisFailures++;
  }
}

export async function getPresenceCounts(now = Date.now()): Promise<PresenceCounts> {
  const { presenceWindowSeconds } = await getPlatformSettings();
  const windowMs = presenceWindowSeconds * 1000;
  const r = redis();
  if (r) {
    try {
      const p = r.pipeline();
      const keys = [KEYS.students, KEYS.users, KEYS.sessions, ...APPS.map(appKey)];
      for (const k of keys) p.zcount(k, now - windowMs, "+inf");
      const res = await p.exec();
      if (!res || res.some(([err]) => err)) throw new Error("presence read failed");
      const n = res.map(([, v]) => Number(v) || 0);
      const instances = await r.zrangebyscore(KEYS.sockets, now - 150_000, "+inf");
      const vals = instances.length ? await r.mget(...instances.map((i) => `${KEYS.sockets}:${i}`)) : [];
      return {
        uniqueStudents: n[0],
        activeUsers: n[1],
        activeSessions: n[2],
        byApp: { lms: n[3], admin: n[4], support: n[5] },
        socketConnections: vals.reduce((a, v) => a + (Number(v) || 0), 0),
        source: "redis",
        degraded: false,
      };
    } catch {
      appCounters.presenceRedisFailures++;
    }
  }
  return {
    uniqueStudents: memory.count(KEYS.students, now, windowMs),
    activeUsers: memory.count(KEYS.users, now, windowMs),
    activeSessions: memory.count(KEYS.sessions, now, windowMs),
    byApp: { lms: memory.count(appKey("lms"), now, windowMs), admin: memory.count(appKey("admin"), now, windowMs), support: memory.count(appKey("support"), now, windowMs) },
    socketConnections: memory.sockets,
    source: "memory",
    degraded: redisConfigured(),
  };
}

/** Test helper: clears the in-memory fallback. */
export function __resetPresenceMemory(): void {
  (memory as unknown as { z: Map<string, unknown> }).z.clear();
  memory.sockets = 0;
}
