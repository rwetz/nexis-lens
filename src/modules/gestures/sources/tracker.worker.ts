// Hand tracking off the main thread. Hosts the MediaPipe GestureRecognizer
// and answers one request at a time; the page keeps the cheap gesture logic.
//
// This is a module worker, and MediaPipe loads its WASM glue with
// importScripts(), which module workers lack. The glue is a UMD script, so we
// import it as a module with a `define` shim that captures its factory. The
// app's CSP has no 'unsafe-eval', so eval-based shims are out.
import { FilesetResolver, GestureRecognizer } from "@mediapipe/tasks-vision";
import type { TrackerRequest, TrackerResponse, Delegate } from "./tracker-protocol";

type Factory = unknown;
const scope = self as unknown as {
  import?: (url: string) => Promise<void>;
  define?: ((deps: string[], f: () => Factory) => void) & { amd?: boolean };
  ModuleFactory?: Factory;
  postMessage(msg: TrackerResponse, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<TrackerRequest>) => void) | null;
};

// Imported as a module the glue runs in strict mode, where its fallback
// `function custom_dbg` declared inside an `if` is block-scoped and the call
// after it throws. Providing the global first keeps that path working.
(self as unknown as { custom_dbg?: (...a: unknown[]) => void }).custom_dbg = (...a) => console.warn(...a);

// In a module worker importScripts exists but throws a TypeError; MediaPipe
// then falls back to self.import, which we provide. (In a classic worker the
// native importScripts succeeds and this is never called.)
{
  const factories = new Map<string, Factory>();
  scope.import = async (url: string) => {
    let f = factories.get(url);
    if (!f) {
      let captured: Factory | undefined;
      const define = ((_deps: string[], make: () => Factory) => {
        captured = make();
      }) as NonNullable<typeof scope.define>;
      define.amd = true;
      scope.define = define;
      try {
        await import(/* @vite-ignore */ url);
      } finally {
        delete scope.define;
      }
      if (!captured) throw new Error(`No factory in ${url}`);
      f = captured;
      factories.set(url, f);
    }
    scope.ModuleFactory = f;
  };
}

let recognizer: GestureRecognizer | null = null;
let lastTs = 0;

async function init(base: string, delegate: Delegate) {
  const t0 = performance.now();
  const fileset = await FilesetResolver.forVisionTasks(`${base}/wasm`);
  const create = (d: Delegate) =>
    GestureRecognizer.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: `${base}/gesture_recognizer.task`, delegate: d },
      runningMode: "VIDEO",
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  let used = delegate;
  try {
    recognizer = await create(delegate);
  } catch (e) {
    if (delegate === "CPU") throw e;
    console.warn("Hand tracking: GPU delegate unavailable, using CPU", e);
    recognizer = await create("CPU");
    used = "CPU";
  }
  // The first inference compiles shaders / warms caches; pay it here so it
  // counts as load time instead of stalling the first camera frame.
  recognizer.recognizeForVideo(new ImageData(640, 480), nextTs(performance.now()));
  return { delegate: used, loadMs: performance.now() - t0 };
}

/** recognizeForVideo needs strictly increasing timestamps. */
function nextTs(now: number) {
  lastTs = Math.max(lastTs + 1, Math.round(now));
  return lastTs;
}

scope.onmessage = async ({ data: msg }) => {
  if (msg.type === "init") {
    try {
      const r = await init(msg.base, msg.delegate);
      scope.postMessage({ type: "ready", ...r });
    } catch (e) {
      scope.postMessage({ type: "error", message: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  if (msg.type === "frame") {
    const { id, bitmap } = msg;
    try {
      if (!recognizer) throw new Error("Tracker not ready");
      const t0 = performance.now();
      const r = recognizer.recognizeForVideo(bitmap, nextTs(performance.now()));
      const inferenceMs = performance.now() - t0;
      scope.postMessage({
        type: "result",
        id,
        inferenceMs,
        hands: r.landmarks.map((landmarks, i) => ({
          landmarks,
          world: r.worldLandmarks[i],
          handedness: r.handedness[i]?.[0]?.categoryName ?? "Hand",
          score: r.handedness[i]?.[0]?.score ?? 0,
          gesture: r.gestures[i]?.[0] ? { name: r.gestures[i][0].categoryName, score: r.gestures[i][0].score } : undefined,
        })),
      });
    } catch (e) {
      scope.postMessage({ type: "result", id, inferenceMs: 0, hands: [], error: e instanceof Error ? e.message : String(e) });
    } finally {
      bitmap.close();
    }
  }
};
