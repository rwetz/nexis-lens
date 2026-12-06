// Summarise a gesture session recording, and replay it through the current
// recogniser to see what a tuning change would have done.
//
//   node scripts/gesture-report.ts            # latest recording
//   node scripts/gesture-report.ts <file.json> [--timeline]
//
// Recordings are saved by the app (camera preview → Rec, or ⌘⇧R) to
//   ~/Library/Application Support/app.nexis.lens/gesture-recordings/   (macOS)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Recording } from "../src/modules/gestures/recorder";
import { replay } from "../src/modules/gestures/replay.ts";

const args = process.argv.slice(2);
const timeline = args.includes("--timeline");
const file = args.find((a) => !a.startsWith("--")) ?? latest();

function latest(): string {
  const dirs = [
    join(homedir(), "Library/Application Support/app.nexis.lens/gesture-recordings"),
    join(homedir(), ".local/share/app.nexis.lens/gesture-recordings"),
    join(process.env.APPDATA ?? "", "app.nexis.lens/gesture-recordings"),
    join(homedir(), "Downloads"),
  ];
  for (const d of dirs) {
    try {
      const files = readdirSync(d)
        .filter((f) => f.startsWith("gestures-") && f.endsWith(".json"))
        .map((f) => join(d, f))
        .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
      if (files.length) return files[0];
    } catch {
      /* not there */
    }
  }
  console.error("No recording found. Record one in the app (camera preview → Rec), or pass a path.");
  process.exit(1);
}

const rec = JSON.parse(readFileSync(file, "utf8")) as Recording;
const s = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const count = <T,>(xs: T[], key: (x: T) => string) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
};
const table = (rows: Array<[string, number | string]>) => rows.forEach(([k, v]) => console.log(`  ${String(v).padStart(6)}  ${k}`));

console.log(`\n${file}`);
const frames = rec.frames;
const span = frames.length > 1 ? frames[frames.length - 1].t - frames[0].t : 0;
const inf = frames.reduce((a, f) => a + f.inferenceMs, 0) / Math.max(1, frames.length);
console.log(`${s(rec.durationMs)} · ${frames.length} frames · ${(frames.length / Math.max(1e-3, span / 1000)).toFixed(1)} fps · ${frames.reduce((a, f) => a + f.dropped, 0)} dropped · inference ${inf.toFixed(1)} ms`);
console.log(`config: mirror=${rec.config.mirror} armHold=${rec.config.armHoldMs}ms cooldown=${rec.config.cooldownMs}ms scrollGain=${rec.config.scrollGain} pinchGain=${rec.config.pinchGain} minConfidence=${rec.config.minConfidence}`);

const withHands = frames.filter((f) => f.input.length);
console.log(`\nHands in view: ${((withHands.length / Math.max(1, frames.length)) * 100).toFixed(0)}% of frames (2 hands: ${frames.filter((f) => f.input.length > 1).length})`);

console.log("\nPrimary-hand pose, share of frames with a hand:");
table(count(withHands, (f) => f.hands.find((h) => h.primary)?.pose ?? "?").map(([k, v]) => [k, `${((v / withHands.length) * 100).toFixed(0)}%`]));

const labelled = withHands.filter((f) => f.input.some((h) => h.gesture));
if (labelled.length) {
  console.log("\nMediaPipe label → our pose (primary hand):");
  table(
    count(labelled, (f) => {
      const i = f.hands.findIndex((h) => h.primary);
      const g = f.input[i]?.gesture;
      return `${g ? `${g.name}${g.score < 0.55 ? " (low)" : ""}` : "—"} → ${f.hands[i]?.pose ?? "?"}`;
    }).slice(0, 15),
  );
}

console.log("\nRecognised events (live):");
table(count(frames.flatMap((f) => f.events), (e) => e.type));

console.log("\nWhat the dispatcher did:");
table(count(rec.dispatch, (d) => (d.result.outcome === "ran" ? `ran ${d.result.command}` : d.result.outcome === "ignored" ? `ignored ${d.event.type} (${d.result.reason})` : `${d.result.outcome}`)));

const zooms = rec.dispatch.filter((d) => d.result.outcome === "ran" && d.event.type === "two-hand-pinch");
if (zooms.length) {
  const raw = zooms.reduce((a, d) => a * (d.event.type === "two-hand-pinch" ? d.event.scale : 1), 1);
  console.log(`\nTwo-hand zoom: ${zooms.length} steps, hand-distance ratio ${raw.toFixed(2)}× overall`);
}

const drags = rec.dispatch.filter((d) => d.event.type === "pinch-drag" && d.result.outcome === "ran");
if (drags.length) {
  const dy = drags.map((d) => (d.event.type === "pinch-drag" ? d.event.dy : 0));
  console.log(`Pinch-drag: ${drags.length} steps, up ${dy.filter((v) => v < 0).reduce((a, b) => a - b, 0).toFixed(2)} / down ${dy.filter((v) => v > 0).reduce((a, b) => a + b, 0).toFixed(2)} framing-heights`);
}

// Replay through the recogniser as it is now.
const replayed = replay(rec);
const live = count(frames.flatMap((f) => f.events), (e) => e.type);
const now = new Map(count(replayed.flatMap((f) => f.events), (e) => e.type));
console.log("\nReplay with the current recogniser (live → now):");
const types = new Set([...live.map(([k]) => k), ...now.keys()]);
for (const t of types) {
  const a = live.find(([k]) => k === t)?.[1] ?? 0;
  const b = now.get(t) ?? 0;
  console.log(`  ${String(a).padStart(6)} → ${String(b).padEnd(6)} ${t}${a !== b ? "  *" : ""}`);
}

if (timeline) {
  console.log("\nTimeline (pose changes and discrete events):");
  let last = "";
  for (const f of frames) {
    const p = f.hands.map((h) => `${h.primary ? "*" : ""}${h.pose}${h.pose === "pinch" || h.pinchRatio < 0.45 ? `(${h.pinchRatio.toFixed(2)})` : ""}`).join(" ");
    const ev = f.events.filter((e) => !["palm-move", "pinch-drag", "pinch", "two-hand-pinch", "point"].includes(e.type)).map((e) => e.type);
    const line = p || "no hand";
    if (line.replace(/\(.*?\)/g, "") !== last || ev.length) console.log(`  ${s(f.t).padStart(7)}  ${line}${ev.length ? "  → " + ev.join(", ") : ""}`);
    last = line.replace(/\(.*?\)/g, "");
  }
}
console.log();
