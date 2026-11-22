import { describe, it, expect } from "vitest";
import { csvCell, dayLabels, istDayLabel, istDayStart, resolveAnalyticsRange, toCsv } from "./common.js";
import { deriveCapacityEstimate, SAFETY_FACTOR, type ReportLike } from "./capacity.service.js";
import { levelForLatency, levelForRate } from "./health.service.js";

describe("IST day boundaries and ranges", () => {
  it("starts the IST day at 18:30 UTC of the previous day", () => {
    expect(istDayStart(new Date("2025-03-10T10:00:00Z")).toISOString()).toBe("2025-03-09T18:30:00.000Z");
    expect(istDayStart(new Date("2025-03-10T19:00:00Z")).toISOString()).toBe("2025-03-10T18:30:00.000Z");
    expect(istDayLabel(new Date("2025-03-10T19:00:00Z"))).toBe("2025-03-11");
  });
  it("resolves presets in IST", () => {
    const now = new Date("2025-03-10T10:00:00Z");
    expect(resolveAnalyticsRange({ range: "today" }, now).from.toISOString()).toBe("2025-03-09T18:30:00.000Z");
    const y = resolveAnalyticsRange({ range: "yesterday" }, now);
    expect(y.from.toISOString()).toBe("2025-03-08T18:30:00.000Z");
    expect(y.to.toISOString()).toBe("2025-03-09T18:29:59.999Z");
    expect(resolveAnalyticsRange({ range: "7d" }, now).days).toBe(7);
    expect(resolveAnalyticsRange({ range: "90d" }, now).days).toBe(90);
  });
  it("validates custom ranges", () => {
    const now = new Date("2025-03-10T10:00:00Z");
    expect(() => resolveAnalyticsRange({ range: "custom", from: "2025-03-01" }, now)).toThrow();
    expect(() => resolveAnalyticsRange({ range: "custom", from: "2025-03-05", to: "2025-03-01" }, now)).toThrow();
    expect(() => resolveAnalyticsRange({ range: "custom", from: "2020-01-01", to: "2025-03-01" }, now)).toThrow(/400/);
    const r = resolveAnalyticsRange({ range: "custom", from: "2025-03-01", to: "2025-03-03" }, now);
    expect(r.days).toBe(3);
    expect(dayLabels(r)).toEqual(["2025-03-01", "2025-03-02", "2025-03-03"]);
  });
});

describe("CSV safety", () => {
  it("neutralises spreadsheet formulas", () => {
    for (const bad of ["=HYPERLINK(\"http://x\")", "+1+1", "-2+3", "@SUM(A1)", "\tcmd"]) expect(csvCell(bad).replace(/^"/, "").startsWith("'")).toBe(true);
  });
  it("quotes commas, quotes and newlines", () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(toCsv(["a", "b"], [{ a: 1, b: "x,y" }])).toBe('a,b\r\n1,"x,y"\r\n');
  });
});

describe("evidence-based capacity", () => {
  const ok = (over: Partial<ReportLike> = {}): ReportLike => ({ environmentType: "STAGING", thresholdsPassed: true, durationSec: 900, measuredActiveUsers: 200, errorRatePct: 0.1, p95Ms: 400, testDate: "2025-03-01", reportId: "R1", ...over });

  it("says not verified without any report", () => {
    expect(deriveCapacityEstimate([]).status).toBe("NOT_VERIFIED");
  });
  it("never derives a number from a local-machine test", () => {
    expect(deriveCapacityEstimate([ok({ environmentType: "LOCAL" })]).status).toBe("NOT_VERIFIED");
  });
  it("requires thresholds passed, a sustained run and platform-measured users", () => {
    expect(deriveCapacityEstimate([ok({ thresholdsPassed: false })]).status).toBe("NOT_VERIFIED");
    expect(deriveCapacityEstimate([ok({ durationSec: 120 })]).status).toBe("NOT_VERIFIED");
    expect(deriveCapacityEstimate([ok({ measuredActiveUsers: 0 })]).status).toBe("NOT_VERIFIED");
  });
  it("recommends a safe range below the highest verified level", () => {
    const e = deriveCapacityEstimate([ok({ measuredActiveUsers: 100 }), ok({ measuredActiveUsers: 300, reportId: "R2" }), ok({ measuredActiveUsers: 900, thresholdsPassed: false })]);
    expect(e.status).toBe("VERIFIED");
    if (e.status === "VERIFIED") {
      expect(e.highestVerifiedStudents).toBe(300);
      expect(e.recommendedSafeStudents).toBe(Math.floor(300 * SAFETY_FACTOR));
      expect(e.basedOn).toBe("R2");
    }
  });
});

describe("alert threshold levels", () => {
  it("ignores rates and latency with too little traffic", () => {
    expect(levelForRate(50, 5, 2, 5, 30)).toBe("ok");
    expect(levelForLatency(9000, 5, 1500, 3000, 30)).toBe("ok");
  });
  it("classifies warning and high", () => {
    expect(levelForRate(2, 100, 2, 5, 30)).toBe("warning");
    expect(levelForRate(7, 100, 2, 5, 30)).toBe("high");
    expect(levelForLatency(1600, 100, 1500, 3000, 30)).toBe("warning");
    expect(levelForLatency(3100, 100, 1500, 3000, 30)).toBe("high");
    expect(levelForLatency(null, 100, 1500, 3000, 30)).toBe("ok");
  });
});
