import { describe, it, expect } from "vitest";
import { DEFAULT_VIDEO_MONITORING_SETTINGS, normalizeSettings } from "./videoMonitoring.config.js";
import {
  alertCategory,
  computeConcurrentOverlaps,
  evaluateRisk,
  signalSignature,
  type RiskFacts,
} from "./videoRisk.core.js";

const NOW = new Date("2025-06-15T12:00:00Z");
const S = DEFAULT_VIDEO_MONITORING_SETTINGS;
const mins = (n: number) => n * 60_000;
const hours = (n: number) => n * 3600_000;
const days = (n: number) => n * 86400_000;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

function facts(partial: Partial<RiskFacts> = {}): RiskFacts {
  return { now: NOW, fullViews: [], deviceSessions: [], networkSessions: [], playSessions: [], ...partial };
}
const views = (moduleId: string, n: number, courseId = "C1", within = days(2)) =>
  Array.from({ length: n }, (_, i) => ({ moduleId, courseId, at: ago(within - i * mins(30)) }));
const span = (startAgoMs: number, lenMs: number) => ({ from: ago(startAgoMs), to: ago(startAgoMs - lenMs) });
const ids = (r: ReturnType<typeof evaluateRisk>) => r.signals.map((s) => s.ruleId);

describe("Rule A: excessive full-video replays", () => {
  it("flags 5 full views of one video within 7 days as a LOW engagement anomaly", () => {
    const r = evaluateRisk(facts({ fullViews: views("M1", 5) }), S);
    expect(ids(r)).toEqual(["REPLAY"]);
    expect(r.score).toBe(10);
    expect(r.level).toBe("LOW");
    expect(alertCategory(r.signals)).toBe("ENGAGEMENT_ANOMALY");
  });

  it("does not treat a student watching 5 or 6 times on one device as account sharing", () => {
    const sessions = Array.from({ length: 6 }, (_, i) => ({ deviceHash: "dev-A", deviceLabel: "macOS - Chrome", startedAt: ago(hours(i + 1)) }));
    const r = evaluateRisk(
      facts({
        fullViews: views("M1", 6),
        deviceSessions: sessions,
        networkSessions: sessions.map((s) => ({ ipPrefix: "203.0.113.0/24", startedAt: s.startedAt })),
        playSessions: sessions.map((s, i) => ({ sessionId: `s${i}`, moduleId: "M1", deviceHash: "dev-A", deviceLabel: "x", spans: [{ from: s.startedAt, to: new Date(s.startedAt.getTime() + mins(20)) }] })),
      }),
      S
    );
    expect(ids(r)).toEqual(["REPLAY"]);
    expect(r.level).toBe("LOW");
    expect(r.signals.some((s) => ["DEVICES", "CONCURRENT"].includes(s.ruleId))).toBe(false);
  });

  it("does not flag 4 views, or views older than the window", () => {
    expect(evaluateRisk(facts({ fullViews: views("M1", 4) }), S).signals).toHaveLength(0);
    expect(evaluateRisk(facts({ fullViews: views("M1", 8, "C1", days(20)) }), S).signals).toHaveLength(0);
  });

  it("counts views per video, not across videos", () => {
    const r = evaluateRisk(facts({ fullViews: [...views("M1", 3), ...views("M2", 3)] }), S);
    expect(ids(r)).not.toContain("REPLAY");
  });
});

describe("Rule B: multiple devices", () => {
  const dev = (hash: string, h: number) => ({ deviceHash: hash, deviceLabel: hash, startedAt: ago(hours(h)) });
  it("flags 3 distinct devices inside 24 hours (+20)", () => {
    const r = evaluateRisk(facts({ deviceSessions: [dev("a", 1), dev("b", 5), dev("c", 9)] }), S);
    expect(ids(r)).toEqual(["DEVICES"]);
    expect(r.score).toBe(20);
    expect(r.level).toBe("LOW"); // device changes alone never reach medium
  });
  it("does not flag legitimate switching between two devices", () => {
    expect(evaluateRisk(facts({ deviceSessions: [dev("laptop", 1), dev("phone", 6), dev("laptop", 10)] }), S).signals).toHaveLength(0);
  });
  it("ignores devices outside the observation window", () => {
    expect(evaluateRisk(facts({ deviceSessions: [dev("a", 1), dev("b", 30), dev("c", 40)] }), S).signals).toHaveLength(0);
  });
});

describe("Rule C: concurrent playback", () => {
  const sess = (id: string, device: string, spans: ReturnType<typeof span>[], moduleId = "M1") => ({ sessionId: id, moduleId, deviceHash: device, deviceLabel: device, spans });

  it("flags overlapping playback on two devices (+45, MEDIUM)", () => {
    const r = evaluateRisk(facts({ playSessions: [sess("s1", "A", [span(mins(10), mins(5))]), sess("s2", "B", [span(mins(9), mins(5))])] }), S);
    expect(ids(r)).toEqual(["CONCURRENT"]);
    expect(r.score).toBe(45);
    expect(r.level).toBe("MEDIUM");
    const ev = r.signals[0].evidence as { pairs: Array<{ sessionIds: string[]; overlapSeconds: number }> };
    expect(ev.pairs[0].sessionIds).toEqual(["s1", "s2"]);
    expect(ev.pairs[0].overlapSeconds).toBe(240);
  });

  it("ignores a short reconnection overlap below the grace period", () => {
    const r = evaluateRisk(facts({ playSessions: [sess("s1", "A", [span(mins(10), mins(5))]), sess("s2", "B", [span(mins(5) + 10_000, mins(2))])] }), S);
    expect(r.signals).toHaveLength(0);
  });

  it("ignores overlap on the same device (duplicate tab or refresh)", () => {
    const r = evaluateRisk(facts({ playSessions: [sess("s1", "A", [span(mins(10), mins(5))]), sess("s2", "A", [span(mins(10), mins(5))])] }), S);
    expect(r.signals).toHaveLength(0);
  });

  it("ignores back-to-back playback on different devices (legitimate handover)", () => {
    const r = evaluateRisk(facts({ playSessions: [sess("s1", "A", [span(mins(20), mins(10))]), sess("s2", "B", [span(mins(10), mins(10))])] }), S);
    expect(r.signals).toHaveLength(0);
  });

  it("respects a configurable grace period", () => {
    const pairs = computeConcurrentOverlaps([sess("s1", "A", [span(mins(10), mins(2))]), sess("s2", "B", [span(mins(10), mins(2))])], 300, ago(hours(24)).getTime());
    expect(pairs).toHaveLength(0);
  });
});

