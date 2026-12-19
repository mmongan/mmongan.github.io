// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE TUBE FOLLOWER — the pixel measurement behind the facing direction:
// it FOLLOWS THE TUBES FROM THE MOUTH TO THE VALVE STEM BLOCK. It never
// searches the frame freely — every line it considers runs out of the
// lips — and it works in two stages. ACQUISITION votes a small fan of
// candidate rays through the lip column (anchors across the seek window,
// angles around THE TRACK — the held angle while locked, so a jittering
// or sign-flipping face normal never moves a lock, the geometric prior
// only at acquisition — and, when a gripping palm is located, only rays
// passing the hand ahead of the lips), each scored over the NEAR stretch
// of lead pipe by its mean SIGNED ridge response (2·centre − above −
// below: a tube reads consistently brighter OR darker than its surround;
// one sign reinforces, mixed signs cancel) WEIGHTED BY MOTION HEAT, the
// per-pixel |luma change| between consecutive scans held with a slow
// decay — the tube moves with the player, so THE STILL BACKGROUND CANNOT
// VOTE, however strong its edges. THE MARCH then follows the acquired
// ridge outward step by step: each step finds its own perpendicular
// sub-pixel ridge centre (the centroid of the same-sign response lobe),
// the heading bends toward the found centres under a total-bend clamp
// (tubes are nearly straight — the march absorbs bow and perspective,
// never wanders onto a jaw line), and a short run of missing centres (a
// fist across the tube) is BRIDGED straight ahead before the march ends.
// The march measures what the vote alone cannot: HOW FAR the tube runs —
// the chord from the lip contact to the last found centre points at the
// valve stem block, and its length is the block's measured reach on the
// ear ruler. A followed tube is accepted only when it truly leaves the
// lips (the chord crosses the lip column near the mouth), reaches the
// valve-block region, kept most of its step centres, and cleared the
// contrast floor. The found aim is HELD IN STABLE TERMS — the contact as
// its offset from the MOUTH along the lip column, the angle absolute,
// the reach on the ear ruler — blended across frames, coasting a short
// miss streak before standing down (an intermittent miss never flickers
// the consumers back onto the geometric prior). All on-device like the
// rest of the tracking: the frame is read downscaled into a private
// canvas and never leaves the page.

import {
  aimHand, faceNormal, lipColumnDown, toScenePoint, valveHeadSpan,
} from './bodyPose';
import type { ArmPose, FacePose, ScenePoint, Side } from './bodyPose';

