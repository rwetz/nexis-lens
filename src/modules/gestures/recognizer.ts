// Turns per-frame hand landmarks into the gesture vocabulary (./types.ts).
//
// Pure logic — no camera, no MediaPipe import — so it can be driven by
// recorded landmark sequences in tests. Two stages:
//
//   1. Per frame, classify each hand's pose from finger geometry.
//   2. Over time, per hand, turn pose + motion into events: hold-to-arm,
//      palm scroll, pinch zoom, pinch-click, pinch-drag, swipes, fist, grab,
//      palm flip, and the two-hand gestures (spread, pinch zoom, both palms).
//
// Coordinates: landmarks arrive in raw camera space (0..1). They are mirrored
// into display space first; events are then expressed relative to the
// framing box, which is what ./types.ts specifies.
import type { Direction, GestureEvent, Point } from "./types";

export type Landmark = { x: number; y: number; z: number };
export type HandInput = {
  landmarks: Landmark[];
  handedness: string;
  score: number;
  /** MediaPipe world landmarks: metres, hand-centred, so not foreshortened by hand angle. */
  world?: Landmark[];
  /** MediaPipe's canned-gesture label for this hand (Closed_Fist, Victory, …). */
  gesture?: { name: string; score: number };
};

export type HandPose = "open" | "fist" | "point" | "pinch" | "peace" | "thumbs-up" | "thumbs-down" | "love" | "other";

export type TrackedHand = {
  id: string;
  handedness: string;
  score: number;
  /** 21 landmarks in display space (mirrored if on), 0..1 of the full frame. */
  points: Point[];
  pose: HandPose;
  /** Thumb–index tip distance over palm size. */
  pinchRatio: number;
  /** Sign of the palm normal — flips when the hand turns over. */
  facing: 1 | -1;
  /** Palm-centre velocity in frame-widths / s. */
  velocity: Point;
  speed: number;
  /** 0..1 progress of the hold-still arming pose. */
  armProgress: number;
  primary: boolean;
};

export type RecognizerConfig = {
  mirror: boolean;
  framing: { x: number; y: number; w: number; h: number };
  armHoldMs: number;
  /** Frame width / height, so distances are measured in square units. */
  aspect: number;
};

export type RecognizerOutput = { hands: TrackedHand[]; events: GestureEvent[] };

// Landmark indices (MediaPipe hand topology).
const WRIST = 0, THUMB_MCP = 2, THUMB_IP = 3, THUMB_TIP = 4, INDEX_MCP = 5, INDEX_PIP = 6, INDEX_TIP = 8;
const MIDDLE_MCP = 9, MIDDLE_PIP = 10, MIDDLE_TIP = 12, RING_MCP = 13, RING_PIP = 14, RING_TIP = 16;
const PINKY_MCP = 17, PINKY_PIP = 18, PINKY_TIP = 20;

export const HAND_CONNECTIONS: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
export const FINGERTIPS = [THUMB_TIP, INDEX_TIP, MIDDLE_TIP, RING_TIP, PINKY_TIP];

// Tuning. Ratios are relative to palm size (wrist → middle MCP).
const PINCH_CLOSED = 0.28;
/** Release threshold. Close to PINCH_CLOSED so relaxing the fingers ends a drag. */
const PINCH_OPEN = 0.34;
const CLICK_MAX_MS = 420;
/** A pinch-click must stay put (framing-box units); a quick drag is not a click. */
const CLICK_MAX_TRAVEL = 0.05;
const HOLD_STILL_SPEED = 0.18;
const SWIPE_SPEED = 0.9;
const SWIPE_MIN_TRAVEL = 0.1;
const SWIPE_AXIS_RATIO = 1.8;
const SWIPE_REFRACTORY_MS = 380;
const VELOCITY_WINDOW_MS = 110;
const FIST_HOLD_MS = 140;
const FLIP_WINDOW_MS = 700;
const SPREAD_WINDOW_MS = 500;
const SPREAD_MIN_GROWTH = 0.18;
const MOVE_DEADZONE = 0.0025;
const ZOOM_DEADZONE = 0.012;
const LOST_AFTER_MS = 250;
const GRAB_WINDOW_MS = 900;
const BOTH_PALMS_HOLD_MS = 500;
/** A new pinch moves nothing for this long, while the fingers finish closing. */
const DRAG_SETTLE_MS = 80;
/** Peace sign and thumbs-up fire once after being held this long. */
const SIGN_HOLD_MS = 300;
/** MediaPipe's canned gesture label is trusted above this score. */
const CANNED_MIN_SCORE = 0.55;
/** Two-hand zoom starts measuring this long after both pinches close. */
const TWO_PINCH_SETTLE_MS = 120;
/** Largest zoom step one frame may produce (a tracking glitch, not a hand). */
const MAX_ZOOM_STEP = 1.12;
/** A new pose must be seen this many frames in a row before it counts. */
const POSE_CONFIRM_FRAMES = 2;
/** A hand within this distance (frame widths) of a known hand is that hand. */
const MATCH_RADIUS = 0.2;
// One Euro filter on the palm centre: smooths jitter at rest, follows fast moves.
const EURO_MIN_CUTOFF = 1.2;
const EURO_BETA = 8;
const EURO_D_CUTOFF = 1;

