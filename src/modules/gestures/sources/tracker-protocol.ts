// Messages between HandPipeline (page) and tracker.worker.ts.
import type { HandInput } from "../recognizer";

export type Delegate = "GPU" | "CPU";

export type TrackerRequest =
  | { type: "init"; base: string; delegate: Delegate }
  | { type: "frame"; id: number; bitmap: ImageBitmap };

export type TrackerResponse =
  | { type: "ready"; delegate: Delegate; loadMs: number }
  | { type: "error"; message: string }
  | { type: "result"; id: number; inferenceMs: number; hands: HandInput[]; error?: string };
