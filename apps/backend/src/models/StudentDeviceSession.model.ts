import mongoose, { Schema } from "mongoose";

/**
 * Pseudonymous record of a browser/device a student has played video from.
 * Not a fingerprint: the id is a random value the LMS keeps in localStorage.
 */
const schema = new Schema(
  {
    studentId: { type: String, required: true },
    deviceHash: { type: String, required: true },
    label: { type: String, default: "" },
    os: { type: String, default: "" },
    browser: { type: String, default: "" },
    firstSeenAt: { type: Date, required: true, default: Date.now },
    lastSeenAt: { type: Date, required: true, default: Date.now },
    sessionCount: { type: Number, default: 0 },
    /** Last few coarse networks seen from this device (capped). */
    recentNetworks: {
      type: [new Schema({ ipPrefix: String, at: Date }, { _id: false })],
      default: [],
    },
  },
  { timestamps: false }
);

schema.index({ studentId: 1, deviceHash: 1 }, { unique: true });
schema.index({ studentId: 1, lastSeenAt: -1 });
schema.index({ lastSeenAt: 1 });

export const StudentDeviceSessionModel = mongoose.model("StudentDeviceSession", schema);