type Sample = { t: number; x: number; y: number };

type Track = {
  id: string;
  lastSeen: number;
  pose: HandPose;
  poseSince: number;
  /** A pose seen but not yet confirmed (see POSE_CONFIRM_FRAMES). */
  candidate: HandPose | null;
  candidateFrames: number;
  filter: EuroState | null;
  /** Last filtered palm centre, used to match hands across frames. */
  lastPalm: Point | null;
  history: Sample[];
  palm: Point | null;
  still: number | null;
  armed: boolean;
  lastSwipe: number;
  fistFired: boolean;
  /** A held sign (peace, thumbs-up) already fired during this hold. */
  signFired: boolean;
  openFacing: { sign: 1 | -1; t: number } | null;
  lastFlip: number;
  pinchClosedAt: number | null;
  /** Palm position when the pinch closed, to tell a click from a quick drag. */
  pinchFrom: Point | null;
  pinchClosed: boolean;
  zoomRatio: number | null;
  /** Thumb and index held together (with hysteresis), tracked for every hand. */
  held: boolean;
  /** When the current pinch started, and its stroke number. */
  heldSince: number;
  stroke: number;
  /** Last time this hand was open — a fist soon after is a grab. */
  lastOpen: number;
};

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export class GestureRecognizer {
  private tracks = new Map<string, Track>();
  private primaryId: string | null = null;
  private spread: Sample[] = [];
  private lastSpread = -Infinity;
  private bothStill: number | null = null;
  private bothFired = false;
  private twoPinch: number | null = null;
  private twoPinchSince: number | null = null;
  private strokes = 0;

  reset() {
    this.tracks.clear();
    this.primaryId = null;
    this.spread = [];
    this.bothStill = null;
    this.bothFired = false;
    this.twoPinch = null;
    this.twoPinchSince = null;
  }

  update(input: HandInput[], t: number, cfg: RecognizerConfig): RecognizerOutput {
    const events: GestureEvent[] = [];
    // Forget hands that left the frame before matching, so a lost id can be reused.
    for (const [id, tr] of this.tracks) if (t - tr.lastSeen > LOST_AFTER_MS) this.tracks.delete(id);

    const prepared = input.map((hand) => {
      const points = hand.landmarks.map((l) => ({ x: cfg.mirror ? 1 - l.x : l.x, y: l.y }));
      return { hand, points, rawPalm: palmCentre(points) };
    });
    const ids = this.assignIds(prepared, cfg.aspect);
    const hands: TrackedHand[] = [];
    const seen: Array<{ track: Track; hand: TrackedHand; geo: Geometry; palm: Point }> = [];

    for (const [i, { hand, points, rawPalm }] of prepared.entries()) {
      const id = ids[i];
      // Square space for geometry: x scaled by aspect.
      const sq = points.map((p) => ({ x: p.x * cfg.aspect, y: p.y }));
      const geo = measure(sq);
      // Thumb–index distance in 3D when MediaPipe gives world landmarks: a
      // thumb resting on a curled index looks pinched in 2D, but not in 3D.
      if (hand.world?.length === 21) geo.pinchRatio = pinchRatio3d(hand.world);

      let track = this.tracks.get(id);
      const fresh = !track;
      if (!track) {
        track = newTrack(id, t);
        this.tracks.set(id, track);
      }
      track.lastSeen = t;
      const raw = classify(geo, track.pinchClosed, hand.gesture);
      const pose = fresh ? raw : confirmPose(track, raw);
      if (pose !== track.pose) {
        track.pose = pose;
        track.poseSince = t;
      }
      if (pose === "open") track.lastOpen = t;
      // A fist is the neutral "clutch": it never holds a pinch, so the hand can
      // move back without dragging.
      const wasHeld = track.held;
      track.held =
        raw === "fist" ? false : track.held ? geo.pinchRatio <= PINCH_OPEN : geo.pinchRatio < PINCH_CLOSED;
      if (track.held && !wasHeld) {
        track.heldSince = t;
        track.stroke = ++this.strokes;
      }

      track.filter = euro(track.filter, rawPalm, t);
      const palm = { x: track.filter.x, y: track.filter.y };
      track.lastPalm = palm;
      track.history.push({ t, x: palm.x, y: palm.y });
      while (track.history.length > 2 && t - track.history[0].t > 400) track.history.shift();
      const velocity = velocityOf(track.history, t);
      const speed = Math.hypot(velocity.x, velocity.y);

      const tracked: TrackedHand = {
        id,
        handedness: hand.handedness,
        score: hand.score,
        points,
        pose,
        pinchRatio: geo.pinchRatio,
        facing: geo.facing,
        velocity,
        speed,
        armProgress: 0,
        primary: false,
      };
      hands.push(tracked);
      seen.push({ track, hand: tracked, geo, palm });
    }

    // Single-hand gestures follow one hand so two hands never double-fire.
    if (!hands.some((h) => h.id === this.primaryId)) {
      this.primaryId = hands.length ? [...hands].sort((a, b) => b.score - a.score)[0].id : null;
    }
    // Two-hand gestures first: while both hands pinch, the primary must not also scroll.
    const twoHandPinch = this.twoHands(seen, t, cfg, events);
    for (const { track, hand, geo, palm } of seen) {
      if (hand.id === this.primaryId) {
        hand.primary = true;
        this.singleHand(track, hand, geo, palm, t, cfg, events, twoHandPinch);
      }
      track.palm = palm;
    }
    const primary = hands.find((h) => h.primary);

    const confidence = primary?.score ?? 0;
    return { hands, events: events.map((e) => ({ ...e, confidence: e.confidence || confidence })) };
  }

  /**
   * Stable ids across frames. Each hand keeps the id of the nearest known hand,
   * so MediaPipe swapping its Left/Right label (common when a hand turns over)
   * does not reset that hand's gestures. New hands are named by their label.
   */
  private assignIds(prepared: Array<{ hand: HandInput; rawPalm: Point }>, aspect: number): string[] {
    const ids: Array<string | null> = prepared.map(() => null);
    const free = new Set(this.tracks.keys());
    const pairs: Array<{ i: number; id: string; d: number }> = [];
    prepared.forEach(({ rawPalm }, i) => {
      for (const [id, tr] of this.tracks) {
        if (!tr.lastPalm) continue;
        const d = Math.hypot((rawPalm.x - tr.lastPalm.x) * aspect, rawPalm.y - tr.lastPalm.y);
        if (d < MATCH_RADIUS) pairs.push({ i, id, d });
      }
    });
    for (const { i, id } of pairs.sort((a, b) => a.d - b.d)) {
      if (ids[i] === null && free.has(id)) {
        ids[i] = id;
        free.delete(id);
      }
    }
    const taken = new Set([...this.tracks.keys()]);
    return ids.map((id, i) => {
      if (id) return id;
      const label = prepared[i].hand.handedness;
      let name = label;
      for (let n = 1; taken.has(name); n++) name = `${label}-${n}`;
      taken.add(name);
      return name;
    });
  }

  private singleHand(
    track: Track,
    hand: TrackedHand,
    geo: Geometry,
    palm: Point,
    t: number,
    cfg: RecognizerConfig,
    events: GestureEvent[],
    twoHandPinch: boolean,
  ) {
    const meta = { confidence: hand.score, timestamp: t };
    const f = cfg.framing;
    const toBox = (p: Point): Point => ({ x: (p.x - f.x) / f.w, y: (p.y - f.y) / f.h });

    // Hold an open palm still → arm (once per hold).
    if (hand.pose === "open" && hand.speed < HOLD_STILL_SPEED) {
      track.still ??= t;
      hand.armProgress = Math.min(1, (t - track.still) / cfg.armHoldMs);
      if (hand.armProgress >= 1 && !track.armed) {
        track.armed = true;
        events.push({ type: "arm", ...meta });
      }
    } else {
      track.still = null;
      // Small drift after arming doesn't re-arm; a real move or new pose does.
      if (hand.pose !== "open" || hand.speed > HOLD_STILL_SPEED * 3) track.armed = false;
    }

    // Fast flick → swipe. Takes precedence over palm scrolling.
    const swipe = detectSwipe(track.history, t);
    const swiping = hand.speed >= SWIPE_SPEED;
    if (swipe && hand.pose !== "fist" && hand.pose !== "pinch" && t - track.lastSwipe > SWIPE_REFRACTORY_MS) {
      track.lastSwipe = t;
      track.history = track.history.slice(-1);
      events.push({ type: "swipe", direction: swipe.direction, velocity: swipe.velocity, ...meta });
    }

    // Open palm moving → scroll deltas in framing-box units.
    if (hand.pose === "open" && !swiping && track.palm && hand.armProgress === 0) {
      const dx = (palm.x - track.palm.x) / f.w;
      const dy = (palm.y - track.palm.y) / f.h;
      if (Math.hypot(dx, dy) > MOVE_DEADZONE) events.push({ type: "palm-move", dx, dy, ...meta });
    }

    // Pinch held while the hand moves → drag (scroll or move a highlight).
    if (track.held && !twoHandPinch && track.palm && t - track.heldSince >= DRAG_SETTLE_MS) {
      const dx = (palm.x - track.palm.x) / f.w;
      const dy = (palm.y - track.palm.y) / f.h;
      if (Math.hypot(dx, dy) > MOVE_DEADZONE) events.push({ type: "pinch-drag", dx, dy, stroke: track.stroke, ...meta });
    }

    // Fist, held briefly → once. Closing from an open hand is a grab instead.
    if (hand.pose === "fist") {
      if (!track.fistFired && t - track.poseSince >= FIST_HOLD_MS) {
        track.fistFired = true;
        const grab = track.poseSince - track.lastOpen < GRAB_WINDOW_MS;
        events.push({ type: grab ? "grab" : "fist", ...meta });
      }
    } else track.fistFired = false;

    // Static signs, held briefly → once per hold. Distinct shapes, so they are
    // easy to tell apart from pinch and from talking with the hands.
    // 🤟 arms, as a quicker alternative to holding an open palm still.
    if (hand.pose === "peace" || hand.pose === "thumbs-up" || hand.pose === "thumbs-down" || hand.pose === "love") {
      if (!track.signFired && t - track.poseSince >= SIGN_HOLD_MS) {
        track.signFired = true;
        events.push({ type: hand.pose === "love" ? "arm" : hand.pose, ...meta });
      }
    } else track.signFired = false;

    // Palm flip: open hand seen facing one way, then the other, quickly.
    if (hand.pose === "open" && Math.abs(geo.normal) > 0.15) {
      const prev = track.openFacing;
      if (prev && prev.sign !== geo.facing && t - prev.t < FLIP_WINDOW_MS && t - track.lastFlip > FLIP_WINDOW_MS) {
        track.lastFlip = t;
        events.push({ type: "palm-flip", ...meta });
      }
      track.openFacing = { sign: geo.facing, t };
    }

    // Thumb–index: a quick close-and-open is a click; a C-shape opening or
    // closing is zoom.
    const ratio = geo.pinchRatio;
    if (!track.pinchClosed && ratio < PINCH_CLOSED && hand.pose !== "fist") {
      track.pinchClosed = true;
      track.pinchClosedAt = t;
      track.pinchFrom = palm;
    } else if (track.pinchClosed && (ratio > PINCH_OPEN || hand.pose === "fist")) {
      track.pinchClosed = false;
      const from = track.pinchFrom;
      const still = !from || Math.hypot((palm.x - from.x) / f.w, (palm.y - from.y) / f.h) < CLICK_MAX_TRAVEL;
      if (track.pinchClosedAt !== null && t - track.pinchClosedAt < CLICK_MAX_MS && still) events.push({ type: "select", ...meta });
      track.pinchClosedAt = null;
      track.pinchFrom = null;
    }
    if (hand.pose === "pinch" && !track.pinchClosed) {
      if (track.zoomRatio !== null) {
        const scale = ratio / track.zoomRatio;
        if (Math.abs(scale - 1) > ZOOM_DEADZONE) {
          const mid = { x: (hand.points[THUMB_TIP].x + hand.points[INDEX_TIP].x) / 2, y: (hand.points[THUMB_TIP].y + hand.points[INDEX_TIP].y) / 2 };
          events.push({ type: "pinch", scale, center: toBox(mid), ...meta });
          track.zoomRatio = ratio;
        }
      } else track.zoomRatio = ratio;
    } else track.zoomRatio = null;

    if (hand.pose === "point") events.push({ type: "point", at: toBox(hand.points[INDEX_TIP]), ...meta });
  }

  /** Returns whether both hands are pinching (a two-hand zoom is in progress). */
  private twoHands(
    seen: Array<{ track: Track; hand: TrackedHand; palm: Point }>,
    t: number,
    cfg: RecognizerConfig,
    events: GestureEvent[],
  ): boolean {
    if (seen.length < 2) {
      this.spread = [];
      this.bothStill = null;
      this.bothFired = false;
      this.twoPinch = null;
      this.twoPinchSince = null;
      return false;
    }
    const [a, b] = seen.map((s) => s.hand);
    const [ta, tb] = seen.map((s) => s.track);
    const meta = { confidence: Math.min(a.score, b.score), timestamp: t };

    // Both open palms held still → once per hold.
    if (a.pose === "open" && b.pose === "open" && a.speed < HOLD_STILL_SPEED && b.speed < HOLD_STILL_SPEED) {
      this.bothStill ??= t;
      if (!this.bothFired && t - this.bothStill >= BOTH_PALMS_HOLD_MS) {
        this.bothFired = true;
        events.push({ type: "both-palms", ...meta });
      }
    } else {
      this.bothStill = null;
      this.bothFired = false;
    }

    // Both hands pinching → zoom by the change in distance between the pinches.
    // Measured between the smoothed palm centres, not the fingertips: fingertips
    // jitter, and they move while a pinch is still forming.
    const pinching = ta.held && tb.held;
    if (pinching) {
      this.twoPinchSince ??= t;
      const [pa, pb] = seen.map((s) => s.palm);
      const d = Math.max(1e-6, Math.hypot((pa.x - pb.x) * cfg.aspect, pa.y - pb.y));
      if (t - this.twoPinchSince < TWO_PINCH_SETTLE_MS) this.twoPinch = null;
      else if (this.twoPinch === null) this.twoPinch = d;
      else {
        const scale = Math.min(MAX_ZOOM_STEP, Math.max(1 / MAX_ZOOM_STEP, d / this.twoPinch));
        if (Math.abs(scale - 1) > ZOOM_DEADZONE) {
          const f = cfg.framing;
          const mid = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
          events.push({ type: "two-hand-pinch", scale, center: { x: (mid.x - f.x) / f.w, y: (mid.y - f.y) / f.h }, ...meta });
          this.twoPinch = d;
        }
      }
    } else {
      this.twoPinch = null;
      this.twoPinchSince = null;
    }

    const d = dist(palmCentre(a.points), palmCentre(b.points));
    this.spread.push({ t, x: d, y: 0 });
    while (this.spread.length && t - this.spread[0].t > SPREAD_WINDOW_MS) this.spread.shift();
    const min = Math.min(...this.spread.map((s) => s.x));
    if (d - min > SPREAD_MIN_GROWTH && t - this.lastSpread > SPREAD_WINDOW_MS * 2) {
      this.lastSpread = t;
      this.spread = [];
      events.push({ type: "two-hand-spread", confidence: Math.min(a.score, b.score), timestamp: t });
    }
    return pinching;
  }
}

