import { PlatformSnapshotModel } from "../../models/PlatformSnapshot.model.js";
import { VideoWatchSessionModel } from "../../models/VideoWatchSession.model.js";
import { getIO } from "../../realtime/socketServer.js";
import { getPresenceCounts, reportSocketCount } from "./presence.service.js";
import { pingMongo, pingRedis, readProcess } from "./system.service.js";

const VIDEO_ACTIVE_WINDOW_MS = 45_000;

export async function countActiveVideo(now = Date.now()): Promise<{ streams: number; students: number }> {
  const since = new Date(now - VIDEO_ACTIVE_WINDOW_MS);
  const [streams, students] = await Promise.all([
    VideoWatchSessionModel.countDocuments({ lastPlayEndAt: { $gte: since } }).exec(),
    VideoWatchSessionModel.distinct("studentId", { lastPlayEndAt: { $gte: since } }).exec(),
  ]);
  return { streams, students: students.length };
}

/**
 * Writes this minute's reading. Every instance may call it: the document is keyed by the minute and numeric
 * fields use $max, so concurrent writers collapse into one row instead of double counting.
 */
export async function recordSnapshot(now = Date.now()): Promise<void> {
  const io = getIO();
  await reportSocketCount(io ? io.engine.clientsCount : 0, now);
  const [presence, video, mongo, redis] = await Promise.all([getPresenceCounts(now), countActiveVideo(now), pingMongo(), pingRedis()]);
  const proc = readProcess();
  const ts = new Date(Math.floor(now / 60_000) * 60_000);
  await PlatformSnapshotModel.updateOne(
    { ts },
    {
      $max: {
        uniqueStudents: presence.uniqueStudents,
        activeUsers: presence.activeUsers,
        activeSessions: presence.activeSessions,
        videoStreams: video.streams,
        videoStudents: video.students,
        socketConnections: presence.socketConnections,
        heapUsedMb: proc.heapUsedMb,
        rssMb: proc.rssMb,
        eventLoopP99Ms: proc.eventLoopP99Ms,
        mongoPingMs: mongo.latencyMs ?? 0,
        redisPingMs: redis.latencyMs ?? 0,
      },
      $set: { presenceSource: presence.source },
      $addToSet: { bootAts: proc.bootAt },
      ...(presence.degraded ? { $set: { presenceSource: presence.source, degraded: true } } : {}),
    },
    { upsert: true }
  )
    .exec()
    .catch((e: { code?: number }) => {
      if (e?.code !== 11000) throw e;
    });
}

export async function getConcurrencyHistory(from: Date, to: Date) {
  const spanH = (to.getTime() - from.getTime()) / 3600_000;
  // Bound the series to about 300 points.
  const stepMin = spanH <= 6 ? 1 : spanH <= 24 ? 5 : spanH <= 24 * 7 ? 30 : spanH <= 24 * 30 ? 180 : 1440;
  const stepMs = stepMin * 60_000;
  const [series, peak] = await Promise.all([
    PlatformSnapshotModel.aggregate([
      { $match: { ts: { $gte: from, $lte: to } } },
      {
        $group: {
          _id: { $toDate: { $subtract: [{ $toLong: "$ts" }, { $mod: [{ $toLong: "$ts" }, stepMs] }] } },
          uniqueStudents: { $max: "$uniqueStudents" },
          activeUsers: { $max: "$activeUsers" },
          activeSessions: { $max: "$activeSessions" },
          videoStreams: { $max: "$videoStreams" },
          socketConnections: { $max: "$socketConnections" },
        },
      },
      { $sort: { _id: 1 } },
      { $limit: 400 },
    ]).exec(),
    PlatformSnapshotModel.findOne({ ts: { $gte: from, $lte: to } }).sort({ uniqueStudents: -1 }).select("ts uniqueStudents").lean().exec(),
  ]);
  return {
    stepMinutes: stepMin,
    points: series.map((s) => ({ ts: (s._id as Date).toISOString(), uniqueStudents: s.uniqueStudents, activeUsers: s.activeUsers, activeSessions: s.activeSessions, videoStreams: s.videoStreams, socketConnections: s.socketConnections })),
    peakUniqueStudents: peak ? { value: peak.uniqueStudents as number, at: (peak.ts as Date).toISOString() } : null,
  };
}
