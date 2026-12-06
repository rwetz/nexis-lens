// A recording replayed through the recogniser reproduces the live events —
// the property that makes recordings useful for tuning and regression tests.
import { describe, expect, it } from "vitest";
import { GestureRecognizer, type HandInput, type Landmark } from "./recognizer";
import type { Recording, RecordedFrame } from "./recorder";
import { replay } from "./replay";
import { DEFAULT_GESTURE_CONFIG } from "./store";

/** A rough open or pinched right hand, wrist at (0.5 + ox, 0.8 + oy). */
function hand(pinch: boolean, ox = 0, oy = 0): Landmark[] {
  const p: Array<[number, number]> = new Array(21);
  p[0] = [0.5, 0.8];
  [[0.45, 0.6], [0.5, 0.58], [0.55, 0.6], [0.6, 0.63]].forEach(([x, y], f) => {
    const b = 5 + f * 4;
    p[b] = [x, y];
    p[b + 1] = [x, y - 0.06];
    p[b + 2] = [x, y - 0.12];
    p[b + 3] = [x, y - 0.18];
  });
  p[1] = [0.42, 0.75];
  p[2] = [0.38, 0.7];
  p[3] = [0.35, 0.66];
  p[4] = pinch ? [p[8][0] + 0.01, p[8][1] + 0.01] : [0.32, 0.62];
  return p.map(([x, y]) => ({ x: x + ox, y: y + oy, z: 0 }));
}

describe("replay", () => {
  it("reproduces the live recogniser's events from a recording", () => {
    const config = { ...DEFAULT_GESTURE_CONFIG, mirror: false, framing: { x: 0, y: 0, w: 1, h: 1 } };
    const live = new GestureRecognizer();
    const frames: RecordedFrame[] = [];
    for (let i = 0; i < 60; i++) {
      const t = i * 33;
      const input: HandInput[] = [{ landmarks: i < 25 ? hand(false) : hand(true, 0, -0.01 * (i - 25)), handedness: "Right", score: 0.95 }];
      const out = live.update(input, t, { mirror: false, framing: config.framing, armHoldMs: config.armHoldMs, aspect: 1 });
      frames.push({
        t, w: 640, h: 480, aspect: 1, inferenceMs: 8, dropped: 0,
        input: input.map((h) => ({ handedness: h.handedness, score: h.score, lm: h.landmarks.flatMap((l) => [l.x, l.y, l.z]) })),
        hands: [], events: out.events,
      });
    }
    const rec: Recording = { format: "nexis-lens-gesture-recording", version: 1, startedAt: "", durationMs: 2000, config, frames, dispatch: [] };
    const types = (es: Array<{ type: string }>) => es.map((e) => e.type);
    const liveEvents = frames.flatMap((f) => types(f.events));
    expect(liveEvents).toContain("arm");
    expect(liveEvents).toContain("pinch-drag");
    expect(replay(rec).flatMap((f) => types(f.events))).toEqual(liveEvents);
  });
});
