import mongoose, { Schema } from "mongoose";

/** Lifetime aggregate for one student on one video. Also the source of the individual heatmap. */
const schema = new Schema(
  {
    studentId: { type: String, required: true },
    moduleId: { type: String, required: true },
    courseId: { type: String, required: true },
    batchId: { type: String, required: true },
    durationSec: { type: Number, required: true },
    bucketSeconds: { type: Number, required: true },
    totalSessions: { type: Number, default: 0 },
    fullViews: { type: Number, default: 0 },
    /** Content seconds watched (replays counted again). */
    totalWatchSeconds: { type: Number, default: 0 },
    /** Wall-clock seconds spent playing. */
    totalPlaySeconds: { type: Number, default: 0 },
    bucketPasses: { type: [Number], default: [] },
    bucketWatchSecs: { type: [Number], default: [] },
    firstWatchedAt: { type: Date, required: false },
    lastWatchedAt: { type: Date, required: false },
    lastPosition: { type: Number, default: 0 },
  },
  { timestamps: true }
);

schema.index({ studentId: 1, moduleId: 1 }, { unique: true });
schema.index({ studentId: 1, courseId: 1 });
schema.index({ moduleId: 1, fullViews: -1 });
schema.index({ courseId: 1, lastWatchedAt: -1 });

export const StudentVideoAnalyticsModel = mongoose.model("StudentVideoAnalytics", schema);
