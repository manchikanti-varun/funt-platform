/**
 * Authorization scope for video analytics.
 *
 *  - SUPER_ADMIN / ADMIN: platform-wide (same as the rest of the admin panel).
 *  - TRAINER: only batches they teach or moderate (same ownership rule used elsewhere for trainer visibility).
 *  - everyone else: nothing.
 *
 * Security data (devices, risk, alerts) is additionally restricted to SUPER_ADMIN / ADMIN via `securityVisible`.
 */
import { ROLE } from "@funt-platform/constants";
import { BatchModel } from "../models/Batch.model.js";
import { EnrollmentModel } from "../models/Enrollment.model.js";
import { VideoWatchSessionModel } from "../models/VideoWatchSession.model.js";
import { AppError } from "../utils/AppError.js";

export interface AdminScope {
  all: boolean;
  batchIds: string[];
  securityVisible: boolean;
}

export async function resolveAdminScope(userId: string, roles: string[]): Promise<AdminScope> {
  if (roles.includes(ROLE.SUPER_ADMIN) || roles.includes(ROLE.ADMIN)) {
    return { all: true, batchIds: [], securityVisible: true };
  }
  if (roles.includes(ROLE.TRAINER)) {
    const batches = await BatchModel.find({ $or: [{ trainerId: userId }, { moderatorIds: userId }] })
      .select("_id")
      .limit(2000)
      .lean()
      .exec();
    return { all: false, batchIds: batches.map((b) => String(b._id)), securityVisible: false };
  }
  throw new AppError("Forbidden: insufficient role", 403);
}

/** Mongo match fragment restricting a collection that has a `batchId` field to the caller's scope. */
export function scopeBatchMatch(scope: AdminScope): Record<string, unknown> {
  return scope.all ? {} : { batchId: { $in: scope.batchIds } };
}

/** Throws 403 if the student has no enrollment or playback in a batch the caller may see. */
export async function assertStudentInScope(scope: AdminScope, studentId: string): Promise<void> {
  if (scope.all) return;
  if (scope.batchIds.length === 0) throw new AppError("Forbidden: student is outside your scope", 403);
  const [enrolled, played] = await Promise.all([
    EnrollmentModel.exists({ studentId, batchId: { $in: scope.batchIds } }),
    VideoWatchSessionModel.exists({ studentId, batchId: { $in: scope.batchIds } }),
  ]);
  if (!enrolled && !played) throw new AppError("Forbidden: student is outside your scope", 403);
}

export function assertSecurityVisible(scope: AdminScope): void {
  if (!scope.securityVisible) throw new AppError("Forbidden: insufficient role", 403);
}
