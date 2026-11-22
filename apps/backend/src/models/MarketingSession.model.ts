import mongoose, { Schema } from "mongoose";

/**
 * One document per marketing website session. Holds everything needed for traffic, engagement,
 * campaign and funnel reports so those reports do not have to scan raw events.
 */
const utmSchema = new Schema({ source: String, medium: String, campaign: String, content: String, term: String }, { _id: false });

const schema = new Schema(
  {
    sessionId: { type: String, required: true, unique: true },
    /** Random first-party browser id. Identifies a browser, not a person. */
    visitorId: { type: String, required: true },
    startedAt: { type: Date, required: true },
    lastEventAt: { type: Date, required: true },
    pageViews: { type: Number, default: 0 },
    eventCount: { type: Number, default: 0 },
    engagedMs: { type: Number, default: 0 },
    maxScroll: { type: Number, default: 0 },
    keyEvents: { type: Number, default: 0 },
    entryPath: { type: String },
    exitPath: { type: String },
    referrerDomain: { type: String, default: "" },
    channel: { type: String, default: "direct" },
    utm: { type: utmSchema, default: undefined },
    isNewVisitor: { type: Boolean, default: true },
    device: { type: String, default: "unknown" },
    browser: { type: String, default: "unknown" },
    os: { type: String, default: "unknown" },
    country: { type: String, default: "" },
    region: { type: String, default: "" },
    explored: { type: Boolean, default: false },
    interested: { type: Boolean, default: false },
    redirected: { type: Boolean, default: false },
    redirectedAt: { type: Date },
    schemaVersion: { type: Number, default: 1 },
  },
  { timestamps: false }
);
schema.index({ visitorId: 1, startedAt: 1 });
schema.index({ startedAt: 1, "utm.campaign": 1 });
schema.index({ startedAt: 1 }, { expireAfterSeconds: 400 * 86400, name: "ttl_started" });

export const MarketingSessionModel = mongoose.model("MarketingSession", schema);
