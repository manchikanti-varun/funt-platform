"use client";
import { useRef, useState } from "react";
import { useVideoAnalytics, type VideoAnalyticsContext } from "@/lib/useVideoAnalytics";
import { StreamBlockedBanner } from "@/components/StreamBlockedBanner";

interface TrackedVideoProps {
  src: string;
  analytics?: VideoAnalyticsContext | null;
  onEnded?: () => void;
}

/** Plain hosted video with the standard protections and playback analytics. */
export function TrackedVideo({ src, analytics, onEnded }: TrackedVideoProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [blocked, setBlocked] = useState(false);
  useVideoAnalytics(ref, analytics ?? null, { onTerminate: () => setBlocked(true) });
  return (
    <>
      <video
        ref={ref}
        src={src}
        controls
        controlsList="nodownload noremoteplayback"
        disablePictureInPicture
        className="w-full h-full"
        onEnded={onEnded}
      />
      {blocked && <StreamBlockedBanner />}
    </>
  );
}
