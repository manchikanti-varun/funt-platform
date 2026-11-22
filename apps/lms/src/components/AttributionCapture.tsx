"use client";
import { useEffect } from "react";
import { captureAttributionFromUrl } from "@/lib/attribution";

/** Reads the marketing attribution token from the URL on any page (login, signup, OAuth return). */
export function AttributionCapture() {
  useEffect(() => {
    captureAttributionFromUrl();
  }, []);
  return null;
}
