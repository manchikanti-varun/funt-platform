import mongoose, { Schema } from "mongoose";

/** Result of a controlled load test. Capacity figures are only ever derived from these records. */
const schema = new Schema(
  {
    reportId: { type: String, required: true, unique: true },
    environmentType: { type: String, required: true, enum: ["PRODUCTION", "STAGING", "LOCAL"] },
    testEnvironment: { type: String, required: true, maxlength: 200 },
    deploymentConfig: { type: String, required: true, maxlength: 1000 },
    testDate: { type: Date, required: true },
    testStart: { type: Date, required: true },
    testEnd: { type: Date, required: true },
    workloadProfile: { type: String, required: true, maxlength: 200 },
    scenario: { type: String, maxlength: 100 },
    virtualUsers: { type: Number, required: true },
    /** Peak unique active students as measured by the platform itself (presence snapshots) during the test. */
    measuredActiveUsers: { type: Number, default: 0 },
    requestRate: { type: Number, required: true },
    p50Ms: { type: Number, required: true },
    p95Ms: { type: Number, required: true },
    p99Ms: { type: Number, required: true },
    errorRatePct: { type: Number, required: true },
    durationSec: { type: Number, required: true },
    thresholdsPassed: { type: Boolean, required: true },
    thresholds: { type: Schema.Types.Mixed },
    /** Server-side readings for the same window (merged histograms), for cross-checking the client-side numbers. */
    serverObserved: { type: Schema.Types.Mixed },
    bottlenecks: { type: [String], default: [] },
    notes: { type: String, maxlength: 2000 },
    k6Version: { type: String, maxlength: 40 },
    createdBy: { type: String, required: true },
  },
  { timestamps: true }
);
schema.index({ testDate: -1 });

export const PlatformCapacityReportModel = mongoose.model("PlatformCapacityReport", schema);
