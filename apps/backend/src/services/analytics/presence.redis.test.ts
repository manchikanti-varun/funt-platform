/** Presence against a REAL redis-server (throw-away process). Skipped when redis-server is not installed. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Redis } from "ioredis";
import { findRedisServer, startTestRedis, type TestRedis } from "../../testing/redisTestServer.js";

vi.mock("./platformSettings.service.js", async () => {
  const { DEFAULT_PLATFORM_SETTINGS } = await import("./monitoring.config.js");
  return { getPlatformSettings: async () => DEFAULT_PLATFORM_SETTINGS };
});

import { __resetPresenceMemory, __setRedisForTests, getPresenceCounts, recordHeartbeat, reportSocketCount, type RedisLike } from "./presence.service.js";

const available = !!findRedisServer();
const hb = (userId: string, sessionId: string, isStudent = true, app: "lms" | "admin" | "support" = "lms") => ({ userId, sessionId, isStudent, app });

describe.skipIf(!available)("presence on real Redis", () => {
  let server: TestRedis;
  let a: Redis; // "backend instance A"
  let b: Redis; // "backend instance B"
  const opts = { maxRetriesPerRequest: 1, retryStrategy: () => null };

  beforeAll(async () => {
    server = (await startTestRedis())!;
    a = new Redis(server.url, opts);
    b = new Redis(server.url, opts);
    await Promise.all([a.ping(), b.ping()]);
  }, 30_000);
  afterAll(async () => {
    a?.disconnect();
    b?.disconnect();
    await server?.stop();
  });
  beforeEach(async () => {
    __resetPresenceMemory();
    await a.flushall();
    __setRedisForTests(a as unknown as RedisLike);
  });

  it("dedupes tabs and devices across two backend instances sharing the same Redis", async () => {
    const now = Date.now();
    __setRedisForTests(a as unknown as RedisLike);
    await recordHeartbeat(hb("s1", "tab-1"), now);
    await recordHeartbeat(hb("s2", "tab-1"), now);
    __setRedisForTests(b as unknown as RedisLike); // a second instance receives the same student on another device
    await recordHeartbeat(hb("s1", "phone-1"), now);
    await recordHeartbeat(hb("t1", "tab-1", false, "admin"), now);
    const c = await getPresenceCounts(now + 1000);
    expect(c).toMatchObject({ uniqueStudents: 2, activeUsers: 3, activeSessions: 4, source: "redis", degraded: false });
    expect(c.byApp).toMatchObject({ lms: 2, admin: 1 });
  });

  it("expires students after the 90 s window and keeps active ones", async () => {
    const now = Date.now();
    await recordHeartbeat(hb("s1", "t"), now - 100_000);
    await recordHeartbeat(hb("s2", "t"), now - 30_000);
    const c = await getPresenceCounts(now);
    expect(c.uniqueStudents).toBe(1);
    expect(c.activeSessions).toBe(1);
  });

  it("bounds key lifetime with a TTL so abandoned data cannot accumulate", async () => {
    await recordHeartbeat(hb("s1", "t"), Date.now());
    const ttl = await a.pttl("funt:presence:students");
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(90_000 * 6);
  });

  it("sums sockets reported by each instance and ignores instances that stopped reporting", async () => {
    const now = Date.now();
    await reportSocketCount(4, now);
    await a.zadd("funt:presence:sockets", now, "other-instance");
    await a.set("funt:presence:sockets:other-instance", "6", "EX", 150);
    await a.zadd("funt:presence:sockets", now - 400_000, "dead-instance");
    await a.set("funt:presence:sockets:dead-instance", "99", "EX", 150);
    expect((await getPresenceCounts(now + 1000)).socketConnections).toBe(10);
  });

  it("falls back to memory when Redis goes down, flags it degraded, and recovers when Redis returns", async () => {
    const now = Date.now();
    await recordHeartbeat(hb("s1", "t"), now);
    expect((await getPresenceCounts(now + 1000)).source).toBe("redis");

    await server.stop(); // outage
    await recordHeartbeat(hb("s2", "t"), now + 2000); // must not throw
    const down = await getPresenceCounts(now + 3000);
    expect(down).toMatchObject({ source: "memory", degraded: true });
    expect(down.uniqueStudents).toBeGreaterThanOrEqual(1); // this instance still counts what it saw

    await server.start(); // recovery on the same port
    const fresh = new Redis(server.url, opts);
    await fresh.ping();
    __setRedisForTests(fresh as unknown as RedisLike);
    await recordHeartbeat(hb("s3", "t"), Date.now());
    const back = await getPresenceCounts(Date.now() + 1000);
    expect(back).toMatchObject({ source: "redis", degraded: false, uniqueStudents: 1 });
    fresh.disconnect();
  }, 30_000);
});
