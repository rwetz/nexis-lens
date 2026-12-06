// Recorded-landmark style tests: synthetic 21-point hands are fed frame by
// frame, the way MediaPipe would, and the emitted events are checked.
import { describe, expect, it, vi } from "vitest";
import { GestureRecognizer, type HandInput, type Landmark, type RecognizerConfig } from "./recognizer";
import type { GestureEvent, GestureType } from "./types";

const CFG: RecognizerConfig = { mirror: false, framing: { x: 0, y: 0, w: 1, h: 1 }, armHoldMs: 600, aspect: 1 };
const FRAME_MS = 33;

type Pose = "open" | "fist" | "pinch" | "peace" | "thumbs-up";

/** A right hand, palm to the camera, wrist at (0.5, 0.8). `flip` shows the back of the hand. */
function hand(pose: Pose, ox = 0, oy = 0, flip = false): Landmark[] {
  const p: Array<[number, number]> = new Array(21);
  p[0] = [0.5, 0.8];
  const mcps: Array<[number, number]> = [[0.45, 0.6], [0.5, 0.58], [0.55, 0.6], [0.6, 0.63]];
  mcps.forEach(([x, y], f) => {
    const base = 5 + f * 4;
    p[base] = [x, y];
    const curled = pose === "fist" || pose === "thumbs-up" || (pose === "peace" && f >= 2);
    p[base + 1] = [x, y - 0.06];
    p[base + 2] = curled ? [x, y - 0.03] : [x, y - 0.12];
    p[base + 3] = curled ? [x, y + 0.02] : [x, y - 0.18];
  });
  p[1] = [0.42, 0.75];
  p[2] = [0.38, 0.7];
  p[3] = [0.35, 0.66];
  p[4] = pose === "fist" ? [0.46, 0.66] : [0.32, 0.62];
  if (pose === "pinch") p[4] = [p[8][0] + 0.01, p[8][1] + 0.01];
  if (pose === "thumbs-up") {
    p[3] = [0.36, 0.55];
    p[4] = [0.34, 0.42];
  }
  return p.map(([x, y]) => ({ x: (flip ? 1 - x : x) + ox, y: y + oy, z: 0 }));
}

function input(landmarks: Landmark[], handedness = "Right"): HandInput {
  return { landmarks, handedness, score: 0.95 };
}

/** Run frames through a fresh recogniser and collect every event. */
function run(frames: Array<(i: number) => HandInput[]>): GestureEvent[] {
  const r = new GestureRecognizer();
  const events: GestureEvent[] = [];
  let i = 0;
  for (const frame of frames) {
    events.push(...r.update(frame(i), i * FRAME_MS, CFG).events);
    i++;
  }
  return events;
}

const repeat = (n: number, f: (i: number) => HandInput[]) => Array.from({ length: n }, () => f);
const count = (events: GestureEvent[], type: GestureType) => events.filter((e) => e.type === type).length;

describe("pinch-drag", () => {
  it("emits drag deltas while a pinched hand moves", () => {
    const events = run(Array.from({ length: 16 }, (_, k) => () => [input(hand("pinch", 0, -0.01 * k))]));
    const drags = events.flatMap((e) => (e.type === "pinch-drag" ? [e.dy] : []));
    expect(drags.length).toBeGreaterThan(5);
    // Every delta points up; smoothing eases in, then follows the hand.
    for (const dy of drags) expect(dy).toBeLessThan(0);
    expect(drags[drags.length - 1]).toBeCloseTo(-0.01, 3);
    expect(count(events, "palm-move")).toBe(0);
  });

  it("a fist is a neutral clutch: moving back down does not drag", () => {
    const up = Array.from({ length: 10 }, (_, k) => () => [input(hand("pinch", 0, -0.01 * k))]);
    const back = Array.from({ length: 12 }, (_, k) => () => [input(hand("fist", 0, -0.09 + 0.01 * k))]);
    const drags = run([...up, ...back]).flatMap((e) => (e.type === "pinch-drag" ? [e.dy] : []));
    expect(drags.length).toBeGreaterThan(3);
    for (const dy of drags) expect(dy).toBeLessThan(0);
  });

  it("stays quiet while the pinched hand is still", () => {
    expect(count(run(repeat(15, () => [input(hand("pinch"))])), "pinch-drag")).toBe(0);
  });
});

