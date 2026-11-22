/**
 * Review workflow for video / account activity alerts.
 * Reviewers can annotate, assign and close alerts. There is deliberately no account-level action here
 * (no suspend / ban): a risk score alone must never restrict a student.
 */
import { ROLE } from "@funt-platform/constants";
import { SecurityAlertModel, ACTIVE_ALERT_STATUSES, type SecurityAlertStatus } from "../models/SecurityAlert.model.js";
import { UserModel } from "../models/User.model.js";
import { GlobalModuleModel } from "../models/GlobalModule.model.js";
import { AppError } from "../utils/AppError.js";
import { normalizePagination } from "../utils/pagination.js";
import { createAuditLog } from "./audit.service.js";
import { escapeRegex } from "./videoAnalyticsQuery.service.js";

const isObjectId = (s: string): boolean => /^[a-fA-F0-9]{24}$/.test(s);
const REVIEW_ROLES: string[] = [ROLE.SUPER_ADMIN, ROLE.ADMIN];

export interface AlertListQuery {
  status: SecurityAlertStatus | "ACTIVE" | "ALL";
  severity?: "LOW" | "MEDIUM" | "HIGH";
  q?: string;
  page: number;
  limit: number;
}

export async function listAlerts(query: AlertListQuery) {
  const filter: Record<string, unknown> = {};
  if (query.status === "ACTIVE") filter.active = true;
  else if (query.status !== "ALL") filter.status = query.status;
  if (query.severity) filter.severity = query.severity;
  if (query.q) {
    const rx = new RegExp(escapeRegex(query.q), "i");
    filter.$or = [{ studentName: rx }, { studentFuntId: rx }, { alertId: rx }];
  }
  const { page, limit, skip } = normalizePagination({ page: query.page, limit: query.limit }, 100);
  const [docs, total, counts] = await Promise.all([
    SecurityAlertModel.find(filter)
      .sort({ active: -1, severity: 1, lastSeenAt: -1 })
      .skip(skip)
      .limit(limit)
      .select("-history -signals")
      .lean()
      .exec(),
    SecurityAlertModel.countDocuments(filter).exec(),
    SecurityAlertModel.aggregate([{ $match: { active: true } }, { $group: { _id: "$severity", n: { $sum: 1 } } }]).exec(),
  ]);
  const activeBySeverity: Record<string, number> = { LOW: 0, MEDIUM: 0, HIGH: 0 };
  for (const c of counts) activeBySeverity[String(c._id)] = c.n as number;
  return { docs, total, page, limit, totalPages: Math.ceil(total / limit), activeBySeverity };
}

export async function getAlert(alertId: string) {
  const alert = await SecurityAlertModel.findOne({ alertId }).lean().exec();
  if (!alert) throw new AppError("Alert not found", 404);

  const ids = new Set<string>();
  for (const sig of alert.signals as Array<{ evidence?: { videos?: Array<{ moduleId: string }>; pairs?: Array<{ videoIds: string[] }> } }>) {
    sig.evidence?.videos?.forEach((v) => ids.add(v.moduleId));
    sig.evidence?.pairs?.forEach((p) => p.videoIds.forEach((id) => ids.add(id)));
  }
  if (alert.moduleId) ids.add(alert.moduleId);
  const valid = [...ids].filter(isObjectId);
  const titles = new Map<string, string>();
  if (valid.length) {
    const mods = await GlobalModuleModel.find({ _id: { $in: valid } }).select("title").lean().exec();
    for (const m of mods) titles.set(String(m._id), String((m as { title?: string }).title ?? "Untitled lesson"));
  }
  return { ...alert, videoTitles: Object.fromEntries(titles) };
}

export interface AlertPatch {
  status?: SecurityAlertStatus;
  note?: string;
  reason?: string;
  assignedTo?: string | null;
}

