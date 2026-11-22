import mongoose, { Schema } from "mongoose";
import { DEFAULT_PLATFORM_SETTINGS } from "../services/analytics/monitoring.config.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const shape: Record<string, any> = { key: { type: String, required: true, unique: true, default: "ACTIVE" }, updatedBy: { type: String, default: "" } };
for (const [k, v] of Object.entries(DEFAULT_PLATFORM_SETTINGS)) shape[k] = { type: typeof v === "boolean" ? Boolean : Number, default: v };

/** Singleton settings document (key = "ACTIVE"). Super Admin only. */
export const PlatformMonitoringSettingsModel = mongoose.model("PlatformMonitoringSettings", new Schema(shape, { timestamps: true }));
