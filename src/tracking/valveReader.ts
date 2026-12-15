// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE VALVE READER — a narrow pixel measurement built on the same
// opposite design as the removed detector: it never searches the frame
// freely. The left palm is the primary valve-block reference; it anchors
// a detected bell-tube line above the palm, and the stem axis is
// perpendicular to that line. The reader fits three valve lanes along
// the bell line, with stems orthogonal to it.
// Each lane's EXPOSED VALVE STEM is a thin straight ridge growing up
// from the foot: brighter than BOTH side probes across the stem axis
// (a polished stem) or darker than both — min-side contrast, so a
// one-sided edge never qualifies — with nothing ridge-like directly
// below the foot, and between STEM_MIN and STEM_MAX long. A bank needs
// at least two such stems AND THE CASING CAP: a consistent luma step
// across the foot line between the stems (CAP_STEP_LUMA, CAP_AGREEMENT).
// Shirt seams, hair, wall lines and the gaps between fingers can draw
// thin parallel lines; they do not stand on a rigid cap at the right
// place on the pipe. Three stems outrank two; among equals the summed
// stem contrast wins, weighted toward the last fitted bank's place on
// the pipe — the reach tolerance spans more than one valve spacing, so
// a two-stem bank could otherwise slide a lane and swap valve identity
// (a three-stem fit is unambiguous and re-teaches the place).
// EACH VALVE'S POSITION IS MEASURED ABSOLUTELY EVERY FRAME as THE
// DISTANCE FROM THE BUTTON TO THE CASING — the exposed stem's length:
// pressing swallows the stem into the casing, so nothing integrates
// and nothing drifts. THE STEMS ARE REMEMBERED, so their highlights
// hold still: the fit picks its tilt in 10-degree steps and its rows
// and columns by the pixel, and a lane can drop out for a frame — so
// each lane's stem (its foot on the cap and its exposed length, kept in
// SOURCE pixels: the crop window moves every frame, and a remembered
// stem must stay on the horn, not ride the window) and the bank's stem
// axis FOLLOW the measurements by STEM_BLEND per frame, never lagging
// more than STEM_SLACK_EAR_SPANS (the axis STEM_AXIS_SLACK_DEGREES): a
// steady stem converges exactly — no drift — while real motion and
// presses pass through with that bounded lag; a foot measured farther
// than STEM_JUMP_EAR_SPANS away moves the stem only once the next frame
// agrees (or the window carried it there: the crop follows the horn),
// so a fit alternating between two placements never drags it back and
// forth. A lane missing its measurement keeps its remembered stem for
// STEM_MEMORY_FRAMES frames before it reads pressed or null. A lane of
// an accepted bank with no stem standing on the cap (past that memory)
// is PRESSED HOME (zero, never highlighted). A found bank's
// geometry (its place along the pipe from the seat, foot height, tilt,
// polarity) is REMEMBERED for STEM_HOLD_FRAMES: while the cap still
// shows there, a single exposed stem keeps its valve identity and the
// rest read pressed — fingerings with one stem or none exposed still
// read — and wherever the cap does not show, the lanes read null once
// their stem memory runs out: a horn gone from the window never reads
// pressed.
// `fraction` scales the distance by the fixed real stroke
// (VALVE_STROKE_EAR_SPANS — a trumpet valve travels about 0.6 inch),
// and `fingerDrop` is THE RELATIVE DIFFERENCE IN FINGER HEIGHT ABOVE
// THE CAP: each finger rides its button, and every button stands a
// fixed cap height above its measured stem, so the lanes' stem
// differences ARE the fingers' relative heights — the HIGHEST finger is
// the reference and each lane carries its drop below it, null unless at
// least two lanes read this frame.
// Deliberately NO direct finger-pixel measurement and NO skin model:
// luma features on the fingers (underside edges, profile alignment,
// skin-mass centroids) were prototyped against real footage and track
// finger curl and shadow, not the small press stroke — and a skin-COLOR
// feature besides reads darker skin and shadow thinner than pale skin
// in bright light, and a brass horn as skin, so the reader must not
// stand on one. The stems alone carry the fingers.
// A window jump (the crop clamped, the seat swung) forgets the bank;
// reset() forgets everything (camera stop). On-device like everything
// else: the window is read into a private canvas and never leaves the
// page — and the PURE CORE (read()) takes a bare luma window, so checks
// and offline clip analysis drive the identical estimator with no
// canvas at all.
// THE STEM BANK ALONE PROVED NO BETTER THAN CHANCE at telling which
// valves are pressed, scored against the pitch-derived labels of
// recorded playing (the press stroke is a few pixels and the fingers
// curl over the buttons), so scan() ALSO RUNS THE VALVE CLASSIFIER
// (valveClassifier.ts) when one is attached: a small network trained
// offline on the labeled dataset capture, reading the same left-palm
// and bell-line aligned window and attaching each valve's smoothed
// probability of being pressed to its estimate (`pressedProbability`)
// whether or not the stem bank fitted.

import type { ValveClassifier } from './valveClassifier';

