"use client";
/**
 * Sends batched playback telemetry for one <video> element.
 *
 * Design goals:
 *  - never interrupt playback: failures are swallowed and tracking simply stops for that video,
 *  - few requests: one batch about every 15 seconds while playing, plus one when playback stops,
 *  - reliable delivery: batches are queued, carry a sequence number and are re-sent until acknowledged
 *    (the server ignores duplicates),
 *  - page close: navigator.sendBeacon in production, fetch({ keepalive }) otherwise (a CSRF header is only
 *    required outside production, and beacons cannot set headers).
 *
 * The student is identified by the authenticated session on the server, never by anything sent here.
 */
import { useEffect, useRef, type RefObject } from "react";
import { apiUrl, postQuiet } from "@/lib/api";
import { PlaybackTracker } from "@/lib/playbackTracker";

export interface VideoAnalyticsContext {
  batchId: string;
  courseId: string;
  chapterOrder: number;
}

interface Options {
  /** Called when the server asks this player to stop (single-stream policy). */
  onTerminate?: (reason: "ACTIVE_ON_OTHER_DEVICE") => void;
}

interface StartData {
  tracking: boolean;
  allowed?: boolean;
  reason?: "ACTIVE_ON_OTHER_DEVICE";
  sessionId?: string;
  flushIntervalSeconds?: number;
}

interface QueuedBatch {
  seq: number;
  sessionId: string;
  body: Record<string, unknown>;
  attempts: number;
}

const DEVICE_KEY = "funt_video_device";
const INACTIVITY_NEW_SESSION_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 20;
const MAX_QUEUE = 10;

function randomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Random, per-browser id kept in localStorage. It is not derived from hardware or browser properties. */
function getDeviceId(): string {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = randomId();
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return randomId();
  }
}

