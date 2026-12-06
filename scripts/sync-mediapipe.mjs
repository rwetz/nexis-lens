// Copies the MediaPipe WASM runtime into public/ and fetches the gesture
// recogniser model once (hand landmarker + canned gesture classifier), so hand tracking is served from the app itself — no
// CDN at runtime, the CSP stays closed and it works offline.
//
// Runs on postinstall. The model is checked against a pinned SHA-256.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "public", "mediapipe");
const wasmSrc = join(root, "node_modules", "@mediapipe", "tasks-vision", "wasm");

// FilesetResolver picks the SIMD build when supported, the no-SIMD one otherwise.
const WASM = [
  "vision_wasm_internal.js",
  "vision_wasm_internal.wasm",
  "vision_wasm_nosimd_internal.js",
  "vision_wasm_nosimd_internal.wasm",
];

// Contains the same hand_landmarker.task as before, plus a 0.5 MB classifier
// for 7 canned gestures (fist, open palm, pointing up, thumbs up/down,
// victory, I-love-you).
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task";
const MODEL_SHA256 = "97952348cf6a6a4915c2ea1496b4b37ebabc50cbbf80571435643c455f2b0482";

mkdirSync(join(out, "wasm"), { recursive: true });
for (const f of WASM) copyFileSync(join(wasmSrc, f), join(out, "wasm", f));
console.log(`mediapipe: wasm -> ${join(out, "wasm")}`);

const modelPath = join(out, "gesture_recognizer.task");
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

if (existsSync(modelPath) && sha(readFileSync(modelPath)) === MODEL_SHA256) {
  console.log("mediapipe: gesture model present");
} else {
  console.log(`mediapipe: fetching ${MODEL_URL}`);
  const res = await fetch(MODEL_URL);
  if (!res.ok) throw new Error(`mediapipe: model download failed (${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = sha(buf);
  if (got !== MODEL_SHA256) throw new Error(`mediapipe: model checksum mismatch (got ${got})`);
  writeFileSync(modelPath, buf);
  console.log(`mediapipe: gesture model -> ${modelPath}`);
}
