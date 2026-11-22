/**
 * Learning analytics. Reuses existing collections only (no second progress system):
 * ChapterProgress, AssignmentSubmission, QuizAttempt, Attendance, MilestoneProgress, Enrollment and the
 * Video Intelligence sessions. Trainers are restricted to their own batches through the existing scope helper.
 *
 * "ACTIVE LEARNER": a student with at least one learning action in the window:
 *   a video playback session, a chapter part completion, an assignment submission, a quiz attempt, or attendance marked present.
 */
import mongoose from "mongoose";
import { AssignmentSubmissionModel } from "../../models/AssignmentSubmission.model.js";
import { AttendanceModel } from "../../models/Attendance.model.js";
import { BatchModel } from "../../models/Batch.model.js";
import { ChapterProgressModel } from "../../models/ModuleProgress.model.js";
import { EnrollmentModel } from "../../models/Enrollment.model.js";
import { MilestoneProgressModel } from "../../models/MilestoneProgress.model.js";
import { QuizAttemptModel } from "../../models/QuizAttempt.model.js";
import { VideoWatchSessionModel } from "../../models/VideoWatchSession.model.js";
import type { AdminScope } from "../videoAnalyticsScope.js";
import { ANALYTICS_TZ, dayLabels, istDayLabel, istDayStart, pct, type ResolvedRange } from "./common.js";

const DAY = 86400_000;
const scopeBatch = (s: AdminScope) => (s.all ? {} : { batchId: { $in: s.batchIds } });
const dayKey = (field: string) => ({ $dateToString: { format: "%Y-%m-%d", date: `$${field}`, timezone: ANALYTICS_TZ } });

/** Distinct student ids per IST day across every learning-action source. */
export async function activitySets(scope: AdminScope, from: Date, to: Date): Promise<Map<string, Set<string>>> {
  if (!scope.all && scope.batchIds.length === 0) return new Map();
  const b = scopeBatch(scope);
  const pull = (rows: Array<{ _id: { d: string; s: string } }>) => rows;
  const part = (field: string) => ({ $match: { ...b, [field]: { $gte: from, $lte: to } } });
  const g = (field: string, student = "studentId") => ({ $group: { _id: { d: dayKey(field), s: `$${student}` } } });

  const [video, assign, quiz, attend, ch1, ch2, ch3, ch4] = await Promise.all([
    VideoWatchSessionModel.aggregate([{ $match: { ...b, counted: true, startedAt: { $gte: from, $lte: to } } }, g("startedAt")]).exec(),
    AssignmentSubmissionModel.aggregate([part("submittedAt"), g("submittedAt")]).exec(),
    QuizAttemptModel.aggregate([{ $match: { ...b, isPractice: { $ne: true }, startedAt: { $gte: from, $lte: to } } }, g("startedAt")]).exec(),
    AttendanceModel.aggregate([
      { $match: { ...b, sessionDate: { $gte: from, $lte: to } } },
      { $unwind: "$attendanceRecords" },
      { $match: { "attendanceRecords.status": "PRESENT" } },
      { $group: { _id: { d: dayKey("sessionDate"), s: "$attendanceRecords.studentId" } } },
    ]).exec(),
    ChapterProgressModel.aggregate([part("contentCompletedAt"), g("contentCompletedAt")]).exec(),
    ChapterProgressModel.aggregate([part("videoCompletedAt"), g("videoCompletedAt")]).exec(),
    ChapterProgressModel.aggregate([part("assignmentCompletedAt"), g("assignmentCompletedAt")]).exec(),
    ChapterProgressModel.aggregate([part("completedAt"), g("completedAt")]).exec(),
  ]);
  const out = new Map<string, Set<string>>();
  for (const rows of [video, assign, quiz, attend, ch1, ch2, ch3, ch4]) {
    for (const r of pull(rows)) {
      if (!r._id?.s) continue;
      let set = out.get(r._id.d);
      if (!set) out.set(r._id.d, (set = new Set()));
      set.add(String(r._id.s));
    }
  }
  return out;
}

function unionWindow(sets: Map<string, Set<string>>, endDayStart: Date, days: number): Set<string> {
  const u = new Set<string>();
  for (let i = 0; i < days; i++) {
    const s = sets.get(istDayLabel(endDayStart.getTime() - i * DAY));
    if (s) for (const id of s) u.add(id);
  }
  return u;
}

