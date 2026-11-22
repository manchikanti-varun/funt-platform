"use client";
/** Shared helpers for the unified analytics dashboards. */
import { useCallback, useEffect, useRef, useState } from "react";
import { api, API_BASE } from "@/lib/api";

export type RangeKey = "today" | "yesterday" | "7d" | "30d" | "90d" | "custom";
export interface RangeState {
  range: RangeKey;
  from: string;
  to: string;
}
export const DEFAULT_RANGE: RangeState = { range: "30d", from: "", to: "" };
export const RANGE_PRESETS: Array<{ value: RangeKey; label: string }> = [
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "custom", label: "Custom" },
];
export const TIMEZONE_NOTE = "All days and ranges use India Standard Time (IST, UTC+05:30).";

export function rangeQs(r: RangeState): string {
  const p = new URLSearchParams({ range: r.range });
  if (r.range === "custom") {
    if (r.from) p.set("from", r.from);
    if (r.to) p.set("to", r.to);
  }
  return p.toString();
}
export const rangeReady = (r: RangeState): boolean => r.range !== "custom" || (!!r.from && !!r.to);

export interface ApiState<T> {
  data: T | null;
  error: string;
  /** True only before the first successful load. Later refreshes keep showing the previous data. */
  loading: boolean;
  refreshing: boolean;
  refreshedAt: Date | null;
  reload: () => void;
}

/** Fetches `path` (null = idle). Optional polling keeps real-time panels fresh without a socket. */
export function useApi<T>(path: string | null, opts: { refreshMs?: number } = {}): ApiState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!!path);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [tick, setTick] = useState(0);
  const seq = useRef(0);

  useEffect(() => {
    if (!path) return;
    const my = ++seq.current;
    setRefreshing(true);
    api<T>(path).then((r) => {
      if (my !== seq.current) return;
      if (r.success && r.data !== undefined) {
        setData(r.data);
        setError("");
        setRefreshedAt(new Date());
      } else setError(r.message ?? "Could not load this data.");
      setLoading(false);
      setRefreshing(false);
    });
  }, [path, tick]);

  useEffect(() => {
    if (!opts.refreshMs || !path) return;
    const t = setInterval(() => {
      if (document.visibilityState === "visible") setTick((n) => n + 1);
    }, opts.refreshMs);
    return () => clearInterval(t);
  }, [opts.refreshMs, path]);

  // A different path (new range) should show a loading state for first data, but keep old data meanwhile.
  useEffect(() => {
    if (path) setLoading((l) => l || data === null);
  }, [path, data]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { data, error, loading: loading && data === null, refreshing, refreshedAt, reload };
}

export async function downloadCsv(path: string, filename: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}${path}`, { credentials: "include" });
    if (!res.ok) return `Export failed (${res.status})`;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    return null;
  } catch {
    return "Export failed. Check your connection.";
  }
}

export const nf = (n: number | null | undefined): string => (n === null || n === undefined ? "n/a" : n.toLocaleString());
export const ms = (n: number | null | undefined): string => (n === null || n === undefined ? "n/a" : n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`);
export const dur = (sec: number): string => (sec >= 3600 ? `${(sec / 3600).toFixed(1)} h` : sec >= 60 ? `${Math.floor(sec / 60)}m ${sec % 60}s` : `${sec}s`);
