import { describe, it, expect } from "vitest";
import {
  applyBatch,
  appendPlaySpan,
  bucketCount,
  coveredSeconds,
  createSessionState,
  effectiveBucketSeconds,
  limitIntervalCount,
  mergeIntervals,
  passesFromSeconds,
  sanitizeIntervals,
  toNetworkPrefix,
  type RawInterval,
  type SessionState,
} from "./videoAnalytics.core.js";

const DURATION = 600; // 10 minute video
const BUCKET = 5;
const OPTS = { fullViewThreshold: 0.9, elapsedMs: 10 * 60_000 };

function fresh(): SessionState {
  return createSessionState(DURATION, BUCKET);
}
/** An honest interval: contiguous playback at the given rate. */
function play(start: number, end: number, rate = 1): RawInterval {
  return { start, end, rate, wallMs: ((end - start) / rate) * 1000 };
}

describe("interval helpers", () => {
  it("merges overlapping and touching intervals", () => {
    expect(mergeIntervals([[0, 10], [10.5, 20], [30, 40], [35, 50]])).toEqual([[0, 20], [30, 50]]);
  });
  it("measures unique coverage, not total play", () => {
    expect(coveredSeconds(mergeIntervals([[0, 60], [0, 60], [30, 90]]))).toBe(90);
  });
  it("bounds the stored interval list by bridging the smallest gaps", () => {
    const many: [number, number][] = Array.from({ length: 500 }, (_, i) => [i * 10, i * 10 + 5]);
    const limited = limitIntervalCount(many, 200);
    expect(limited.length).toBe(200);
    expect(coveredSeconds(limited)).toBeGreaterThanOrEqual(coveredSeconds(many));
  });
  it("keeps bucket count bounded for very long videos", () => {
    expect(bucketCount(4 * 3600, effectiveBucketSeconds(4 * 3600, 2))).toBeLessThanOrEqual(1500);
  });
  it("truncates network identifiers to a coarse prefix", () => {
    expect(toNetworkPrefix("203.0.113.57")).toBe("203.0.113.0/24");
    expect(toNetworkPrefix("::ffff:203.0.113.57")).toBe("203.0.113.0/24");
    expect(toNetworkPrefix("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(toNetworkPrefix("")).toBe("");
  });
});

describe("applyBatch: normal playback", () => {
  it("credits a normal 60s watch at 1x", () => {
    const { state, delta } = applyBatch(fresh(), [play(0, 60)], OPTS);
    expect(delta.watchedSeconds).toBe(60);
    expect(delta.playSeconds).toBe(60);
    expect(delta.firstWatch).toBe(true);
    expect(coveredSeconds(state.intervals)).toBe(60);
    expect(state.isFullView).toBe(false);
  });

  it("handles pause and resume as separate contiguous ranges", () => {
    let r = applyBatch(fresh(), [play(0, 30)], OPTS);
    r = applyBatch(r.state, [play(30, 60)], OPTS); // resumed where it stopped
    expect(coveredSeconds(r.state.intervals)).toBe(60);
    expect(r.state.intervals).toHaveLength(1);
    expect(r.state.playSeconds).toBe(60);
    expect(r.delta.firstWatch).toBe(false);
  });

  it("does not credit skipped regions when the student seeks forward", () => {
    // The player stops one interval at the seek and starts a new one at the target: 100-200 is never reported.
    const { state } = applyBatch(fresh(), [play(0, 40), play(300, 340)], OPTS);
    expect(coveredSeconds(state.intervals)).toBe(80);
    expect(state.isFullView).toBe(false);
  });
});

describe("applyBatch: full views", () => {
  it("does not count seeking to the end as a completion", () => {
    // Repeatedly jumping to the end only produces tiny or zero length intervals.
    const jumps = Array.from({ length: 20 }, () => play(DURATION - 0.3, DURATION));
    const { state, delta } = applyBatch(fresh(), jumps, OPTS);
    expect(state.isFullView).toBe(false);
    expect(delta.becameFullView).toBe(false);
  });

  it("rejects a forged interval that claims the whole video in a few seconds", () => {
    const forged: RawInterval = { start: 0, end: DURATION, rate: 1, wallMs: 5000 };
    const { state, delta } = applyBatch(fresh(), [forged], { ...OPTS, elapsedMs: 6000 });
    expect(state.isFullView).toBe(false);
    expect(delta.watchedSeconds).toBeLessThan(15);
  });

  it("marks a full view at exactly the 90% unique threshold, once", () => {
    let r = applyBatch(fresh(), [play(0, 538)], OPTS); // 89.67%
    expect(r.state.isFullView).toBe(false);
    r = applyBatch(r.state, [play(538, 541)], OPTS); // 90.17%
    expect(r.state.isFullView).toBe(true);
    expect(r.delta.becameFullView).toBe(true);
    r = applyBatch(r.state, [play(541, 560)], OPTS);
    expect(r.delta.becameFullView).toBe(false);
  });

  it("does not let replaying one part reach full view", () => {
    let st = fresh();
    for (let i = 0; i < 6; i++) st = applyBatch(st, [play(0, 120)], OPTS).state;
    expect(st.isFullView).toBe(false);
    expect(coveredSeconds(st.intervals)).toBe(120);
    expect(st.watchedSeconds).toBe(720); // total watched keeps counting
  });

  it("starts from scratch when a completed video is reopened (new session state)", () => {
    const first = applyBatch(fresh(), [play(0, 600)], OPTS);
    expect(first.state.isFullView).toBe(true);
    const reopened = applyBatch(fresh(), [play(0, 10)], OPTS);
    expect(reopened.state.isFullView).toBe(false);
    expect(reopened.delta.firstWatch).toBe(true);
  });
});

describe("applyBatch: rewatching and heatmap passes", () => {
  it("adds a pass for each bucket that is watched again", () => {
    let r = applyBatch(fresh(), [play(0, 30)], OPTS);
    expect([...r.delta.passDelta.values()].every((n) => n === 1)).toBe(true);
    expect(r.delta.passDelta.size).toBe(6);
    r = applyBatch(r.state, [play(0, 30)], OPTS); // rewatch the same 30s (seek back)
    expect(r.delta.passDelta.size).toBe(6);
    expect(r.state.bucketSecs.slice(0, 6).every((s) => s === 10)).toBe(true);
    expect(coveredSeconds(r.state.intervals)).toBe(30); // unique coverage unchanged
  });

  it("splitting playback into 15s flushes does not create extra passes", () => {
    let st = fresh();
    let totalPasses = 0;
    for (let t = 0; t < 60; t += 15) {
      const r = applyBatch(st, [play(t, t + 15)], OPTS);
      st = r.state;
      totalPasses += [...r.delta.passDelta.values()].reduce((a, b) => a + b, 0);
    }
    expect(totalPasses).toBe(12); // 60s / 5s buckets, each exactly once
  });

  it("passesFromSeconds rounds to the nearest whole bucket", () => {
    expect(passesFromSeconds(2.4, 5)).toBe(0);
    expect(passesFromSeconds(2.5, 5)).toBe(1);
    expect(passesFromSeconds(10, 5)).toBe(2);
  });
});

describe("applyBatch: playback speed and validation", () => {
  it("credits 2x playback: 60s of video in 30s of wall time", () => {
    const { delta } = applyBatch(fresh(), [play(0, 60, 2)], OPTS);
    expect(delta.watchedSeconds).toBe(60);
    expect(delta.playSeconds).toBe(30);
  });

  it("rejects playback rates outside 0.25x to 4x", () => {
    const { delta } = applyBatch(fresh(), [{ start: 0, end: 100, rate: 8, wallMs: 12500 }], OPTS);
    expect(delta.watchedSeconds).toBe(0);
    expect(delta.rejected).toBe(1);
  });

  it("limits content to wall time x rate (+ tolerance)", () => {
    const sneaky: RawInterval = { start: 0, end: 300, rate: 2, wallMs: 10_000 }; // 300s in 10s at 2x
    const { delta } = applyBatch(fresh(), [sneaky], OPTS);
    expect(delta.watchedSeconds).toBeLessThanOrEqual(10 * 2 * 1.25 + 1.5 + 0.01);
  });

  it("scales a batch that claims more playing time than the server saw", () => {
    const claimed = [play(0, 120)]; // says 120s of playing...
    const { delta } = applyBatch(fresh(), claimed, { ...OPTS, elapsedMs: 20_000 }); // ...but only 20s passed
    expect(delta.playSeconds).toBeLessThan(30);
    expect(delta.watchedSeconds).toBeLessThan(40);
  });

  it("ignores non-finite, negative and inverted intervals", () => {
    const bad: RawInterval[] = [
      { start: NaN, end: 10, rate: 1, wallMs: 1000 },
      { start: 10, end: 5, rate: 1, wallMs: 1000 },
      { start: 0, end: 10, rate: 1, wallMs: -5 },
      { start: 0, end: 10, rate: 1, wallMs: 0 },
    ];
    expect(sanitizeIntervals(bad, { durationSec: DURATION, elapsedMs: 60_000 }).credited).toHaveLength(0);
  });

  it("clamps intervals to the video duration", () => {
    const { state } = applyBatch(fresh(), [{ start: 590, end: 700, rate: 1, wallMs: 110_000 }], OPTS);
    expect(Math.max(...state.intervals.flat())).toBeLessThanOrEqual(DURATION);
  });
});

describe("play spans", () => {
  it("merges adjacent playing windows and caps the list", () => {
    const t0 = new Date("2025-01-01T10:00:00Z");
    let spans = appendPlaySpan([], t0, new Date(t0.getTime() + 15_000));
    spans = appendPlaySpan(spans, new Date(t0.getTime() + 16_000), new Date(t0.getTime() + 31_000));
    expect(spans).toHaveLength(1);
    for (let i = 0; i < 100; i++) {
      const s = new Date(t0.getTime() + 3600_000 + i * 600_000);
      spans = appendPlaySpan(spans, s, new Date(s.getTime() + 10_000));
    }
    expect(spans.length).toBeLessThanOrEqual(60);
  });
});
