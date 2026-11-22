import mongoose, { Schema } from "mongoose";

export const SECURITY_ALERT_STATUS = ["OPEN", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE", "DISMISSED"] as const;
export type SecurityAlertStatus = (typeof SECURITY_ALERT_STATUS)[number];
export const ACTIVE_ALERT_STATUSES: SecurityAlertStatus[] = ["OPEN", "UNDER_REVIEW"];

const historySchema = new Schema(
  {
    at: { type: Date, required: true, default: Date.now },
    by: { type: String, required: true },
    byName: { type: String, required: false },
    action: {
      type: String,
      required: true,
      enum: ["CREATED", "ESCALATED", "EVIDENCE_UPDATED", "STATUS_CHANGED", "NOTE", "ASSIGNED"],
    },
    fromStatus: { type: String, required: false },
    toStatus: { type: String, required: false },
    note: { type: String, required: false, maxlength: 1000 },
    riskScore: { type: Number, required: false },
  },
  { _id: false }
);

/**
 * Account activity / engagement alert raised by the video monitoring rule engine.
 * At most one ACTIVE alert exists per student (partial unique index), so an ongoing incident updates one record.
 */
const schema = new Schema(
  {
    alertId: { type: String, required: true, unique: true },
    studentId: { type: String, required: true },
    studentName: { type: String, required: false },
    studentFuntId: { type: String, required: false },
    category: { type: String, required: true, enum: ["ENGAGEMENT_ANOMALY", "ACCOUNT_ACTIVITY"] },
    severity: { type: String, required: true, enum: ["LOW", "MEDIUM", "HIGH"] },
    riskScore: { type: Number, required: true },
    peakScore: { type: Number, required: true },
    ruleIds: { type: [String], default: [] },
    signature: { type: String, required: true },
    signals: { type: [Schema.Types.Mixed], default: [] },
    courseId: { type: String, required: false },
    moduleId: { type: String, required: false },
    status: { type: String, required: true, enum: SECURITY_ALERT_STATUS, default: "OPEN" },
    /** Mirrors status in ACTIVE_ALERT_STATUSES. Needed for the partial unique index. */
    active: { type: Boolean, required: true, default: true },
    assignedTo: { type: String, required: false },
    assignedToName: { type: String, required: false },
    ruleVersion: { type: Number, required: true },
    detectedAt: { type: Date, required: true, default: Date.now },
    lastSeenAt: { type: Date, required: true, default: Date.now },
    lastNotifiedAt: { type: Date, required: false },
    notifiedSeverity: { type: String, required: false, enum: ["LOW", "MEDIUM", "HIGH"] },
    closedAt: { type: Date, required: false },
    closedBy: { type: String, required: false },
    closeReason: { type: String, required: false, maxlength: 500 },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true }
);

schema.index({ studentId: 1 }, { unique: true, partialFilterExpression: { active: true } });
schema.index({ studentId: 1, createdAt: -1 });
schema.index({ status: 1, severity: 1, detectedAt: -1 });
schema.index({ active: 1, severity: 1, lastSeenAt: -1 });
schema.index({ closedAt: 1 });

export const SecurityAlertModel = mongoose.model("SecurityAlert", schema);