function newTrack(id: string, t: number): Track {
  return {
    id,
    lastSeen: t,
    pose: "other",
    poseSince: t,
    candidate: null,
    candidateFrames: 0,
    filter: null,
    lastPalm: null,
    history: [],
    palm: null,
    still: null,
    armed: false,
    lastSwipe: -Infinity,
    fistFired: false,
    signFired: false,
    openFacing: null,
    lastFlip: -Infinity,
    pinchClosedAt: null,
    pinchFrom: null,
    pinchClosed: false,
    zoomRatio: null,
    held: false,
    heldSince: 0,
    stroke: 0,
    lastOpen: -Infinity,
  };
}

/** Commit a new pose only once it has been seen POSE_CONFIRM_FRAMES in a row. */
function confirmPose(track: Track, raw: HandPose): HandPose {
  if (raw === track.pose) {
    track.candidate = null;
    track.candidateFrames = 0;
    return raw;
  }
  if (raw === track.candidate) track.candidateFrames++;
  else {
    track.candidate = raw;
    track.candidateFrames = 1;
  }
  if (track.candidateFrames >= POSE_CONFIRM_FRAMES) {
    track.candidate = null;
    track.candidateFrames = 0;
    return raw;
  }
  return track.pose;
}

type EuroState = { t: number; x: number; y: number; dx: number; dy: number };

