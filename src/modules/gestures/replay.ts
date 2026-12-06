// Replays a gesture session recording (./recorder.ts) through the current
// recogniser. Pure — no app state — so tests and scripts/gesture-report.ts
// can run it: after changing a threshold, replay the same hands and compare.
import { GestureRecognizer, type HandInput, type RecognizerConfig } from "./recognizer.ts";
import type { Recording, RecordedFrame } from "./recorder";
import type { GestureEvent } from "./types";

export function frameInput(f: RecordedFrame): HandInput[] {
  const points = (a: number[]) => {
    const out = [];
    for (let i = 0; i < a.length; i += 3) out.push({ x: a[i], y: a[i + 1], z: a[i + 2] });
    return out;
  };
  return f.input.map((h) => ({
    landmarks: points(h.lm),
    handedness: h.handedness,
    score: h.score,
    world: h.world ? points(h.world) : undefined,
    gesture: h.gesture,
  }));
}

export function recognizerConfig(rec: Recording, f: RecordedFrame): RecognizerConfig {
  return { mirror: rec.config.mirror, framing: rec.config.framing, armHoldMs: rec.config.armHoldMs, aspect: f.aspect };
}

export type ReplayFrame = { t: number; events: GestureEvent[]; poses: string[] };

/** Feed every recorded frame through a fresh recogniser. */
export function replay(rec: Recording, overrides: Partial<RecognizerConfig> = {}): ReplayFrame[] {
  const r = new GestureRecognizer();
  return rec.frames.map((f) => {
    const out = r.update(frameInput(f), f.t, { ...recognizerConfig(rec, f), ...overrides });
    return { t: f.t, events: out.events, poses: out.hands.map((h) => `${h.id}:${h.pose}`) };
  });
}
