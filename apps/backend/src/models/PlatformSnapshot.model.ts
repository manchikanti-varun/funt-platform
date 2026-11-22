import mongoose, { Schema } from "mongoose";

/**
 * One document per minute with the platform's concurrency and health readings.
 * Written by every instance with $max, so duplicates from multiple instances collapse into one row.
 */
const schema = new Schema(
  {
    ts: { type: Date, required: true },
    uniqueStudents: { type: Number, default: 0 },
    activeUsers: { type: Number, default: 0 },
    activeSessions: { type: Number, default: 0 },
    videoStreams: { type: Number, default: 0 },
    videoStudents: { type: Number, default: 0 },
    socketConnections: { type: Number, default: 0 },
    /** True if any reading came from the in-memory fallback (Redis unavailable). */
    degraded: { type: Boolean, default: false },
    presenceSource: { type: String, default: "redis" },
    heapUsedMb: { type: Number, default: 0 },
    rssMb: { type: Number, default: 0 },
    eventLoopP99Ms: { type: Number, default: 0 },
    mongoPingMs: { type: Number, default: null },
    redisPingMs: { type: Number, default: null },
    /** Process start times seen in this minute (restart indicator). */
    bootAts: { type: [Number], default: [] },
  },
  { timestamps: false }
);
// One row per minute (unique) and, as a hard ceiling, expiry after 400 days. Same index, so no duplicate definition.
schema.index({ ts: 1 }, { unique: true, expireAfterSeconds: 400 * 86400 });

export const PlatformSnapshotModel = mongoose.model("PlatformSnapshot", schema);
