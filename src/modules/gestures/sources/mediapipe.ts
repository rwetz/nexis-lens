// MediaPipe GestureRecognizer (hand landmarks + canned gesture classifier)
// → our GestureRecognizer, on-device.
//
// The MediaPipe model runs in a Web Worker (tracker.worker.ts) so inference
// never blocks scrolling, zooming or rendering. `HandPipeline` is the frame
// loop on the page: it snapshots each new camera frame into an ImageBitmap,
// hands it to the worker (dropping frames while the worker is busy), feeds the
// result to the recogniser, and reports timing. When no hand has been seen for
// a while it slows to a few frames per second to save power.
//
// The WASM runtime and the model are served from public/mediapipe (copied by
// scripts/sync-mediapipe.mjs), never from a CDN.
import { useGestures, type GestureConfig } from "../store";
import { GestureRecognizer, type HandInput, type TrackedHand } from "../recognizer";
import { publishTrackingFrame } from "../tracking";
import type { GestureEvent, GestureSource } from "../types";
import type { Delegate, TrackerRequest, TrackerResponse } from "./tracker-protocol";

export type { Delegate };

const BASE = new URL(`${import.meta.env.BASE_URL}mediapipe`, location.href).href.replace(/\/$/, "");

/** No hand for this long → idle rate. */
const IDLE_AFTER_MS = 1000;
/** Minimum spacing between frames while idle (~8 fps). */
const IDLE_INTERVAL_MS = 120;

type Result = Extract<TrackerResponse, { type: "result" }>;

/** One worker hosting one loaded model; shared by every pipeline using that delegate. */
class Tracker {
  private nextId = 1;
  private pending = new Map<number, (r: Result) => void>();
  constructor(private worker: Worker) {
    worker.addEventListener("message", (e: MessageEvent<TrackerResponse>) => {
      const m = e.data;
      if (m.type !== "result") return;
      const done = this.pending.get(m.id);
      this.pending.delete(m.id);
      done?.(m);
    });
  }
  recognize(bitmap: ImageBitmap): Promise<Result> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.worker.postMessage({ type: "frame", id, bitmap } satisfies TrackerRequest, [bitmap]);
    });
  }
}

type Loaded = { tracker: Tracker; delegate: Delegate; loadMs: number };
const cache = new Map<Delegate, Promise<Loaded>>();

/** Start (once per delegate) the tracking worker and load the model. GPU falls back to CPU. */
export function loadHandLandmarker(delegate: Delegate): Promise<Loaded> {
  let p = cache.get(delegate);
  if (!p) {
    p = new Promise<Loaded>((resolve, reject) => {
      const worker = new Worker(new URL("./tracker.worker.ts", import.meta.url), { type: "module", name: "hand-tracker" });
      const onMessage = (e: MessageEvent<TrackerResponse>) => {
        const m = e.data;
        if (m.type === "ready") {
          worker.removeEventListener("message", onMessage);
          resolve({ tracker: new Tracker(worker), delegate: m.delegate, loadMs: m.loadMs });
        } else if (m.type === "error") {
          worker.terminate();
          reject(new Error(m.message));
        }
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", (e) => {
        worker.terminate();
        reject(new Error(e.message || "Hand tracking worker failed to start"));
      });
      worker.postMessage({ type: "init", base: BASE, delegate } satisfies TrackerRequest);
    });
    p.catch(() => cache.delete(delegate));
    cache.set(delegate, p);
  }
  return p;
}

/** Everything known about one processed camera frame. */
export type PipelineFrame = {
  /** Frame capture time (performance.now() clock). */
  t: number;
  width: number;
  height: number;
  hands: TrackedHand[];
  events: GestureEvent[];
  /** Time spent inside recognizeForVideo (in the worker). */
  inferenceMs: number;
  /** Capture → recogniser output. */
  latencyMs: number;
  /** Camera frames skipped since the previous result: worker busy, or idle-rate throttling. */
  dropped: number;
  /** Raw MediaPipe hands fed to the recogniser — what a recording replays. */
  input: HandInput[];
  /** Frame width / height, as given to the recogniser. */
  aspect: number;
};

type Handlers = {
  onFrame: (f: PipelineFrame) => void;
  /** Slow down while no hand is in view (default on; the lab benchmark turns it off). */
  idleThrottle?: boolean;
};

export class HandPipeline {
  private recognizer = new GestureRecognizer();
  private handle = 0;
  private live = false;
  private video: HTMLVideoElement | null = null;
  private busy = false;
  /** A frame that arrived while the worker was busy; sent the moment it frees up. */
  private waiting: { now: number; meta?: VideoFrameCallbackMetadata } | null = null;
  private skipped = 0;
  private lastSent = -Infinity;
  private lastHandAt = -Infinity;
  loaded: Loaded | null = null;

