import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./platformSettings.service.js", async () => {
  const { DEFAULT_PLATFORM_SETTINGS } = await import("./monitoring.config.js");
  return { getPlatformSettings: async () => DEFAULT_PLATFORM_SETTINGS };
});

import { __resetPresenceMemory, __setRedisForTests, getPresenceCounts, recordHeartbeat, reportSocketCount, type RedisLike } from "./presence.service.js";

/** Minimal in-process Redis with sorted sets, enough for the commands presence uses. Shared between "instances". */
function makeFakeRedis(opts: { failing?: () => boolean } = {}): RedisLike & { z: Map<string, Map<string, number>>; kv: Map<string, string> } {
  const z = new Map<string, Map<string, number>>();
  const kv = new Map<string, string>();
  const guard = () => { if (opts.failing?.()) throw new Error("ECONNRESET"); };
  const zset = (k: string) => { let s = z.get(k); if (!s) z.set(k, (s = new Map())); return s; };
  return {
    z, kv,
    pipeline() {
      const ops: Array<() => unknown> = [];
      const p = {
        zadd: (k: string, s: number, m: string) => { ops.push(() => zset(k).set(m, s)); return p; },
        pexpire: () => { ops.push(() => 1); return p; },
        zremrangebyscore: (k: string, _min: string, max: number) => { ops.push(() => { for (const [m, s] of zset(k)) if (s <= max) zset(k).delete(m); }); return p; },
        zcount: (k: string, min: number) => { ops.push(() => [...zset(k).values()].filter((s) => s >= min).length); return p; },
        exec: async () => { guard(); return ops.map((f) => [null, f()] as [Error | null, unknown]); },
      };
      return p;
    },
    async zrangebyscore(k, min) { guard(); return [...zset(k)].filter(([, s]) => s >= Number(min)).map(([m]) => m); },
    async mget(...keys) { guard(); return keys.map((k) => kv.get(k) ?? null); },
    async set(k, v) { guard(); kv.set(k, v); return "OK"; },
    async zadd(k, s, m) { guard(); zset(k).set(m, s); return 1; },
  };
}

const NOW = 1_800_000_000_000;
const hb = (userId: string, sessionId: string, isStudent = true, app: "lms" | "admin" | "support" = "lms") => ({ userId, sessionId, isStudent, app });

describe("presence with Redis", () => {
  let redis: ReturnType<typeof makeFakeRedis>;
  beforeEach(() => { __resetPresenceMemory(); redis = makeFakeRedis(); __setRedisForTests(redis); });

  it("counts a student once across tabs and devices, but counts every session", async () => {
    await recordHeartbeat(hb("s1", "tab-a"), NOW);
    await recordHeartbeat(hb("s1", "tab-b"), NOW + 1000); // second tab
    await recordHeartbeat(hb("s1", "phone-1"), NOW + 2000); // another device
    await recordHeartbeat(hb("s2", "tab-a"), NOW + 3000);
    const c = await getPresenceCounts(NOW + 5000);
    expect(c.uniqueStudents).toBe(2);
    expect(c.activeSessions).toBe(4);
    expect(c.source).toBe("redis");
    expect(c.degraded).toBe(false);
  });

  it("keeps students, all users and sessions as different measurements", async () => {
    await recordHeartbeat(hb("s1", "a"), NOW);
    await recordHeartbeat(hb("t1", "a", false, "admin"), NOW);
    await recordHeartbeat(hb("p1", "a", false, "lms"), NOW);
    const c = await getPresenceCounts(NOW + 1000);
    expect(c.uniqueStudents).toBe(1);
    expect(c.activeUsers).toBe(3);
    expect(c.byApp.admin).toBe(1);
  });

  it("expires users that stop heartbeating (window 90 s)", async () => {
    await recordHeartbeat(hb("s1", "a"), NOW);
    await recordHeartbeat(hb("s2", "a"), NOW + 60_000);
    expect((await getPresenceCounts(NOW + 80_000)).uniqueStudents).toBe(2);
    expect((await getPresenceCounts(NOW + 100_000)).uniqueStudents).toBe(1); // s1 silent for 100 s
    expect((await getPresenceCounts(NOW + 200_000)).uniqueStudents).toBe(0);
  });

  it("a returning heartbeat keeps a student active (no double count)", async () => {
    for (let i = 0; i < 10; i++) await recordHeartbeat(hb("s1", "a"), NOW + i * 30_000);
    expect((await getPresenceCounts(NOW + 10 * 30_000)).uniqueStudents).toBe(1);
  });

  it("is consistent across multiple backend instances sharing Redis", async () => {
    // Two instances writing to the same Redis: the second sees the first's students.
    await recordHeartbeat(hb("s1", "a"), NOW); // instance A
    await recordHeartbeat(hb("s2", "b"), NOW); // instance B (same store)
    await recordHeartbeat(hb("s1", "c"), NOW); // same student, instance B
    expect((await getPresenceCounts(NOW + 1000)).uniqueStudents).toBe(2);
  });

  it("sums socket connections reported by each instance", async () => {
    redis.z.set("funt:presence:sockets", new Map([["inst-a", NOW], ["inst-b", NOW]]));
    redis.kv.set("funt:presence:sockets:inst-a", "7");
    redis.kv.set("funt:presence:sockets:inst-b", "5");
    expect((await getPresenceCounts(NOW + 1000)).socketConnections).toBe(12);
    await reportSocketCount(3, NOW);
    expect((await getPresenceCounts(NOW + 1000)).socketConnections).toBe(15);
  });
});

describe("presence when Redis fails or is absent", () => {
  beforeEach(() => { __resetPresenceMemory(); });

  it("falls back to memory and flags the result degraded when Redis is configured but down", async () => {
    let down = false;
    __setRedisForTests(makeFakeRedis({ failing: () => down }));
    await recordHeartbeat(hb("s1", "a"), NOW);
    down = true;
    await recordHeartbeat(hb("s2", "a"), NOW + 1000); // write fails, still recorded in memory
    const c = await getPresenceCounts(NOW + 2000);
    expect(c.source).toBe("memory");
    expect(c.degraded).toBe(true);
    expect(c.uniqueStudents).toBe(2); // memory saw both on this instance
    down = false;
    expect((await getPresenceCounts(NOW + 3000)).source).toBe("redis"); // recovers by itself
  });

  it("works without Redis and is not flagged degraded when Redis is simply not configured", async () => {
    __setRedisForTests(null);
    await recordHeartbeat(hb("s1", "a"), NOW);
    await recordHeartbeat(hb("s1", "b"), NOW);
    const c = await getPresenceCounts(NOW + 1000);
    expect(c.uniqueStudents).toBe(1);
    expect(c.activeSessions).toBe(2);
    expect(c.source).toBe("memory");
    expect(c.degraded).toBe(false);
  });

  it("heartbeats never throw when Redis errors", async () => {
    __setRedisForTests(makeFakeRedis({ failing: () => true }));
    await expect(recordHeartbeat(hb("s1", "a"), NOW)).resolves.toBeUndefined();
  });
});