export async function learningOverview(scope: AdminScope, r: ResolvedRange, now = new Date()) {
  const b = scopeBatch(scope);
  const today = istDayStart(now);
  const lookbackFrom = new Date(Math.min(r.from.getTime(), today.getTime() - 34 * DAY));
  const sets = await activitySets(scope, lookbackFrom, now);

  const dau = unionWindow(sets, today, 1).size;
  const wau = unionWindow(sets, today, 7).size;
  const mau = unionWindow(sets, today, 30).size;

  const [enrollAgg] = await Promise.all([
    EnrollmentModel.aggregate([{ $match: b }, { $group: { _id: "$status", n: { $sum: 1 }, students: { $addToSet: "$studentId" } } }]).exec(),
  ]);
  const byStatus = new Map<string, number>(enrollAgg.map((e) => [String(e._id), e.n as number]));
  const active = byStatus.get("ACTIVE") ?? 0;
  const completed = byStatus.get("COMPLETED") ?? 0;
  const activeEnrolledStudents = new Set(enrollAgg.filter((e) => e._id === "ACTIVE").flatMap((e) => e.students as string[])).size;

  // Trend: daily active learners across the range.
  const labels = dayLabels(r);
  const trend = labels.map((date) => ({ date, activeLearners: sets.get(date)?.size ?? 0 }));

  // Week-over-week retention for the last 8 complete weeks.
  const retention: Array<{ weekStart: string; active: number; retained: number; retentionPct: number }> = [];
  const wk = (endDay: Date) => unionWindow(sets, endDay, 7);
  for (let w = 7; w >= 1; w--) {
    const prevEnd = new Date(today.getTime() - w * 7 * DAY);
    const nextEnd = new Date(today.getTime() - (w - 1) * 7 * DAY);
    if (prevEnd.getTime() - 6 * DAY < lookbackFrom.getTime() - 28 * DAY) continue;
    const a = wk(prevEnd);
    const n = wk(nextEnd);
    let kept = 0;
    for (const id of a) if (n.has(id)) kept++;
    retention.push({ weekStart: istDayLabel(prevEnd.getTime() - 6 * DAY), active: a.size, retained: kept, retentionPct: pct(kept, a.size) });
  }

  return {
    definitions: "Active learner = at least one video session, chapter completion, assignment submission, quiz attempt or attendance (present) in the window.",
    activeLearners: { dau, wau, mau },
    enrollment: { active, completed, courseCompletionRatePct: pct(completed, active + completed) },
    inactiveLearners: { activeEnrolledStudents, inactiveLast7d: Math.max(0, activeEnrolledStudents - wau), note: "Approximation: active enrolled students minus students with any learning action in the last 7 days." },
    trend,
    retention,
  };
}

export async function learningEngagement(scope: AdminScope, r: ResolvedRange) {
  const b = scopeBatch(scope);
  const range = (f: string) => ({ [f]: { $gte: r.from, $lte: r.to } });
  const day = (f: string) => dayKey(f);

  const [chapters, submissions, quizDaily, scores, attendance, milestones] = await Promise.all([
    ChapterProgressModel.aggregate([{ $match: { ...b, ...range("completedAt") } }, { $group: { _id: day("completedAt"), n: { $sum: 1 } } }]).exec(),
    AssignmentSubmissionModel.aggregate([{ $match: { ...b, ...range("submittedAt") } }, { $group: { _id: { d: day("submittedAt"), st: "$status" }, n: { $sum: 1 } } }]).exec(),
    QuizAttemptModel.aggregate([
      { $match: { ...b, isPractice: { $ne: true }, ...range("startedAt") } },
      { $group: { _id: day("startedAt"), attempts: { $sum: 1 }, students: { $addToSet: "$studentId" }, avgScore: { $avg: "$scorePercent" } } },
    ]).exec(),
    QuizAttemptModel.aggregate([
      { $match: { ...b, isPractice: { $ne: true }, status: "COMPLETED", ...range("startedAt") } },
      { $bucket: { groupBy: "$scorePercent", boundaries: [0, 20, 40, 60, 80, 100.0001], default: "other", output: { n: { $sum: 1 } } } },
    ]).exec(),
    AttendanceModel.aggregate([
      { $match: { ...b, ...range("sessionDate") } },
      { $unwind: "$attendanceRecords" },
      { $group: { _id: { d: day("sessionDate"), st: { $toUpper: "$attendanceRecords.status" } }, n: { $sum: 1 } } },
    ]).exec(),
    MilestoneProgressModel.aggregate([{ $match: b }, { $group: { _id: { unlocked: "$unlocked", completed: "$completed" }, n: { $sum: 1 } } }]).exec(),
  ]);

  const labels = dayLabels(r);
  const ch = new Map(chapters.map((c) => [String(c._id), c.n as number]));
  const subMap = new Map<string, Record<string, number>>();
  for (const s of submissions) {
    const d = String(s._id.d);
    subMap.set(d, { ...(subMap.get(d) ?? {}), [String(s._id.st)]: s.n as number });
  }
  const qd = new Map(quizDaily.map((q) => [String(q._id), q]));
  const att = new Map<string, { present: number; absent: number }>();
  for (const a of attendance) {
    const d = String(a._id.d);
    const cur = att.get(d) ?? { present: 0, absent: 0 };
    if (String(a._id.st).startsWith("PRESENT")) cur.present += a.n as number;
    else cur.absent += a.n as number;
    att.set(d, cur);
  }
  const bins = ["0-20", "20-40", "40-60", "60-80", "80-100"];
  const scoreDist = bins.map((label, i) => ({ range: label, attempts: (scores.find((s) => s._id === [0, 20, 40, 60, 80][i])?.n as number | undefined) ?? 0 }));

  return {
    chapterCompletions: labels.map((date) => ({ date, count: ch.get(date) ?? 0 })),
    assignmentSubmissions: labels.map((date) => ({ date, total: Object.values(subMap.get(date) ?? {}).reduce((a, n) => a + n, 0), byStatus: subMap.get(date) ?? {} })),
    quizParticipation: labels.map((date) => ({ date, attempts: (qd.get(date)?.attempts as number) ?? 0, students: ((qd.get(date)?.students as string[]) ?? []).length })),
    quizScoreDistribution: scoreDist,
    attendanceTrend: labels.map((date) => ({ date, present: att.get(date)?.present ?? 0, absent: att.get(date)?.absent ?? 0, presentPct: pct(att.get(date)?.present ?? 0, (att.get(date)?.present ?? 0) + (att.get(date)?.absent ?? 0)) })),
    milestones: {
      unlocked: milestones.filter((m) => m._id.unlocked).reduce((a, m) => a + (m.n as number), 0),
      completed: milestones.filter((m) => m._id.completed).reduce((a, m) => a + (m.n as number), 0),
    },
  };
}