/** One Euro filter step (Casiez et al., CHI 2012) for a 2D point. */
function euro(prev: EuroState | null, p: Point, t: number): EuroState {
  if (!prev || t <= prev.t) return { t, x: p.x, y: p.y, dx: 0, dy: 0 };
  const dt = (t - prev.t) / 1000;
  const alpha = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
  const ad = alpha(EURO_D_CUTOFF);
  const dx = prev.dx + ad * ((p.x - prev.x) / dt - prev.dx);
  const dy = prev.dy + ad * ((p.y - prev.y) / dt - prev.dy);
  const a = alpha(EURO_MIN_CUTOFF + EURO_BETA * Math.hypot(dx, dy));
  return { t, x: prev.x + a * (p.x - prev.x), y: prev.y + a * (p.y - prev.y), dx, dy };
}

type Geometry = {
  extended: [boolean, boolean, boolean, boolean, boolean];
  pinchRatio: number;
  normal: number;
  facing: 1 | -1;
  indexReach: number;
  thumbOut: boolean;
  /** Thumb extended and pointing up, well above the knuckles. */
  thumbUp: boolean;
};

function pinchRatio3d(w: Landmark[]): number {
  const d3 = (a: Landmark, b: Landmark) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  return d3(w[THUMB_TIP], w[INDEX_TIP]) / Math.max(1e-6, d3(w[WRIST], w[MIDDLE_MCP]));
}