// The captured window is read downscaled to this square.
export const VALVE_READ_PIXELS = 128;
// Valve casing spacing along the bell line, on the ear ruler.
export const VALVE_SPACING_EAR_SPANS = 0.16;
// The middle valve lies within this distance of the seat along the
// pipe: the contact's mouth estimate lags the real mouthpiece (measured
// on recorded playing as reaches from about 0.94 to 1.27 ear spans).
export const BANK_REACH_TOLERANCE_EAR_SPANS = 0.22;
// The common foot line (the casing tops) sits this far above the pipe
// line through the seat, along the stem axis.
export const FOOT_MIN_EAR_SPANS = -0.04;
export const FOOT_MAX_EAR_SPANS = 0.2;
// An exposed stem's measurable length: shorter is noise, longer is a
// line that merely crosses the cap.
export const STEM_MIN_EAR_SPANS = 0.05;
export const STEM_MAX_EAR_SPANS = 0.2;
// The stem axis's tilts tried against the pipe's screen-up
// perpendicular (positive leans along the pipe, away from the mouth).
export const STEM_TILT_DEGREES: readonly number[] = [-30, -20, -10, 0, 10, 20, 30];
// The ridge probes sit this far either side of a stem, across its axis.
export const STEM_PROBE_EAR_SPANS = 0.04;
// Each lane may sit this far off its nominal spacing along the pipe.
export const STEM_SEEK_EAR_SPANS = 0.015;
// A sample is stem-like when its centre is at least this much brighter
// (or darker) than BOTH probes.
export const STEM_CONTRAST_LUMA = 10;
// THE CASING CAP: the median luma step across the foot line, between
// the stems, must be at least this large, and this fraction of the
// samples must agree with its sign.
export const CAP_STEP_LUMA = 15;
export const CAP_AGREEMENT = 0.75;
// A real trumpet valve's full stroke, on the ear ruler (about 0.6
// inch): the fixed scale between the measured distance and `fraction`.
export const VALVE_STROKE_EAR_SPANS = 0.11;
// A found bank's geometry is remembered this many frames after its
// last full fit: while its cap shows, single stems keep their identity
// and the other lanes read pressed.
export const STEM_HOLD_FRAMES = 150;
// THE STEMS ARE REMEMBERED: each lane's stem (foot and length) and the
// bank's stem axis follow the measurements by this blend per frame ...
export const STEM_BLEND = 0.25;
// ... never lagging the measured foot or length by more than this, so
// real motion and presses pass through ...
export const STEM_SLACK_EAR_SPANS = 0.03;
// ... nor the measured axis by more than this angle: the fit's tilt
// steps are 10 degrees, and a short stem's axis flips a step or two
// from frame to frame.
export const STEM_AXIS_SLACK_DEGREES = 20;
// A measured foot farther than this from the remembered one (and from
// the remembered one carried with the window's own motion) is a JUMP:
// the stem moves there only once the next frame agrees, so a fit
// alternating between two placements never drags it back and forth.
export const STEM_JUMP_EAR_SPANS = 0.06;
// A lane missing its measurement (a frame without a fit, a stem
// dropping out) keeps its remembered stem this many frames before it
// reads pressed (on an accepted bank) or null.
export const STEM_MEMORY_FRAMES = 3;
// A valve's fingertip sits over the button at the exposed stem's top.
// The reader looks only for a broad, localized luma mass in the three
// lane centres; it does not model skin colour or identify fingers.
export const FINGER_TIP_SEARCH_EAR_SPANS = 0.12;
export const FINGER_TIP_PROBE_EAR_SPANS = 0.12;
export const FINGER_TIP_CONTRAST_LUMA = 14;
// Orthogonal bell-tube reference: seek a broad edge running along the
// pipe, across the valve bank and above the left-hand valve block. It
// supplies an independent transverse landmark for stem-axis alignment.
export const BELL_TUBE_SEARCH_EAR_SPANS = 0.80;
export const BELL_TUBE_PROBE_EAR_SPANS = 0.04;
export const BELL_TUBE_STEP_LUMA = 12;
// A window jump larger than this fraction of its side between scans
// (the crop clamped, the seat swung) forgets the bank.
export const WINDOW_JUMP_FRACTION = 0.1;

// The cap step compares the luma just above the foot line with the luma
// just below it, these distances off the line, beside the stems (clear
// of each stem by CAP_STEM_CLEARANCE) and a margin past the outer stems.
const CAP_PROBE_NEAR_EAR_SPANS = 0.02;
const CAP_PROBE_FAR_EAR_SPANS = 0.04;
const CAP_STEM_CLEARANCE_EAR_SPANS = 0.03;
const CAP_MARGIN_EAR_SPANS = 0.06;
const CAP_MIN_SAMPLES = 6;

// One valve's estimate. `distanceFromClosed`: the measured distance
// from the button to the casing — the exposed stem — in EAR SPANS: 0
// pressed home, about 0.11 at rest; `fraction`: the same scaled by the
// fixed full stroke, 0 closed to 1 fully open. Both null while the
// lane has nothing to read. `fingerDrop`: the finger's drop below the
// HIGHEST finger this frame, in ear spans — the relative difference in
// finger height above the cap (the fixed button-cap height cancels
// between lanes): 0 for the highest finger itself, about a stroke for a
// valve pressed while another stands open; null unless this lane and
// at least one other read this frame. `measurement`: the detected
// stem's foot and top in window pixels — only on a stem actually seen.
// `pressedProbability`: the attached valve classifier's smoothed
// probability, in [0, 1], that this valve is PRESSED (see
// valveClassifier.ts) — present only while a classifier is attached and
// has a result, a frame or two behind the window with a worker, and
// independent of whether the stem bank fitted.
export interface ValveEstimate {
  distanceFromClosed: number | null;
  fraction: number | null;
  fingerDrop: number | null;
  measurement?: { topX: number; topY: number; bottomX: number; bottomY: number };
  fingerTip?: boolean;
  fingerTipPoint?: { x: number; y: number };
  fingerTipMatched?: boolean;
  orthogonalReference?: {
    startX: number;
    startY: number;
    endX: number;
    endY: number;
  };
  pressedProbability?: number;
}

// The last bank fitted: its place along the bell line, the foot line
// height, stem axis tilt, polarity, and frames left before forgetting.
interface Bank {
  along: number;
  foot: number;
  tilt: number;
  polarity: number;
  hold: number;
}

// One lane's stem in a candidate bank: its grid column, length in
// pixels, and summed contrast.
interface LaneFit {
  column: number;
  run: number;
  score: number;
  meanContrast: number;
}

interface BankFit {
  column: number;
  row: number;
  tilt: number;
  polarity: number;
  lanes: (LaneFit | null)[];
  found: number;
  score: number;
}

const VALVE_COUNT = 3;

// Where a read window sits in its source (the video frame): its
// top-left corner and the source pixels per window pixel. Stems are
// remembered in source pixels, so a moving window never drags them.
export interface WindowPlacement {
  x: number;
  y: number;
  scale: number;
}