// THE FAN — acquisition's candidate rays all run out of the mouth: this
// many anchors across the seek window on the lip column (the followed
// chord must also CROSS the column within this distance of the lips, on
// the EAR RULER — an adult ear-to-ear span is about 5.5 inches; camera
// distance cancels), and this many angles spread this far either side of
// the track.
export const FAN_HALF_ANGLE_RADIANS = 0.6;
export const FAN_ANGLE_STEPS = 33;
export const FAN_SEEK_STEPS = 7;
export const SEEK_HALF_EAR_SPANS = 0.3;
// THE GRIP GATE — when a gripping palm is located, a candidate ray must
// pass within a hand's breadth of it (the tube runs mouth to grip),
// ahead of the lips; without a locatable grip the fan is ungated.
export const GRIP_HALF_EAR_SPANS = 0.5;
// MOTION HEAT — the still background cannot vote: per-pixel |luma change|
// between consecutive scans, held with this decay per frame; a vote
// sample's weight ramps from nothing at the sensor-noise floor to full
// at the motion ceiling, in luma units.
export const HEAT_DECAY = 0.98;
export const MOTION_NOISE_LUMA = 3;
export const MOTION_FULL_LUMA = 10;
// Acquisition samples the NEAR stretch of lead pipe, past the lips and
// the mouthpiece cup (wider than the tube) but short of the valve block,
// where the tube is most reliably bare.
export const ACQUIRE_START_EAR_SPANS = 0.5;
export const ACQUIRE_REACH_EAR_SPANS = 1.2;
export const ACQUIRE_SAMPLES = 6;
// THE MARCH — from the acquired ray outward in these steps, bridging up
// to this many consecutive missing centres (a fist across the tube is
// about half an ear span), out to this reach (past any real valve
// block). A followed tube must reach at least the minimum — the
// valve-block region — or it is no tube to the valves at all.
export const FOLLOW_STEP_EAR_SPANS = 0.1;
export const FOLLOW_BRIDGE_STEPS = 6;
export const FOLLOW_MAX_EAR_SPANS = 1.8;
export const FOLLOW_MIN_EAR_SPANS = 0.9;
// The heading bends toward the found centres by this blend per step,
// clamped to this TOTAL bend off the acquired ray: tubes are nearly
// straight, so the march absorbs bow and perspective but cannot wander
// onto a curved jaw line or an arm edge.
export const FOLLOW_TURN_BLEND = 0.4;
export const FOLLOW_BEND_RADIANS = 0.35;
// Each march step seeks its ridge centre PERPENDICULARLY across a narrow
// band either side of the heading, stepping this finely; the ridge
// probes sit this far either side of a candidate centre — just outside
// a tube's silhouette, so a centred candidate reads tube against
// background.
export const PERP_HALF_EAR_SPANS = 0.2;
export const PERP_STEP_EAR_SPANS = 0.05;
export const PIPE_PROBE_EAR_SPANS = 0.15;
// A march centre counts only past this response (twice the weaker side's
// contrast, in luma units) with the acquired sign; the kept centres' mean
// contrast must clear the floor — which the vote's winning score must
// clear too, or nothing was acquired. Of the march steps attempted up to
// the last found centre, at least this fraction must have found one.
export const SAMPLE_RIDGE_FLOOR = 16;
export const MIN_RIDGE_CONTRAST = 12;
export const FOLLOW_KEPT_FRACTION = 0.5;
// The delivered direction and contact come from a contrast-weighted LINE
// FIT through the march's centres (single centres carry pixel
// quantization; the fit averages it out), and the centres must truly lie
// near a line: the weighted RMS residual cap, on the ear ruler — roomy
// enough for the march's legal bend, rejecting a curved jaw line or
// scattered clutter.
export const MAX_FIT_RMS_EAR_SPANS = 0.06;
// The held aim blends toward each accepted measurement by this fraction.
export const SCAN_BLEND = 0.4;
// A missed frame coasts the held aim; only a streak this long — about a
// second at camera rate: a lock is sticky — stands the follower down.
export const SCAN_MISS_FRAMES = 30;
// The frame is read at this width (height follows the aspect): plenty
// for a tube under two ear spans long, and small enough that the fan and
// the march stay cheap every frame.
const SCAN_WIDTH = 160;
const MIN_VOTE_SAMPLES = Math.ceil(ACQUIRE_SAMPLES / 2);

export interface PipeAim {
  // The measured mouthpiece contact, in raw scene convention: the held
  // offset from the mouth along the lip column, where the followed tube
  // leaves the lips.
  anchor: ScenePoint;
  // The unit direction from the contact toward the valve stem block, in
  // aspect-corrected scene axes.
  dirX: number;
  dirY: number;
  // The followed length from the contact to the last found centre — the
  // valve stem block's measured reach, on the ear ruler.
  reachEarSpans: number;
  coasted: boolean;
}

// One found march centre, in downscaled pixels, with its |response|.
interface MarchCentre {
  x: number;
  y: number;
  w: number;
}

