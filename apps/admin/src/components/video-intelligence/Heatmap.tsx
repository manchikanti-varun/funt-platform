"use client";
import { useMemo, useState } from "react";
import { fmtDuration, type HeatmapData } from "@/lib/videoIntelligence";

type Metric = "passes" | "replays";

/** 0 -> blank, then indigo -> amber -> red as the value approaches the maximum. */
function colorFor(value: number, max: number): string {
  if (value <= 0 || max <= 0) return "#f1f5f9";
  const t = Math.min(1, value / max);
  if (t < 0.34) return `rgba(99,102,241,${0.25 + t * 1.2})`;
  if (t < 0.67) return `rgba(245,158,11,${0.45 + (t - 0.34) * 1.2})`;
  return `rgba(220,38,38,${0.6 + (t - 0.67) * 1.2})`;
}

interface Cell {
  startSec: number;
  endSec: number;
  passes: number;
  replays: number;
  watchSeconds: number;
  viewerPct?: number;
}

/** Squeeze very long videos into at most `max` display columns. */
function toCells(data: HeatmapData, max = 120): Cell[] {
  const group = Math.max(1, Math.ceil(data.buckets.length / max));
  const cells: Cell[] = [];
  for (let i = 0; i < data.buckets.length; i += group) {
    const slice = data.buckets.slice(i, i + group);
    cells.push({
      startSec: slice[0].startSec,
      endSec: slice[slice.length - 1].endSec,
      passes: Math.max(...slice.map((b) => b.passes)),
      replays: Math.max(...slice.map((b) => (data.mode === "overall" ? (b.replayPasses ?? 0) : Math.max(0, b.passes - 1)))),
      watchSeconds: slice.reduce((a, b) => a + b.watchSeconds, 0),
      viewerPct: data.mode === "overall" ? Math.max(...slice.map((b) => b.viewerPct ?? 0)) : undefined,
    });
  }
  return cells;
}

export function Heatmap({ data }: { data: HeatmapData }) {
  const [metric, setMetric] = useState<Metric>("passes");
  const cells = useMemo(() => toCells(data), [data]);
  const max = useMemo(() => Math.max(0, ...cells.map((c) => (metric === "passes" ? c.passes : c.replays))), [cells, metric]);
  const top = useMemo(
    () =>
      [...cells]
        .filter((c) => (metric === "passes" ? c.passes : c.replays) > 0)
        .sort((a, b) => (metric === "passes" ? b.passes - a.passes : b.replays - a.replays))
        .slice(0, 8),
    [cells, metric]
  );

  if (data.buckets.length === 0) {
    return <p className="rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">No playback has been recorded for this video yet.</p>;
  }

  const summary = top.length
    ? `Most ${metric === "passes" ? "watched" : "rewatched"} segment: ${fmtDuration(top[0].startSec)} to ${fmtDuration(top[0].endSec)}.`
    : "No segments watched yet.";

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1" role="group" aria-label="Heatmap metric">
          {(["passes", "replays"] as const).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={metric === m}
              onClick={() => setMetric(m)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${metric === m ? "bg-indigo-600 text-white" : "text-slate-600 hover:bg-slate-50"}`}
            >
              {m === "passes" ? "Watch passes" : "Rewatches only"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-500" aria-hidden>
          <span>Fewer</span>
          <span className="h-2.5 w-28 rounded-full" style={{ background: "linear-gradient(90deg,#f1f5f9,rgba(99,102,241,.55),rgba(245,158,11,.8),rgba(220,38,38,.95))" }} />
          <span>More</span>
        </div>
      </div>

      <div role="img" aria-label={`Video heatmap. ${summary}`} className="flex h-14 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-100">
        {cells.map((c, i) => {
          const v = metric === "passes" ? c.passes : c.replays;
          return (
            <div
              key={i}
              className="h-full flex-1 border-r border-white/40 last:border-r-0"
              style={{ background: colorFor(v, max) }}
              title={`${fmtDuration(c.startSec)} to ${fmtDuration(c.endSec)}\n${c.passes} watch pass${c.passes === 1 ? "" : "es"}, ${c.replays} rewatch${c.replays === 1 ? "" : "es"}${c.viewerPct !== undefined ? `\n${c.viewerPct}% of students watched this part` : ""}`}
            />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-[11px] font-mono text-slate-500">
        <span>0:00</span>
        <span>{fmtDuration(data.durationSec / 2)}</span>
        <span>{fmtDuration(data.durationSec)}</span>
      </div>

      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[420px] text-sm">
          <caption className="mb-2 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">
            {metric === "passes" ? "Most watched segments" : "Most rewatched segments"}
          </caption>
          <thead>
            <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
              <th className="py-2 pr-4 font-semibold">Segment</th>
              <th className="py-2 pr-4 font-semibold">Watch passes</th>
              <th className="py-2 pr-4 font-semibold">Rewatches</th>
              {data.mode === "overall" && <th className="py-2 font-semibold">Students who watched</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {top.length === 0 ? (
              <tr><td className="py-3 text-slate-500" colSpan={4}>Nothing to show yet.</td></tr>
            ) : (
              top.map((c) => (
                <tr key={c.startSec}>
                  <td className="py-2 pr-4 font-mono text-slate-700">{fmtDuration(c.startSec)} - {fmtDuration(c.endSec)}</td>
                  <td className="py-2 pr-4">{c.passes}</td>
                  <td className="py-2 pr-4">{c.replays}</td>
                  {data.mode === "overall" && <td className="py-2">{c.viewerPct ?? 0}%</td>}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-[11px] text-slate-400">Each cell is a {data.bucketSeconds}s segment. A pass is one full segment of playback; skipped parts are not counted.</p>
    </div>
  );
}
