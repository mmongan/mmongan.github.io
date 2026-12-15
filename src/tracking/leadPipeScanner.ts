// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE LEAD-PIPE SCAN — one of the app's two narrow pixel measurements
// (the motion-energy gate in motionGate.ts is the other), and it only
// REFINES what the geometry already found: the pitched face normal out of
// the delivered mouth (the calibrated lips) gets the drawn line NEAR the
// mouthpiece and lead pipe; this scan then CONVERTS THE IMAGE TO LINES
// AND TAKES THE DOMINANT ONE FROM THE MOUTH, in two stages. THE VOTE
// sweeps a fan of candidate lines through the lip column — a handful of
// anchors across the seek window, a spread of angles either side of THE
// TRACK: the held angle while the scan is locked (so the prior's jitter,
// and the sign flips of a near-frontal face's normal, never move a
// lock), the geometric prior only at acquisition (the fan IS the angle
// window: a line outside it is never considered), and, when a gripping
// palm is located, ONLY LINES THAT
// PASS THE HAND: the pipe runs mouth to grip, so a candidate missing the
// palm by more than a hand's breadth, or putting it behind the lips, is
// never considered — a background edge rarely threads both landmarks.
// Each candidate is scored by its mean SIGNED ridge response along its
// length: the pipe reads consistently brighter (brass against a room) or
// darker (brass against a bright wall) than what sits just above and
// below it, so a sample's response is 2·centre − above − below at the
// probe offset, one consistent sign reinforces, and mixed signs cancel —
// and every sample is WEIGHTED BY MOTION HEAT, the per-pixel |luma
// change| between consecutive scans held with a slow decay: the pipe
// moves with the player (breath, sway, fingers), so THE STILL BACKGROUND
// CANNOT VOTE, however strong its edges — the pipe out-votes jaw
// shadows, clutter, and background lines wherever it lies in the fan.
// THE TRACE then refines the dominant line to sub-pixel:
// each sample finds its own ridge centre perpendicularly across a narrow
// band around it (the centre is the centroid of its response lobe), and
// a LINE is FITTED through the centres, weighted by their contrast, with
// one pass dropping gross outliers (a knuckle across the pipe) — so a
// hand partly covering the pipe merely loses those samples, never the
// lock. The fit is accepted only when enough samples found a centre,
// most agree in sign (a bare face cannot), the mean contrast clears a
// floor, the centres truly lie on the line (the RMS residual cap rejects
// a curved jaw line or scattered clutter), and the line crosses the LIP
// COLUMN near the lips — every line the scan considers runs out of the
// mouth; it never searches the frame freely. The accepted aim is HELD IN
// STABLE TERMS: the contact as its offset from the MOUTH (the calibrated
// lips) along the lip column, and the angle as an absolute direction —
// blended across frames, so the geometric prior's own jitter moves only
// the search fan, never the held aim. A missed frame COASTS the held aim
// through a short streak (an intermittent miss must not flicker the line
// back to the geometric prior) before the scan stands down and forgets,
// as it does on reset() when the camera restarts. All on-device like the
// rest of the tracking: the frame is read into a private canvas and
// never leaves the page.

import { toScenePoint } from './bodyPose';
import type { ScenePoint } from './bodyPose';

