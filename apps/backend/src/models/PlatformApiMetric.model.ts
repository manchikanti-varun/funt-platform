import mongoose, { Schema } from "mongoose";

/**
 * Per 5-minute, per-route request aggregate (counts, error counts, latency histogram).
 * Every backend instance adds into the same document with $inc, so the data is already merged across instances.
 */
const schema = new Schema(
  {
    /** Start of the 5 minute bucket (UTC). */
    minute: { type: Date, required: true },
    /** "GET /api/courses/:id" (no query strings, no raw ids). */
    key: { type: String, required: true, maxlength: 200 },
    internal: { type: Boolean, required: true, default: false },
    count: { type: Number, default: 0 },
    err4xx: { type: Number, default: 0 },
    err5xx: { type: Number, default: 0 },
    sumMs: { type: Number, default: 0 },
    /** Sparse latency histogram: { "<bucketIndex>": count }. See apiMetrics.core. */
    hist: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: false }
);
schema.index({ minute: 1, key: 1 }, { unique: true });
schema.index({ minute: 1, internal: 1 });
// Hard ceiling; the maintenance job enforces the (shorter) configured retention.
schema.index({ minute: 1 }, { expireAfterSeconds: 90 * 86400, name: "ttl_minute" });

export const PlatformApiMetricModel = mongoose.model("PlatformApiMetric", schema);
