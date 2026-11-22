/** Shared types and helpers for the Video Intelligence screens. */

export type RangeKey = "today" | "7d" | "30d" | "all" | "custom";

export interface RangeState {
  range: RangeKey;
  from: string;
  to: string;
}

export const DEFAULT_RANGE: RangeState = { range: "30d", from: "", to: "" };

export const RANGE_OPTIONS: Array<{ value: RangeKey; label: string }> = [
  { value: "today", label: "Today" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "all", label: "All time" },
  { value: "custom", label: "Custom range" },
];

export function rangeQuery(r: RangeState): string {
  const p = new URLSearchParams({ range: r.range });
  if (r.range === "custom") {
    if (r.from) p.set("from", r.from);
    if (r.to) p.set("to", r.to);
  }
  return p.toString();
}

export function fmtDuration(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

export function fmtHours(h: number): string {
  if (h >= 100) return `${Math.round(h)} h`;
  if (h >= 1) return `${h.toFixed(1)} h`;
  return `${Math.round(h * 60)} min`;
}

export function fmtDateTime(iso?: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function fmtRelative(iso?: string | null): string {
  if (!iso) return "-";
  const diff = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(diff)) return "-";
  const min = Math.floor(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)} d ago`;
}

export interface HeatmapBucket {
  index: number;
  startSec: number;
  endSec: number;
  passes: number;
  watchSeconds: number;
  viewers?: number;
  viewerPct?: number;
  replayPasses?: number;
}

export interface HeatmapData {
  mode: "student" | "overall";
  moduleId: string;
  title: string;
  durationSec: number;
  bucketSeconds: number;
  buckets: HeatmapBucket[];
  maxPasses: number;
  students?: number;
  sessions: number;
  fullViews: number;
}

export interface Paginated<T> {
  docs: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH";

export const RULE_LABELS: Record<string, string> = {
  REPLAY: "Excessive full-video replays",
  DEVICES: "Multiple devices",
  CONCURRENT: "Concurrent playback",
  NETWORK: "Unusual network changes",
  COURSE_REPLAY: "Course-wide rewatching",
};

export const ALERT_STATUS_LABELS: Record<string, string> = {
  OPEN: "Open",
  UNDER_REVIEW: "Under review",
  RESOLVED: "Resolved",
  FALSE_POSITIVE: "False positive",
  DISMISSED: "Dismissed",
};
