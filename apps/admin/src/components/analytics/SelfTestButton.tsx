"use client";
import { useState } from "react";
import { PlayCircle } from "lucide-react";
import { api } from "@/lib/api";
import { Pill } from "@/components/analytics/ui";

interface Check { id: string; group: string; name: string; status: "pass" | "warn" | "fail" | "skip"; message: string; ms: number }
interface Result { startedAt: string; instanceId: string; environment: string; summary: Record<string, number>; checks: Check[] }

const TONE = { pass: "green", warn: "amber", fail: "red", skip: "slate" } as const;
const LABEL = { pass: "Pass", warn: "Warning", fail: "Fail", skip: "Skipped" } as const;

/**
 * One-click production self-test. Runs on the live backend with its real credentials.
 * Read-only except temporary "selftest" keys that are deleted immediately. No emails, payments or notifications.
 */
export function SelfTestButton() {
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState("");

  async function runTest() {
    setRunning(true);
    setError("");
    const r = await api<Result>("/api/admin/analytics/platform/self-test", { method: "POST" });
    setRunning(false);
    if (r.success && r.data) setResult(r.data);
    else setError(r.message ?? "The self-test could not run.");
  }

  const groups = result ? [...new Set(result.checks.map((c) => c.group))] : [];
  return (
    <section className="panel-data p-5" aria-labelledby="selftest-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="selftest-title" className="text-sm font-bold uppercase tracking-wider text-slate-700">Production self-test</h2>
          <p className="mt-0.5 max-w-2xl text-xs text-slate-500">Checks the database, Redis, secrets, the marketing-site link, analytics pipelines and integration credentials on this live server. Read-only, nothing is charged or sent, and secret values are never shown.</p>
        </div>
        <button type="button" onClick={() => void runTest()} disabled={running} className="btn-primary inline-flex items-center gap-2 text-sm">
          <PlayCircle className="h-4 w-4" aria-hidden /> {running ? "Running checks..." : "Run self-test"}
        </button>
      </div>

      {error && <div role="alert" className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}

      {result && (
        <div className="mt-4" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Pill tone={result.summary.fail ? "red" : result.summary.warn ? "amber" : "green"}>{result.summary.fail ? `${result.summary.fail} failed` : result.summary.warn ? "Passed with warnings" : "All checks passed"}</Pill>
            <span className="text-slate-500">{result.summary.pass} pass · {result.summary.warn} warning · {result.summary.fail} fail · {result.summary.skip} skipped</span>
            <span className="text-xs text-slate-400">Ran {new Date(result.startedAt).toLocaleString()} on {result.environment}, instance {result.instanceId.slice(0, 18)}</span>
          </div>
          {groups.map((g) => (
            <div key={g} className="mt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500">{g}</h3>
              <ul className="mt-1 divide-y divide-slate-100">
                {result.checks.filter((c) => c.group === g).map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <span><span className="font-medium text-slate-800">{c.name}</span><span className="ml-2 text-slate-500">{c.message}</span></span>
                    <span className="flex items-center gap-2"><span className="text-xs text-slate-400">{c.ms} ms</span><Pill tone={TONE[c.status]}>{LABEL[c.status]}</Pill></span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
