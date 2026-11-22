"use client";

/** Shown when the single-stream policy stops this player because the account is already playing elsewhere. */
export function StreamBlockedBanner() {
  return (
    <div role="alert" className="absolute inset-0 z-20 flex items-center justify-center bg-black/80 p-6 text-center">
      <div className="max-w-sm">
        <p className="text-base font-bold text-white">Video is playing on another device</p>
        <p className="mt-2 text-sm text-slate-300">
          Your account allows one video stream at a time. Pause the other device, then reload this page to continue.
        </p>
      </div>
    </div>
  );
}