// THE FAN — the vote's candidate lines all run out of the mouth: this
// many anchors across the seek window on the lip column (the fitted line
// must also CROSS the column within this distance of the lips, on the
// EAR RULER — an adult ear-to-ear span is about 5.5 inches; camera
// distance cancels), and this many angles spread this far either side of
// THE TRACK — the held angle while locked, the geometric prior at
// acquisition. The fan is the angle window: there is no separate angle
// gate on the fit.
export const FAN_HALF_ANGLE_RADIANS = 0.6;
export const FAN_ANGLE_STEPS = 49;
export const FAN_SEEK_STEPS = 9;
export const SEEK_HALF_EAR_SPANS = 0.3;
// THE GRIP GATE — when a gripping palm is located, a candidate line must
// pass within a hand's breadth of it (the valve cluster sits at the
// gripping hand), ahead of the lips; without a locatable grip the fan is
// ungated.
export const GRIP_HALF_EAR_SPANS = 0.5;
// MOTION HEAT — the still background cannot vote: per-pixel |luma change|
// between consecutive scans, held with this decay per frame (several
// seconds of persistence at camera rate, so a player holding steady
// through a long phrase keeps the pipe warm); a vote sample's weight
// ramps from nothing at the sensor-noise floor to full at the motion
// ceiling, in luma units.
export const HEAT_DECAY = 0.98;
export const MOTION_NOISE_LUMA = 3;
export const MOTION_FULL_LUMA = 10;
// Samples along a candidate line: the read starts past the lips and
// mouthpiece cup and reaches out along the pipe.
export const SCAN_SAMPLES = 12;
export const SCAN_START_EAR_SPANS = 0.5;
export const SCAN_REACH_EAR_SPANS = 3;
// The trace seeks each sample's ridge centre PERPENDICULARLY across a
// narrow band either side of the dominant line, stepping this finely;
// the ridge probes sit this far either side of a candidate centre — just
// outside a pipe's silhouette, so a centred candidate reads pipe against
// background.
export const PERP_HALF_EAR_SPANS = 0.2;
export const PERP_STEP_EAR_SPANS = 0.05;
export const PIPE_PROBE_EAR_SPANS = 0.15;
// A trace sample's centre counts only past this response (2·centre −
// above − below, in luma units); of the samples that found one, this
// fraction must agree in sign, and the kept centres' mean |response|
// must clear the contrast floor — which the vote's winning score (the
// mean signed response along the dominant line) must clear too, or the
// scan reports nothing.
export const SAMPLE_RIDGE_FLOOR = 16;
export const RIDGE_FRACTION = 0.7;
export const MIN_RIDGE_CONTRAST = 12;
// The centres must lie on a LINE: the weighted fit's RMS residual cap, on
// the ear ruler; centres past twice the cap are dropped once as gross
// outliers and the line refitted.
export const MAX_FIT_RMS_EAR_SPANS = 0.06;
// The held aim blends toward each accepted measurement by this fraction.
export const SCAN_BLEND = 0.4;
// A missed frame coasts the held aim; only a streak this long — about a
// second at camera rate: a lock is sticky, so the line never flickers
// between the found pipe and the geometric prior — stands the scan down.
export const SCAN_MISS_FRAMES = 30;
// The frame is read at this width (height follows the aspect): plenty for
// a pipe several ear spans long, and small enough that the whole fan —
// a few thousand ridge probes — stays cheap every frame.
const SCAN_WIDTH = 160;
const MIN_VALID_SAMPLES = Math.ceil(SCAN_SAMPLES / 2);

export interface PipeAim {
  // The refined contact, in raw scene convention: the held offset from the
  // mouth along the lip column, where the found pipe meets the lips.
  anchor: ScenePoint;
  dirX: number;
  dirY: number;
  coasted: boolean;
}