export function useVideoAnalytics(videoRef: RefObject<HTMLVideoElement>, ctx: VideoAnalyticsContext | null, options: Options = {}): void {
  const onTerminateRef = useRef(options.onTerminate);
  onTerminateRef.current = options.onTerminate;

  const batchId = ctx?.batchId ?? "";
  const courseId = ctx?.courseId ?? "";
  const chapterOrder = ctx?.chapterOrder ?? -1;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !batchId || !courseId || chapterOrder < 0) return;

    const tracker = new PlaybackTracker();
    const deviceId = getDeviceId();
    const queue: QueuedBatch[] = [];
    let sessionId: string | null = null;
    let flushMs = 15_000;
    let seq = 0;
    let sending = false;
    let starting = false;
    let disabled = false;
    let lastActivity = Date.now();
    let timer: ReturnType<typeof setInterval> | null = null;

    const isPlaying = () => !video.paused && !video.ended && video.readyState > 2;

    function terminate(reason: "ACTIVE_ON_OTHER_DEVICE") {
      disabled = true;
      queue.length = 0;
      video!.pause();
      onTerminateRef.current?.(reason);
    }

    async function startSession(): Promise<void> {
      if (sessionId || starting || disabled) return;
      const duration = video!.duration;
      if (!Number.isFinite(duration) || duration < 1) return;
      starting = true;
      try {
        const r = await postQuiet<StartData>("/api/video-analytics/sessions", {
          clientSessionId: randomId(),
          deviceId,
          batchId,
          courseId,
          chapterOrder,
          durationSec: Math.round(duration * 10) / 10,
        });
        if (!r.ok || !r.data) {
          // Network problem: try again on the next play. Anything else (403/404/429/...) means do not track this video.
          if (r.status !== 0) disabled = true;
          return;
        }
        if (!r.data.tracking) {
          disabled = true;
          return;
        }
        if (r.data.allowed === false) {
          terminate(r.data.reason ?? "ACTIVE_ON_OTHER_DEVICE");
          return;
        }
        sessionId = r.data.sessionId ?? null;
        if (r.data.flushIntervalSeconds) flushMs = Math.max(10, Math.min(60, r.data.flushIntervalSeconds)) * 1000;
        seq = 0;
        tracker.reset();
        if (!timer) timer = setInterval(() => void flush(), flushMs);
      } finally {
        starting = false;
      }
    }

    /** Move everything recorded so far into the send queue. */
    function enqueue(final: boolean): void {
      if (!sessionId || disabled) return;
      if (isPlaying()) tracker.cut(performance.now());
      if (!tracker.hasData() && !final) return;
      const { intervals, counters } = tracker.takeBatch();
      if (intervals.length === 0 && !final && counters.pauses + counters.seeks + counters.rateChanges === 0) return;
      seq += 1;
      queue.push({
        seq,
        sessionId,
        attempts: 0,
        body: { sessionId, seq, intervals, counters, position: Math.round(tracker.lastPosition * 10) / 10, ...(final ? { final: true } : {}) },
      });
      while (queue.length > MAX_QUEUE) queue.shift();
    }

    /** Send queued batches in order. A failed head batch is retried with the same sequence number. */
    async function drain(): Promise<void> {
      if (sending) return;
      sending = true;
      try {
        while (queue.length > 0 && !disabled) {
          const head = queue[0];
          head.attempts += 1;
          const r = await postQuiet<{ terminate?: boolean }>("/api/video-analytics/events", head.body, { keepalive: head.body.final === true });
          if (r.ok) {
            queue.shift();
            if (r.data?.terminate) terminate("ACTIVE_ON_OTHER_DEVICE");
          } else if (r.status === 404 && head.sessionId === sessionId) {
            // The session no longer exists server side: begin a new one on the next play.
            queue.length = 0;
            sessionId = null;
          } else if (r.status !== 0 && r.status !== 429 && r.status < 500) {
            queue.shift(); // rejected for good (validation / access), do not retry forever
          } else {
            if (head.attempts >= MAX_ATTEMPTS) queue.shift();
            break; // retry on the next tick
          }
        }
      } finally {
        sending = false;
      }
    }

    async function flush(): Promise<void> {
      enqueue(false);
      await drain();
    }

    /** Close the current playback session (video ended or inactivity). The next play starts a new one. */
    function endSession(): void {
      if (!sessionId) return;
      tracker.onStop();
      enqueue(true);
      sessionId = null;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      void drain();
    }

    /** Page is going away: the request may be cut off, so use a beacon / keepalive request. */
    function flushOnUnload(reason: "PAGE_CLOSED" | "NAVIGATED"): void {
      if (!sessionId || disabled) {
        queue.length = 0;
        return;
      }
      const sid = sessionId;
      tracker.onStop();
      enqueue(true);
      const batches = queue.splice(0).map((b) => b.body);
      const messages = batches.length > 0 ? batches.map((b) => ({ path: "/api/video-analytics/events", body: b })) : [{ path: `/api/video-analytics/sessions/${sid}/end`, body: { reason } }];
      for (const m of messages) {
        let sent = false;
        // Origin-based CSRF protection (production) is satisfied by a beacon; elsewhere the header is required.
        if (process.env.NODE_ENV === "production" && typeof navigator !== "undefined" && "sendBeacon" in navigator) {
          sent = navigator.sendBeacon(apiUrl(m.path), new Blob([JSON.stringify(m.body)], { type: "text/plain;charset=UTF-8" }));
        }
        if (!sent) void postQuiet(m.path, m.body, { keepalive: true });
      }
      sessionId = null;
    }

    // ── Event handlers ────────────────────────────────────────────────────────

    const onPlay = () => {
      if (sessionId && Date.now() - lastActivity > INACTIVITY_NEW_SESSION_MS) endSession();
      lastActivity = Date.now();
      void startSession();
    };
    const onTimeUpdate = () => {
      if (!sessionId || !isPlaying()) return;
      lastActivity = Date.now();
      tracker.onTimeUpdate(video.currentTime, video.playbackRate || 1, performance.now());
    };
    const onPause = () => {
      if (video.ended) return;
      tracker.onPause();
      lastActivity = Date.now();
      void flush();
    };
    const onSeeking = () => tracker.onSeeking();
    const onRateChange = () => tracker.onRateChange();
    const onWaiting = () => tracker.onStop();
    const onEnded = () => endSession();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        tracker.onStop();
        void flush();
      }
    };
    const onPageHide = () => flushOnUnload("PAGE_CLOSED");

    video.addEventListener("play", onPlay);
    video.addEventListener("playing", onPlay);
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("pause", onPause);
    video.addEventListener("seeking", onSeeking);
    video.addEventListener("ratechange", onRateChange);
    video.addEventListener("waiting", onWaiting);
    video.addEventListener("ended", onEnded);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);

    // Already playing when the listeners attach (e.g. autoplay)?
    if (isPlaying()) void startSession();

    return () => {
      video.removeEventListener("play", onPlay);
      video.removeEventListener("playing", onPlay);
      video.removeEventListener("timeupdate", onTimeUpdate);
      video.removeEventListener("pause", onPause);
      video.removeEventListener("seeking", onSeeking);
      video.removeEventListener("ratechange", onRateChange);
      video.removeEventListener("waiting", onWaiting);
      video.removeEventListener("ended", onEnded);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      if (timer) clearInterval(timer);
      // Switching lesson, or leaving the page inside the SPA.
      flushOnUnload("NAVIGATED");
    };
  }, [videoRef, batchId, courseId, chapterOrder]);
}