  async start(video: HTMLVideoElement, delegate: Delegate, handlers: Handlers): Promise<Loaded> {
    this.stop();
    this.live = true;
    this.video = video;
    this.recognizer.reset();
    this.busy = false;
    this.waiting = null;
    this.skipped = 0;
    this.lastSent = -Infinity;
    this.lastHandAt = performance.now();
    const loaded = await loadHandLandmarker(delegate);
    this.loaded = loaded;
    if (!this.live || this.video !== video) return loaded;

    const tick = (now: number, meta?: VideoFrameCallbackMetadata) => {
      if (!this.live || this.video !== video) return;
      this.offer(loaded.tracker, video, now, meta, handlers);
      this.schedule(video, tick);
    };
    this.schedule(video, tick);
    return loaded;
  }

  stop() {
    this.live = false;
    const v = this.video;
    if (v && this.handle) {
      if ("cancelVideoFrameCallback" in v) v.cancelVideoFrameCallback(this.handle);
      else cancelAnimationFrame(this.handle);
    }
    this.handle = 0;
    this.video = null;
  }

  private schedule(video: HTMLVideoElement, tick: (now: number, meta?: VideoFrameCallbackMetadata) => void) {
    this.handle =
      "requestVideoFrameCallback" in video
        ? video.requestVideoFrameCallback(tick)
        : requestAnimationFrame((now) => tick(now));
  }

  /** A new camera frame: send it to the worker unless it is busy or we are idling. */
  private offer(
    tracker: Tracker,
    video: HTMLVideoElement,
    now: number,
    meta: VideoFrameCallbackMetadata | undefined,
    handlers: Handlers,
  ) {
    if (!video.videoWidth) return;
    const idle = handlers.idleThrottle !== false && now - this.lastHandAt > IDLE_AFTER_MS;
    if (idle && now - this.lastSent < IDLE_INTERVAL_MS) {
      this.skipped++;
      return;
    }
    if (this.busy) {
      // Keep only the newest; the one it replaces is dropped.
      if (this.waiting) this.skipped++;
      this.waiting = { now, meta };
      return;
    }
    const capture = meta?.captureTime ?? meta?.presentationTime ?? now;
    const width = video.videoWidth;
    const height = video.videoHeight;
    const dropped = this.skipped;
    this.skipped = 0;
    this.busy = true;
    this.lastSent = now;
    createImageBitmap(video)
      .then((bitmap) => tracker.recognize(bitmap))
      .then((r) => {
        if (r.error) console.warn("Hand tracking:", r.error);
        if (this.live && this.video === video) this.finish(r.hands, r.inferenceMs, capture, width, height, dropped, handlers);
      })
      .catch((e) => console.warn("Hand tracking frame failed", e))
      .finally(() => {
        this.busy = false;
        // Without this the worker idles until the next camera frame, which at
        // 30 fps camera / ~40 ms inference halves the tracking rate.
        const w = this.waiting;
        this.waiting = null;
        if (w && this.live && this.video === video) this.offer(tracker, video, w.now, w.meta, handlers);
      });
  }

  private finish(
    input: HandInput[],
    inferenceMs: number,
    capture: number,
    width: number,
    height: number,
    dropped: number,
    { onFrame }: Handlers,
  ) {
    const cfg = useGestures.getState();
    const aspect = width / height;
    const { hands, events } = this.recognizer.update(input, capture, {
      mirror: cfg.mirror,
      framing: cfg.framing,
      armHoldMs: cfg.armHoldMs,
      aspect,
    });
    if (input.length) this.lastHandAt = performance.now();

    onFrame({
      t: capture,
      width,
      height,
      hands,
      events,
      inferenceMs,
      latencyMs: performance.now() - capture,
      dropped,
      input,
      aspect,
    });
  }
}

/** The live gesture source used by gesture mode. */
export function createMediaPipeSource(config: () => Pick<GestureConfig, "delegate">): GestureSource {
  const pipeline = new HandPipeline();
  const stamps: number[] = [];
  return {
    id: "mediapipe-hands",
    label: "MediaPipe Hands",
    async start({ video, emit, stats }) {
      await pipeline.start(video, config().delegate, {
        onFrame: (f) => {
          for (const e of f.events) emit(e);
          stamps.push(f.t);
          while (stamps.length && f.t - stamps[0] > 1000) stamps.shift();
          stats({
            fps: stamps.length,
            latencyMs: f.latencyMs,
            hands: f.hands.length,
            confidence: f.hands.length ? f.hands.reduce((s, h) => s + h.score, 0) / f.hands.length : 0,
          });
          publishTrackingFrame(f);
        },
      });
    },
    stop() {
      pipeline.stop();
      publishTrackingFrame(null);
    },
  };
}
