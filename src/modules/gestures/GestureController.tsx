// Owns the camera + recogniser lifecycle while gesture mode is on, and the
// commands that toggle it. Renders a hidden <video> the recogniser reads.
import { useEffect, useRef } from "react";
import { useCommand } from "@/modules/commands/useCommand";
import { cameraErrorText, openCamera, publishLiveStream, stopStream } from "./camera";
import { dispatchGesture, setArmed } from "./dispatcher";
import { isRecording, stopRecording, toggleRecording } from "./recorder";
import { createGestureSource } from "./sources";
import { useGestures } from "./store";

export function GestureController() {
  const video = useRef<HTMLVideoElement>(null);
  const enabled = useGestures((s) => s.enabled);
  const cameraId = useGestures((s) => s.cameraId);
  const resolution = useGestures((s) => s.resolution);
  const targetFps = useGestures((s) => s.targetFps);
  const delegate = useGestures((s) => s.delegate);
  const labActive = useGestures((s) => s.labActive);
  const setRuntime = useGestures((s) => s.setRuntime);

  useCommand("gestures.toggle", () => {
    useGestures.getState().setConfig({ enabled: !useGestures.getState().enabled });
  });

  useCommand("gestures.record", toggleRecording);

  useEffect(() => {
    if (!enabled) {
      if (isRecording()) void stopRecording();
      setArmed(false);
      setRuntime({ status: "off", statusDetail: undefined, stats: null });
      return;
    }
    if (labActive) {
      setRuntime({ status: "starting", statusDetail: "Paused for Gesture lab" });
      return;
    }
    const source = createGestureSource();
    if (!source) {
      setRuntime({
        status: "unavailable",
        statusDetail: "No recogniser",
      });
      return;
    }

    let stream: MediaStream | null = null;
    let cancelled = false;
    setRuntime({ status: "starting", statusDetail: undefined });
    (async () => {
      try {
        stream = await openCamera({ cameraId, resolution, targetFps });
        if (cancelled || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        publishLiveStream(stream);
        await source.start({
          video: video.current,
          emit: dispatchGesture,
          stats: (stats) => {
            const st = useGestures.getState();
            const status = stats.hands === 0 ? "no-hand" : st.status === "low-confidence" ? st.status : "tracking";
            st.setRuntime({ stats, status });
          },
        });
        if (!cancelled) setRuntime({ status: "tracking" });
      } catch (e) {
        if (!cancelled) setRuntime({ status: "error", statusDetail: cameraErrorText(e) });
      }
    })();

    return () => {
      cancelled = true;
      source.stop();
      publishLiveStream(null);
      stopStream(stream);
      if (video.current) video.current.srcObject = null;
    };
  }, [enabled, labActive, cameraId, resolution, targetFps, delegate, setRuntime]);

  return <video ref={video} className="hidden" muted playsInline aria-hidden />;
}
