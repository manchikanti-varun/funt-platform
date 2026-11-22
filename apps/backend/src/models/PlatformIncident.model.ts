import mongoose, { Schema } from "mongoose";

export const INCIDENT_STATUS = ["OPEN", "ACKNOWLEDGED", "RESOLVED"] as const;
export type IncidentStatus = (typeof INCIDENT_STATUS)[number];
export const INCIDENT_SEVERITY = ["WARNING", "HIGH", "CRITICAL"] as const;
export type IncidentSeverity = (typeof INCIDENT_SEVERITY)[number];

const eventSchema = new Schema(
  {
    at: { type: Date, required: true, default: Date.now },
    by: { type: String, required: true },
    action: { type: String, required: true, enum: ["OPENED", "ESCALATED", "ACKNOWLEDGED", "RESOLVED", "AUTO_RESOLVED", "NOTE"] },
    note: { type: String, maxlength: 1000 },
  },
  { _id: false }
);

/** One active incident per check key (partial unique index), so an ongoing problem updates a single record. */
const schema = new Schema(
  {
    incidentId: { type: String, required: true, unique: true },
    key: { type: String, required: true },
    title: { type: String, required: true },
    severity: { type: String, required: true, enum: INCIDENT_SEVERITY },
    status: { type: String, required: true, enum: INCIDENT_STATUS, default: "OPEN" },
    active: { type: Boolean, required: true, default: true },
    details: { type: Schema.Types.Mixed },
    openedAt: { type: Date, required: true, default: Date.now },
    lastSeenAt: { type: Date, required: true, default: Date.now },
    occurrences: { type: Number, default: 1 },
    /** Consecutive healthy checks seen since the condition cleared. */
    okStreak: { type: Number, default: 0 },
    acknowledgedAt: { type: Date },
    acknowledgedBy: { type: String },
    resolvedAt: { type: Date },
    resolvedBy: { type: String },
    autoResolved: { type: Boolean, default: false },
    /** After a manual resolve, the same key will not reopen until this time. */
    suppressReopenUntil: { type: Date },
    lastNotifiedAt: { type: Date },
    notifiedSeverity: { type: String, enum: INCIDENT_SEVERITY },
    events: { type: [eventSchema], default: [] },
  },
  { timestamps: true }
);
schema.index({ key: 1 }, { unique: true, partialFilterExpression: { active: true } });
schema.index({ openedAt: -1 });
schema.index({ active: 1, severity: 1 });

export const PlatformIncidentModel = mongoose.model("PlatformIncident", schema);
