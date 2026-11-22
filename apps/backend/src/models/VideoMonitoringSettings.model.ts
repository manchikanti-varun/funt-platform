import mongoose, { Schema } from "mongoose";
import { DEFAULT_VIDEO_MONITORING_SETTINGS as D } from "../services/videoMonitoring.config.js";

const ruleMap = (def: Record<string, number | boolean>, type: typeof Number | typeof Boolean) => {
  const shape: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(def)) shape[k] = { type, default: v };
  return new Schema(shape, { _id: false });
};

/** Singleton (key = "ACTIVE") holding Super Admin controlled video monitoring options. */
const schema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: "ACTIVE" },
    enabled: { type: Boolean, default: D.enabled },
    fullViewThreshold: { type: Number, default: D.fullViewThreshold, min: 0.5, max: 1 },
    heatmapBucketSeconds: { type: Number, default: D.heatmapBucketSeconds, min: 2, max: 60 },
    replayThreshold: { type: Number, default: D.replayThreshold },
    replayWindowDays: { type: Number, default: D.replayWindowDays },
    maxDistinctDevices: { type: Number, default: D.maxDistinctDevices },
    deviceWindowHours: { type: Number, default: D.deviceWindowHours },
    concurrentPolicy: { type: String, enum: ["DETECT_ONLY", "SINGLE_STREAM"], default: D.concurrentPolicy },
    concurrentGraceSeconds: { type: Number, default: D.concurrentGraceSeconds },
    concurrentWindowHours: { type: Number, default: D.concurrentWindowHours },
    networkChangeThreshold: { type: Number, default: D.networkChangeThreshold },
    networkWindowHours: { type: Number, default: D.networkWindowHours },
    courseReplayMinVideos: { type: Number, default: D.courseReplayMinVideos },
    courseReplayViewsPerVideo: { type: Number, default: D.courseReplayViewsPerVideo },
    courseReplayWindowDays: { type: Number, default: D.courseReplayWindowDays },
    weights: { type: ruleMap(D.weights, Number), default: () => ({}) },
    rulesEnabled: { type: ruleMap(D.rulesEnabled, Boolean), default: () => ({}) },
    mediumThreshold: { type: Number, default: D.mediumThreshold },
    highThreshold: { type: Number, default: D.highThreshold },
    notificationRoles: { type: [String], default: D.notificationRoles },
    notificationUserIds: { type: [String], default: [] },
    notificationCooldownMinutes: { type: Number, default: D.notificationCooldownMinutes },
    alertSuppressionDays: { type: Number, default: D.alertSuppressionDays },
    retentionDays: { type: Number, default: D.retentionDays },
    aggregationIntervalMinutes: { type: Number, default: D.aggregationIntervalMinutes },
    flushIntervalSeconds: { type: Number, default: D.flushIntervalSeconds },
    ruleVersion: { type: Number, default: 1 },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true }
);

export const VideoMonitoringSettingsModel = mongoose.model("VideoMonitoringSettings", schema);