// One ridge centre a trace sample found: its distance out along the
// dominant line, its perpendicular offset, its |response| (the fit
// weight), and the response's sign — all in downscaled pixels.
interface RidgeSample {
  t: number;
  u: number;
  w: number;
  sign: number;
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

// The ridge response at a point, probes perpendicular to the line; null
// when any read falls off the frame.
function ridgeAt(
  pixels: Uint8ClampedArray, width: number, height: number,
  x: number, y: number, probeX: number, probeY: number,
): number | null {
  const centre = lumaAt(pixels, width, height, x, y);
  const above = lumaAt(pixels, width, height, x + probeX, y + probeY);
  const below = lumaAt(pixels, width, height, x - probeX, y - probeY);
  if (centre < 0 || above < 0 || below < 0) return null;
  return 2 * centre - above - below;
}

// The weighted least-squares line u = a + b·t through the centres, with
// its weighted RMS residual; null on a degenerate span.
function fitLine(
  samples: readonly RidgeSample[],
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

export class LeadPipeScanner {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  // The held aim, in stable terms: the found contact's offset from the
  // mouth along the lip column (ear spans) and the pipe's absolute angle
  // (aspect-corrected scene axes) — and how many frames in a row the scan
  // has missed while coasting it.
  private heldSeek: number | null = null;
  private heldAngle: number | null = null;
  private misses = 0;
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
    this.misses = 0;
  }

  // Forgets everything — the held aim AND the motion heat (camera
  // stop/start: a new scene).
  reset(): void {
    this.standDown();
    this.heat = null;
    this.currentLuma = null;
    this.previousLuma = null;
    this.lumaSeen = false;
  }

  // The held aim, rebuilt on this frame's mouth and ear ruler so it rides
  // the face.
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
      coasted: this.misses > 0,
    };
  }

  // A frame with no acceptable pipe: coast the held aim briefly, then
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

  // Finds the dominant line from the mouth and refines the contact and
  // the aim onto it: `mouth` is the delivered mouth in raw scene
  // convention (the calibrated lips — the lip column's origin and the
  // stable reference the found contact is held against), `grip` the
  // gripping palm in the same raw scene convention when one is locatable
  // (the pipe must pass it) or null (the fan is ungated), `dirX`/`dirY`
  // the unit prior direction (the fan spreads around the HELD angle once
  // locked, the prior only at acquisition), `downX`/`downY` the
  // lip column's unit face-down direction, and `earSpan` the ear ruler —
  // all three in aspect-corrected scene axes. Returns the contact it
  // found on the column and the unit direction of the pipe out of it, or
  // null to leave the geometric prior standing.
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
    // vote until the next; a pause in scanning (no face) reads one global
    // change when it resumes, which decays away.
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
    // The mouth in downscaled pixels — every candidate line runs out of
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
    const start = SCAN_START_EAR_SPANS * scale;
    const reach = SCAN_REACH_EAR_SPANS * scale;
    const probe = PIPE_PROBE_EAR_SPANS * scale;
    const step = (reach - start) / (SCAN_SAMPLES - 1);
    const priorX = -dirX;
    const priorY = -dirY;
    const columnX = -downX;
    const columnY = -downY;
    // THE FAN CENTRES ON THE TRACK: the held angle while the scan is
    // locked — so the geometric prior's jitter, and the sign flips of a
    // near-frontal face's normal, never move a lock — and the prior only
    // when nothing is held (acquisition).
    const trackX =
      this.heldAngle === null ? priorX : -Math.cos(this.heldAngle);
    const trackY =
      this.heldAngle === null ? priorY : -Math.sin(this.heldAngle);
    // THE VOTE — CONVERT THE IMAGE TO LINES AND TAKE THE DOMINANT ONE
    // FROM THE MOUTH: every candidate line is anchored on the lip column
    // (and, with a grip located, must pass the hand ahead of the lips)
    // and scored by its mean signed motion-weighted ridge response along
    // its length — one consistent sign (a pipe brighter or darker than
    // its surround the whole way out) reinforces, mixed signs cancel, and
    // still pixels carry no weight — and the strongest candidate is the
    // dominant line the trace refines.
    const seekStep = (2 * SEEK_HALF_EAR_SPANS) / (FAN_SEEK_STEPS - 1);
    const angleStep = (2 * FAN_HALF_ANGLE_RADIANS) / (FAN_ANGLE_STEPS - 1);
    const gripHalf = GRIP_HALF_EAR_SPANS * scale;
    let bestScore = 0;
    let bestSlide = 0;
    let bestRayX = trackX;
    let bestRayY = trackY;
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
        // THE GRIP GATE: the pipe runs mouth to grip, so the candidate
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
        for (let s = 0; s < SCAN_SAMPLES; s += 1) {
          const t = start + step * s;
          const sampleX = anchorX + rX * t;
          const sampleY = anchorY + rY * t;
          const r = ridgeAt(pixels, width, height, sampleX, sampleY, pX, pY);
          if (r === null) continue;
          sum += r * heatWeight(sampleX, sampleY);
          count += 1;
        }
        if (count < MIN_VALID_SAMPLES) continue;
        const score = Math.abs(sum) / count;
        if (score > bestScore) {
          bestScore = score;
          bestSlide = slide;
          bestRayX = rX;
          bestRayY = rY;
        }
      }
    }
    if (!(bestScore >= MIN_RIDGE_CONTRAST)) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // THE TRACE — refine the dominant line to sub-pixel. EVERY SAMPLE
    // FINDS ITS OWN RIDGE CENTRE across the narrow band around the line:
    // the strongest response, then the sub-pixel centroid of the
    // contiguous same-sign lobe around it.
    const baseX0 = originX + columnX * bestSlide;
    const baseY0 = originY + columnY * bestSlide;
    const rayX = bestRayX;
    const rayY = bestRayY;
    const perpX = -rayY;
    const perpY = rayX;
    const probeX = perpX * probe;
    const probeY = perpY * probe;
    const uHalf = PERP_HALF_EAR_SPANS * scale;
    const uStep = Math.max(1, PERP_STEP_EAR_SPANS * scale);
    const samples: RidgeSample[] = [];
    for (let s = 0; s < SCAN_SAMPLES; s += 1) {
      const t = start + step * s;
      const baseX = baseX0 + rayX * t;
      const baseY = baseY0 + rayY * t;
      let bestU = 0;
      let bestR = 0;
      for (let u = -uHalf; u <= uHalf; u += uStep) {
        const r = ridgeAt(pixels, width, height,
          baseX + perpX * u, baseY + perpY * u, probeX, probeY);
        if (r !== null && Math.abs(r) > Math.abs(bestR)) {
          bestR = r;
          bestU = u;
        }
      }
      if (!(Math.abs(bestR) > SAMPLE_RIDGE_FLOOR)) continue;
      const sign = bestR > 0 ? 1 : -1;
      let weightedU = bestU * Math.abs(bestR);
      let weight = Math.abs(bestR);
      for (const side of [-1, 1]) {
        for (let u = bestU + side * uStep;
             Math.abs(u) <= uHalf + 1e-9; u += side * uStep) {
          const r = ridgeAt(pixels, width, height,
            baseX + perpX * u, baseY + perpY * u, probeX, probeY);
          if (r === null || r * sign <= 0) break;
          weightedU += u * Math.abs(r);
          weight += Math.abs(r);
        }
      }
      samples.push({ t, u: weightedU / weight, w: Math.abs(bestR), sign });
    }
    // The gates: enough centres, most agreeing in sign.
    if (samples.length < MIN_VALID_SAMPLES) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    const positives = samples.filter(sample => sample.sign > 0).length;
    const dominantSign = positives * 2 >= samples.length ? 1 : -1;
    let kept = samples.filter(sample => sample.sign === dominantSign);
    if (kept.length < RIDGE_FRACTION * samples.length) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // The line fit, one gross-outlier pass, and the straightness and
    // contrast gates — the fan already bounded the angle.
    const maxRms = MAX_FIT_RMS_EAR_SPANS * scale;
    let line = fitLine(kept);
    if (line) {
      const current = line;
      const inliers = kept.filter(sample =>
        Math.abs(sample.u - current.a - current.b * sample.t) <= 2 * maxRms);
      if (inliers.length < kept.length) {
        kept = inliers;
        line = fitLine(kept);
      }
    }
    if (!line || kept.length < MIN_VALID_SAMPLES || line.rms > maxRms) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    let contrastSum = 0;
    for (const sample of kept) contrastSum += sample.w;
    if (!(contrastSum / (2 * kept.length) >= MIN_RIDGE_CONTRAST)) {
      return this.missed(mouth, downX, downY, earSpan, aspect);
    }
    // The fitted pipe in pixels — through P0 (the centreline at t = 0)
    // along F — crossed with the lip column through the MOUTH: the
    // measured contact, accepted only near the lips.
    const p0X = baseX0 + perpX * line.a;
    const p0Y = baseY0 + perpY * line.a;
    const fX = rayX + perpX * line.b;
    const fY = rayY + perpY * line.b;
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
    // Hold in stable terms and blend: the contact from the mouth, the
    // angle absolute (back in scene axes: the same point reflection).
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
    return this.heldAim(mouth, downX, downY, earSpan, aspect);
  }
}
