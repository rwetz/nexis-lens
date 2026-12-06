// Gesture → command bindings, by context.
//
// Gestures are locked to one target at a time. In Focus mode they act only on
// the open file (scroll, zoom, and Raw / Preview in markdown), so no gesture
// can change files by accident. Showing both palms switches to File mode,
// where they act only on the sidebar list (./picker.ts). A binding is
// (gesture, contexts) → command; the table is data so Settings can show it.
import type { CommandArgs, CommandId } from "@/modules/commands/registry";
import { isMarkdownPath } from "@/lib/path";
import { useTabs } from "@/modules/tabs/store";
import { useUi } from "@/modules/shell/uiStore";
import { useGestures, type GestureConfig } from "./store";
import type { GestureEvent, GestureType, Point } from "./types";

export type GestureContext = "files" | "diff" | "markdown" | "code" | "empty";

export const CONTEXT_LABELS: Record<GestureContext, string> = {
  files: "File mode",
  diff: "Diff",
  markdown: "Markdown",
  code: "Code",
  empty: "No tab",
};

/** Overview and other overlays take no gestures: they return null. */
export function currentContext(): GestureContext | null {
  if (useGestures.getState().mode === "files") return "files";
  if (useUi.getState().overviewOpen) return null;
  const { tabs, activeId } = useTabs.getState();
  const tab = tabs.find((t) => t.id === activeId);
  // With nothing open the file list is the only target, so gestures drive it
  // directly (the picker commands enter File mode on first use).
  if (!tab) return "empty";
  if (tab.item.kind === "diff") return "diff";
  return isMarkdownPath(tab.item.path) ? "markdown" : "code";
}

type Resolved = { [K in CommandId]: { command: K; args?: CommandArgs[K] } }[CommandId];

export type GestureBinding = {
  /** Display name of the physical gesture. */
  label: string;
  type: GestureType;
  contexts: GestureContext[];
  resolve: (e: GestureEvent, cfg: GestureConfig) => Resolved;
};

const VIEWS: GestureContext[] = ["diff", "markdown", "code"];

/** Two-hand zoom follows the change in hand distance raised to this power, so
 * pulling the hands twice as far apart zooms ~1.3×, not 2×. Settings' pinch
 * sensitivity multiplies it. */
const ZOOM_DAMPING = 0.4;

/** Map a point in the camera frame to the window, through the framing box. */
export function frameToViewport(p: Point, cfg: GestureConfig): Point {
  const f = cfg.framing;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { x: clamp((p.x - f.x) / f.w), y: clamp((p.y - f.y) / f.h) };
}

/**
 * Scroll ratchet: each pinch scrolls in the direction it first moves; moving
 * back while still pinched is ignored, so the hand can return without undoing
 * the scroll. Recordings showed a relaxed "neutral" hand keeps the thumb on
 * the index finger — to the camera it is still a pinch — so the clutch cannot
 * rely on hand shape. To scroll the other way, release, pause, and pinch again.
 */
/** Travel (framing heights) before the direction locks: the hand twitches as a
 * pinch forms, and a 2% lock picked the wrong way in 1 of 6 recorded strokes. */
const RATCHET_LOCK = 0.06;
/** A pinch that starts this soon after the last scroll movement keeps its
 * direction. The relaxed hand returning between strokes often still reads as a
 * pinch, so without this the return scrolled back: a recording had 6 strokes
 * alternate up/down 0.2–0.5 s apart, undoing each other. Pause to reverse. */
const REVERSE_WINDOW_MS = 700;
let ratchet = { stroke: -1, dir: 0, travel: 0 };
let last = { dir: 0, t: -Infinity };

export function ratchetDy(stroke: number, dy: number, t: number): number {
  if (stroke !== ratchet.stroke) {
    const carry = t - last.t < REVERSE_WINDOW_MS ? last.dir : 0;
    ratchet = { stroke, dir: carry, travel: 0 };
  }
  last.t = t;
  if (ratchet.dir === 0) {
    ratchet.travel += dy;
    if (Math.abs(ratchet.travel) >= RATCHET_LOCK) ratchet.dir = Math.sign(ratchet.travel);
    last.dir = ratchet.dir;
    return dy;
  }
  last.dir = ratchet.dir;
  return Math.sign(dy) === ratchet.dir ? dy : 0;
}

export const GESTURE_BINDINGS: GestureBinding[] = [
  {
    label: "Pinch and drag",
    type: "pinch-drag",
    contexts: VIEWS,
    // Drag-the-page metaphor: raising the hand moves the content up.
    resolve: (e, cfg) => ({
      command: "view.scroll",
      args: { dy: e.type === "pinch-drag" ? -ratchetDy(e.stroke, e.dy, e.timestamp) * cfg.scrollGain * window.innerHeight : 0, glide: true },
    }),
  },
  {
    label: "Pinch with both hands, pull apart / together",
    type: "two-hand-pinch",
    contexts: VIEWS,
    resolve: (e, cfg) =>
      e.type === "two-hand-pinch"
        ? {
            command: "view.zoom",
            args: { factor: Math.pow(e.scale, cfg.pinchGain * ZOOM_DAMPING), focus: frameToViewport(e.center, cfg), keepLeft: true },
          }
        : { command: "view.zoom", args: { factor: 1 } },
  },
  // Was "turn the hand over" (palm-flip), which fired while talking.
  { label: "Peace sign ✌", type: "peace", contexts: ["markdown"], resolve: () => ({ command: "markdown.toggleMode" }) },
  { label: "Show both palms", type: "both-palms", contexts: [...VIEWS, "empty"], resolve: () => ({ command: "picker.open" }) },
  {
    label: "Pinch and drag",
    type: "pinch-drag",
    contexts: ["files", "empty"],
    resolve: (e) => ({ command: "picker.move", args: { dy: e.type === "pinch-drag" ? e.dy : 0 } }),
  },
  // A quick pinch is the click everyone tries first (recordings: 12 tries, 0 bound).
  { label: "Pinch quickly", type: "select", contexts: ["files", "empty"], resolve: () => ({ command: "picker.choose" }) },
  // Was "open hand, then close it" (grab), which missed and misfired.
  { label: "Thumbs up 👍", type: "thumbs-up", contexts: ["files", "empty"], resolve: () => ({ command: "picker.choose" }) },
  { label: "Show both palms", type: "both-palms", contexts: ["files"], resolve: () => ({ command: "picker.cancel" }) },
  { label: "Thumbs down 👎", type: "thumbs-down", contexts: ["files"], resolve: () => ({ command: "picker.cancel" }) },
];

export function resolveGesture(e: GestureEvent, ctx: GestureContext | null, cfg: GestureConfig): Resolved | null {
  if (!ctx) return null;
  const b = GESTURE_BINDINGS.find((b) => b.type === e.type && b.contexts.includes(ctx));
  return b ? b.resolve(e, cfg) : null;
}
