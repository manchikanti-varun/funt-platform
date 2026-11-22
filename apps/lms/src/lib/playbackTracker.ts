/**
 * Pure playback tracker (no React, no DOM, no network).
 *
 * Turns <video> events into "watched intervals": ranges of video time that were played contiguously,
 * together with the average playback rate and the wall-clock time spent playing them.
 *
 *  - Seeking, pausing, buffering, rate changes and tab hiding all end the current range.
 *  - A forward jump, a backward jump or a stall > 3s between two timeupdate events starts a new range,
 *    so skipping to the end never produces coverage.
 *  - Paused and buffering time is never counted.
 *
 * The server re-validates everything it receives; this class only keeps the payload small and honest.
 */

/** [startSec, endSec, averageRate, wallMs] */
export type WatchedInterval = [number, number, number, number];

export interface BatchCounters {
  pauses: number;
  seeks: number;
  rateChanges: number;
}

interface Span {
  start: number;
  end: number;
  wallMs: number;
  rateWeighted: number; // sum(rate * wallMs)
  lastT: number;
  lastWall: number;
}

/** Longest gap between two timeupdate events that still counts as continuous playback. */
const MAX_GAP_MS = 3000;
const round1 = (n: number): number => Math.round(n * 10) / 10;

export class PlaybackTracker {
  private span: Span | null = null;
  private intervals: WatchedInterval[] = [];
  private counters: BatchCounters = { pauses: 0, seeks: 0, rateChanges: 0 };
  lastPosition = 0;

  /** Call on every `timeupdate` while the video is playing. */
  onTimeUpdate(currentTime: number, rate: number, nowMs: number): void {
    this.lastPosition = currentTime;
    const s = this.span;
    if (!s) {
      this.begin(currentTime, nowMs);
      return;
    }
    const dt = currentTime - s.lastT;
    const dw = nowMs - s.lastWall;
    const expected = (dw / 1000) * rate;
    const continuous = dt > 0 && dw > 0 && dw < MAX_GAP_MS && dt <= expected * 1.5 + 1.0;
    if (continuous) {
      s.end = currentTime;
      s.wallMs += dw;
      s.rateWeighted += rate * dw;
      s.lastT = currentTime;
      s.lastWall = nowMs;
    } else {
      this.closeSpan();
      this.begin(currentTime, nowMs);
    }
  }

  onPause(): void {
    this.counters.pauses++;
    this.closeSpan();
  }

  onSeeking(): void {
    this.counters.seeks++;
    this.closeSpan();
  }

  onRateChange(): void {
    this.counters.rateChanges++;
    this.closeSpan();
  }

  /** Ended, buffering, tab hidden, source change: close without counting a user action. */
  onStop(): void {
    this.closeSpan();
  }

  /**
   * Move the in-progress range into the batch without interrupting it,
   * so a periodic flush includes the last few seconds of ongoing playback.
   */
  cut(nowMs: number): void {
    const s = this.span;
    if (!s) return;
    this.closeSpan();
    this.begin(s.lastT, nowMs);
  }

  hasData(): boolean {
    return this.intervals.length > 0 || this.counters.pauses + this.counters.seeks + this.counters.rateChanges > 0;
  }

  /** Take everything recorded so far and reset. */
  takeBatch(): { intervals: WatchedInterval[]; counters: BatchCounters } {
    const batch = { intervals: this.intervals, counters: this.counters };
    this.intervals = [];
    this.counters = { pauses: 0, seeks: 0, rateChanges: 0 };
    return batch;
  }

  reset(): void {
    this.span = null;
    this.intervals = [];
    this.counters = { pauses: 0, seeks: 0, rateChanges: 0 };
  }

  private begin(t: number, nowMs: number): void {
    this.span = { start: t, end: t, wallMs: 0, rateWeighted: 0, lastT: t, lastWall: nowMs };
  }

  private closeSpan(): void {
    const s = this.span;
    this.span = null;
    if (!s || s.end - s.start < 0.2 || s.wallMs < 100) return;
    const rate = s.wallMs > 0 ? s.rateWeighted / s.wallMs : 1;
    this.intervals.push([round1(s.start), round1(s.end), Math.round(rate * 100) / 100, Math.round(s.wallMs)]);
    if (this.intervals.length > 50) this.intervals.shift();
  }
}
