// Sidebar camera preview, for checking gestures while presenting or testing:
// the live gesture-mode feed with the tracked hands, the tracking area, the
// recognised pose and the last gesture drawn over it. It reuses the stream
// GestureController opened, so it costs no second camera.
import { useEffect, useRef, useState } from "react";
import { runCommand } from "@/modules/commands/registry";
import { HugeiconsIcon } from "@hugeicons/react";
import { Cancel01Icon } from "@hugeicons/core-free-icons";
import { cn } from "@/lib/utils";
import { subscribeLiveStream } from "./camera";
import { drawHands, POSE_LABELS, readPalette } from "./draw";
import { useGestures } from "./store";
import { subscribeTrackingFrames } from "./tracking";

export function CameraPreview() {
  const show = useGestures((s) => s.enabled && s.showCameraPreview);
  if (!show) return null;
  return <Preview />;
}

function Preview() {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const poseText = useRef<HTMLSpanElement>(null);
  const [hasStream, setHasStream] = useState(false);
  const [aspect, setAspect] = useState(4 / 3);
  const mirror = useGestures((s) => s.mirror);
  const status = useGestures((s) => s.status);
  const detail = useGestures((s) => s.statusDetail);
  const armed = useGestures((s) => s.armed);
  const fps = useGestures((s) => s.stats?.fps ?? 0);
  const feedback = useGestures((s) => s.feedback);
  const setConfig = useGestures((s) => s.setConfig);
  const recording = useGestures((s) => s.recording);

  // Attach the shared stream.
  useEffect(
    () =>
      subscribeLiveStream((s) => {
        const v = video.current;
        if (!v) return;
        v.srcObject = s;
        setHasStream(!!s);
        if (s) v.play().catch(() => {});
      }),
    [],
  );

  // Draw hands and the tracking area on every recogniser frame.
  useEffect(() => {
    const c = canvas.current!;
    const ctx = c.getContext("2d")!;
    const palette = readPalette();
    const fit = () => {
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(c.clientWidth * dpr);
      c.height = Math.round(c.clientHeight * dpr);
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    const unsubscribe = subscribeTrackingFrames((f) => {
      ctx.clearRect(0, 0, c.width, c.height);
      if (!f) {
        if (poseText.current) poseText.current.textContent = "";
        return;
      }
      const W = c.width;
      const H = c.height;
      const px = (window.devicePixelRatio || 1) * 0.6;
      const { framing } = useGestures.getState();
      ctx.save();
      ctx.setLineDash([5 * px, 5 * px]);
      ctx.lineWidth = 1.5 * px;
      ctx.strokeStyle = "rgb(255 255 255 / 0.45)";
      ctx.strokeRect(framing.x * W, framing.y * H, framing.w * W, framing.h * H);
      ctx.restore();
      // Points are already in display space (mirrored when the video is).
      drawHands(ctx, f.hands, { palette, px, labels: false, vectors: false, map: (p) => ({ x: p.x * W, y: p.y * H }) });
      const primary = f.hands.find((h) => h.primary);
      if (poseText.current) {
        poseText.current.textContent = primary
          ? `${POSE_LABELS[primary.pose]} · ${f.hands.length} hand${f.hands.length > 1 ? "s" : ""}`
          : "No hand";
      }
    });
    return () => {
      unsubscribe();
      ro.disconnect();
    };
  }, []);

  const failed = status === "error" || status === "unavailable";

  return (
    <section aria-label="Camera preview" className="shrink-0 border-t border-border/60 p-2">
      <div className="mb-1.5 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
        <span className={cn("size-1.5 rounded-full", failed ? "bg-destructive" : hasStream ? "lens-blink bg-brand" : "bg-muted-foreground")} />
        <span className="font-medium text-foreground">Camera</span>
        {hasStream && <span className="font-mono">{fps} fps</span>}
        <div className="flex-1" />
        <RecordButton recording={recording} disabled={!hasStream && !recording} />
        <button
          type="button"
          title="Hide"
          aria-label="Hide camera preview"
          onClick={() => setConfig({ showCameraPreview: false })}
          className="rounded p-0.5 hover:bg-accent hover:text-foreground"
        >
          <HugeiconsIcon icon={Cancel01Icon} size={12} />
        </button>
      </div>

      <div
        className={cn("relative overflow-hidden rounded-lg bg-black", armed && "ring-2 ring-brand")}
        style={{ aspectRatio: aspect }}
      >
        <video
          ref={video}
          muted
          playsInline
          aria-hidden
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth && v.videoHeight) setAspect(v.videoWidth / v.videoHeight);
          }}
          className={cn("absolute inset-0 size-full object-fill", mirror && "-scale-x-100", !hasStream && "invisible")}
        />
        <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
        {!hasStream && (
          <div className="absolute inset-0 flex items-center justify-center p-3 text-center text-[11px] text-white/70">
            {failed ? (detail ?? "Camera unavailable") : "Starting camera…"}
          </div>
        )}
        {hasStream && (
          <div className="absolute inset-x-1 bottom-1 flex items-center gap-1 text-[10px] font-medium text-white">
            <span ref={poseText} className="rounded-full bg-black/60 px-1.5 py-0.5" />
            <div className="flex-1" />
            <span className={cn("rounded-full px-1.5 py-0.5", armed ? "bg-brand text-brand-foreground" : "bg-black/60")}>
              {armed ? "Armed" : "Not armed"}
            </span>
          </div>
        )}
      </div>

      {feedback && (
        <p key={feedback.key} className="mt-1.5 truncate px-1 text-[11px] text-muted-foreground" title={feedback.note}>
          Last: <span className="text-foreground">{feedback.gesture}</span>
          {feedback.command ? ` → ${feedback.command}` : feedback.note ? ` · ${feedback.note}` : ""}
        </p>
      )}
    </section>
  );
}

/** Start / stop a gesture session recording, with the elapsed time. */
function RecordButton({ recording, disabled }: { recording: { startedAt: number } | null; disabled: boolean }) {
  const elapsed = useElapsed(recording?.startedAt ?? null);
  return (
    <button
      type="button"
      disabled={disabled}
      title={recording ? "Stop (⌘⇧R)" : "Record (⌘⇧R)"}
      onClick={() => runCommand("gestures.record", undefined, "mouse")}
      className={cn(
        "flex items-center gap-1 rounded px-1.5 py-0.5 font-medium disabled:opacity-40",
        recording ? "bg-destructive/15 text-destructive hover:bg-destructive/25" : "hover:bg-accent hover:text-foreground",
      )}
    >
      <span className={cn("size-2 rounded-full bg-destructive", recording ? "lens-blink-fast lens-blink" : "opacity-80")} />
      {recording ? `Stop ${elapsed}` : "Rec"}
    </button>
  );
}

export function useElapsed(since: number | null): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (since === null) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [since]);
  if (since === null) return "";
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