function measure(p: Point[]): Geometry {
  const scale = Math.max(1e-6, dist(p[WRIST], p[MIDDLE_MCP]));
  const out = (tip: number, pip: number) => dist(p[WRIST], p[tip]) > dist(p[WRIST], p[pip]) * 1.15;
  const thumbOut =
    dist(p[THUMB_TIP], p[PINKY_MCP]) > dist(p[THUMB_IP], p[PINKY_MCP]) * 1.05 &&
    dist(p[THUMB_TIP], p[INDEX_MCP]) / scale > 0.5;
  const u = { x: p[INDEX_MCP].x - p[WRIST].x, y: p[INDEX_MCP].y - p[WRIST].y };
  const v = { x: p[PINKY_MCP].x - p[WRIST].x, y: p[PINKY_MCP].y - p[WRIST].y };
  const normal = (u.x * v.y - u.y * v.x) / (scale * scale);
  const thumbVec = { x: p[THUMB_TIP].x - p[THUMB_MCP].x, y: p[THUMB_TIP].y - p[THUMB_MCP].y };
  const knuckleTop = Math.min(p[INDEX_MCP].y, p[MIDDLE_MCP].y);
  const thumbUp =
    thumbVec.y < 0 &&
    Math.abs(thumbVec.y) > Math.abs(thumbVec.x) * 1.5 &&
    (knuckleTop - p[THUMB_TIP].y) / scale > 0.35 &&
    dist(p[THUMB_TIP], p[INDEX_PIP]) / scale > 0.6;
  return {
    thumbUp,
    extended: [thumbOut, out(INDEX_TIP, INDEX_PIP), out(MIDDLE_TIP, MIDDLE_PIP), out(RING_TIP, RING_PIP), out(PINKY_TIP, PINKY_PIP)],
    pinchRatio: dist(p[THUMB_TIP], p[INDEX_TIP]) / scale,
    normal,
    facing: normal >= 0 ? 1 : -1,
    indexReach: dist(p[WRIST], p[INDEX_TIP]) / scale,
    thumbOut,
  };
}