// The weighted least-squares line u = a + b·t through the centres (in
// the acquired-ray frame), with its weighted RMS residual; null on a
// degenerate span.
function fitLine(
  samples: readonly { t: number; u: number; w: number }[],
): { a: number; b: number; rms: number } | null {
  let sw = 0;
  let st = 0;
  let su = 0;
  let stt = 0;
  let stu = 0;
  for (const sample of samples) {
    sw += sample.w;
    st += sample.w * sample.t;
    su += sample.w * sample.u;
    stt += sample.w * sample.t * sample.t;
    stu += sample.w * sample.t * sample.u;
  }
  const det = sw * stt - st * st;
  if (!(Math.abs(det) > 1e-9) || !(sw > 0)) return null;
  const b = (sw * stu - st * su) / det;
  const a = (su - b * st) / sw;
  let residual = 0;
  for (const sample of samples) {
    const off = sample.u - a - b * sample.t;
    residual += sample.w * off * off;
  }
  return { a, b, rms: Math.sqrt(residual / sw) };
}

// One luma read off the downscaled frame; negative outside it.
function lumaAt(
  pixels: Uint8ClampedArray, width: number, height: number,
  x: number, y: number,
): number {
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= width || py >= height) return -1;
  const index = (py * width + px) * 4;
  return ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) +
    (pixels[index + 2] ?? 0)) / 3;
}

// A BILINEAR luma read, for the march's sub-pixel centres: the vote only
// ranks candidates, so it keeps the cheap rounded read, but the march's
// centres feed the delivered line fit, where pixel quantization costs
// whole degrees on a short tube. Negative outside the frame.
function lumaAtBilinear(
  pixels: Uint8ClampedArray, width: number, height: number,
  x: number, y: number,
): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 + 1 >= width || y0 + 1 >= height) {
    return lumaAt(pixels, width, height, x, y);
  }
  const fx = x - x0;
  const fy = y - y0;
  const at = (px: number, py: number): number => {
    const index = (py * width + px) * 4;
    return ((pixels[index] ?? 0) + (pixels[index + 1] ?? 0) +
      (pixels[index + 2] ?? 0)) / 3;
  };
  const top = at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx;
  const bottom = at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx;
  return top * (1 - fy) + bottom * fy;
}

// The ridge response at a point, probes perpendicular to the heading;
// null when any read falls off the frame. MIN-SIDED: a tube reads
// brighter or darker than BOTH its sides, so the response is twice the
// weaker side's contrast when both sides agree in sign — a one-sided
// EDGE (a jaw line, a tube's own off-centre shoulder) reads zero and can
// neither vote nor centre the march.
function ridgeAt(
  pixels: Uint8ClampedArray, width: number, height: number,
  x: number, y: number, probeX: number, probeY: number,
  read: typeof lumaAt = lumaAt,
): number | null {
  const centre = read(pixels, width, height, x, y);
  const above = read(pixels, width, height, x + probeX, y + probeY);
  const below = read(pixels, width, height, x - probeX, y - probeY);
  if (centre < 0 || above < 0 || below < 0) return null;
  const overAbove = centre - above;
  const overBelow = centre - below;
  if (overAbove * overBelow <= 0) return 0;
  const sign = overAbove > 0 ? 1 : -1;
  return sign * 2 * Math.min(Math.abs(overAbove), Math.abs(overBelow));
}

export class TubeFollower {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  // The held aim, in stable terms: the found contact's offset from the
  // mouth along the lip column (ear spans), the tube's absolute angle
  // (aspect-corrected scene axes), the block's reach on the ear ruler —
  // and how many frames in a row the follower has missed while coasting.
  private heldSeek: number | null = null;
  private heldAngle: number | null = null;
  private heldReach: number | null = null;
  private misses = 0;
  // THE GRIPPING SIDE, remembered from the last aim hand seen, so an
  // obscured hand still gates the fan at that arm's landmark-placed palm.
  private gripSide: Side | null = null;
  // THE MOTION HEAT: per-pixel |luma change| between consecutive scans,
  // decaying slowly — the vote's weight map. Two luma buffers are swapped
  // each frame; `lumaSeen` says the previous buffer holds a real frame.
  private heat: Float32Array | null = null;
  private currentLuma: Float32Array | null = null;
  private previousLuma: Float32Array | null = null;
  private lumaSeen = false;

