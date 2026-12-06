// Gesture session recorder, for tuning with real hands.
//
// While recording, every camera frame's raw MediaPipe hands, what the
// recogniser made of them, and what the dispatcher then did (ran a command,
// or ignored the event and why) are kept in memory. Stopping saves one JSON
// file. ./replay.ts feeds a recording back through the recogniser, so a
// misread can be reproduced, tuned against and turned into a test.
//
// Nothing leaves the machine: no video is stored, only hand landmarks.
import { toast } from "sonner";
import { revealPath, saveGestureRecording } from "@/lib/ipc";
import { useTabs } from "@/modules/tabs/store";
import { subscribeDispatch, type DispatchOutcome } from "./dispatcher";
import type { HandInput } from "./recognizer";
import type { PipelineFrame } from "./sources/mediapipe";
import { DEFAULT_GESTURE_CONFIG, useGestures, type GestureConfig } from "./store";
import { subscribeTrackingFrames } from "./tracking";
import type { GestureEvent } from "./types";

export const RECORDING_FORMAT = "nexis-lens-gesture-recording";
/** Long recordings get unwieldy to analyse; stop on our own after this. */
const MAX_MS = 5 * 60_000;

export type RecordedFrame = {
  /** Capture time, ms since the recording started. */
  t: number;
  w: number;
  h: number;
  aspect: number;
  inferenceMs: number;
  dropped: number;
  /** Raw recogniser input: 21 landmarks each, flattened x,y,z. */
  input: Array<{ handedness: string; score: number; lm: number[]; world?: number[]; gesture?: { name: string; score: number } }>;
  /** Recogniser state per hand, as it was live. */
  hands: Array<{ id: string; pose: string; pinchRatio: number; speed: number; armProgress: number; primary: boolean; facing: number }>;
  events: GestureEvent[];
};

export type RecordedDispatch = {
  t: number;
  event: GestureEvent;
  result: DispatchOutcome;
  context: string | null;
  armed: boolean;
  mode: string;
  tab: string | null;
};

export type Recording = {
  format: typeof RECORDING_FORMAT;
  version: 1;
  startedAt: string;
  durationMs: number;
  /** Gesture settings at the start (mirror, framing, arm hold, gains…). */
  config: GestureConfig;
  /** Optional note typed after stopping (what you were trying to do). */
  note?: string;
  frames: RecordedFrame[];
  dispatch: RecordedDispatch[];
};

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
const roundEvent = (e: GestureEvent): GestureEvent =>
  JSON.parse(JSON.stringify(e, (_k, v) => (typeof v === "number" ? r4(v) : v)));

let session: { t0: number; startedAt: Date; frames: RecordedFrame[]; dispatch: RecordedDispatch[]; stop: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

export const isRecording = () => session !== null;

function configSnapshot(): GestureConfig {
  const st = useGestures.getState();
  const out = {} as Record<string, unknown>;
  for (const k of Object.keys(DEFAULT_GESTURE_CONFIG) as Array<keyof GestureConfig>) out[k] = st[k];
  return out as GestureConfig;
}

function onFrame(f: PipelineFrame | null) {
  if (!session || !f) return;
  session.frames.push({
    t: r4(f.t - session.t0),
    w: f.width,
    h: f.height,
    aspect: r4(f.aspect),
    inferenceMs: r4(f.inferenceMs),
    dropped: f.dropped,
    input: f.input.map((h: HandInput) => ({
      handedness: h.handedness,
      score: r4(h.score),
      lm: h.landmarks.flatMap((l) => [r4(l.x), r4(l.y), r4(l.z)]),
      // World landmarks are metres; 5 decimals keeps 0.01 mm.
      world: h.world?.flatMap((l) => [l.x, l.y, l.z].map((v) => Math.round(v * 1e5) / 1e5)),
      gesture: h.gesture && { name: h.gesture.name, score: r4(h.gesture.score) },
    })),
    hands: f.hands.map((h) => ({
      id: h.id,
      pose: h.pose,
      pinchRatio: r4(h.pinchRatio),
      speed: r4(h.speed),
      armProgress: r4(h.armProgress),
      primary: h.primary,
      facing: h.facing,
    })),
    events: f.events.map(roundEvent),
  });
}

export function startRecording() {
  if (session) return;
  const st = useGestures.getState();
  if (!st.enabled) {
    toast("Gesture mode is off");
    return;
  }
  const t0 = performance.now();
  const unFrames = subscribeTrackingFrames(onFrame);
  const unDispatch = subscribeDispatch((e, result, context) => {
    if (!session) return;
    const g = useGestures.getState();
    const tabs = useTabs.getState();
    session.dispatch.push({
      t: r4(e.timestamp - t0),
      event: roundEvent(e),
      result,
      context,
      armed: g.armed,
      mode: g.mode,
      tab: tabs.activeId,
    });
  });
  session = {
    t0,
    startedAt: new Date(),
    frames: [],
    dispatch: [],
    stop: () => {
      unFrames();
      unDispatch();
    },
    timer: setTimeout(() => void stopRecording(), MAX_MS),
  };
  useGestures.getState().setRuntime({ recording: { startedAt: Date.now() } });
  toast("Recording");
}

export async function stopRecording(): Promise<string | null> {
  const s = session;
  if (!s) return null;
  session = null;
  s.stop();
  clearTimeout(s.timer);
  useGestures.getState().setRuntime({ recording: null });

  const rec: Recording = {
    format: RECORDING_FORMAT,
    version: 1,
    startedAt: s.startedAt.toISOString(),
    durationMs: Math.round(performance.now() - s.t0),
    config: configSnapshot(),
    frames: s.frames,
    dispatch: s.dispatch,
  };
  if (!rec.frames.length) {
    toast("Nothing recorded");
    return null;
  }
  const stamp = s.startedAt.toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
  try {
    const path = await saveGestureRecording(`gestures-${stamp}`, JSON.stringify(rec));
    toast("Recording saved", {
      action: { label: "Show", onClick: () => void revealPath(path) },
      duration: 10_000,
    });
    return path;
  } catch (e) {
    toast.error("Save failed", { description: String(e) });
    return null;
  }
}

export function toggleRecording() {
  if (session) void stopRecording();
  else startRecording();
}
