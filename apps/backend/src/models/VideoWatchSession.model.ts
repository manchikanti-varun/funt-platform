import mongoose, { Schema } from "mongoose";

/**
 * One playback session of one video by one student (short-lived raw telemetry, pruned after the retention period).
 * Holds compact watched intervals and per-bucket seconds, never raw per-event logs.
 */
const playSpanSchema = new Schema({ from: { type: Date, required: true }, to: { type: Date, required: true } }, { _id: false });

const schema = new Schema(
  {
    /** Client generated id, makes session creation idempotent per student. */
    clientSessionId: { type: String, required: true },
    studentId: { type: String, required: true },
    batchId: { type: String, required: true },
    courseId: { type: String, required: true },
    /** Global module id of the lesson. This is the video identity used for heatmaps. */
    moduleId: { type: String, required: true },
    chapterOrder: { type: Number, required: true },

    durationSec: { type: Number, required: true, min: 1 },
    bucketSeconds: { type: Number, required: true, min: 1 },
    /** False when the reported duration differs strongly from the canonical one (video replaced). */
    segmentsTracked: { type: Boolean, default: true },

    /** Pseudonymous per-student device reference (HMAC of a random browser id). */
    deviceHash: { type: String, required: true },
    deviceLabel: { type: String, default: "" },
    /** Coarse network (IPv4 /24, IPv6 /64). Full IPs are not stored. */
    ipPrefix: { type: String, default: "" },

    startedAt: { type: Date, required: true, default: Date.now },
    lastEventAt: { type: Date, required: true, default: Date.now },
    lastPlayEndAt: { type: Date, required: false },
    endedAt: { type: Date, required: false },
    endReason: { type: String, required: false },

    lastSeq: { type: Number, required: true, default: 0 },
    /** True once the session carried real watch time and was added to the student aggregate. */
    counted: { type: Boolean, default: false },

    /** Flat list of merged unique coverage: [start0, end0, start1, end1, ...] in video seconds. */
    intervals: { type: [Number], default: [] },
    bucketSecs: { type: [Number], default: [] },
    watchedSeconds: { type: Number, default: 0 },
    playSeconds: { type: Number, default: 0 },
    uniqueCoveragePct: { type: Number, default: 0 },
    lastPosition: { type: Number, default: 0 },

    isFullView: { type: Boolean, default: false },
    fullViewAt: { type: Date, required: false },

    pauseCount: { type: Number, default: 0 },
    seekCount: { type: Number, default: 0 },
    rateChangeCount: { type: Number, default: 0 },
    minRate: { type: Number, required: false },
    maxRate: { type: Number, required: false },

    /** Wall-clock windows in which the session really played, used for concurrent playback detection. */
    playSpans: { type: [playSpanSchema], default: [] },
  },
  { timestamps: false }
);

schema.index({ studentId: 1, clientSessionId: 1 }, { unique: true });
schema.index({ studentId: 1, startedAt: -1 });
schema.index({ studentId: 1, isFullView: 1, fullViewAt: -1 });
schema.index({ studentId: 1, lastEventAt: -1 });
schema.index({ moduleId: 1, startedAt: -1 });
schema.index({ courseId: 1, startedAt: -1 });
schema.index({ batchId: 1, startedAt: -1 });
schema.index({ startedAt: -1 });
schema.index({ endedAt: 1, lastEventAt: 1 });

export const VideoWatchSessionModel = mongoose.model("VideoWatchSession", schema);