// Optional image-space skin reference for fingertip matching. The right
// hand is not used for this gate: it is often obscured or off the crop.
// Coordinates are normalized video pixels (x right, y down), sourced from
// the observed left-hand holding grip.
export interface FingerTipWitness {
  left: { x: number; y: number };
}

const WINDOW_IS_SOURCE: WindowPlacement = { x: 0, y: 0, scale: 1 };

// One lane's remembered stem, in source pixels: its foot on the cap,
// its exposed length, the frames it has gone unmeasured, and a jumped
// foot awaiting the next frame's agreement.
interface RememberedStem {
  footX: number;
  footY: number;
  length: number;
  missed: number;
  jump: { x: number; y: number } | null;
}

// Follows a measurement: blended by STEM_BLEND, then pulled to within
// `slack` of it — a steady value converges exactly, motion lags at most
// the slack.
function follow(remembered: number, measured: number, slack: number): number {
  const blended = remembered + STEM_BLEND * (measured - remembered);
  const lag = measured - blended;
  return Math.abs(lag) > slack ? measured - Math.sign(lag) * slack : blended;
}

function followPoint(
  stem: RememberedStem, x: number, y: number, slack: number,
): void {
  let footX = stem.footX + STEM_BLEND * (x - stem.footX);
  let footY = stem.footY + STEM_BLEND * (y - stem.footY);
  const lag = Math.hypot(x - footX, y - footY);
  if (lag > slack) {
    footX = x - (x - footX) * (slack / lag);
    footY = y - (y - footY) * (slack / lag);
  }
  stem.footX = footX;
  stem.footY = footY;
}

// The signed angle from `from` to `to`, wrapped into (-pi, pi].
function angleBetween(from: number, to: number): number {
  let delta = to - from;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta <= -Math.PI) delta += 2 * Math.PI;
  return delta;
}

function intersectLineWithReference(
  footX: number, footY: number, axisX: number, axisY: number,
  reference:
    { startX: number; startY: number; endX: number; endY: number } | null,
): { x: number; y: number } | null {
  if (!reference) return null;
  const rX = reference.endX - reference.startX;
  const rY = reference.endY - reference.startY;
  const qX = reference.startX - footX;
  const qY = reference.startY - footY;
  const cross = axisX * rY - axisY * rX;
  if (Math.abs(cross) < 1e-6) return null;
  const alongAxis = (qX * rY - qY * rX) / cross;
  return {
    x: footX + axisX * alongAxis,
    y: footY + axisY * alongAxis,
  };
}

// The last window scan() actually read, for the labeled dataset
// capture: the raw (unmirrored) crop as the reader saw it — no gauge
// bars, no mirror — with the ear ruler in window pixels. Null whenever
// the last scan read nothing.
export interface CapturedWindow {
  image: ImageData;
  earSpanPx: number;
}

// Bilinear luma at (x, y); NaN outside the window.
function sample(luma: Float32Array, size: number, x: number, y: number): number {
  if (!(x >= 0 && y >= 0 && x <= size - 1 && y <= size - 1)) return NaN;
  const x0 = Math.min(Math.floor(x), size - 2);
  const y0 = Math.min(Math.floor(y), size - 2);
  const fx = x - x0;
  const fy = y - y0;
  const i = y0 * size + x0;
  const top = luma[i] + fx * (luma[i + 1] - luma[i]);
  const bottom = luma[i + size] + fx * (luma[i + size + 1] - luma[i + size]);
  return top + fy * (bottom - top);
}

// Normalize the window's useful dynamic range before fixed ridge and cap
// thresholds are applied. Offset and exposure changes should not turn a
// well-lit stem into a low-contrast stem merely because the whole frame
// moved darker or brighter. The 10th/90th-percentile spread ignores a
// small number of highlights and shadows while preserving the stem/casing
// contrast that occupies most of a candidate bank.
function normalizeWindowContrast(luma: Float32Array): Float32Array {
  if (luma.length === 0) return new Float32Array();
  const values = Array.from(luma);
  values.sort((a, b) => a - b);
  const percentile = (fraction: number): number => {
    const index = Math.max(0, Math.min(values.length - 1,
      Math.round((values.length - 1) * fraction)));
    return values[index];
  };
  const low = percentile(0.10);
  const high = percentile(0.90);
  const range = high - low;
  // A nearly flat, noisy window is not an exposure problem; amplifying
  // it would turn sensor noise into apparent contrast. Leave small
  // spreads untouched so the fixed stem/cap thresholds can reject them.
  if (!(range > 32)) return new Float32Array(luma);
  const scale = 255 / range;
  return Float32Array.from(luma, value => (value - low) * scale);
}