/** MediaPipe canned labels that name a distinct sign: they win over pinch. */
const SIGN_LABELS: Record<string, HandPose> = {
  Victory: "peace",
  Thumb_Up: "thumbs-up",
  Thumb_Down: "thumbs-down",
  ILoveYou: "love",
  Open_Palm: "open",
};

function classify(g: Geometry, pinchClosed: boolean, label?: { name: string; score: number }): HandPose {
  const pinched = pinchClosed || g.pinchRatio < PINCH_CLOSED;
  if (label && label.score >= CANNED_MIN_SCORE) {
    const sign = SIGN_LABELS[label.name];
    if (sign) return sign;
    // MediaPipe has no pinch class; a pinching hand often reads as a fist or a
    // pointing finger, so thumb–index contact overrides those two.
    if (pinched) return "pinch";
    if (label.name === "Closed_Fist") return "fist";
    if (label.name === "Pointing_Up") return "point";
  }
  return classifyGeometry(g, pinchClosed);
}

/** Fallback when there is no confident label (and for older recordings). */
function classifyGeometry(g: Geometry, pinchClosed: boolean): HandPose {
  const [, index, middle, ring, pinky] = g.extended;
  const others = [middle, ring, pinky].filter(Boolean).length;
  const up = [index, middle, ring, pinky].filter(Boolean).length;
  if (up === 0 && g.thumbUp) return "thumbs-up";
  if (up === 0 && g.indexReach < 1.15) return "fist";
  if (pinchClosed || g.pinchRatio < PINCH_CLOSED) return "pinch";
  if (up >= 4) return "open";
  if (index && middle && !ring && !pinky) return "peace";
  if (others === 0 && (index || g.indexReach > 1.2)) return g.thumbOut ? "pinch" : "point";
  return "other";
}

