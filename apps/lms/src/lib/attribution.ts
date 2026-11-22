/**
 * Marketing attribution on the LMS side.
 * The marketing site appends a signed token (random ids only, no personal data) to its links as `fa`.
 * We keep it locally, remove it from the address bar, and claim it AFTER the student is authenticated.
 * The backend decides whether it counts as a registration (it never counts redirects).
 */
import { postQuiet } from "@/lib/api";

const KEY = "funt_fa";
const MAX_AGE_MS = 31 * 86400_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{10,300}\.[A-Za-z0-9_-]{10,100}$/;

export function captureAttributionFromUrl(): void {
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get("fa");
    if (!token) return;
    if (TOKEN_RE.test(token)) localStorage.setItem(KEY, JSON.stringify({ token, at: Date.now() }));
    url.searchParams.delete("fa");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* never break the page */
  }
}

export async function claimAttributionIfAny(): Promise<void> {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return;
    const { token, at } = JSON.parse(raw) as { token: string; at: number };
    if (!TOKEN_RE.test(token) || Date.now() - at > MAX_AGE_MS) {
      localStorage.removeItem(KEY);
      return;
    }
    const r = await postQuiet("/api/analytics/attribution/claim", { token });
    // Any definite answer (counted or not) ends the attempt. Only network failures retry later.
    if (r.status !== 0 && r.status < 500) localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