// Locate the bell tube in the window from the observed left palm. The
// palm sits below the tube; the orthogonal tube edge is found by testing
// transverse steps in the screen-up band above it. The returned line is
// independent of face and lead-pipe geometry and anchors the stem axis.
export function findBellTubeReference(
  luma: Float32Array,
  size: number,
  earSpanPx: number,
  palmX: number,
  palmY: number,
): { startX: number; startY: number; endX: number; endY: number } | null {
  if (!(earSpanPx > 0) ||
      luma.length !== size * size) return null;
  const contrast = normalizeWindowContrast(luma);
  const probe = BELL_TUBE_PROBE_EAR_SPANS * earSpanPx;
  const span = Math.max(
    earSpanPx * 0.45,
    VALVE_SPACING_EAR_SPANS * earSpanPx * 2.2);
  let best: { startX: number; startY: number; endX: number; endY: number;
    rank: number } | null = null;
  let bestVote = 0;
  const search = BELL_TUBE_SEARCH_EAR_SPANS * earSpanPx;
  // Direct horizontal vote: the left palm anchors the valve block, and
  // a broad edge immediately above it is the strongest bell-tube evidence.
  for (let y = palmY - search; y <= palmY - earSpanPx * 0.03; y += 1) {
    const steps: { u: number; value: number }[] = [];
    for (let x = palmX - span; x <= palmX + span; x += 2) {
      const above = sample(contrast, size, x, y - probe);
      const below = sample(contrast, size, x, y + probe);
      if (Number.isFinite(above) && Number.isFinite(below)) {
        steps.push({ u: x, value: above - below });
      }
    }
    if (steps.length < 8) continue;
    let i = 0;
    while (i < steps.length) {
      if (Math.abs(steps[i].value) < BELL_TUBE_STEP_LUMA) {
        i += 1;
        continue;
      }
      const sign = Math.sign(steps[i].value);
      const runStart = i;
      let sumStrength = 0;
      while (i < steps.length &&
          Math.abs(steps[i].value) >= BELL_TUBE_STEP_LUMA &&
          Math.sign(steps[i].value) === sign) {
        sumStrength += Math.abs(steps[i].value);
        i += 1;
      }
      const runEnd = i - 1;
      const length = steps[runEnd].u - steps[runStart].u;
      const rank = length * (sumStrength / (runEnd - runStart + 1));
      if (length >= earSpanPx * 0.25 &&
          (!best || rank > best.rank)) {
        best = {
          startX: steps[runStart].u,
          startY: y,
          endX: steps[runEnd].u,
          endY: y,
          rank,
        };
      }
    }
  }
  if (best && best.rank >= earSpanPx * 80) {
    return best;
  }
  // The left palm wraps the valve block, so its position is the primary
  // block/pipe reference. Seek candidate bell-tube lines only above it.
  const screenUpX = 0;
  const screenUpY = -1;
  for (let degrees = -80; degrees <= 80; degrees += 10) {
    const angle = degrees * Math.PI / 180;
    const dX = Math.cos(angle);
    const dY = Math.sin(angle);
    const nX = -dY;
    const nY = dX;
    let angleVote = 0;
    let angleBest:
      { startX: number; startY: number; endX: number; endY: number;
        rank: number } | null = null;
    for (let height = earSpanPx * 0.03;
      height <= search; height += 1) {
      const centerX = palmX + screenUpX * height;
      const centerY = palmY + screenUpY * height;
      const steps: { u: number; value: number }[] = [];
      for (let along = -span; along <= span; along += 2) {
        const x = centerX + dX * along;
        const y = centerY + dY * along;
        const above = sample(contrast, size,
          x - nX * probe, y - nY * probe);
        const below = sample(contrast, size,
          x + nX * probe, y + nY * probe);
        if (Number.isFinite(above) && Number.isFinite(below)) {
          steps.push({ u: along, value: above - below });
        }
      }
      if (steps.length < 8) continue;
      let i = 0;
      while (i < steps.length) {
        if (Math.abs(steps[i].value) < BELL_TUBE_STEP_LUMA) {
          i += 1;
          continue;
        }
        const sign = Math.sign(steps[i].value);
        const runStart = i;
        let sumStrength = 0;
        while (i < steps.length &&
            Math.abs(steps[i].value) >= BELL_TUBE_STEP_LUMA &&
            Math.sign(steps[i].value) === sign) {
          sumStrength += Math.abs(steps[i].value);
          i += 1;
        }
        const runEnd = i - 1;
        const length = steps[runEnd].u - steps[runStart].u;
        const rank = length * (sumStrength / (runEnd - runStart + 1));
        angleVote += rank;
        if (length >= earSpanPx * 0.25 &&
            (!angleBest || rank > angleBest.rank)) {
          angleBest = {
            startX: centerX + dX * steps[runStart].u,
            startY: centerY + dY * steps[runStart].u,
            endX: centerX + dX * steps[runEnd].u,
            endY: centerY + dY * steps[runEnd].u,
            rank,
          };
        }
      }
    }
    if (angleBest && angleVote > bestVote) {
      bestVote = angleVote;
      best = {
        startX: angleBest.startX,
        startY: angleBest.startY,
        endX: angleBest.endX,
        endY: angleBest.endY,
        rank: angleVote,
      };
    }
  }
  return best;
}

// Look for a broad button/finger-tip mass at the top of a valve stem.
// This deliberately uses only relative luma: a centre must differ from
// both sides of the stem axis across a few pixels, with no skin-colour
// assumptions. It is supplementary evidence, never a replacement for
// the absolute stem measurement.
export function findFingerTip(
  luma: Float32Array,
  size: number,
  topX: number,
  topY: number,
  axisX: number,
  axisY: number,
  earSpanPx: number,
): { x: number; y: number } | null {
  const normalX = -axisY;
  const normalY = axisX;
  const probe = FINGER_TIP_PROBE_EAR_SPANS * earSpanPx;
  const search = FINGER_TIP_SEARCH_EAR_SPANS * earSpanPx;
  const steps = Math.max(3, Math.round(search / Math.max(1, earSpanPx * 0.02)));
  let candidates = 0;
  for (let step = 0; step <= steps; step += 1) {
    const offset = (step / steps) * search;
    const x = topX + axisX * offset;
    const y = topY + axisY * offset;
    const centre = sample(luma, size, x, y);
    const nearLeft = sample(luma, size,
      x - normalX * probe * 0.5, y - normalY * probe * 0.5);
    const nearRight = sample(luma, size,
      x + normalX * probe * 0.5, y + normalY * probe * 0.5);
    const farLeft = sample(luma, size,
      x - normalX * probe, y - normalY * probe);
    const farRight = sample(luma, size,
      x + normalX * probe, y + normalY * probe);
    if (!Number.isFinite(centre) || !Number.isFinite(farLeft) ||
        !Number.isFinite(farRight)) continue;
    const near = Math.max(nearLeft, nearRight);
    const far = Math.max(farLeft, farRight);
    if ((Math.abs(centre - nearLeft) >= FINGER_TIP_CONTRAST_LUMA &&
         Math.abs(centre - nearRight) >= FINGER_TIP_CONTRAST_LUMA) ||
        (Number.isFinite(far) && Number.isFinite(near) &&
         Math.abs(centre - farLeft) >= FINGER_TIP_CONTRAST_LUMA &&
         Math.abs(centre - farRight) >= FINGER_TIP_CONTRAST_LUMA)) {
      candidates += 1;
    }
  }
  if (candidates < 1) return null;
  for (let step = 0; step <= steps; step += 1) {
    const offset = (step / steps) * search;
    const x = topX + axisX * offset;
    const y = topY + axisY * offset;
    const centre = sample(luma, size, x, y);
    const left = sample(luma, size,
      x - normalX * probe, y - normalY * probe);
    const right = sample(luma, size,
      x + normalX * probe, y + normalY * probe);
    if (Number.isFinite(centre) && Number.isFinite(left) &&
        Number.isFinite(right) &&
        Math.abs(centre - left) >= FINGER_TIP_CONTRAST_LUMA &&
        Math.abs(centre - right) >= FINGER_TIP_CONTRAST_LUMA) {
      return { x, y };
    }
  }
  return { x: topX, y: topY };
}