function palmCentre(p: Point[]): Point {
  const ids = [WRIST, INDEX_MCP, MIDDLE_MCP, RING_MCP, PINKY_MCP];
  return { x: ids.reduce((s, i) => s + p[i].x, 0) / ids.length, y: ids.reduce((s, i) => s + p[i].y, 0) / ids.length };
}

function velocityOf(h: Sample[], t: number): Point {
  const recent = h.filter((s) => t - s.t <= VELOCITY_WINDOW_MS);
  if (recent.length < 2) return { x: 0, y: 0 };
  const a = recent[0];
  const b = recent[recent.length - 1];
  const dt = (b.t - a.t) / 1000;
  return dt > 0 ? { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt } : { x: 0, y: 0 };
}

function detectSwipe(h: Sample[], t: number): { direction: Direction; velocity: number } | null {
  const v = velocityOf(h, t);
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const speed = Math.max(ax, ay);
  if (speed < SWIPE_SPEED) return null;
  if (Math.max(ax, ay) < Math.min(ax, ay) * SWIPE_AXIS_RATIO) return null;
  const window = h.filter((s) => t - s.t <= 250);
  if (window.length < 2) return null;
  const travel = ax > ay ? window[window.length - 1].x - window[0].x : window[window.length - 1].y - window[0].y;
  if (Math.abs(travel) < SWIPE_MIN_TRAVEL) return null;
  const direction: Direction = ax > ay ? (v.x > 0 ? "right" : "left") : v.y > 0 ? "down" : "up";
  return { direction, velocity: speed };
}