  constructor(doc: Document = document) {
    this.canvas = doc.createElement('canvas');
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  // Forgets the held aim (a long miss streak: the geometry stands, but
  // the scene is still the same, so the motion heat stays).
  private standDown(): void {
    this.heldSeek = null;
    this.heldAngle = null;
    this.heldReach = null;
    this.misses = 0;
  }

  // Forgets everything — the held aim, the gripping side, AND the motion
  // heat (camera stop/start: a new scene).
  reset(): void {
    this.standDown();
    this.gripSide = null;
    this.heat = null;
    this.currentLuma = null;
    this.previousLuma = null;
    this.lumaSeen = false;
  }

  // The convenience entry: derives the follower's inputs from this
  // frame's delivered poses — the mouth (the calibrated lips), the
  // gripping palm (the aim hand, its side remembered through occlusion),
  // the planar face normal as the acquisition prior, the lip column, and
  // the ear ruler — and runs the scan. Null (the geometric prior stands)
  // without a face, a column, or a ruler.
  follow(
    video: HTMLVideoElement, face: FacePose | null,
    arms: readonly ArmPose[], aspect: number,
  ): PipeAim | null {
    if (!face) {
      return this.missedFrame();
    }
    const down = lipColumnDown(face, aspect);
    const earSpan = valveHeadSpan(face, aspect);
    if (!down || !(earSpan > 0)) {
      return this.missedFrame();
    }
    const hand = aimHand(face, arms, aspect);
    if (hand) this.gripSide = hand.side;
    const grip = hand ?? (this.gripSide === null ? null :
      arms.find(arm => arm.side === this.gripSide) ?? null);
    const normal = faceNormal(face, aspect);
    const planar = normal ? Math.hypot(normal.x, normal.y) : 0;
    const priorX = normal && planar > 1e-6 ? normal.x / planar : 0;
    const priorY = normal && planar > 1e-6 ? normal.y / planar : 0;
    return this.scan(video, face.mouth, grip?.palm ?? null,
      priorX, priorY, down.x, down.y, earSpan, aspect);
  }

  // A frame that could not even be scanned (no face, no column, no
  // ruler): count it against the coast like any other miss, without a
  // mouth to rebuild the held aim on.
  private missedFrame(): null {
    if (this.heldSeek !== null && this.misses < SCAN_MISS_FRAMES) {
      this.misses += 1;
    } else {
      this.standDown();
    }
    return null;
  }

  // The held aim, rebuilt on this frame's mouth and ear ruler so it
  // rides the face.
  private heldAim(
    mouth: ScenePoint, downX: number, downY: number, earSpan: number,
    aspect: number,
  ): PipeAim {
    const slide = (this.heldSeek ?? 0) * earSpan;
    const angle = this.heldAngle ?? 0;
    return {
      anchor: {
        x: mouth.x + (downX * slide) / aspect,
        y: mouth.y + downY * slide,
        z: mouth.z,
      },
      dirX: Math.cos(angle),
      dirY: Math.sin(angle),
      reachEarSpans: this.heldReach ?? FOLLOW_MIN_EAR_SPANS,
      coasted: this.misses > 0,
    };
  }

  // A frame with no acceptable tube: coast the held aim briefly, then
  // stand down.
  private missed(
    mouth: ScenePoint, downX: number, downY: number, earSpan: number,
    aspect: number,
  ): PipeAim | null {
    if (this.heldSeek !== null && this.heldAngle !== null &&
        this.misses < SCAN_MISS_FRAMES) {
      this.misses += 1;
      return this.heldAim(mouth, downX, downY, earSpan, aspect);
    }
    this.standDown();
    return null;
  }

  // Follows the tube out of the mouth to the valve stem block: `mouth`
  // is the delivered mouth in raw scene convention (the calibrated lips —
  // the lip column's origin and the stable reference the found contact
  // is held against), `grip` the gripping palm in the same raw scene
  // convention when one is locatable (the tube must pass it) or null
  // (the fan is ungated), `dirX`/`dirY` the unit prior direction (the
  // fan spreads around the HELD angle once locked, the prior only at
  // acquisition), `downX`/`downY` the lip column's unit face-down
  // direction, and `earSpan` the ear ruler — all in aspect-corrected
  // scene axes. Returns the contact on the column, the unit direction
  // toward the valve block, and the block's measured reach — or null to
  // leave the geometric prior standing.
  scan(
    video: HTMLVideoElement, mouth: ScenePoint, grip: ScenePoint | null,
    dirX: number, dirY: number, downX: number, downY: number,
    earSpan: number, aspect: number,
  ): PipeAim | null {
    const context = this.context;
    if (!context || !(video.videoWidth > 0) || !(video.videoHeight > 0) ||
        !(earSpan > 0) || !(aspect > 0)) {
      this.reset();
      return null;
    }
    const width = SCAN_WIDTH;
    const height = Math.max(1, Math.round(width / aspect));
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    context.drawImage(video, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    // THE MOTION HEAT UPDATE: decay the held heat and raise it to this
    // frame's |luma change|. The first frame (and the first after a
    // dimension change or reset) has no previous read, so nothing can
    // vote until the next.
    const pixelCount = width * height;
    let heat = this.heat;
    let current = this.currentLuma;
    let previous = this.previousLuma;
    if (!heat || heat.length !== pixelCount || !current || !previous) {
      heat = this.heat = new Float32Array(pixelCount);
      current = this.currentLuma = new Float32Array(pixelCount);
      previous = this.previousLuma = new Float32Array(pixelCount);
      this.lumaSeen = false;
    }
    for (let i = 0; i < pixelCount; i += 1) {
      const base = i * 4;
      current[i] = ((pixels[base] ?? 0) + (pixels[base + 1] ?? 0) +
        (pixels[base + 2] ?? 0)) / 3;
    }
    if (this.lumaSeen) {
      for (let i = 0; i < pixelCount; i += 1) {
        const diff = Math.abs((current[i] ?? 0) - (previous[i] ?? 0));
        const held = (heat[i] ?? 0) * HEAT_DECAY;
        heat[i] = diff > held ? diff : held;
      }
    }
    this.currentLuma = previous;
    this.previousLuma = current;
    this.lumaSeen = true;
    // A vote sample's weight: the heat at its pixel, ramped from nothing
    // at the noise floor to full at the motion ceiling — a still pixel
    // contributes nothing, so the background cannot vote.
    const heatMap = heat;
    const heatWeight = (x: number, y: number): number => {
      const px = Math.round(x);
      const py = Math.round(y);
      if (px < 0 || py < 0 || px >= width || py >= height) return 0;
      const h = heatMap[py * width + px] ?? 0;
      if (h <= MOTION_NOISE_LUMA) return 0;
      return Math.min(1,
        (h - MOTION_NOISE_LUMA) / (MOTION_FULL_LUMA - MOTION_NOISE_LUMA));
    };
    // The mouth in downscaled pixels — every candidate ray runs out of
    // the lip column through it: toScenePoint is its own inverse, so it
    // maps the scene mouth back to normalized video coordinates.
    const mouth01 = toScenePoint(mouth);
    const originX = mouth01.x * width;
    const originY = mouth01.y * height;
    // The gripping palm in the same pixels, for the grip gate.
    const grip01 = grip === null ? null : toScenePoint(grip);
    const gripX = grip01 === null ? 0 : grip01.x * width;
    const gripY = grip01 === null ? 0 : grip01.y * height;
    // Aspect-corrected scene axes map into pixels by negating both (the
    // mirror plus the y flip — a point reflection, so angles are
    // preserved) at a uniform scale of `height` pixels per scene unit;
    // `scale` is one ear span in pixels.
    const scale = earSpan * height;
    const start = ACQUIRE_START_EAR_SPANS * scale;
    const acquireReach = ACQUIRE_REACH_EAR_SPANS * scale;
    const probe = PIPE_PROBE_EAR_SPANS * scale;
    const acquireStep = (acquireReach - start) / (ACQUIRE_SAMPLES - 1);
    const priorX = -dirX;
    const priorY = -dirY;
    const columnX = -downX;
    const columnY = -downY;
    // THE FAN CENTRES ON THE TRACK: the held angle while the follower is
    // locked — so the geometric prior's jitter, and the sign flips of a
    // near-frontal face's normal, never move a lock — and the prior only
    // when nothing is held (acquisition). With neither, nothing to scan.
    const priorUsable = Math.hypot(priorX, priorY) > 1e-6;
    if (this.heldAngle === null && !priorUsable) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    const trackX =
      this.heldAngle === null ? priorX : -Math.cos(this.heldAngle);
    const trackY =
      this.heldAngle === null ? priorY : -Math.sin(this.heldAngle);
    // ACQUISITION — the vote: every candidate ray is anchored on the lip
    // column (and, with a grip located, must pass the hand ahead of the
    // lips) and scored by its mean signed motion-weighted ridge response
    // over the near stretch of lead pipe; the strongest candidate is the
    // ray the march follows.
    const seekStep = (2 * SEEK_HALF_EAR_SPANS) / (FAN_SEEK_STEPS - 1);
    const angleStep = (2 * FAN_HALF_ANGLE_RADIANS) / (FAN_ANGLE_STEPS - 1);
    const gripHalf = GRIP_HALF_EAR_SPANS * scale;
    let bestScore = 0;
    let bestSlide = 0;
    let bestRayX = trackX;
    let bestRayY = trackY;
    let bestSign = 1;
    for (let i = 0; i < FAN_SEEK_STEPS; i += 1) {
      const slide = (-SEEK_HALF_EAR_SPANS + seekStep * i) * scale;
      const anchorX = originX + columnX * slide;
      const anchorY = originY + columnY * slide;
      for (let j = 0; j < FAN_ANGLE_STEPS; j += 1) {
        const angle = -FAN_HALF_ANGLE_RADIANS + angleStep * j;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rX = trackX * cos - trackY * sin;
        const rY = trackX * sin + trackY * cos;
        // THE GRIP GATE: the tube runs mouth to grip, so the candidate
        // must pass within a hand's breadth of the palm, ahead of the
        // lips — a background edge rarely threads both landmarks.
        if (grip01 !== null) {
          const gX = gripX - anchorX;
          const gY = gripY - anchorY;
          if (gX * rX + gY * rY <= 0) continue;
          if (Math.abs(gX * rY - gY * rX) > gripHalf) continue;
        }
        const pX = -rY * probe;
        const pY = rX * probe;
        let sum = 0;
        let count = 0;
        for (let s = 0; s < ACQUIRE_SAMPLES; s += 1) {
          const t = start + acquireStep * s;
          const sampleX = anchorX + rX * t;
          const sampleY = anchorY + rY * t;
          const r = ridgeAt(pixels, width, height, sampleX, sampleY, pX, pY);
          if (r === null) continue;
          sum += r * heatWeight(sampleX, sampleY);
          count += 1;
        }
        if (count < MIN_VOTE_SAMPLES) continue;
        const score = Math.abs(sum) / count;
        if (score > bestScore) {
          bestScore = score;
          bestSlide = slide;
          bestRayX = rX;
          bestRayY = rY;
          bestSign = sum >= 0 ? 1 : -1;
        }
      }
    }
    if (!(bestScore >= MIN_RIDGE_CONTRAST)) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // THE MARCH — follow the acquired ridge from the mouth out to the
    // valve stem block: step by step, each step seeking its own
    // perpendicular sub-pixel ridge centre with the acquired sign, the
    // heading bending toward the found centres under the total-bend
    // clamp, short gaps bridged straight ahead.
    const anchorX = originX + columnX * bestSlide;
    const anchorY = originY + columnY * bestSlide;
    const stepLength = FOLLOW_STEP_EAR_SPANS * scale;
    const maxReach = FOLLOW_MAX_EAR_SPANS * scale;
    const uHalf = PERP_HALF_EAR_SPANS * scale;
    const uStep = Math.max(1, PERP_STEP_EAR_SPANS * scale);
    const acquiredHeading = Math.atan2(bestRayY, bestRayX);
    let headingX = bestRayX;
    let headingY = bestRayY;
    let posX = anchorX + bestRayX * start;
    let posY = anchorY + bestRayY * start;
    const centres: MarchCentre[] = [];
    let attempts = 0;
    let attemptsAtLastHit = 0;
    let bridged = 0;
    while (Math.hypot(posX - anchorX, posY - anchorY) <= maxReach) {
      attempts += 1;
      // The perpendicular ridge seek: the strongest same-sign response
      // across the band, then the sub-pixel centroid of its contiguous
      // same-sign lobe.
      const perpX = -headingY;
      const perpY = headingX;
      const probeX = perpX * probe;
      const probeY = perpY * probe;
      let bestU = 0;
      let bestR = 0;
      for (let u = -uHalf; u <= uHalf; u += uStep) {
        const r = ridgeAt(pixels, width, height,
          posX + perpX * u, posY + perpY * u, probeX, probeY,
          lumaAtBilinear);
        if (r !== null && r * bestSign > bestR * bestSign &&
            r * bestSign > 0) {
          bestR = r;
          bestU = u;
        }
      }
      if (Math.abs(bestR) > SAMPLE_RIDGE_FLOOR) {
        let weightedU = bestU * Math.abs(bestR);
        let weight = Math.abs(bestR);
        for (const side of [-1, 1]) {
          for (let u = bestU + side * uStep;
               Math.abs(u) <= uHalf + 1e-9; u += side * uStep) {
            const r = ridgeAt(pixels, width, height,
              posX + perpX * u, posY + perpY * u, probeX, probeY,
              lumaAtBilinear);
            if (r === null || r * bestSign <= 0) break;
            weightedU += u * Math.abs(r);
            weight += Math.abs(r);
          }
        }
        const centreU = weightedU / weight;
        const centreX = posX + perpX * centreU;
        const centreY = posY + perpY * centreU;
        const lastCentre = centres[centres.length - 1];
        centres.push({ x: centreX, y: centreY, w: Math.abs(bestR) });
        attemptsAtLastHit = attempts;
        bridged = 0;
        // Bend the heading toward the local ridge, clamped to the total
        // bend off the acquired ray.
        if (lastCentre) {
          const segX = centreX - lastCentre.x;
          const segY = centreY - lastCentre.y;
          const segLength = Math.hypot(segX, segY);
          if (segLength > 1e-6) {
            let blendedX = headingX +
              FOLLOW_TURN_BLEND * (segX / segLength - headingX);
            let blendedY = headingY +
              FOLLOW_TURN_BLEND * (segY / segLength - headingY);
            const blendedAngle = Math.atan2(blendedY, blendedX);
            const rawBend = blendedAngle - acquiredHeading;
            const bend = Math.atan2(Math.sin(rawBend), Math.cos(rawBend));
            const clamped = acquiredHeading + Math.max(
              -FOLLOW_BEND_RADIANS, Math.min(FOLLOW_BEND_RADIANS, bend));
            blendedX = Math.cos(clamped);
            blendedY = Math.sin(clamped);
            headingX = blendedX;
            headingY = blendedY;
          }
        }
        posX = centreX;
        posY = centreY;
      } else {
        bridged += 1;
        if (bridged > FOLLOW_BRIDGE_STEPS) break;
      }
      posX += headingX * stepLength;
      posY += headingY * stepLength;
    }
    const last = centres[centres.length - 1];
    if (!last || centres.length < 2 ||
        centres.length < FOLLOW_KEPT_FRACTION * attemptsAtLastHit) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // The kept centres' mean contrast must clear the floor (the min-sided
    // response doubles the weaker side's contrast, so it is halved for
    // the gate).
    let contrastSum = 0;
    for (const centre of centres) contrastSum += centre.w;
    if (!(contrastSum / (2 * centres.length) >= MIN_RIDGE_CONTRAST)) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // THE FIT: a contrast-weighted line through the march's centres, in
    // the acquired-ray frame — single centres carry pixel quantization,
    // the fit averages it out — gated on straightness: the march's legal
    // bend fits within the cap, a curved jaw line does not.
    const acquiredPerpX = -bestRayY;
    const acquiredPerpY = bestRayX;
    const line = fitLine(centres.map(centre => ({
      t: (centre.x - anchorX) * bestRayX + (centre.y - anchorY) * bestRayY,
      u: (centre.x - anchorX) * acquiredPerpX +
        (centre.y - anchorY) * acquiredPerpY,
      w: centre.w,
    })));
    if (!line || line.rms > MAX_FIT_RMS_EAR_SPANS * scale) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // The fitted line in pixels — through P0 (its point at t = 0) along
    // F — crossed with the lip column through the MOUTH: the measured
    // contact, accepted only near the lips.
    const p0X = anchorX + acquiredPerpX * line.a;
    const p0Y = anchorY + acquiredPerpY * line.a;
    const fNorm = Math.hypot(1, line.b);
    const fX = (bestRayX + acquiredPerpX * line.b) / fNorm;
    const fY = (bestRayY + acquiredPerpY * line.b) / fNorm;
    const det = columnX * fY - columnY * fX;
    if (!(Math.abs(det) > 0.2)) {
      // The fit runs too nearly along the column to place a contact.
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    const dX = p0X - originX;
    const dY = p0Y - originY;
    const measuredSeek = (dX * fY - dY * fX) / det / scale;
    if (!(Math.abs(measuredSeek) <= SEEK_HALF_EAR_SPANS)) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // THE GRIP GATE HOLDS ON THE FIT TOO: the march may wander off the
    // acquired candidate, but the measured tube must still pass within a
    // hand's breadth of the gripping palm, ahead of the lips.
    if (grip01 !== null) {
      const gX = gripX - (originX + columnX * measuredSeek * scale);
      const gY = gripY - (originY + columnY * measuredSeek * scale);
      if (gX * fX + gY * fY <= 0 ||
          Math.abs(gX * fY - gY * fX) > gripHalf) {
        return this.missed(mouth, downX, downY, earSpan, aspect);
      }
    }
    // The contact on the column, and the reach from it to the march's
    // last centre projected onto the fit — where the tube ran out, the
    // valve stem block: it must really be reached.
    const contactX = originX + columnX * measuredSeek * scale;
    const contactY = originY + columnY * measuredSeek * scale;
    const measuredReach =
      ((last.x - contactX) * fX + (last.y - contactY) * fY) / scale;
    if (!(measuredReach >= FOLLOW_MIN_EAR_SPANS)) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // Hold in stable terms and blend: the contact from the mouth, the
    // angle absolute (back in scene axes: the same point reflection),
    // the reach on the ear ruler.
    this.misses = 0;
    const measuredAngle = Math.atan2(-fY, -fX);
    if (this.heldSeek === null) {
      this.heldSeek = measuredSeek;
    } else {
      this.heldSeek += (measuredSeek - this.heldSeek) * SCAN_BLEND;
    }
    if (this.heldAngle === null) {
      this.heldAngle = measuredAngle;
    } else {
      const raw = measuredAngle - this.heldAngle;
      const delta = Math.atan2(Math.sin(raw), Math.cos(raw));
      const turned = this.heldAngle + delta * SCAN_BLEND;
      this.heldAngle = Math.atan2(Math.sin(turned), Math.cos(turned));
    }
    if (this.heldReach === null) {
      this.heldReach = measuredReach;
    } else {
      this.heldReach += (measuredReach - this.heldReach) * SCAN_BLEND;
    }
    return this.heldAim(mouth, downX, downY, earSpan, aspect);
  }
}