/** Deterministic landmark noise, roughly what MediaPipe shows on a still hand. */
function jitter(landmarks: Landmark[], seed: number, amount = 0.008): Landmark[] {
  const rnd = (a: number, b: number) => {
    const n = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
    return n - Math.floor(n) - 0.5;
  };
  // The whole hand wobbles together (a few pixels), plus a little per landmark.
  const sx = rnd(seed, 101) * amount;
  const sy = rnd(seed, 202) * amount;
  return landmarks.map((l, j) => ({ ...l, x: l.x + sx + rnd(seed, j) * amount * 0.3, y: l.y + sy + rnd(seed, j + 50) * amount * 0.3 }));
}

describe("noise", () => {
  it("a still pinched hand with landmark jitter does not scroll", () => {
    const events = run(Array.from({ length: 30 }, (_, k) => () => [input(jitter(hand("pinch"), k))]));
    expect(count(events, "pinch-drag")).toBe(0);
  });

  it("a still open palm with landmark jitter still arms", () => {
    const events = run(Array.from({ length: 30 }, (_, k) => () => [input(jitter(hand("open"), k))]));
    expect(count(events, "arm")).toBe(1);
  });

  it("a one-frame misread does not reset the arming hold", () => {
    // 12 frames open, one frame misread as a fist, 8 more open: 21 frames ≈ 690 ms ≥ armHoldMs.
    const frames = [...repeat(12, () => [input(hand("open"))]), () => [input(hand("fist"))], ...repeat(8, () => [input(hand("open"))])];
    expect(count(run(frames), "arm")).toBe(1);
  });
});

describe("palm flip", () => {
  it("fires when the hand turns over", () => {
    const events = run([...repeat(6, () => [input(hand("open"))]), ...repeat(6, () => [input(hand("open", 0, 0, true))])]);
    expect(count(events, "palm-flip")).toBe(1);
  });

  it("still fires when MediaPipe swaps the handedness label mid-flip", () => {
    const events = run([
      ...repeat(6, () => [input(hand("open"), "Right")]),
      ...repeat(6, () => [input(hand("open", 0, 0, true), "Left")]),
    ]);
    expect(count(events, "palm-flip")).toBe(1);
  });
});

describe("signs", () => {
  it("a held peace sign fires once", () => {
    const events = run(repeat(20, () => [input(hand("peace"))]));
    expect(count(events, "peace")).toBe(1);
    expect(count(events, "pinch-drag")).toBe(0);
  });

  it("a held thumbs-up fires once, and is not a fist", () => {
    const events = run(repeat(20, () => [input(hand("thumbs-up"))]));
    expect(count(events, "thumbs-up")).toBe(1);
    expect(count(events, "fist")).toBe(0);
  });

  it("a brief flash of either sign does nothing", () => {
    const events = run([...repeat(6, () => [input(hand("peace"))]), ...repeat(6, () => [input(hand("open"))]), ...repeat(6, () => [input(hand("thumbs-up"))])]);
    expect(count(events, "peace") + count(events, "thumbs-up")).toBe(0);
  });
});

