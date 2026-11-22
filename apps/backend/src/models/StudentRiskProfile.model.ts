import mongoose, { Schema } from "mongoose";

/** Latest risk evaluation per student. Recomputed regularly so outdated signals expire. */
const schema = new Schema(
  {
    studentId: { type: String, required: true, unique: true },
    score: { type: Number, required: true, default: 0, min: 0, max: 100 },
    level: { type: String, required: true, enum: ["LOW", "MEDIUM", "HIGH"], default: "LOW" },
    signals: { type: [Schema.Types.Mixed], default: [] },
    hasPrimarySignal: { type: Boolean, default: false },
    ruleVersion: { type: Number, default: 1 },
    evaluatedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true }
);

schema.index({ score: -1 });
schema.index({ level: 1, score: -1 });

export const StudentRiskProfileModel = mongoose.model("StudentRiskProfile", schema);
