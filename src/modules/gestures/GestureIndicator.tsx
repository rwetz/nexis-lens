// Title-bar indicator: a blinking dot and label while gesture mode is on, so
// the presenter can always tell the camera is live. Faster blink when armed;
// amber while starting, red when the camera or tracker failed.
import { cn } from "@/lib/utils";
import { useElapsed } from "./CameraPreview";
import { useGestures } from "./store";
import type { TrackingStatus } from "./types";

const LABELS: Partial<Record<TrackingStatus, string>> = {
  starting: "Starting camera",
  tracking: "Gestures on",
  "no-hand": "Gestures on · no hand",
  "low-confidence": "Gestures on · low confidence",
  unavailable: "Gestures unavailable",
  error: "Camera error",
};

export function GestureIndicator() {
  const enabled = useGestures((s) => s.enabled);
  const status = useGestures((s) => s.status);
  const armed = useGestures((s) => s.armed);
  const detail = useGestures((s) => s.statusDetail);
  const recording = useGestures((s) => s.recording);
  const elapsed = useElapsed(recording?.startedAt ?? null);
  if (!enabled) return null;

  const failed = status === "error" || status === "unavailable";
  const starting = status === "starting";
  const label = armed && !failed ? "Gestures armed" : (LABELS[status] ?? "Gestures on");

  return (
    <div
      data-tauri-drag-region
      role="status"
      aria-live="polite"
      title={detail ?? label}
      className={cn(
        "mr-1.5 flex h-7 items-center gap-2 rounded-full border px-3 text-xs font-semibold",
        failed
          ? "border-destructive/50 bg-destructive/10 text-destructive"
          : starting
            ? "border-amber-500/50 bg-amber-500/10 text-amber-500"
            : "border-brand/50 bg-brand/10 text-brand",
        armed && !failed && "lens-armed-glow",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-2.5 rounded-full",
          failed ? "bg-destructive" : starting ? "bg-amber-500" : "bg-brand",
          "lens-blink",
          armed && !failed && "lens-blink-fast",
        )}
      />
      <span data-tauri-drag-region>{label}</span>
      {recording && (
        <span className="ml-0.5 flex items-center gap-1 border-l border-current/30 pl-2 text-destructive">
          <span aria-hidden className="size-2 rounded-full bg-destructive" />
          REC {elapsed}
        </span>
      )}
    </div>
  );
}