describe("MediaPipe labels and 3D pinch", () => {
  const labelled = (lm: Landmark[], name: string, score = 0.9): HandInput => ({ ...input(lm), gesture: { name, score } });
  const pose = (frames: Array<(i: number) => HandInput[]>) => {
    const r = new GestureRecognizer();
    let last = "";
    frames.forEach((f, i) => (last = r.update(f(i), i * FRAME_MS, CFG).hands[0]?.pose ?? ""));
    return last;
  };

  it("a confident sign label wins over geometry", () => {
    expect(pose(repeat(4, () => [labelled(hand("open"), "Victory")]))).toBe("peace");
    expect(pose(repeat(4, () => [labelled(hand("fist"), "Thumb_Down")]))).toBe("thumbs-down");
  });

  /** World landmarks (metres) for a hand; `thumbGap` puts the thumb tip that far from the index tip. */
  const world = (lm: Landmark[], thumbGap: number) => {
    const w = lm.map((l) => ({ x: l.x * 0.4, y: l.y * 0.4, z: 0 }));
    w[4] = { ...w[8], z: thumbGap };
    return w;
  };

  it("thumb–index contact beats a Closed_Fist label, so pinch-scroll keeps working", () => {
    // Tips 5 mm apart: a pinch, whatever the classifier calls it.
    expect(pose(repeat(4, () => [{ ...labelled(hand("pinch"), "Closed_Fist"), world: world(hand("pinch"), 0.005) }]))).toBe("pinch");
    // A real fist: the thumb lies across the fingers, ~3 cm from the index tip.
    expect(pose(repeat(4, () => [{ ...labelled(hand("fist"), "Closed_Fist"), world: world(hand("fist"), 0.03) }]))).toBe("fist");
  });

  it("a low-confidence label falls back to geometry", () => {
    expect(pose(repeat(4, () => [labelled(hand("open"), "Victory", 0.3)]))).toBe("open");
  });

  it("holding 🤟 arms", () => {
    expect(count(run(repeat(15, () => [labelled(hand("open"), "ILoveYou")])), "arm")).toBeGreaterThanOrEqual(1);
  });

  it("thumbs-down fires once when held", () => {
    expect(count(run(repeat(20, () => [labelled(hand("fist"), "Thumb_Down")])), "thumbs-down")).toBe(1);
  });

  it("pinch uses 3D distance when world landmarks are present", () => {
    // Looks pinched on screen, but the thumb is 4 cm from the index tip in depth.
    const world = hand("open").map((l) => ({ x: l.x * 0.4, y: l.y * 0.4, z: 0 }));
    world[4] = { ...world[8], z: world[8].z + 0.04 };
    const flatPinch = () => [{ ...input(hand("pinch")), world }];
    expect(pose(repeat(4, flatPinch))).not.toBe("pinch");
  });
});

describe("grab", () => {
  it("fires once when an open hand closes into a fist", () => {
    const events = run([...repeat(8, () => [input(hand("open"))]), ...repeat(10, () => [input(hand("fist"))])]);
    expect(count(events, "grab")).toBe(1);
    expect(count(events, "fist")).toBe(0);
  });

  it("a fist that was never open is a plain fist", () => {
    const events = run(repeat(12, () => [input(hand("fist"))]));
    expect(count(events, "fist")).toBe(1);
    expect(count(events, "grab")).toBe(0);
  });
});

describe("two hands", () => {
  const left = (pose: Pose, dx = 0) => input(hand(pose, -0.25 - dx, 0, true), "Left");
  const right = (pose: Pose, dx = 0) => input(hand(pose, 0.25 + dx), "Right");

  it("both open palms held still fire both-palms once", () => {
    const events = run(repeat(30, () => [left("open"), right("open")]));
    expect(count(events, "both-palms")).toBe(1);
  });

  it("both palms need the hold: a short show does nothing", () => {
    const events = run([...repeat(8, () => [left("open"), right("open")]), ...repeat(8, () => [right("open")])]);
    expect(count(events, "both-palms")).toBe(0);
  });

  it("pulling two pinches apart zooms in and does not scroll", () => {
    const events = run(Array.from({ length: 12 }, (_, k) => () => [left("pinch", 0.01 * k), right("pinch", 0.01 * k)]));
    const zooms = events.filter((e) => e.type === "two-hand-pinch");
    expect(zooms.length).toBeGreaterThan(3);
    for (const z of zooms) if (z.type === "two-hand-pinch") expect(z.scale).toBeGreaterThan(1);
    expect(count(events, "pinch-drag")).toBe(0);
  });
});

