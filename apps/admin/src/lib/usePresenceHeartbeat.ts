"use client";
/**
 * Authenticated presence heartbeat ("who is using FUNT right now").
 *
 * Sends a small heartbeat only while ALL of these hold:
 *   - the tab is visible,
 *   - the user interacted within the idle limit (default 5 min) OR a video is actively playing,
 * so an abandoned open tab stops counting as an active person. Intervals come from the server (default 30 s).
 * Failures are silent and never affect the page.
 */
import { useEffect } from "react";
import { postQuiet } from "@/lib/api";

const SID_KEY = "funt_presence_sid";

function sessionId(): string {
  try {
    let id = sessionStorage.getItem(SID_KEY);
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
      sessionStorage.setItem(SID_KEY, id);
    }
    return id;
  } catch {
    return `anon-${Math.random().toString(36).slice(2, 14)}`;
  }
}

function videoPlaying(): boolean {
  return Array.from(document.querySelectorAll("video")).some((v) => !v.paused && !v.ended && v.readyState > 2);
}

export function usePresenceHeartbeat(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    const sid = sessionId();
    let intervalMs = 30_000;
    let idleMs = 5 * 60_000;
    let lastInput = Date.now();
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastBump = 0;

    const bump = () => {
      const now = Date.now();
      if (now - lastBump > 1000) {
        lastBump = now;
        lastInput = now;
      }
    };
    const events: Array<keyof WindowEventMap> = ["mousemove", "keydown", "scroll", "touchstart", "click", "wheel"];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));

    async function beat() {
      if (stopped) return;
      const visible = document.visibilityState === "visible";
      const active = Date.now() - lastInput <= idleMs || videoPlaying();
      if (visible && active) {
        const r = await postQuiet<{ intervalSeconds: number; idleMinutes: number }>("/api/presence/heartbeat", { sessionId: sid });
        if (r.ok && r.data) {
          intervalMs = Math.max(10, r.data.intervalSeconds) * 1000;
          idleMs = Math.max(1, r.data.idleMinutes) * 60_000;
        } else if (r.status === 401 || r.status === 403) {
          stopped = true; // signed out or not allowed: stop quietly
          return;
        }
      }
      timer = setTimeout(beat, intervalMs);
    }
    const onVisible = () => {
      if (document.visibilityState === "visible" && !stopped) {
        if (timer) clearTimeout(timer);
        void beat();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    void beat();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, bump));
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
}