export class ValveReader {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  private bank: Bank | null = null;
  // Each lane's remembered stem (valve 1 first) and the bank's
  // remembered stem axis (an angle in source pixel axes, y down).
  private stems: (RememberedStem | null)[] = [null, null, null];
  private axis: number | null = null;
  // Where the previous read's window sat in its source: a stem carried
  // with the window's own motion is no jump.
  private lastPlacement: WindowPlacement | null = null;
  private lastWindow: { x: number; y: number; side: number } | null = null;
  private window: CapturedWindow | null = null;
  private classifier: ValveClassifier | null = null;

  constructor(doc: Document = document) {
    this.canvas = doc.createElement('canvas');
    this.canvas.width = VALVE_READ_PIXELS;
    this.canvas.height = VALVE_READ_PIXELS;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  // Attaches (or, with null, detaches) the valve classifier scan() runs
  // on every located window. The reader owns its resets from here on.
  setClassifier(classifier: ValveClassifier | null): void {
    this.classifier?.reset();
    this.classifier = classifier;
  }

  // The bank, its remembered stems and the classifier's smoothing are
  // only meaningful while the horn is located.
  private forgetBank(): void {
    this.bank = null;
    this.stems = [null, null, null];
    this.axis = null;
    this.lastPlacement = null;
    this.classifier?.reset();
  }

  private flush(): void {
    this.forgetBank();
    this.lastWindow = null;
    this.window = null;
  }

  // Hands over the window the last scan() read, for the dataset
  // capture, and forgets it: CONSUME-ONCE, so a hidden crop (no scan)
  // can never re-serve a stale window frame after frame. Null when
  // nothing was read since the last take.
  takeCapturedWindow(): CapturedWindow | null {
    const window = this.window;
    this.window = null;
    return window;
  }

  // Forgets everything (camera stop).
  reset(): void {
    this.flush();
  }

  private static nothing(): ValveEstimate[] {
    return Array.from({ length: VALVE_COUNT },
      () => ({ distanceFromClosed: null, fraction: null, fingerDrop: null }));
  }

  // THE PURE CORE — one window read, no canvas: `luma` is the captured
  // window downscaled to `size` square (row-major luma), `earSpanPx` one
  // ear span in those pixels, and `placement` where the window sits in its source (the
  // remembered stems live in source pixels; the default treats the
  // window as the source). Returns the three estimates (valve 1,
  // nearest the mouth, first).
  read(
    luma: Float32Array, size: number, earSpanPx: number,
    placement: WindowPlacement = WINDOW_IS_SOURCE,
    bellReferencePoint: { x: number; y: number } | null = null,
  ): ValveEstimate[] {
    if (!(earSpanPx > 0) ||
        !(placement.scale > 0) || !Number.isFinite(placement.x) ||
        !Number.isFinite(placement.y) ||
        luma.length !== size * size || size < 2) {
      this.flush();
      return ValveReader.nothing();
    }
    const contrastLuma = normalizeWindowContrast(luma);
    const ear = earSpanPx;
    if (!bellReferencePoint) {
      this.flush();
      return ValveReader.nothing();
    }
    const orthogonalReference = findBellTubeReference(
      contrastLuma, size, ear, bellReferencePoint.x, bellReferencePoint.y);
    if (!orthogonalReference) {
      this.flush();
      return ValveReader.nothing();
    }
    const lineX = orthogonalReference.endX - orthogonalReference.startX;
    const lineY = orthogonalReference.endY - orthogonalReference.startY;
    const lineLength = Math.hypot(lineX, lineY);
    if (!(lineLength > 1e-6)) {
      this.flush();
      return ValveReader.nothing();
    }
    const dX = lineX / lineLength;
    const dY = lineY / lineLength;
    const seatX = (orthogonalReference.startX + orthogonalReference.endX) / 2;
    const seatY = (orthogonalReference.startY + orthogonalReference.endY) / 2;
    let stemAxisX = -dY;
    let stemAxisY = dX;
    const palmDeltaX = bellReferencePoint.x - seatX;
    const palmDeltaY = bellReferencePoint.y - seatY;
    if (stemAxisX * palmDeltaX + stemAxisY * palmDeltaY < 0) {
      stemAxisX = -stemAxisX;
      stemAxisY = -stemAxisY;
    }
    const spacing = Math.max(2, Math.round(VALVE_SPACING_EAR_SPANS * ear));
    const seek = Math.max(1, Math.round(STEM_SEEK_EAR_SPANS * ear));
    const probe = STEM_PROBE_EAR_SPANS * ear;
    const tolerance = Math.round(BANK_REACH_TOLERANCE_EAR_SPANS * ear);
    const margin = Math.ceil(CAP_MARGIN_EAR_SPANS * ear);
    const clearance = CAP_STEM_CLEARANCE_EAR_SPANS * ear;
    const capNear = Math.max(1, Math.round(CAP_PROBE_NEAR_EAR_SPANS * ear));
    const capFar = Math.max(capNear + 1, Math.round(CAP_PROBE_FAR_EAR_SPANS * ear));
    const stemMin = STEM_MIN_EAR_SPANS * ear;
    const stemMax = STEM_MAX_EAR_SPANS * ear;
    const footMin = Math.round(FOOT_MIN_EAR_SPANS * ear);
    const footMax = Math.round(FOOT_MAX_EAR_SPANS * ear);
    // The sampling grid in the bank's own frame, one pixel per cell:
    // column i sits (i - half) pixels along the pipe from the seat, row j
    // sits (lowest + j) pixels up the stem axis from the pipe line —
    // reaching below the lowest foot for the cap probes and above the
    // highest foot past the longest stem, so an over-long run is seen.
    const half = tolerance + spacing + Math.max(seek, margin) + 1;
    const columns = 2 * half + 1;
    const lowest = footMin - capFar;
    const rows = footMax + Math.max(Math.ceil(stemMax) + 2, capFar + 1) - lowest;
    const cells = columns * rows;
    const centre = new Float32Array(cells);
    const left = new Float32Array(cells);
    const right = new Float32Array(cells);
    const contrast = new Float32Array(cells);
    const good = new Uint8Array(cells);
    const run = new Uint16Array(cells);
    const total = new Float32Array(cells);
    if (this.bank && this.bank.hold <= 0) this.bank = null;
    const memory = this.bank;
    // The bank's place weights candidates: toward the last fitted bank
    // within half a spacing, loosely toward the seat without one.
    const prior = memory ? memory.along * ear : 0;
    const priorScale = memory ? spacing / 2 : Math.max(1, tolerance);
    const laneAt = (column: number, row: number): LaneFit | null => {
      let best: LaneFit | null = null;
      for (let offset = -seek; offset <= seek; offset += 1) {
        const i = column + offset;
        if (i < 0 || i >= columns || good[(row - 1) * columns + i]) continue;
        const k = row * columns + i;
        const length = run[k];
        if (length < stemMin || length > stemMax) continue;
        const meanContrast = length > 0 ? total[k] / length : 0;
        // Reject a lane whose apparent run is only barely ridge-like.
        // Absolute local contrast varies with reflectance and compression,
        // but an accepted stem must hold a useful contrast margin along
        // the whole exposed length rather than passing on isolated pixels.
        if (meanContrast < STEM_CONTRAST_LUMA * 1.25) continue;
        if (!best || total[k] > best.score) {
          best = { column: i, run: length, score: total[k], meanContrast };
        }
      }
      return best;
    };
    const steps: number[] = [];
    const onCap = (column: number, row: number): boolean => {
      steps.length = 0;
      const first = Math.max(0, column - spacing - margin);
      const last = Math.min(columns - 1, column + spacing + margin);
      for (let i = first; i <= last; i += 1) {
        if (Math.min(Math.abs(i - column + spacing), Math.abs(i - column),
          Math.abs(i - column - spacing)) < clearance) continue;
        const above = centre[(row + capNear) * columns + i] +
          centre[(row + capFar) * columns + i];
        const below = centre[(row - capNear) * columns + i] +
          centre[(row - capFar) * columns + i];
        const step = (above - below) / 2;
        if (Number.isFinite(step)) steps.push(step);
      }
      if (steps.length < CAP_MIN_SAMPLES) return false;
      steps.sort((a, b) => a - b);
      const middle = steps.length >> 1;
      const median = steps.length % 2 ? steps[middle]
        : (steps[middle - 1] + steps[middle]) / 2;
      if (Math.abs(median) < CAP_STEP_LUMA * 1.25) return false;
      const sign = Math.sign(median);
      let agreeing = 0;
      for (const step of steps) if (Math.sign(step) === sign) agreeing += 1;
      return agreeing >= CAP_AGREEMENT * steps.length;
    };
    const fitAt = (column: number, row: number, tilt: number,
      polarity: number): BankFit => {
      const lanes = [-1, 0, 1].map(k => laneAt(column + k * spacing, row));
      let found = 0;
      let score = 0;
      for (const lane of lanes) {
        if (!lane) continue;
        found += 1;
        score += lane.score;
      }
      return { column, row, tilt, polarity, lanes, found, score };
    };
    let best: BankFit | null = null;
    let bestRank = 0;
    let held: BankFit | null = null;
    // Left-palm/valve-block reference defines both the bell line and stem
    // axis. No face, lead-pipe, or mouth direction participates.
    for (let tilt = 0; tilt < 1; tilt += 1) {
      const aX = stemAxisX;
      const aY = stemAxisY;
      const nX = stemAxisY;
      const nY = -stemAxisX;
      for (let j = 0; j < rows; j += 1) {
        const h = lowest + j;
        for (let i = 0; i < columns; i += 1) {
          const u = i - half;
          const x = seatX + dX * u + aX * h;
          const y = seatY + dY * u + aY * h;
          const k = j * columns + i;
          centre[k] = sample(contrastLuma, size, x, y);
          left[k] = sample(contrastLuma, size, x - nX * probe, y - nY * probe);
          right[k] = sample(contrastLuma, size, x + nX * probe, y + nY * probe);
        }
      }
      for (const polarity of [1, -1]) {
        for (let k = 0; k < cells; k += 1) {
          const value = Math.min(polarity * (centre[k] - left[k]),
            polarity * (centre[k] - right[k]));
          contrast[k] = Number.isFinite(value) ? value : 0;
          good[k] = contrast[k] >= STEM_CONTRAST_LUMA ? 1 : 0;
        }
        // Each cell's stem-like run straight up the stem axis.
        for (let j = rows - 1; j >= 0; j -= 1) {
          for (let i = 0; i < columns; i += 1) {
            const k = j * columns + i;
            if (good[k]) {
              run[k] = (j + 1 < rows ? run[k + columns] : 0) + 1;
              total[k] = (j + 1 < rows ? total[k + columns] : 0) + contrast[k];
            } else {
              run[k] = 0;
              total[k] = 0;
            }
          }
        }
        for (let column = half - tolerance; column <= half + tolerance; column += 1) {
          const weight = 1 / (1 + Math.abs(column - half - prior) / priorScale);
          for (let row = footMin - lowest; row <= footMax - lowest; row += 1) {
            const fit = fitAt(column, row, tilt, polarity);
            if (fit.found < 2) continue;
            const rank = fit.found * 1e9 + fit.score * weight;
            if (rank > bestRank && onCap(column, row)) {
              best = fit;
              bestRank = rank;
            }
          }
        }
        // The remembered bank, read where it stood (a pixel either way):
        // single stems or none, as long as its cap still shows.
        if (memory && memory.tilt === tilt && memory.polarity === polarity) {
          const column0 = half + Math.round(memory.along * ear);
          const row0 = Math.round(memory.foot * ear) - lowest;
          for (let dc = -1; dc <= 1; dc += 1) {
            for (let dr = -1; dr <= 1; dr += 1) {
              const column = column0 + dc;
              const row = row0 + dr;
              if (column - spacing - seek < 0 || column + spacing + seek >= columns ||
                  row - capFar < 0 || row + capFar >= rows) continue;
              const fit = fitAt(column, row, tilt, polarity);
              if ((!held || fit.score > held.score) && onCap(column, row)) held = fit;
            }
          }
        }
      }
    }
    const fit = best ?? held;
    if (fit) {
      this.bank = {
        along: (fit.column - half) / ear,
        foot: (lowest + fit.row) / ear,
        tilt: fit.tilt,
        polarity: fit.polarity,
        hold: best ? STEM_HOLD_FRAMES : (memory?.hold ?? 1) - 1,
      };
    } else if (this.bank) {
      this.bank.hold -= 1;
    }
    // THE STEMS ARE REMEMBERED in source pixels: each measured lane's
    // foot and length, and the bank's axis, follow the fit; a lane
    // without a measurement ages its memory.
    const scale = placement.scale;
    const slack = STEM_SLACK_EAR_SPANS * ear * scale;
    if (fit) {
      const aX = stemAxisX;
      const aY = stemAxisY;
      const measuredAxis = Math.atan2(aY, aX);
      if (this.axis === null) {
        this.axis = measuredAxis;
      } else {
        const axisSlack = (STEM_AXIS_SLACK_DEGREES * Math.PI) / 180;
        let axis = this.axis +
          STEM_BLEND * angleBetween(this.axis, measuredAxis);
        const lag = angleBetween(axis, measuredAxis);
        if (Math.abs(lag) > axisSlack) {
          axis = measuredAxis - Math.sign(lag) * axisSlack;
        }
        this.axis = axis;
      }
      const foot = lowest + fit.row;
      const jumpLimit = STEM_JUMP_EAR_SPANS * ear * scale;
      const last = this.lastPlacement;
      fit.lanes.forEach((lane, i) => {
        if (!lane) return;
        const u = lane.column - half;
        const footX = placement.x + (seatX + dX * u + aX * foot) * scale;
        const footY = placement.y + (seatY + dY * u + aY * foot) * scale;
        const length = lane.run * scale;
        const stem = this.stems[i];
        const fresh = { footX, footY, length, missed: -1, jump: null };
        if (!stem) {
          this.stems[i] = fresh;
          return;
        }
        // The remembered foot carried rigidly with the window: the crop
        // follows the horn, so a fast real move keeps its place there.
        const carriedX = last
          ? placement.x + ((stem.footX - last.x) / last.scale) * scale : stem.footX;
        const carriedY = last
          ? placement.y + ((stem.footY - last.y) / last.scale) * scale : stem.footY;
        if (Math.hypot(footX - stem.footX, footY - stem.footY) > jumpLimit &&
            Math.hypot(footX - carriedX, footY - carriedY) > jumpLimit) {
          // A jump moves the stem only once the next frame agrees;
          // until then the lane is held, unmeasured.
          const jump = stem.jump;
          if (jump && Math.hypot(footX - jump.x, footY - jump.y) <= jumpLimit) {
            this.stems[i] = fresh;
          } else {
            stem.jump = { x: footX, y: footY };
          }
          return;
        }
        followPoint(stem, footX, footY, slack);
        stem.length = follow(stem.length, length, slack);
        stem.missed = -1;
        stem.jump = null;
      });
    }
    this.stems = this.stems.map((stem, i) => {
      if (!stem) return null;
      // A pending jump needs the very next frame's agreement.
      if (!fit?.lanes[i]) stem.jump = null;
      stem.missed += 1;
      return stem.missed > STEM_MEMORY_FRAMES ? null : stem;
    });
    if (this.stems.every(stem => stem === null)) this.axis = null;
    this.lastPlacement = { ...placement };
    if (!fit && this.axis === null) {
      if (orthogonalReference) {
        return Array.from({ length: VALVE_COUNT }, () => ({
          distanceFromClosed: null,
          fraction: null,
          fingerDrop: null,
          orthogonalReference: orthogonalReference ?? undefined,
        }));
      }
      return ValveReader.nothing();
    }
    const axisX = Math.cos(this.axis ?? 0);
    const axisY = Math.sin(this.axis ?? 0);
    const estimates: ValveEstimate[] = this.stems.map((stem, i) => {
      if (!stem) {
        // No stem standing on the cap of an accepted bank: the button
        // is pressed home. Without a bank the lane has nothing to read.
        if (!fit) {
          return { distanceFromClosed: null, fraction: null, fingerDrop: null };
        }
        const u = (fit.column + (i - 1) * spacing - half);
        const footX = seatX + dX * u + axisX * (lowest + fit.row);
        const footY = seatY + dY * u + axisY * (lowest + fit.row);
        const fingerTip = findFingerTip(contrastLuma, size,
          footX, footY, axisX, axisY, ear);
        const referenceIntersection = intersectLineWithReference(
          footX, footY, axisX, axisY, orthogonalReference);
        const bottom = referenceIntersection ?? { x: footX, y: footY };
        return {
          distanceFromClosed: 0,
          fraction: 0,
          fingerDrop: null,
          fingerTip: fingerTip !== null,
          fingerTipPoint: fingerTip ?? undefined,
          orthogonalReference: orthogonalReference ?? undefined,
          measurement: fingerTip ? {
            topX: fingerTip.x,
            topY: fingerTip.y,
            bottomX: bottom.x,
            bottomY: bottom.y,
          } : undefined,
        };
      }
      const distance = stem.length / (ear * scale);
      // The line runs from the foot up to the stem's last cell.
      const reach = Math.max(0, stem.length - scale);
      const topX = (stem.footX + axisX * reach - placement.x) / scale;
      const topY = (stem.footY + axisY * reach - placement.y) / scale;
      const fingerTip = findFingerTip(contrastLuma, size,
        topX, topY, axisX, axisY, ear);
      return {
        distanceFromClosed: distance,
        fraction: Math.min(distance / VALVE_STROKE_EAR_SPANS, 1),
        fingerDrop: null,
        fingerTip: fingerTip !== null,
        fingerTipPoint: fingerTip ?? undefined,
        orthogonalReference: orthogonalReference ?? undefined,
        measurement: {
          topX,
          topY,
          bottomX: (stem.footX - placement.x) / scale,
          bottomY: (stem.footY - placement.y) / scale,
        },
      };
    });
    // The relative difference in finger height above the cap: the
    // highest finger is the reference, each lane's drop below it is the
    // lanes' stem difference (the fixed button-cap height cancels).
    let highest: number | null = null;
    let readings = 0;
    for (const estimate of estimates) {
      const distance = estimate.distanceFromClosed;
      if (distance === null) continue;
      readings += 1;
      if (highest === null || distance > highest) highest = distance;
    }
    if (highest !== null && readings >= 2) {
      for (const estimate of estimates) {
        if (estimate.distanceFromClosed === null) continue;
        estimate.fingerDrop = highest - estimate.distanceFromClosed;
      }
    }
    return estimates;
  }

  // The canvas wrapper the app uses: crops the capture window out of the
  // live frame into the private canvas (on-device, never uploaded), and
  // runs the pure core. `sourceX`,
  // `sourceY`, `cropSide` are the window in video pixels (exactly what
  // the valve crop draws). The left-palm reference must be present before
  // a bank is read.
  scan(
    video: HTMLVideoElement, sourceX: number, sourceY: number,
    cropSide: number, earSpan: number,
    fingerWitness: FingerTipWitness | null = null,
  ): ValveEstimate[] {
    const context = this.context;
    if (!context || !(video.videoWidth > 0) || !(video.videoHeight > 0) ||
        !(cropSide > 0) || !(earSpan > 0)) {
      this.flush();
      return ValveReader.nothing();
    }
    const last = this.lastWindow;
    const jump = WINDOW_JUMP_FRACTION * cropSide;
    if (last && (Math.abs(last.x - sourceX) > jump ||
        Math.abs(last.y - sourceY) > jump ||
        Math.abs(last.side - cropSide) > jump)) {
      this.flush();
    }
    this.lastWindow = { x: sourceX, y: sourceY, side: cropSide };
    const size = VALVE_READ_PIXELS;
    context.drawImage(video, sourceX, sourceY, cropSide, cropSide,
      0, 0, size, size);
    const image = context.getImageData(0, 0, size, size);
    const earSpanPx = earSpan * video.videoHeight * (size / cropSide);
    this.window = {
      image, earSpanPx,
    };
    if (!fingerWitness) {
      this.forgetBank();
      return ValveReader.nothing();
    }
    const pixels = image.data;
    const luma = new Float32Array(size * size);
    for (let i = 0; i < luma.length; i += 1) {
      const base = i * 4;
      luma[i] = ((pixels[base] ?? 0) + (pixels[base + 1] ?? 0) +
        (pixels[base + 2] ?? 0)) / 3;
    }
    const estimates = this.read(luma, size, earSpanPx,
      { x: sourceX, y: sourceY, scale: cropSide / size },
      fingerWitness
        ? {
            x: (fingerWitness.left.x * video.videoWidth - sourceX) *
              size / cropSide,
            y: (fingerWitness.left.y * video.videoHeight - sourceY) *
              size / cropSide,
          }
        : null);
    if (fingerWitness) {
      const patchMean = (x: number, y: number): number[] => {
        let r = 0;
        let g = 0;
        let b = 0;
        let count = 0;
        const radius = 4;
        for (let dy = -radius; dy <= radius; dy += 1) {
          for (let dx = -radius; dx <= radius; dx += 1) {
            const px = Math.round(x) + dx;
            const py = Math.round(y) + dy;
            if (px < 0 || py < 0 || px >= size || py >= size) continue;
            const base = (py * size + px) * 4;
            r += pixels[base] ?? 0;
            g += pixels[base + 1] ?? 0;
            b += pixels[base + 2] ?? 0;
            count += 1;
          }
        }
        return count > 0 ? [r / count, g / count, b / count] : [0, 0, 0];
      };
      const leftX = (fingerWitness.left.x * video.videoWidth - sourceX) *
        size / cropSide;
      const leftY = (fingerWitness.left.y * video.videoHeight - sourceY) *
        size / cropSide;
      const leftColor = patchMean(leftX, leftY);
      const skinMargin = 8;
      for (const estimate of estimates) {
        if (!estimate.fingerTipPoint) continue;
        const point = estimate.fingerTipPoint;
        const tipColor = patchMean(point.x, point.y);
        const skinDistance = Math.hypot(
          tipColor[0] - leftColor[0],
          tipColor[1] - leftColor[1],
          tipColor[2] - leftColor[2]);
        const stemPoint = estimate.measurement
          ? { x: estimate.measurement.bottomX, y: estimate.measurement.bottomY }
          : point;
        const stemColor = patchMean(stemPoint.x, stemPoint.y);
        const stemDistance = Math.hypot(
          stemColor[0] - leftColor[0],
          stemColor[1] - leftColor[1],
          stemColor[2] - leftColor[2]);
        const closerToSkin = skinDistance + skinMargin < stemDistance;
        estimate.fingerTipMatched = closerToSkin;
      }
    }
    return estimates;
  }
}