export async function updateAlert(alertId: string, actor: { userId: string; roles: string[] }, patch: AlertPatch) {
  if (!actor.roles.some((r) => REVIEW_ROLES.includes(r))) throw new AppError("Forbidden: insufficient role", 403);

  const alert = await SecurityAlertModel.findOne({ alertId }).exec();
  if (!alert) throw new AppError("Alert not found", 404);

  const actorUser = await UserModel.findById(actor.userId).select("name username").lean().exec();
  const byName = (actorUser as { name?: string; username?: string } | null)?.name ?? (actorUser as { username?: string } | null)?.username ?? actor.userId;
  const now = new Date();
  const from = alert.status as SecurityAlertStatus;
  const wasClosed = !ACTIVE_ALERT_STATUSES.includes(from);

  if (patch.status && patch.status !== from && wasClosed) {
    throw new AppError("This alert is closed. Only notes can be added.", 409);
  }
  if (wasClosed && patch.assignedTo !== undefined) {
    throw new AppError("This alert is closed. Only notes can be added.", 409);
  }

  const history: Array<Record<string, unknown>> = [];
  const set: Record<string, unknown> = {};

  if (patch.assignedTo !== undefined) {
    let assignee: { name?: string; username?: string } | null = null;
    if (patch.assignedTo) {
      const u = await UserModel.findById(patch.assignedTo).select("name username roles status").lean().exec();
      if (!u || !(u as { roles?: string[] }).roles?.some((r) => REVIEW_ROLES.includes(r))) {
        throw new AppError("The assignee must be an Admin or Super Admin", 400);
      }
      assignee = u as { name?: string; username?: string };
    }
    set.assignedTo = patch.assignedTo ?? undefined;
    set.assignedToName = assignee ? assignee.name ?? assignee.username : undefined;
    history.push({ at: now, by: actor.userId, byName, action: "ASSIGNED", note: assignee ? `Assigned to ${assignee.name ?? assignee.username}` : "Unassigned" });
  }

  if (patch.status && patch.status !== from) {
    set.status = patch.status;
    const active = ACTIVE_ALERT_STATUSES.includes(patch.status);
    set.active = active;
    if (!active) {
      set.closedAt = now;
      set.closedBy = actor.userId;
      set.closeReason = patch.reason;
    }
    if (patch.status === "UNDER_REVIEW" && !alert.assignedTo && patch.assignedTo === undefined) {
      set.assignedTo = actor.userId;
      set.assignedToName = byName;
    }
    history.push({ at: now, by: actor.userId, byName, action: "STATUS_CHANGED", fromStatus: from, toStatus: patch.status, note: patch.reason ?? patch.note });
  }

  if (patch.note && !(patch.status && patch.status !== from && !patch.reason)) {
    history.push({ at: now, by: actor.userId, byName, action: "NOTE", note: patch.note });
  }

  if (history.length === 0 && Object.keys(set).length === 0) return getAlert(alertId);

  try {
    await SecurityAlertModel.updateOne(
      { _id: alert._id, status: from },
      { ...(Object.keys(set).length ? { $set: set } : {}), $push: { history: { $each: history, $slice: -50 } } }
    ).exec();
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) throw new AppError("Another active alert already exists for this student", 409);
    throw err;
  }

  // Audit trail (existing audit log).
  if (patch.status && patch.status !== from) {
    await createAuditLog("VIDEO_ALERT_STATUS_CHANGED", actor.userId, "SecurityAlert", alertId, {
      studentId: alert.studentId,
      from,
      to: patch.status,
      reason: patch.reason,
    });
  }
  if (patch.note) await createAuditLog("VIDEO_ALERT_NOTE_ADDED", actor.userId, "SecurityAlert", alertId, { studentId: alert.studentId });
  if (patch.assignedTo !== undefined) {
    await createAuditLog("VIDEO_ALERT_ASSIGNED", actor.userId, "SecurityAlert", alertId, { studentId: alert.studentId, assignedTo: patch.assignedTo });
  }
  return getAlert(alertId);
}

export async function countActiveAlerts(): Promise<{ total: number; mediumHigh: number }> {
  const [total, mediumHigh] = await Promise.all([
    SecurityAlertModel.countDocuments({ active: true }).exec(),
    SecurityAlertModel.countDocuments({ active: true, severity: { $in: ["MEDIUM", "HIGH"] } }).exec(),
  ]);
  return { total, mediumHigh };
}
