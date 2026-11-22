import mongoose, { Schema } from "mongoose";

const touchSchema = new Schema(
  { at: Date, landing: String, channel: String, referrerDomain: String, source: String, medium: String, campaign: String, content: String, term: String },
  { _id: false }
);

/**
 * A conversion confirmed by an actual backend record (a user account created after the marketing visit,
 * or a verified payment / license grant). A redirect to the LMS is never stored here.
 */
const schema = new Schema(
  {
    userId: { type: String, required: true },
    type: { type: String, required: true, enum: ["REGISTRATION", "ENROLLMENT"] },
    at: { type: Date, required: true },
    visitorId: { type: String, required: true },
    /** Session that produced the signed attribution token (last touch before the redirect). */
    sessionId: { type: String },
    firstTouch: { type: touchSchema },
    lastTouch: { type: touchSchema },
    courseId: { type: String, default: "" },
    batchId: { type: String, default: "" },
    via: { type: String, maxlength: 40 },
    schemaVersion: { type: Number, default: 1 },
  },
  { timestamps: false }
);
schema.index({ userId: 1, type: 1, courseId: 1, batchId: 1 }, { unique: true });
schema.index({ at: 1, type: 1 });
schema.index({ visitorId: 1 });

export const MarketingConversionModel = mongoose.model("MarketingConversion", schema);
