/**
 * Capacity reports and the evidence-based capacity estimate.
 *
 * RULE: a numeric "safe concurrency" is produced only from a load test that
 *   - ran against STAGING or PRODUCTION (a local-machine run proves nothing about the deployment),
 *   - passed all of its thresholds,
 *   - was sustained for at least MIN_DURATION_SEC,
 *   - and had its active-user count measured by the platform itself (presence snapshots).
 * Otherwise the answer is "Capacity not yet verified".
 */
import crypto from "node:crypto";
import { PlatformCapacityReportModel } from "../../models/PlatformCapacityReport.model.js";
import { PlatformSnapshotModel } from "../../models/PlatformSnapshot.model.js";
import { getApiSummary } from "./apiMetrics.service.js";

export const MIN_DURATION_SEC = 600;
/** Recommended operating point as a fraction of the highest verified level, leaving headroom for spikes. */
export const SAFETY_FACTOR = 0.7;

export interface ReportLike {
  environmentType: "PRODUCTION" | "STAGING" | "LOCAL";
  thresholdsPassed: boolean;
  durationSec: number;
  measuredActiveUsers: number;
  errorRatePct: number;
  p95Ms: number;
  testDate: Date | string;
  reportId?: string;
}

export type CapacityEstimate =
  | { status: "NOT_VERIFIED"; reason: string; evidenceCount: 0 | number }
  | { status: "VERIFIED"; highestVerifiedStudents: number; recommendedSafeStudents: number; basedOn: string; testDate: string; safetyFactor: number; caveat: string };

export function deriveCapacityEstimate(reports: ReportLike[]): CapacityEstimate {
  const eligible = reports.filter(
    (r) => (r.environmentType === "STAGING" || r.environmentType === "PRODUCTION") && r.thresholdsPassed && r.durationSec >= MIN_DURATION_SEC && r.measuredActiveUsers > 0
  );
  if (eligible.length === 0) {
    const why = reports.length === 0
      ? "No load test results have been recorded."
      : "No recorded test was a passed, sustained (10+ minute) run on staging or production with platform-measured active users.";
    return { status: "NOT_VERIFIED", reason: why, evidenceCount: 0 };
  }
  const best = [...eligible].sort((a, b) => b.measuredActiveUsers - a.measuredActiveUsers)[0];
  return {
    status: "VERIFIED",
    highestVerifiedStudents: best.measuredActiveUsers,
    recommendedSafeStudents: Math.max(1, Math.floor(best.measuredActiveUsers * SAFETY_FACTOR)),
    basedOn: best.reportId ?? "report",
    testDate: new Date(best.testDate).toISOString(),
    safetyFactor: SAFETY_FACTOR,
    caveat: "Valid for the tested workload and deployment configuration only. Re-test after infrastructure or code changes.",
  };
}

export interface ReportInput {
  environmentType: "PRODUCTION" | "STAGING" | "LOCAL";
  testEnvironment: string;
  deploymentConfig: string;
  testStart: Date;
  testEnd: Date;
  workloadProfile: string;
  scenario?: string;
  virtualUsers: number;
  requestRate: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
  errorRatePct: number;
  thresholdsPassed: boolean;
  thresholds?: Record<string, unknown>;
  bottlenecks?: string[];
  notes?: string;
  k6Version?: string;
}

/** Stores a report and fills in what the PLATFORM itself observed in the test window. */
export async function addCapacityReport(input: ReportInput, createdBy: string) {
  const [peak, server] = await Promise.all([
    PlatformSnapshotModel.findOne({ ts: { $gte: input.testStart, $lte: input.testEnd } }).sort({ uniqueStudents: -1 }).select("uniqueStudents ts").lean().exec(),
    getApiSummary(input.testStart, input.testEnd, { includeInternal: true }),
  ]);
  const doc = await PlatformCapacityReportModel.create({
    ...input,
    reportId: `CAP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString("hex").toUpperCase()}`,
    testDate: input.testEnd,
    durationSec: Math.round((input.testEnd.getTime() - input.testStart.getTime()) / 1000),
    measuredActiveUsers: (peak?.uniqueStudents as number | undefined) ?? 0,
    serverObserved: server,
    createdBy,
  });
  return doc.toObject();
}

export async function listCapacityReports(limit = 50) {
  const reports = await PlatformCapacityReportModel.find().sort({ testDate: -1 }).limit(limit).lean().exec();
  return { reports, estimate: deriveCapacityEstimate(reports as unknown as ReportLike[]) };
}
