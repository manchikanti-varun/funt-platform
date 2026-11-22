import mongoose, { Schema } from "mongoose";

/**
 * Overall lesson heatmap: bucket level statistics aggregated across all students for one video.
 * Arrays have one entry per bucket and are updated with atomic $inc operations.
 */
const schema = new Schema(
  {
    moduleId: { type: String, required: true, unique: true },
    durationSec: { type: Number, required: true },
    bucketSeconds: { type: Number, required: true },
    /** Total legitimate passes over the bucket (a rewatch adds another pass). */
    passes: { type: [Number], default: [] },
    /** Total content seconds watched in the bucket. */
    watchSecs: { type: [Number], default: [] },
    /** Number of distinct students that watched the bucket. */
    viewers: { type: [Number], default: [] },
    /** Passes beyond the first for each student (rewatches). */
    replayPasses: { type: [Number], default: [] },
    /** Distinct students that have a session on this video. */
    students: { type: Number, default: 0 },
    sessions: { type: Number, default: 0 },
    fullViews: { type: Number, default: 0 },
    totalPlaySeconds: { type: Number, default: 0 },
  },
  { timestamps: true }
);

export const VideoWatchSegmentModel = mongoose.model("VideoWatchSegment", schema);