describe("bindings", async () => {
  vi.stubGlobal("window", { innerHeight: 800 });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  const { resolveGesture } = await import("./bindings");
  const { DEFAULT_GESTURE_CONFIG } = await import("./store");
  const ev = (e: Record<string, unknown>) => ({ confidence: 1, timestamp: 0, ...e }) as GestureEvent;
  const cmd = (e: Record<string, unknown>, ctx: Parameters<typeof resolveGesture>[1]) =>
    resolveGesture(ev(e), ctx, DEFAULT_GESTURE_CONFIG)?.command ?? null;

  it("Focus mode only scrolls, zooms and flips", () => {
    expect(cmd({ type: "pinch-drag", dx: 0, dy: 0.1 }, "code")).toBe("view.scroll");
    expect(cmd({ type: "two-hand-pinch", scale: 1.1, center: { x: 0.5, y: 0.5 } }, "diff")).toBe("view.zoom");
    expect(cmd({ type: "peace" }, "markdown")).toBe("markdown.toggleMode");
    expect(cmd({ type: "palm-flip" }, "markdown")).toBeNull();
    expect(cmd({ type: "peace" }, "code")).toBeNull();
    expect(cmd({ type: "palm-flip" }, "code")).toBeNull();
    expect(cmd({ type: "grab" }, "code")).toBeNull();
    expect(cmd({ type: "swipe", direction: "left", velocity: 3 }, "code")).toBeNull();
    expect(cmd({ type: "both-palms" }, "markdown")).toBe("picker.open");
  });

  it("File mode only moves the highlight, opens, or goes back", () => {
    expect(cmd({ type: "pinch-drag", dx: 0, dy: 0.1 }, "files")).toBe("picker.move");
    expect(cmd({ type: "thumbs-up" }, "files")).toBe("picker.choose");
    expect(cmd({ type: "select" }, "files")).toBe("picker.choose");
    expect(cmd({ type: "select" }, "code")).toBeNull();
    expect(cmd({ type: "grab" }, "files")).toBeNull();
    expect(cmd({ type: "both-palms" }, "files")).toBe("picker.cancel");
    expect(cmd({ type: "two-hand-pinch", scale: 1.1, center: { x: 0.5, y: 0.5 } }, "files")).toBeNull();
    expect(cmd({ type: "palm-flip" }, "files")).toBeNull();
  });

  it("with no file open, gestures drive the file list", () => {
    expect(cmd({ type: "pinch-drag", dx: 0, dy: 0.1 }, "empty")).toBe("picker.move");
    expect(cmd({ type: "select" }, "empty")).toBe("picker.choose");
    expect(cmd({ type: "thumbs-up" }, "empty")).toBe("picker.choose");
  });

  it("scroll ratchets: moving back within one pinch does not scroll back", async () => {
    const { ratchetDy } = await import("./bindings");
    const up = [-0.02, -0.02, -0.02, -0.02].map((dy, i) => ratchetDy(1, dy, 1000 + i * 40));
    const back = [0.02, 0.02, 0.02].map((dy, i) => ratchetDy(1, dy, 1200 + i * 40));
    expect(up.reduce((a, b) => a + b)).toBeCloseTo(-0.08);
    expect(back.every((dy) => dy === 0)).toBe(true);
    // A new pinch after a pause can go the other way.
    expect(ratchetDy(2, 0.02, 3000)).toBeCloseTo(0.02);
  });

  it("a quick re-pinch keeps the scroll direction, so the return stroke does nothing", async () => {
    const { ratchetDy } = await import("./bindings");
    [-0.03, -0.03, -0.03].forEach((dy, i) => ratchetDy(10, dy, 10_000 + i * 40));
    // Released, hand comes back down still "pinched": 300 ms later, opposite way.
    const ret = [0.03, 0.03, 0.03].map((dy, i) => ratchetDy(11, dy, 10_400 + i * 40));
    expect(ret.every((dy) => dy === 0)).toBe(true);
    // Next real stroke continues upward immediately, with no lock travel.
    expect(ratchetDy(12, -0.01, 10_800)).toBeCloseTo(-0.01);
  });

  it("overlays take no gestures", () => {
    expect(cmd({ type: "pinch-drag", dx: 0, dy: 0.1 }, null)).toBeNull();
  });
});
