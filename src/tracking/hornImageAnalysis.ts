// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Finds the REAL trumpet in a camera frame by its shape: a metal CIRCLE (the
// bell) connected to a metal PIPE running back to the playing hand and on
// toward the mouth, in lacquered brass or silver plate. Within a search
// region around the hand, metal-colored pixels are segmented; the far cluster from the hand must read as a round
// disc (the bell), the corridor between it and the hand must actually carry
// brass (the pipe — a floating circle with no pipe is not a horn), and the
// brass behind the hand measures the mouthpiece side. The horn's axis is
// hand-to-bell, so bell-versus-mouthpiece is settled by construction.
// Everything is pixel-space in, pixel-space out: pure math on an
// ImageData-shaped sample with no DOM, so the standalone checks drive it
// with synthetic frames.

export interface HornImageSample {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

// Pixel bounds, half-open on max, clamped to the image by the analysis.
export interface PixelRegion {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface HornImageResult {
  bellCenterX: number;
  bellCenterY: number;
  bellRadius: number;
  // Unit direction from the hand toward the bell (y down, unmirrored image
  // coordinates) — the lead-pipe line.
  axisX: number;
  axisY: number;
  // Hand to bell rim, and hand back toward the mouthpiece end, in pixels.
  frontLength: number;
  backLength: number;
  pixelCount: number;
}

export const MIN_BRASS_PIXELS = 60;
// The bell cluster lives in the far band of anchor distances.
export const BELL_BAND = 0.65;
export const MIN_BELL_PIXELS = 24;
// The bell end reads as a circle, or as the ellipse of a bell seen at an
// angle — this is a variance ratio, so 5 allows roughly a 2:1 ellipse. A
// pipe end is a far longer streak and still fails.
export const MAX_BELL_ECCENTRICITY = 5;
// The pipe: brass must actually span the middle of the hand-to-bell run.
export const MIN_PIPE_PIXELS = 12;
// With a grip, the pipe is FOLLOWED from the palm in both directions: each
// side must carry at least this much metal (after stride)…
export const MIN_GRIP_PIPE_PIXELS = 6;
// …outside the clearance band (a fraction of the span per side) that the
// gripping hand itself occludes.
export const GRIP_CLEARANCE = 0.08;

// Lacquered brass: warm, ordered r > g > b with a wide red-blue spread.
// The g/r band keeps out red clothing; the b < 0.8·g bound keeps out skin,
// which carries far more blue than brass does.
export function isBrassPixel(r: number, g: number, b: number): boolean {
  return r > 90 && g > r * 0.5 && g < r * 0.95 && b < g * 0.8 && r - b > 45;
}

// Silver plate: bright and nearly neutral — all channels high with little
// chroma. Skin and brass both carry far more spread; mid-gray backgrounds
// fall below the brightness floor. A white wall can pass the color test, so
// the circle-plus-pipe shape model is what separates a silver horn from one.
export function isSilverPixel(r: number, g: number, b: number): boolean {
  const min = Math.min(r, g, b);
  const max = Math.max(r, g, b);
  return min >= 140 && max - min <= 32;
}

export type HornMetal = 'brass' | 'silver';
export type MetalPixelTest = (r: number, g: number, b: number) => boolean;

export type HornFacing = 'left' | 'right';

// Which way the bell points, as the viewer sees it. Takes the SCENE-space
// axis x (positive x is the viewer's right): the selfie view mirrors the
// image, so a bell on the image's left appears on the viewer's right.
export function hornFacing(sceneAxisX: number): HornFacing {
  return sceneAxisX >= 0 ? 'right' : 'left';
}

export interface GripPoint {
  x: number;
  y: number;
}

// Runs the shape model once per metal and keeps the stronger hit, so brass
// and silver horns detect alike and the finish is known for rendering. With
// the gripping LEFT PALM known, the held model — the lead pipe running
// mouth → palm → bell — is tried first as the stronger evidence; a palm that
// is not on the pipe demotes the horn to unheld rather than losing it.
export function detectHorn(
  sample: HornImageSample,
  region: PixelRegion,
  handX: number,
  handY: number,
  stride = 2,
  grip: GripPoint | null = null,
): (HornImageResult & { metal: HornMetal; held: boolean }) | null {
  const attempt = (gripPoint: GripPoint | null) => {
    const brass = analyzeHornImage(sample, region, handX, handY, stride, isBrassPixel, gripPoint);
    const silver = analyzeHornImage(sample, region, handX, handY, stride, isSilverPixel, gripPoint);
    const held = gripPoint !== null;
    if (brass && (!silver || brass.pixelCount >= silver.pixelCount)) {
      return { ...brass, metal: 'brass' as const, held };
    }
    if (silver) return { ...silver, metal: 'silver' as const, held };
    return null;
  };
  return (grip ? attempt(grip) : null) ?? attempt(null);
}

// Pipe detection STARTING FROM THE LEFT PALM, for when there is no mouth
// anchor (face lost, or the horn held away from the lips). The palm grips
// the valve block, so the pipe is found around it: the metal's principal
// axis gives the pipe direction, the metal must continue BOTH ways from the
// palm, and the end that reads as a disc/ellipse is the bell — the other end
// is the mouthpiece. Results are palm-anchored: frontLength is palm-to-bell
// reach and backLength palm-to-mouthpiece reach. Tried per metal like
// detectHorn; a palm-anchored hit is by construction held.
export function detectHornFromGrip(
  sample: HornImageSample,
  region: PixelRegion,
  gripX: number,
  gripY: number,
  stride = 2,
): (HornImageResult & { metal: HornMetal; held: boolean }) | null {
  const brass = analyzeHornFromGrip(sample, region, gripX, gripY, stride, isBrassPixel);
  const silver = analyzeHornFromGrip(sample, region, gripX, gripY, stride, isSilverPixel);
  if (brass && (!silver || brass.pixelCount >= silver.pixelCount)) {
    return { ...brass, metal: 'brass', held: true };
  }
  if (silver) return { ...silver, metal: 'silver', held: true };
  return null;
}

export function analyzeHornFromGrip(
  sample: HornImageSample,
  region: PixelRegion,
  gripX: number,
  gripY: number,
  stride = 2,
  isMetalPixel: MetalPixelTest = isBrassPixel,
): HornImageResult | null {
  const minX = Math.max(0, Math.floor(region.minX));
  const minY = Math.max(0, Math.floor(region.minY));
  const maxX = Math.min(sample.width, Math.ceil(region.maxX));
  const maxY = Math.min(sample.height, Math.ceil(region.maxY));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = minY; y < maxY; y += stride) {
    for (let x = minX; x < maxX; x += stride) {
      const offset = (y * sample.width + x) * 4;
      if (isMetalPixel(sample.data[offset] ?? 0,
        sample.data[offset + 1] ?? 0, sample.data[offset + 2] ?? 0)) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  const count = xs.length;
  const area = stride * stride;
  if (count * area < MIN_BRASS_PIXELS) return null;

  // The pipe direction: the principal axis of the metal mass.
  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < count; i++) {
    sumX += xs[i] ?? 0;
    sumY += ys[i] ?? 0;
  }
  const meanX = sumX / count;
  const meanY = sumY / count;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let i = 0; i < count; i++) {
    const dx = (xs[i] ?? 0) - meanX;
    const dy = (ys[i] ?? 0) - meanY;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  let axisX = Math.cos(angle);
  let axisY = Math.sin(angle);

  // The pipe must continue BOTH ways from the palm — toward the bell and
  // toward the mouthpiece — inside a corridor around the axis through the
  // grip. A metal mass that stops at the palm is not a horn in the hand.
  let extentForward = 0;
  let extentBackward = 0;
  for (let i = 0; i < count; i++) {
    const along = ((xs[i] ?? 0) - gripX) * axisX + ((ys[i] ?? 0) - gripY) * axisY;
    extentForward = Math.max(extentForward, along);
    extentBackward = Math.max(extentBackward, -along);
  }
  const span = extentForward + extentBackward;
  if (span < 1e-6) return null;
  const corridor = Math.max(6, span * 0.3);
  const clearance = span * GRIP_CLEARANCE;
  let forwardCount = 0;
  let backwardCount = 0;
  for (let i = 0; i < count; i++) {
    const dx = (xs[i] ?? 0) - gripX;
    const dy = (ys[i] ?? 0) - gripY;
    const along = dx * axisX + dy * axisY;
    const across = Math.abs(-dx * axisY + dy * axisX);
    if (across > corridor) continue;
    if (along > clearance) forwardCount++;
    if (along < -clearance) backwardCount++;
  }
  if (forwardCount * area < MIN_GRIP_PIPE_PIXELS ||
    backwardCount * area < MIN_GRIP_PIPE_PIXELS) return null;

  // Follow each way to its end band: the end that reads as a disc (or the
  // ellipse of an angled bell) is the bell; the mouthpiece end is a streak.
  const endBand = (sign: 1 | -1) => {
    const extent = sign > 0 ? extentForward : extentBackward;
    let cx = 0;
    let cy = 0;
    let bandCount = 0;
    for (let i = 0; i < count; i++) {
      const dx = (xs[i] ?? 0) - gripX;
      const dy = (ys[i] ?? 0) - gripY;
      const along = (dx * axisX + dy * axisY) * sign;
      const across = Math.abs(-dx * axisY + dy * axisX);
      if (across > corridor || along < extent * BELL_BAND) continue;
      cx += xs[i] ?? 0;
      cy += ys[i] ?? 0;
      bandCount++;
    }
    if (bandCount === 0) return null;
    cx /= bandCount;
    cy /= bandCount;
    let bxx = 0;
    let byy = 0;
    let bxy = 0;
    let radial = 0;
    for (let i = 0; i < count; i++) {
      const dx = (xs[i] ?? 0) - gripX;
      const dy = (ys[i] ?? 0) - gripY;
      const along = (dx * axisX + dy * axisY) * sign;
      const across = Math.abs(-dx * axisY + dy * axisX);
      if (across > corridor || along < extent * BELL_BAND) continue;
      const ex = (xs[i] ?? 0) - cx;
      const ey = (ys[i] ?? 0) - cy;
      bxx += ex * ex;
      byy += ey * ey;
      bxy += ex * ey;
      radial += ex * ex + ey * ey;
    }
    const trace = bxx + byy;
    const det = bxx * byy - bxy * bxy;
    const disc = Math.sqrt(Math.max(0, trace * trace / 4 - det));
    const major = trace / 2 + disc;
    const minor = Math.max(1e-6, trace / 2 - disc);
    return {
      centerX: cx,
      centerY: cy,
      count: bandCount,
      isBell: bandCount * area >= MIN_BELL_PIXELS && major / minor <= MAX_BELL_ECCENTRICITY,
      radius: Math.sqrt((2 * radial) / bandCount),
    };
  };
  const forward = endBand(1);
  const backward = endBand(-1);
  if (!forward || !backward) return null;
  const forwardIsBell = forward.isBell && (!backward.isBell || forward.radius >= backward.radius);
  const backwardIsBell = backward.isBell && !forwardIsBell;
  if (!forwardIsBell && !backwardIsBell) return null;
  const bell = forwardIsBell ? forward : backward;
  if (backwardIsBell) {
    axisX = -axisX;
    axisY = -axisY;
  }
  const bellReach = forwardIsBell ? extentForward : extentBackward;
  const mouthReach = forwardIsBell ? extentBackward : extentForward;
  // A bell sitting on the palm has no pipe.
  if (bellReach < bell.radius + 4) return null;

  return {
    bellCenterX: bell.centerX,
    bellCenterY: bell.centerY,
    bellRadius: bell.radius,
    axisX,
    axisY,
    frontLength: bellReach,
    backLength: mouthReach,
    pixelCount: count,
  };
}

export function analyzeHornImage(
  sample: HornImageSample,
  region: PixelRegion,
  handX: number,
  handY: number,
  stride = 2,
  isMetalPixel: MetalPixelTest = isBrassPixel,
  grip: GripPoint | null = null,
): HornImageResult | null {
  const minX = Math.max(0, Math.floor(region.minX));
  const minY = Math.max(0, Math.floor(region.minY));
  const maxX = Math.min(sample.width, Math.ceil(region.maxX));
  const maxY = Math.min(sample.height, Math.ceil(region.maxY));
  const xs: number[] = [];
  const ys: number[] = [];
  for (let y = minY; y < maxY; y += stride) {
    for (let x = minX; x < maxX; x += stride) {
      const offset = (y * sample.width + x) * 4;
      const r = sample.data[offset] ?? 0;
      const g = sample.data[offset + 1] ?? 0;
      const b = sample.data[offset + 2] ?? 0;
      if (isMetalPixel(r, g, b)) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  const count = xs.length;
  const area = stride * stride;
  if (count * area < MIN_BRASS_PIXELS) return null;

  // The bell: the far band of brass, which must read as a round disc.
  let farthest = 0;
  const distances = new Array<number>(count);
  for (let i = 0; i < count; i++) {
    const distance = Math.hypot((xs[i] ?? 0) - handX, (ys[i] ?? 0) - handY);
    distances[i] = distance;
    farthest = Math.max(farthest, distance);
  }
  let bellX = 0;
  let bellY = 0;
  let bellCount = 0;
  for (let i = 0; i < count; i++) {
    if ((distances[i] ?? 0) >= farthest * BELL_BAND) {
      bellX += xs[i] ?? 0;
      bellY += ys[i] ?? 0;
      bellCount++;
    }
  }
  if (bellCount * area < MIN_BELL_PIXELS) return null;
  bellX /= bellCount;
  bellY /= bellCount;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  let radial = 0;
  for (let i = 0; i < count; i++) {
    if ((distances[i] ?? 0) < farthest * BELL_BAND) continue;
    const dx = (xs[i] ?? 0) - bellX;
    const dy = (ys[i] ?? 0) - bellY;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
    radial += dx * dx + dy * dy;
  }
  const trace = xx + yy;
  const det = xx * yy - xy * xy;
  const disc = Math.sqrt(Math.max(0, trace * trace / 4 - det));
  const major = trace / 2 + disc;
  const minor = Math.max(1e-6, trace / 2 - disc);
  // A pipe's end is a streak; a bell is a disc.
  if (major / minor > MAX_BELL_ECCENTRICITY) return null;
  const bellRadius = Math.sqrt((2 * radial) / bellCount);

  // The axis: hand to bell. A bell sitting on the hand has no pipe.
  const axisLength = Math.hypot(bellX - handX, bellY - handY);
  if (axisLength < bellRadius + 4) return null;
  const axisX = (bellX - handX) / axisLength;
  const axisY = (bellY - handY) / axisLength;

  // Held in the left palm: when the gripping palm is known, the palm must
  // sit ON the pipe between mouth and bell. The pipe is then FOLLOWED from
  // the palm in both directions below.
  let gripAlong = -1;
  if (grip) {
    gripAlong = (grip.x - handX) * axisX + (grip.y - handY) * axisY;
    const gripAcross = Math.abs(-(grip.x - handX) * axisY + (grip.y - handY) * axisX);
    if (gripAlong < axisLength * 0.15 || gripAlong > axisLength ||
      gripAcross > Math.max(bellRadius, axisLength * 0.2)) return null;
  }

  // The pipe: brass must actually run through the middle of the corridor
  // between hand and bell, and the mouthpiece side is however far the brass
  // reaches behind the hand along the same line. With a grip, the pipe is
  // followed outward from the palm BOTH ways — toward the bell and toward
  // the mouth — skipping the clearance band the hand itself occludes; a pipe
  // that stops at the palm instead of continuing both ways is not held.
  const corridor = Math.max(bellRadius, axisLength * 0.2);
  const clearance = axisLength * GRIP_CLEARANCE;
  let pipeCount = 0;
  let towardMouth = 0;
  let towardBell = 0;
  let backLength = 0;
  for (let i = 0; i < count; i++) {
    const dx = (xs[i] ?? 0) - handX;
    const dy = (ys[i] ?? 0) - handY;
    const along = dx * axisX + dy * axisY;
    const across = Math.abs(-dx * axisY + dy * axisX);
    if (across > corridor) continue;
    if (along >= axisLength * 0.25 && along <= axisLength * 0.75) pipeCount++;
    if (along < 0) backLength = Math.max(backLength, -along);
    if (grip) {
      if (along >= axisLength * 0.05 && along <= gripAlong - clearance) towardMouth++;
      if (along >= gripAlong + clearance && along <= axisLength * 0.95) towardBell++;
    }
  }
  if (pipeCount * area < MIN_PIPE_PIXELS) return null;
  if (grip && (towardMouth * area < MIN_GRIP_PIPE_PIXELS ||
    towardBell * area < MIN_GRIP_PIPE_PIXELS)) return null;

  return {
    bellCenterX: bellX,
    bellCenterY: bellY,
    bellRadius,
    axisX,
    axisY,
    frontLength: axisLength + bellRadius,
    backLength,
    pixelCount: count,
  };
}