export async function learningCourses(scope: AdminScope, r: ResolvedRange) {
  const b = scopeBatch(scope);
  const batches = await BatchModel.find(scope.all ? { status: { $ne: "ARCHIVED" } } : { _id: { $in: scope.batchIds.map((i) => new mongoose.Types.ObjectId(i)) } })
    .select("name courseSnapshots.title courseSnapshot.title status")
    .limit(300)
    .lean()
    .exec();
  const ids = batches.map((x) => String(x._id));
  if (ids.length === 0) return { batches: [] };
  const inScope = { batchId: { $in: ids } };
  void b;
  const [enroll, chapters, video] = await Promise.all([
    EnrollmentModel.aggregate([{ $match: inScope }, { $group: { _id: { b: "$batchId", s: "$status" }, n: { $sum: 1 } } }]).exec(),
    ChapterProgressModel.aggregate([{ $match: { ...inScope, completedAt: { $gte: r.from, $lte: r.to } } }, { $group: { _id: "$batchId", n: { $sum: 1 }, students: { $addToSet: "$studentId" } } }]).exec(),
    VideoWatchSessionModel.aggregate([{ $match: { ...inScope, counted: true, startedAt: { $gte: r.from, $lte: r.to } } }, { $group: { _id: "$batchId", students: { $addToSet: "$studentId" }, play: { $sum: "$playSeconds" } } }]).exec(),
  ]);
  const row = (id: string) => {
    const e = (st: string) => (enroll.find((x) => x._id.b === id && x._id.s === st)?.n as number | undefined) ?? 0;
    const c = chapters.find((x) => x._id === id);
    const v = video.find((x) => x._id === id);
    const a = e("ACTIVE");
    const done = e("COMPLETED");
    return { enrolledActive: a, completed: done, completionRatePct: pct(done, a + done), chapterCompletions: (c?.n as number) ?? 0, learnersCompletingChapters: ((c?.students as string[]) ?? []).length, learnersWatchingVideo: ((v?.students as string[]) ?? []).length, videoWatchHours: Math.round(((v?.play as number) ?? 0) / 36) / 100 };
  };
  return {
    batches: batches
      .map((x) => ({ batchId: String(x._id), name: (x as { name?: string }).name ?? "Batch", courses: (((x as { courseSnapshots?: Array<{ title?: string }> }).courseSnapshots ?? []).map((c) => c.title).filter(Boolean) as string[]), ...row(String(x._id)) }))
      .sort((p, q) => q.enrolledActive - p.enrolledActive),
  };
}