describe("Rule D: unusual network activity is supporting evidence only", () => {
  const nets = ["1.1.1.0/24", "2.2.2.0/24", "3.3.3.0/24"].map((p, i) => ({ ipPrefix: p, startedAt: ago(hours(i + 1)) }));
  it("never scores or alerts on its own", () => {
    const r = evaluateRisk(facts({ networkSessions: nets }), S);
    expect(r.signals).toHaveLength(0);
    expect(r.score).toBe(0);
    expect(r.hasPrimarySignal).toBe(false);
  });
  it("adds +15 once a primary signal exists", () => {
    const dev = (h: string, i: number) => ({ deviceHash: h, deviceLabel: h, startedAt: ago(hours(i + 1)) });
    const r = evaluateRisk(facts({ networkSessions: nets, deviceSessions: [dev("a", 0), dev("b", 1), dev("c", 2)] }), S);
    expect(ids(r).sort()).toEqual(["DEVICES", "NETWORK"]);
    expect(r.score).toBe(35);
    expect(r.level).toBe("MEDIUM");
  });
});

describe("Rule E: course-wide rewatching", () => {
  it("flags 4 lessons each fully watched 3+ times in 14 days", () => {
    const fv = ["M1", "M2", "M3", "M4"].flatMap((m) => views(m, 3, "C1", days(5)));
    const r = evaluateRisk(facts({ fullViews: fv }), S);
    expect(ids(r)).toEqual(["COURSE_REPLAY"]);
    expect(r.score).toBe(10);
  });
  it("does not flag light revision of a few lessons", () => {
    const fv = ["M1", "M2"].flatMap((m) => views(m, 4, "C1", days(3)));
    expect(ids(evaluateRisk(facts({ fullViews: fv }), S))).not.toContain("COURSE_REPLAY");
  });
});

describe("scoring", () => {
  const everything = (): RiskFacts =>
    facts({
      fullViews: ["M1", "M2", "M3", "M4"].flatMap((m) => views(m, 6, "C1", days(2))),
      deviceSessions: ["a", "b", "c"].map((h, i) => ({ deviceHash: h, deviceLabel: h, startedAt: ago(hours(i + 1)) })),
      networkSessions: ["1.1.1.0/24", "2.2.2.0/24", "3.3.3.0/24"].map((p, i) => ({ ipPrefix: p, startedAt: ago(hours(i + 1)) })),
      playSessions: [
        { sessionId: "s1", moduleId: "M1", deviceHash: "a", deviceLabel: "a", spans: [span(mins(10), mins(5))] },
        { sessionId: "s2", moduleId: "M2", deviceHash: "b", deviceLabel: "b", spans: [span(mins(9), mins(5))] },
      ],
    });

  it("adds each signal once, however many times it occurred", () => {
    const r = evaluateRisk(everything(), S);
    expect(r.signals).toHaveLength(5);
    expect(r.score).toBe(100); // 10 + 20 + 45 + 15 + 10
    expect(r.level).toBe("HIGH");
  });

  it("caps the score at 100", () => {
    const heavy = normalizeSettings({ ...S, weights: { REPLAY: 90, DEVICES: 90, CONCURRENT: 90, NETWORK: 90, COURSE_REPLAY: 90 } });
    expect(evaluateRisk(everything(), heavy).score).toBe(100);
  });

  it("honours rule enable/disable switches", () => {
    const s = normalizeSettings({ ...S, rulesEnabled: { ...S.rulesEnabled, CONCURRENT: false } });
    const r = evaluateRisk(everything(), s);
    expect(ids(r)).not.toContain("CONCURRENT");
    expect(r.score).toBe(55);
  });

  it("uses configurable level thresholds", () => {
    const s = normalizeSettings({ ...S, mediumThreshold: 10, highThreshold: 20 });
    expect(evaluateRisk(facts({ fullViews: views("M1", 5) }), s).level).toBe("MEDIUM");
  });

  it("expires the score when signals fall out of their window", () => {
    const withinWindow = facts({ fullViews: views("M1", 5, "C1", days(2)) });
    expect(evaluateRisk(withinWindow, S).score).toBe(10);
    const later = facts({ now: new Date(NOW.getTime() + days(9)), fullViews: withinWindow.fullViews });
    expect(evaluateRisk(later, S).score).toBe(0);
  });

  it("records the rule version used", () => {
    const s = normalizeSettings({ ...S, ruleVersion: 7 });
    expect(evaluateRisk(facts(), s).ruleVersion).toBe(7);
  });

  it("builds a stable signature for deduplicating incidents", () => {
    expect(signalSignature([{ ruleId: "DEVICES" }, { ruleId: "CONCURRENT" }])).toBe(signalSignature([{ ruleId: "CONCURRENT" }, { ruleId: "DEVICES" }]));
  });
});
