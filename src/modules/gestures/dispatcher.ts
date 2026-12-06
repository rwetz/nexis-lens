// The gesture dispatcher: filters raw recogniser events (confidence floor,
// arming gate, cooldown, swipe velocity), resolves them against the current
// context and runs the resulting command on the bus.
//
// The filtering here is the software half of "intentional gesture vs. a
// presenter talking with their hands"; the recogniser's hold-duration check
// on the arming pose is the other half.
import { runCommand, type CommandId } from "@/modules/commands/registry";
import { useUi } from "@/modules/shell/uiStore";
import { currentContext, resolveGesture } from "./bindings";
import { closeFileMode } from "./picker";
import { useGestures } from "./store";
import { DISCRETE, type GestureEvent, type GestureType } from "./types";

let lastDiscreteAt = -Infinity;
let lastContinuousFeedbackAt = -Infinity;
let disarmTimer: ReturnType<typeof setTimeout> | undefined;
let feedbackKey = 0;

const CONTINUOUS_FEEDBACK_MS = 600;

function feedback(gesture: GestureType, command: CommandId | null, note?: string) {
  useGestures.getState().setRuntime({ feedback: { key: ++feedbackKey, gesture, command, note } });
}

function scheduleDisarm() {
  clearTimeout(disarmTimer);
  const { requireArming, disarmAfterMs, mode } = useGestures.getState();
  if (!requireArming) return;
  // Reading a file list takes longer than between two scrolls, so File mode waits longer.
  disarmTimer = setTimeout(() => setArmed(false), mode === "files" ? disarmAfterMs * 3 : disarmAfterMs);
}

export function setArmed(armed: boolean) {
  useGestures.getState().setRuntime({ armed });
  if (armed) scheduleDisarm();
  else {
    clearTimeout(disarmTimer);
    // Disarming in File mode leaves the highlight where it is and changes nothing.
    if (useGestures.getState().mode === "files") closeFileMode();
  }
}

/** What the dispatcher did with one event — recorded by ./recorder.ts. */
export type DispatchOutcome =
  | { outcome: "ignored"; reason: "disabled" | "settings-open" | "low-confidence" | "not-armed" | "cooldown" | "slow-swipe" | "no-binding" }
  | { outcome: "armed" | "disarmed" }
  | { outcome: "ran"; command: CommandId };

type DispatchListener = (e: GestureEvent, o: DispatchOutcome, context: string | null) => void;
const dispatchListeners = new Set<DispatchListener>();

export function subscribeDispatch(l: DispatchListener): () => void {
  dispatchListeners.add(l);
  return () => dispatchListeners.delete(l);
}

export function dispatchGesture(e: GestureEvent): void {
  const o = decide(e);
  if (dispatchListeners.size) {
    const ctx = currentContext();
    for (const l of dispatchListeners) l(e, o, ctx);
  }
}

const ignored = (reason: Extract<DispatchOutcome, { outcome: "ignored" }>["reason"]): DispatchOutcome => ({ outcome: "ignored", reason });

function decide(e: GestureEvent): DispatchOutcome {
  const st = useGestures.getState();
  if (!st.enabled) return ignored("disabled");

  const discrete = DISCRETE.has(e.type);

  // Calibration and settings are deliberately keyboard/mouse-only.
  if (useUi.getState().settingsOpen) return ignored("settings-open");

  if (e.confidence < st.minConfidence) {
    if (st.status !== "low-confidence") st.setRuntime({ status: "low-confidence" });
    return ignored("low-confidence");
  }
  if (st.status === "low-confidence") st.setRuntime({ status: "tracking" });

  if (e.type === "arm") {
    if (!st.armed) feedback("arm", null, "Armed");
    setArmed(true);
    return { outcome: "armed" };
  }
  if (e.type === "disarm") {
    setArmed(false);
    return { outcome: "disarmed" };
  }

  // Two still open palms are as deliberate as the arming pose, so they arm too.
  if (e.type === "both-palms" && !st.armed) setArmed(true);
  else if (st.requireArming && !st.armed) {
    // Drags too, throttled: a scroll that silently does nothing is the worst case.
    const t = performance.now();
    if (discrete || (e.type === "pinch-drag" && t - lastContinuousFeedbackAt > CONTINUOUS_FEEDBACK_MS * 2)) {
      if (!discrete) lastContinuousFeedbackAt = t;
      feedback(e.type, null, "Not armed");
    }
    return ignored("not-armed");
  }

  const now = performance.now();
  if (discrete) {
    if (now - lastDiscreteAt < st.cooldownMs) return ignored("cooldown");
    lastDiscreteAt = now;
  }
  if (e.type === "swipe" && e.velocity < st.swipeMinVelocity) return ignored("slow-swipe");

  const resolved = resolveGesture(e, currentContext(), st);
  if (!resolved) {
    if (discrete)
      feedback(e.type, null, "No action");
    return ignored("no-binding");
  }

  (runCommand as (id: CommandId, args: unknown, src: "gesture") => boolean)(
    resolved.command,
    resolved.args,
    "gesture",
  );
  scheduleDisarm();

  if (discrete) feedback(e.type, resolved.command);
  else if (now - lastContinuousFeedbackAt > CONTINUOUS_FEEDBACK_MS) {
    lastContinuousFeedbackAt = now;
    feedback(e.type, resolved.command);
  }
  return { outcome: "ran", command: resolved.command };
}
