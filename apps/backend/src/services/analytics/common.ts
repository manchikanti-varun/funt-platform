/**
 * Shared helpers for the analytics system.
 *
 * TIMEZONE POLICY: every date range and daily bucket uses Asia/Kolkata (IST, UTC+05:30, no DST).
 * Timestamps are stored in UTC; only day boundaries and "YYYY-MM-DD" labels are IST.
 */
import { AppError } from "../../utils/AppError.js";

export const ANALYTICS_TZ = "Asia/Kolkata";
export const IST_OFFSET_MS = 5.5 * 3600_000;
const DAY = 86400_000;
export const MAX_RANGE_DAYS = 400;

export type RangePreset = "today" | "yesterday" | "7d" | "30d" | "90d" | "custom";

export interface ResolvedRange {
  from: Date;
  to: Date;
  preset: RangePreset;
  /** Number of IST calendar days covered. */
  days: number;
}

/** Start of the IST calendar day containing `t`, as a UTC Date. */
export function istDayStart(t: Date | number): Date {
  const ms = typeof t === "number" ? t : t.getTime();
  const shifted = ms + IST_OFFSET_MS;
  return new Date(shifted - (((shifted % DAY) + DAY) % DAY) - IST_OFFSET_MS);
}

export function istDayLabel(t: Date | number): string {
  const ms = typeof t === "number" ? t : t.getTime();
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function resolveAnalyticsRange(
  input: { range?: RangePreset; from?: string; to?: string },
  now = new Date()
): ResolvedRange {
  const preset = input.range ?? "30d";
  const todayStart = istDayStart(now);
  let from: Date;
  let to: Date;
  switch (preset) {
    case "today":
      from = todayStart;
      to = now;
      break;
    case "yesterday":
      from = new Date(todayStart.getTime() - DAY);
      to = new Date(todayStart.getTime() - 1);
      break;
    case "7d":
    case "30d":
    case "90d": {
      const n = preset === "7d" ? 7 : preset === "30d" ? 30 : 90;
      from = new Date(todayStart.getTime() - (n - 1) * DAY);
      to = now;
      break;
    }
    case "custom": {
      if (!input.from || !input.to) throw new AppError("A custom range needs both from and to dates", 400);
      const f = new Date(/^\d{4}-\d{2}-\d{2}$/.test(input.from) ? `${input.from}T00:00:00+05:30` : input.from);
      const t = new Date(/^\d{4}-\d{2}-\d{2}$/.test(input.to) ? `${input.to}T23:59:59.999+05:30` : input.to);
      if (Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) throw new AppError("Invalid date range", 400);
      if (f > t) throw new AppError("The start date must be before the end date", 400);
      from = istDayStart(f);
      to = t > now ? now : t;
      break;
    }
    default:
      throw new AppError("Invalid range", 400);
  }
  const days = Math.max(1, Math.round((istDayStart(to).getTime() - istDayStart(from).getTime()) / DAY) + 1);
  if (days > MAX_RANGE_DAYS) throw new AppError(`The range cannot exceed ${MAX_RANGE_DAYS} days`, 400);
  return { from, to, preset, days };
}

/** Every IST day label in the range, so charts show zero days instead of gaps. */
export function dayLabels(range: ResolvedRange): string[] {
  const out: string[] = [];
  for (let t = istDayStart(range.from).getTime(); t <= range.to.getTime(); t += DAY) out.push(istDayLabel(t));
  return out;
}

// ─── CSV ────────────────────────────────────────────────────────────────────────

/** Neutralises spreadsheet formula injection (=, +, -, @, tab, CR) and quotes cells safely. */
export function csvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [columns.map(csvCell).join(",")];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

export const pct = (num: number, den: number): number => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
