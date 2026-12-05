// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// PIXEL detection of the HORN LINE — the STRAIGHTEST LONGEST LINE FROM THE
// MOUTH THROUGH THE HANDS, which IS the trumpet being played: a trumpet is
// the one long straight tube that starts at the lips and passes through the
// player's grip, so of all directions leaving the mouth, the one along
// which a tube-like ridge extends farthest — passing THROUGH a tracked hand
// part AT THE GRIP'S DISTANCE (hands hold a trumpet around its valve block,
// never at the lips or at the bell), not lying along a forearm, and never
// crossing the head (a line behind the head is background) — is the real
// horn's axis. The search is anchored on GEOMETRY (pixels only refine,
// never replace): a fan of rays around the geometric mouth→grip aim (from
// `trumpetVisualization.hornLineProbe()`), each ray probed at stations
// marching outward from the mouth in EAR-SPAN steps so camera distance
// cancels.
//
// THE STATION MEASUREMENT IS A MATCHED RIDGE FILTER, not a free band scan:
// each station's across-profile (BILINEAR sub-pixel samples, averaged a
// little along the ray) is correlated with zero-mean second-derivative-of-
// Gaussian BAR templates at the few KNOWN tube scales (the tube's width in
// ear spans is a property of the instrument, so the kernel is genuinely
// matched — clutter can no longer pick whatever width scores best), the
// response in deviation-normalized units (lighting is not structure) but
// only above ABSOLUTE floors: the raw profile must deviate (featureless
// patches support nothing — a blank wall's grain would otherwise normalize
// into full-scale ridges), the raw response must clear a floor (a smooth
// gradient is not a tube), and the band must show BOTH EDGES — two
// antiparallel raw steps at the tube's own half-width (a single shadow edge
// is not a tube). The response is signed: bright tube or dark silhouette,
// each station carrying its polarity. Successive stations are HYSTERESIS
// LINKED: a supported station's band must sit near the previous station's
// offset with the same polarity — a shirt stripe at one station and a jaw
// shadow at the next can no longer stitch into one "line"; a violating band
// counts as a miss and the gate re-opens after it. A run survives one
// unsupported station (a gripping hand crosses the tube) and ends at the
// second consecutive miss.
//
// RAYS ARE SCORED BY SOFT VOTES — each supported station votes its response
// (capped), so support is not an integer count that ties and flips — minus
// the lock's switch cost, an off-center cost, and a STRAIGHTNESS cost (the
// deviation of the stations' measured offsets from their own robust line:
// scattered clutter is not straight), plus an APPEARANCE bonus: while the
// horn is tracked, each station's normalized profile teaches a TEMPLATE,
// and candidates matching the learned appearance (normalized
// cross-correlation) outrank lookalike geometry — re-acquisition snaps back
// to the SAME physical horn. Rays DIRECTLY CONNECTED to the mouth (their
// FIRST station supported) always beat rays only picked up farther out: the
// horn touches the lips. The winner's angle is REFINED BY REGRESSION — a
// Theil–Sen fit (median of pairwise slopes, robust to outlier stations) of
// its stations' measured offsets along the ray — so the angle is MEASURED
// continuously instead of quantized to the fan.
//
// THE BELL IS THE ELLIPSE AT THE HORN'S FAR END, and it must MEASURE as
// one: across-slices straddling the trumpet's FIXED length (the bell's one
// possible place — the tube stations themselves stop short of the flare,
// and the tube must reach the search) each MEASURE their polarity-
// consistent chord at full width at half maximum (never maximized over
// windows), and the chords must FIT AN ELLIPSE —
// chord-width² falling as a downward parabola along the line (the vertex is
// the bell's centre and diameter; a constant-width bar fits no parabola and
// is rejected), chord midpoints collinear, one outlier slice trimmed — with
// the bell's centre CLOSE TO THE TRUMPET'S FIXED 24-INCH LENGTH from the
// mouth, and the fitted rim CONFIRMED IN THE IMAGE by gradient alignment
// (the radial image gradient agreeing around the rim — polarity-agnostic,
// so a backlit dark bell confirms too). Only a confirmed bell pulls the
// tracked angle so the line runs through its centre, step-bounded.
//
// THE TUBES EMANATING FROM THE MOUTH: a trumpet is a BUNDLE of parallel
// tubes — the leadpipe from the lips, the tuning-slide return, the bell
// tube — so once the line is tracked, stations along the CORRECTED line
// each measure one WIDE across-profile and extract ALL tube-like bands in
// it IN THE RUN'S POLARITY (one instrument, one finish: the gaps between
// bright tubes are not dark tubes), the same matched filter and absolute
// floors, non-max-suppressed; the bands LINK across stations like the
// main run (offset continuity, misses forgiven) and each straight,
// long-enough linked run is reported on the fit as a TUBE — its start and
// end along the line and its offsets across it — a per-frame measurement
// like the bell, for the overlay to show the real instrument's tubing.
//
// The angle from the geometric aim is TRACKED with a LOCK (smoothed and
// slew-limited while seen, a far candidate paying LINE_SWITCH_COST to steal
// the lock and one farther than the horn could POSSIBLY have moved rejected
// outright — the jump budget growing with time undetected — REBASED when
// the aim itself moves so hand jitter cannot shake the tracked line, the
// LAST KNOWN fit staying in use through dropouts up to LINE_HOLD_MS — a
// physical horn does not vanish because detection missed it — decaying to
// zero while unseen longer, forgotten on a frame gap) and handed back to
// the visualization. The `HornLineDetector` core is PURE — it reads a
// prebuilt luminance grid, so the standalone check drives it with synthetic
// images; only the `HornLineTracker` wrapper touches the video and a canvas
// (ONE downscaled frame read per video frame), on new video frames only.
// All on-device.

import type {
  HornLineFit, HornLineProbe, HornTube,
} from '../body/trumpetVisualization';
import type { ArmPose, FacePose, ScenePoint } from './bodyPose';
import { FACE_LEFT_EAR, FACE_RIGHT_EAR } from './bodyPose';

// The fan of candidate rays around the geometric aim (radians, both ways).
export const LINE_FAN_RADIANS = 0.45;
export const LINE_FAN_STEP_RADIANS = 0.075;
// Stations along each ray, in ear spans: the first sits clear of the chin
// and the mouthpiece shadow; the rest march to the horn's far end.
export const LINE_FIRST_STATION_SPANS = 0.9;
export const LINE_STATION_SPANS = 0.45;
// Each station's across-profile: its reach across the ray, its resolution,
// and how far along the ray each bin averages (all but the bins in spans).
export const LINE_ACROSS_SPANS = 0.7;
export const LINE_PROFILE_BINS = 15;
const LINE_ALONG_SAMPLE_SPANS = 0.1;
// THE TUBE'S OWN SCALES: the matched bar templates' full widths in ear
// spans — a leadpipe is ~0.06–0.12 spans and the tube thickens toward the
// flare, so the filter bank brackets that range. The station takes the
// scale with the strongest response; clutter cannot invent a width the
// instrument does not have.
export const LINE_TUBE_SCALES_SPANS: readonly number[] = [0.1, 0.16, 0.26];
// A station supports its ray when the matched response beats this contrast
// (deviation-normalized units) within LINE_MAX_OFFSET_SPANS of the ray —
// NOTE: the profile window's own template margins bind TIGHTER than that
// bound at every tube scale (a template is only evaluated where its whole
// extent fits inside the profile), so the operative off-ray reach is set
// by LINE_ACROSS_SPANS/LINE_PROFILE_BINS and the scale, about ±0.19 spans
// at the narrowest template; widen the PROFILE, not this bound, to search
// farther off the ray.
export const LINE_MIN_CONTRAST = 0.6;
// ...AND EXISTS IN ABSOLUTE TERMS: normalized response is measured in units
// of the patch's own variability, which on a FEATURELESS patch would
// amplify sensor grain into full-scale ridges — a blank wall read as a
// full-length horn. A station's raw profile must deviate by at least
// LINE_MIN_DEVIATION_LEVELS (per channel; grain is ~1, a real tube tens) to
// support anything at all, the raw matched response must clear
// LINE_MIN_BAND_LEVELS (a smooth lighting gradient is not a tube), and the
// band must show BOTH EDGES: raw steps of at least LINE_MIN_EDGE_LEVELS,
// rising into the band on one side and falling out on the other (one
// strong edge — a shadow boundary, a sleeve seam — is not a tube).
export const LINE_MIN_DEVIATION_LEVELS = 3;
export const LINE_MIN_BAND_LEVELS = 4;
export const LINE_MIN_EDGE_LEVELS = 4;
export const LINE_MAX_OFFSET_SPANS = 0.22;
// HYSTERESIS LINKING: after a supported station, the next station's band
// must sit within this offset of the previous band (ear spans) WITH THE
// SAME POLARITY — unrelated structures at successive stations cannot
// stitch into one run. A violating best band is a MISS, and one miss
// re-opens the gate (a real horn crosses occluders and background changes).
export const LINE_LINK_OFFSET_SPANS = 0.12;
// A run ends at this many CONSECUTIVE unsupported stations (one hand-sized
// occlusion is forgiven), and a ray must support at least this many
// stations in all to be the horn.
export const LINE_MISS_LIMIT = 2;
export const LINE_MIN_STATIONS = 3;
// SOFT VOTES: each supported station votes min(response, cap)/cap toward
// its ray's score — stronger structure counts for more, and neighbouring
// rays no longer tie on integer station counts. The cap is in multiples of
// LINE_MIN_CONTRAST (a threshold station votes 1/cap, a strong one 1).
export const LINE_VOTE_CAP = 2;
// Tracking: the angle follows a seen line quickly, decays back toward the
// geometric aim while no line is seen, and forgets after a frame gap.
export const LINE_ANGLE_BLEND = 0.25;
export const LINE_UNSEEN_DECAY = 0.2;
export const LINE_RESET_GAP_MS = 1000;
// THE HORN IS A PHYSICAL OBJECT — it does not vanish because detection
// missed it: while undetected, the LAST KNOWN fit stays in use (seen,
// angle, length — the trumpet keeps drawing on it) for up to this long,
// the jump budget growing meanwhile so a horn that really moved is
// re-acquired. Only an absence longer than this starts the unseen decay.
export const LINE_HOLD_MS = 2000;
// The LOCK HOLDS: a candidate ray's score loses this many support votes
// per radian of distance from the currently tracked angle, so a far line
// must be clearly STRONGER to steal the horn, and the tracked angle moves
// at most this much per frame — the detected horn never switches to a
// wildly different position in one step, it sweeps when a switch is earned.
export const LINE_SWITCH_COST = 5;
export const LINE_MAX_STEP_RADIANS = 0.06;
// ...AND AN IMPOSSIBLE JUMP IS REJECTED OUTRIGHT: a real horn pivots at
// the lips, it does not teleport — while a fit is live, a candidate
// farther from the tracked angle than the horn could POSSIBLY have moved
// (the base jump, plus the sweep rate times the time since the line was
// last actually measured) cannot be the SAME horn and is no candidate at
// all, however long or well-scored a line lies under it. Nearby motion
// still sweeps under the lock, and the budget GROWS while undetected, so
// a horn that genuinely moved far is re-acquired — sweeping, the last
// known fit in use meanwhile — within a few tenths of a second. The base
// is wide enough that fresh acquisition (the lock stepping out from the
// aim) never gates its own target.
export const LINE_MAX_JUMP_RADIANS = 0.35;
export const LINE_JUMP_RADIANS_PER_SECOND = 0.6;
// A ray whose supported bands sit OFF the ray is skimming a neighbouring
// line at an angle: its score loses this many votes per ear span of MEAN
// band offset, so the ray that runs DOWN the real line always beats the
// nearby rays that merely clip it.
export const LINE_CENTER_COST = 8;
// ...AND A HORN IS STRAIGHT: the score also loses this many votes per ear
// span of the stations' robust-line residual (the median deviation of the
// measured band offsets from their own Theil–Sen fit) — a real tube's
// offsets lie on a line, stitched clutter scatters.
export const LINE_STRAIGHT_COST = 10;
// THE APPEARANCE LOCK: while the horn is tracked, each supported station's
// normalized profile teaches a per-station TEMPLATE (slow blend), and every
// candidate run earns up to this bonus for matching the learned appearance
// (mean normalized cross-correlation, negatives ignored). The lock then
// prefers the SAME physical object: clutter must match how the horn LOOKS,
// not merely out-score the switch cost, and re-acquisition after a dropout
// snaps to the real horn. Templates are forgotten with the fit (frame gap
// or reset), never merely on a missed frame.
export const LINE_TEMPLATE_BLEND = 0.2;
export const LINE_TEMPLATE_COST = 1.5;
// THE BELL MEASUREMENT: across-slices straddling the trumpet's fixed
// length, each measuring its polarity-consistent chord at full width at
// half maximum.
export const LINE_BELL_ACROSS_SPANS = 2.0;
export const LINE_BELL_PROFILE_BINS = 21;
export const LINE_BELL_SCAN_WIDTH_SPANS = 0.35;
export const LINE_BELL_MIN_WIDTH_SPANS = 0.5;
export const LINE_BELL_MAX_WIDTH_SPANS = 0.9;
export const LINE_BELL_MAX_OFFSET_SPANS = 0.55;
export const LINE_BELL_MIN_CONTRAST = 0.6;
export const LINE_BELL_BLEND = 0.3;
export const LINE_BELL_SLICES = 9;
export const LINE_BELL_SLICE_SPANS = 0.15;
export const LINE_BELL_FILL = 0.55;
// ...AND THE CHORDS MUST FIT AN ELLIPSE: at least LINE_BELL_MIN_SLICES
// qualifying chords whose squared half-widths fit a DOWNWARD parabola
// along the line (an ellipse's chord-length² is exactly quadratic there;
// the vertex is the bell's centre and diameter, the along semi-axis comes
// from the curvature and must be bell-plausible — a constant-width bright
// bar has no curvature and is rejected), with residuals within
// LINE_BELL_FIT_TOLERANCE of the squared semi-minor, chord midpoints
// collinear within LINE_BELL_MIDPOINT_TOLERANCE_SPANS (one worst outlier
// slice is trimmed and the fit retried), and the fitted rim CONFIRMED by
// IMAGE GRADIENTS: the radial gradient must agree around the rim by at
// least LINE_BELL_RIM_LEVELS per pixel (consistently inward or outward —
// a dark backlit bell confirms exactly like a bright one; a wide blob
// with no rim does not).
export const LINE_BELL_MIN_SLICES = 3;
export const LINE_BELL_FIT_TOLERANCE = 0.35;
export const LINE_BELL_MIDPOINT_TOLERANCE_SPANS = 0.15;
export const LINE_BELL_MIN_AXIS_SPANS = 0.05;
export const LINE_BELL_MAX_AXIS_SPANS = 1.0;
export const LINE_BELL_RIM_LEVELS = 6;
// ...AND THE BELL SITS AT THE TRUMPET'S FIXED LENGTH: a real trumpet's
// bell is 24 inches from the mouth (the probe's lengthSpans IS that fixed
// length in ear spans), so a wide ellipse whose centre's distance from the
// mouth differs by more than this is some other object — a face, a lamp, a
// mid-horn hand — never this trumpet's bell, and is rejected.
export const LINE_BELL_LENGTH_TOLERANCE_SPANS = 0.5;
// THE TUBES: a trumpet is not one line but a BUNDLE of parallel tubes —
// the leadpipe from the lips, the tuning-slide return, the bell tube — so
// once the horn line is tracked, each station along the CORRECTED line
// measures one WIDE across-profile (this many bins at the main profile's
// own bin size, so the same matched tube templates stay calibrated) and
// extracts ALL tube-like bands in it IN THE RUN'S POLARITY (one
// instrument, one finish — the background GAPS between bright tubes read
// as dark bands with both edges, and the matched filter's opposite-sign
// sidelobes ring beside every strong band: neither is a tube), the same
// matched filter and absolute floors, non-max-suppressed so one physical
// tube reports once. COST, measured: the scan's full-width template sweep
// (~143 centers per station) adds ~0.4x of the pure detector's per-frame
// time on measured frames — bounded by the fixed station march, no
// per-pixel allocations, and small against the whole pipeline (the pose
// and face models and getImageData dominate a frame); the full sweep is
// kept deliberately, because real companion tubes sit near the contrast
// floor where a coarser sweep would start missing them.
export const LINE_TUBES_PROFILE_BINS = 33;
export const LINE_TUBES_MIN_SEPARATION_SPANS = 0.18;
// The bands LINK across stations exactly like the main run (offset
// continuity — the gate widening linearly over forgiven misses, a tube
// drifts, it never teleports — LINE_MISS_LIMIT): a linked run is a TUBE
// when it supports enough stations and its offsets lie on their own robust
// line (a real tube is straight; stitched clutter scatters). The strongest
// few are reported on the fit — a PER-FRAME measurement like the bell,
// empty while the line is merely held.
export const LINE_TUBES_MIN_STATIONS = 3;
export const LINE_TUBES_STRAIGHT_SPANS = 0.06;
export const LINE_TUBES_MAX = 4;
// THE HORN RUNS FROM THE MOUTH THROUGH THE GRIP: both hands hold a playing
// trumpet AROUND ITS VALVE BLOCK — near the middle of the fixed 24-inch
// length, never at the lips and never out by the bell — so a candidate ray
// must pass within LINE_HAND_HOLD_SPANS (ear spans) of a tracked HAND PART
// (the lifted grip, or any tracked arm's palm or wrist) sitting AT THE
// GRIP'S DISTANCE: between these fractions of the horn's length along the
// ray. A hand at the mouth (wiping the lips) or at the bell's distance
// admits nothing — and the supported run must actually REACH the nearest
// such hand part (one station of slack: the gripping hand itself occludes
// the tube at its own station), so a background segment that merely POINTS
// AT a hand is rejected too.
export const LINE_HAND_HOLD_SPANS = 0.7;
export const LINE_HAND_MIN_FRACTION = 0.25;
export const LINE_HAND_MAX_FRACTION = 0.75;
// ...AND IS NOT AN ARM: a forearm is itself a long straight line through a
// hand, so rays more aligned with any tracked forearm than this (cosine of
// the angle between them, either direction) are no candidates either.
export const LINE_ARM_ALIGN_LIMIT = 0.97;
// ...AND NEVER CROSSES THE HEAD: the horn starts at the lips and leaves the
// head immediately, so a station within this many ear spans of the HEAD
// CENTRE (the ear midpoint) sits inside the head's silhouette — a line
// supported there is BEHIND THE HEAD (hair, glasses, the background wall),
// never the horn — and the ray ends at it.
export const LINE_HEAD_CLEAR_SPANS = 0.75;
// The wrapper's downscaled luminance grid height (pixels): fine enough that
// the ~0.1-ear-span tube stays a few pixels wide.
const GRID_HEIGHT = 180;

// The frame the detector samples, row-major: one luminance value per pixel
// (channels 1, the default — the standalone check's synthetic grids), or
// raw RGBA bytes straight from getImageData (channels 4). The detector
// reads only the pixels its rays actually probe — a small fraction of the
// grid — so converting the whole frame to luminance up front would be
// mostly wasted work; instead luminance is summed per sampled pixel.
export interface LuminanceGrid {
  data: ArrayLike<number>;
  width: number;
  height: number;
  channels?: 1 | 4;
}

const sampleLuminance = (grid: LuminanceGrid, index: number): number =>
  grid.channels === 4
    ? Number(grid.data[index * 4] ?? 0) + Number(grid.data[index * 4 + 1] ?? 0) +
      Number(grid.data[index * 4 + 2] ?? 0)
    : Number(grid.data[index] ?? 0);

// Sub-pixel luminance: bilinear between the four neighbouring grid pixels,
// clamped at the edges. Nearest-neighbour reads alias at small ear spans
// (adjacent profile bins round to the same pixel) and shimmer as the ray
// moves — the shimmer the angle blend would then chase.
const sampleBilinear = (grid: LuminanceGrid, x: number, y: number): number => {
  const maxX = grid.width - 1;
  const maxY = grid.height - 1;
  const clampedX = x < 0 ? 0 : x > maxX ? maxX : x;
  const clampedY = y < 0 ? 0 : y > maxY ? maxY : y;
  const x0 = Math.floor(clampedX);
  const y0 = Math.floor(clampedY);
  const x1 = x0 < maxX ? x0 + 1 : x0;
  const y1 = y0 < maxY ? y0 + 1 : y0;
  const fx = clampedX - x0;
  const fy = clampedY - y0;
  const top = sampleLuminance(grid, y0 * grid.width + x0) * (1 - fx) +
    sampleLuminance(grid, y0 * grid.width + x1) * fx;
  const bottom = sampleLuminance(grid, y1 * grid.width + x0) * (1 - fx) +
    sampleLuminance(grid, y1 * grid.width + x1) * fx;
  return top * (1 - fy) + bottom * fy;
};

// Linear interpolation INTO a profile at a fractional bin index, clamped.
const profileAt = (profile: readonly number[], index: number): number => {
  const last = profile.length - 1;
  const clamped = index < 0 ? 0 : index > last ? last : index;
  const low = Math.floor(clamped);
  const high = low < last ? low + 1 : low;
  const fraction = clamped - low;
  return (profile[low] ?? 0) * (1 - fraction) + (profile[high] ?? 0) * fraction;
};

// The median of a small list (its own copy; the halves average when even).
const median = (values: readonly number[]): number => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? sorted[middle] ?? 0
    : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

// The probe in GRID PIXELS (the wrapper converts from scene convention):
// the mouth, the tracked HAND PARTS (the lifted grip and each tracked
// arm's palm and wrist — a candidate line
// must pass THROUGH one of them at the grip's distance), the geometric aim
// as a unit direction in grid components, the tracked FOREARMS' unit
// directions (rays aligned with one are an arm, not the horn), the
// ear-span ruler in grid pixels, and the search reach in ear spans. Grid
// and world planar components differ by a uniform scale, so a component
// rotation found here applies unchanged to the world aim.
export interface GridProbe {
  mouthX: number;
  mouthY: number;
  handsX: readonly number[];
  handsY: readonly number[];
  aimX: number;
  aimY: number;
  armsX: readonly number[];
  armsY: readonly number[];
  spanPixels: number;
  lengthSpans: number;
  // The HEAD CENTRE (ear midpoint, grid pixels), when a face is tracked:
  // stations inside the head's silhouette end their ray — a line there is
  // behind the head, never the horn.
  headX?: number;
  headY?: number;
}

// One matched bar template: a zero-mean second-derivative-of-Gaussian
// ("Mexican hat") whose central lobe spans the tube scale, normalized by
// its positive mass so the response reads as band-over-flanks contrast in
// the profile's own units. Built once per scale (the tube profile's bin
// size is a constant of the scan).
interface TubeTemplate {
  taps: Float64Array;
  radius: number;
  // The central lobe's half-width and the edge probe's half-step, in bins.
  halfWidthBins: number;
  edgeStepBins: number;
  widthSpans: number;
  // Candidate centers must keep the template AND the edge probes inside
  // the profile (the old band scan's flank-fit bound, kept explicit).
  marginBins: number;
}

const LINE_BIN_SPANS = LINE_ACROSS_SPANS / LINE_PROFILE_BINS;

const buildTubeTemplate = (widthSpans: number): TubeTemplate => {
  const sigma = widthSpans / LINE_BIN_SPANS / 2;
  const radius = Math.ceil(2 * sigma);
  const taps = new Float64Array(2 * radius + 1);
  let mean = 0;
  for (let tap = -radius; tap <= radius; tap++) {
    const t = tap / sigma;
    const value = (1 - t * t) * Math.exp(-t * t / 2);
    taps[tap + radius] = value;
    mean += value;
  }
  mean /= taps.length;
  let positive = 0;
  for (let tap = 0; tap < taps.length; tap++) {
    const value = (taps[tap] ?? 0) - mean;
    taps[tap] = value;
    if (value > 0) positive += value;
  }
  for (let tap = 0; tap < taps.length; tap++) {
    taps[tap] = (taps[tap] ?? 0) / positive;
  }
  const edgeStepBins = Math.max(1, sigma / 2);
  return {
    taps,
    radius,
    halfWidthBins: sigma,
    edgeStepBins,
    widthSpans,
    marginBins: Math.max(radius, sigma + edgeStepBins),
  };
};

const TUBE_TEMPLATES: readonly TubeTemplate[] =
  LINE_TUBE_SCALES_SPANS.map(buildTubeTemplate);

// One across-profile: `bins` bilinear samples across the ray, each averaged
// a little along it — the shared base of the station measurement, the bell
// chords, and the tube-bundle scan. Null when the center leaves the grid.
const acrossProfile = (
  grid: LuminanceGrid, probe: GridProbe, centerX: number, centerY: number,
  rayX: number, rayY: number, acrossX: number, acrossY: number,
  bins: number, binSpans: number,
): number[] | null => {
  if (centerX < 0 || centerY < 0 ||
      centerX >= grid.width || centerY >= grid.height) {
    return null;
  }
  const centerBin = (bins - 1) / 2;
  const binPixels = binSpans * probe.spanPixels;
  const profile: number[] = [];
  for (let bin = 0; bin < bins; bin++) {
    const across = (bin - centerBin) * binPixels;
    let sum = 0;
    for (const alongSpans of
         [-LINE_ALONG_SAMPLE_SPANS, 0, LINE_ALONG_SAMPLE_SPANS]) {
      const along = alongSpans * probe.spanPixels;
      sum += sampleBilinear(grid,
        centerX + acrossX * across + rayX * along,
        centerY + acrossY * across + rayY * along);
    }
    profile.push(sum / 3);
  }
  return profile;
};

// The profile's mean and mean absolute deviation: the absolute deviation
// floor's and the contrast normalization's common base.
const profileDeviation = (
  profile: readonly number[],
): { mean: number; deviation: number } => {
  let mean = 0;
  for (const value of profile) mean += value;
  mean /= profile.length;
  let deviation = 0;
  for (const value of profile) deviation += Math.abs(value - mean);
  deviation /= profile.length;
  return { mean, deviation };
};

// The template's raw matched response at a (fractional) profile center:
// the zero-mean bar correlated with the profile — shared by the station
// measurement, its sub-bin refinement, and the tube-bundle scan.
const templateRaw = (
  profile: readonly number[], template: TubeTemplate, center: number,
): number => {
  let raw = 0;
  for (let tap = -template.radius; tap <= template.radius; tap++) {
    raw += (template.taps[tap + template.radius] ?? 0) *
      profileAt(profile, center + tap);
  }
  return raw;
};

// BOTH TUBE EDGES exist as opposing raw steps at the band's own half-width
// (one strong edge is a shadow boundary, not a tube).
const bandEdges = (
  profile: readonly number[], template: TubeTemplate, center: number,
  polarity: number, edgeFloor: number,
): boolean => {
  const nearInside = center - template.halfWidthBins;
  const farInside = center + template.halfWidthBins;
  const step = template.edgeStepBins;
  const nearEdge = profileAt(profile, nearInside + step) -
    profileAt(profile, nearInside - step);
  const farEdge = profileAt(profile, farInside + step) -
    profileAt(profile, farInside - step);
  return polarity * nearEdge >= edgeFloor && polarity * farEdge <= -edgeFloor;
};

// Sub-bin refinement: the parabola through the winning response and the
// responses a quarter-bin to each side places the ridge between samples.
const refineBandCenter = (
  profile: readonly number[], template: TubeTemplate, center: number,
  response: number, polarity: number, deviation: number,
): number => {
  const stepBins = 0.25;
  const respondAt = (at: number): number =>
    (polarity * templateRaw(profile, template, at)) / deviation;
  const lowResponse = respondAt(center - stepBins);
  const highResponse = respondAt(center + stepBins);
  const curvature = lowResponse - 2 * response + highResponse;
  if (curvature < -1e-12) {
    const shift = (stepBins * (lowResponse - highResponse)) / (2 * curvature);
    return center + Math.max(-stepBins, Math.min(stepBins, shift));
  }
  return center;
};

// One supported station's measurement, for the run's regression and the
// appearance templates.
interface StationHit {
  alongSpans: number;
  offsetSpans: number;
  index: number;
  normalized: readonly number[];
}

interface RayRun {
  count: number;
  // Soft votes (capped responses), the score's backbone.
  support: number;
  // Summed response magnitude: the exact-tie breaker only.
  contrast: number;
  offsetSpans: number;
  reachSpans: number;
  // The run's polarity: the sign of its stations' summed band polarity
  // (bright tube or dark silhouette) — the bell must match it.
  polarity: number;
  // The run's FIRST station (nearest the mouth) supported the ray: the line
  // is DIRECTLY CONNECTED to the mouth, the way a real horn touches the
  // lips — connected rays always beat unconnected ones.
  connected: boolean;
  // Appearance: summed normalized cross-correlation against the learned
  // per-station templates, over the stations that have one.
  templateSum: number;
  templateCount: number;
  stations: StationHit[];
}

// The robust line through a run's measured offsets: Theil–Sen slope
// (median of pairwise slopes), median intercept, and the median absolute
// residual — the angle refinement, the straightness cost, and the tube
// runs' endpoint fit (which is why it takes any along/offset stations).
interface OffsetLine {
  slope: number;
  intercept: number;
  residual: number;
}

const offsetLine = (
  stations: readonly { alongSpans: number; offsetSpans: number }[],
): OffsetLine => {
  if (stations.length < 2) {
    return {
      slope: 0,
      intercept: stations[0]?.offsetSpans ?? 0,
      residual: 0,
    };
  }
  const slopes: number[] = [];
  for (let a = 0; a < stations.length; a++) {
    for (let b = a + 1; b < stations.length; b++) {
      const first = stations[a];
      const second = stations[b];
      if (!first || !second) continue;
      const run = second.alongSpans - first.alongSpans;
      if (Math.abs(run) < 1e-9) continue;
      slopes.push((second.offsetSpans - first.offsetSpans) / run);
    }
  }
  const slope = median(slopes);
  const intercept = median(
    stations.map(station => station.offsetSpans - slope * station.alongSpans));
  const residual = median(stations.map(station =>
    Math.abs(station.offsetSpans - (intercept + slope * station.alongSpans))));
  return { slope, intercept, residual };
};

// The bell scan's geometry: how far the profile reaches across the ray,
// its resolution, the chord widths it accepts, and how far off the ray the
// chord's center may sit (all but the bins in ear spans). The slice's
// chord is MEASURED at the strongest polarity-consistent band: its full
// width at half maximum, clearing `minContrast` over the window's spread,
// the absolute band floor, and `minFill` of its own peak.
interface BellScan {
  acrossSpans: number;
  bins: number;
  minWidthSpans: number;
  maxWidthSpans: number;
  maxOffsetSpans: number;
  minContrast: number;
  minFill: number;
}

const BELL_SCAN: BellScan = {
  acrossSpans: LINE_BELL_ACROSS_SPANS,
  bins: LINE_BELL_PROFILE_BINS,
  minWidthSpans: LINE_BELL_SCAN_WIDTH_SPANS,
  maxWidthSpans: LINE_BELL_MAX_WIDTH_SPANS,
  maxOffsetSpans: LINE_BELL_MAX_OFFSET_SPANS,
  minContrast: LINE_BELL_MIN_CONTRAST,
  minFill: LINE_BELL_FILL,
};

// One qualifying bell chord, and the ellipse fitted through the chords.
interface BellChord {
  alongSpans: number;
  offsetSpans: number;
  halfSpans: number;
}

interface BellFit {
  alongSpans: number;
  offsetSpans: number;
  alongAxisSpans: number;
  acrossAxisSpans: number;
}

// Least squares h² = c0 + c1·a + c2·a² over the chords (3×3 normal
// equations, Gaussian elimination). Null on a singular system.
const fitChordParabola = (
  chords: readonly BellChord[],
): [number, number, number] | null => {
  let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0;
  for (const chord of chords) {
    const a = chord.alongSpans;
    const y = chord.halfSpans * chord.halfSpans;
    const a2 = a * a;
    s0 += 1; s1 += a; s2 += a2; s3 += a2 * a; s4 += a2 * a2;
    t0 += y; t1 += y * a; t2 += y * a2;
  }
  const matrix = [
    [s0, s1, s2, t0],
    [s1, s2, s3, t1],
    [s2, s3, s4, t2],
  ];
  for (let pivot = 0; pivot < 3; pivot++) {
    let bestRow = pivot;
    for (let row = pivot + 1; row < 3; row++) {
      if (Math.abs(matrix[row]?.[pivot] ?? 0) >
          Math.abs(matrix[bestRow]?.[pivot] ?? 0)) {
        bestRow = row;
      }
    }
    const pivotRow = matrix[bestRow];
    const currentRow = matrix[pivot];
    if (!pivotRow || !currentRow) return null;
    if (bestRow !== pivot) {
      matrix[bestRow] = currentRow;
      matrix[pivot] = pivotRow;
    }
    const head = matrix[pivot]?.[pivot] ?? 0;
    if (Math.abs(head) < 1e-12) return null;
    for (let row = pivot + 1; row < 3; row++) {
      const target = matrix[row];
      if (!target) continue;
      const factor = (target[pivot] ?? 0) / head;
      for (let column = pivot; column < 4; column++) {
        target[column] = (target[column] ?? 0) -
          factor * (matrix[pivot]?.[column] ?? 0);
      }
    }
  }
  const c2 = (matrix[2]?.[3] ?? 0) / (matrix[2]?.[2] ?? 1);
  const c1 = ((matrix[1]?.[3] ?? 0) - (matrix[1]?.[2] ?? 0) * c2) /
    (matrix[1]?.[1] ?? 1);
  const c0 = ((matrix[0]?.[3] ?? 0) - (matrix[0]?.[1] ?? 0) * c1 -
    (matrix[0]?.[2] ?? 0) * c2) / (matrix[0]?.[0] ?? 1);
  return [c0, c1, c2];
};

// The horn line detector, pure: feed it the frame's luminance grid and the
// geometric probe; it finds the strongest supported ray in the fan and
// reports the tracked angle from the geometric aim.
const RAY_COUNT =
  Math.round((2 * LINE_FAN_RADIANS) / LINE_FAN_STEP_RADIANS) + 1;

export class HornLineDetector {
  private lastTimestampMs = Number.NEGATIVE_INFINITY;
  private lastSeenMs = Number.NEGATIVE_INFINITY;
  private lastAimAngle = Number.NaN;
  // The appearance templates: one learned normalized profile per station
  // index along the tracked horn (see LINE_TEMPLATE_BLEND).
  private profileTemplates: (Float64Array | null)[] = [];
  seen = false;
  angleOffset = 0;
  lengthSpans = 0;
  bellSeen = false;
  bellAlongSpans = 0;
  bellOffsetSpans = 0;
  bellWidthSpans = 0;
  tubes: readonly HornTube[] = [];

  update(grid: LuminanceGrid, probe: GridProbe, timestampMs: number): HornLineFit {
    const gap = Number.isFinite(this.lastTimestampMs)
      ? timestampMs - this.lastTimestampMs : Infinity;
    this.lastTimestampMs = timestampMs;
    if (gap > LINE_RESET_GAP_MS) {
      this.seen = false;
      this.angleOffset = 0;
      this.lengthSpans = 0;
      this.lastSeenMs = Number.NEGATIVE_INFINITY;
      this.lastAimAngle = Number.NaN;
      this.profileTemplates = [];
    }
    // THE LOCK IS ON THE IMAGE LINE, NOT THE AIM: the tracked angle is an
    // offset from the geometric aim, so when the aim itself moves (hand
    // jitter wobbling the mouth→grip direction) the offset REBASES to keep
    // the absolute tracked direction — aim jitter cannot shake the drawn
    // horn, while the real line stays exactly where it was measured.
    const aimAngle = Math.atan2(probe.aimY, probe.aimX);
    if (Number.isFinite(this.lastAimAngle)) {
      let aimDelta = this.lastAimAngle - aimAngle;
      if (aimDelta > Math.PI) aimDelta -= 2 * Math.PI;
      if (aimDelta < -Math.PI) aimDelta += 2 * Math.PI;
      this.angleOffset += aimDelta;
    }
    this.lastAimAngle = aimAngle;
    // The bell and the tube bundle are per-frame measurements: re-seen (or
    // not) every update.
    this.bellSeen = false;
    this.tubes = [];
    let best: RayRun | null = null;
    let bestAngle = 0;
    let bestScore = -Infinity;
    let bestLine: OffsetLine | null = null;
    // IMPOSSIBLE JUMPS NEVER COMPETE: while a fit is live, the horn can
    // only have moved as far as its sweep rate allows since the line was
    // last measured — candidates beyond that budget are some OTHER line.
    // The budget grows while undetected (the last known fit in use), so a
    // horn that genuinely moved far is re-acquired, sweeping; with no live
    // fit the whole fan competes.
    const jumpBudget = this.seen
      ? LINE_MAX_JUMP_RADIANS + LINE_JUMP_RADIANS_PER_SECOND *
        Math.max(0, timestampMs - this.lastSeenMs) / 1000
      : Infinity;
    if (probe.spanPixels > 1e-6) {
      const handOffX = probe.handsX.map(x => x - probe.mouthX);
      const handOffY = probe.handsY.map(y => y - probe.mouthY);
      const handHold = probe.spanPixels * LINE_HAND_HOLD_SPANS;
      // THE HANDS SIT AT THE GRIP'S DISTANCE: between these bounds along
      // the ray — a trumpet is held around its valve block, so a hand at
      // the lips or out at the bell's distance admits no ray.
      const handNear =
        probe.lengthSpans * LINE_HAND_MIN_FRACTION * probe.spanPixels;
      const handFar =
        probe.lengthSpans * LINE_HAND_MAX_FRACTION * probe.spanPixels;
      for (let ray = 0; ray < RAY_COUNT; ray++) {
        const angle = -LINE_FAN_RADIANS + ray * LINE_FAN_STEP_RADIANS;
        if (Math.abs(angle - this.angleOffset) > jumpBudget) continue;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const rayX = probe.aimX * cos - probe.aimY * sin;
        const rayY = probe.aimX * sin + probe.aimY * cos;
        // THE HORN RUNS MOUTH → GRIP → BELL: a ray whose line misses every
        // tracked hand part AT THE GRIP'S DISTANCE is not the horn, however
        // long a line lies under it. The NEAREST qualifying on-ray hand
        // part is kept: the detected line must reach it (below)...
        let handAlongSpans = Infinity;
        for (let hand = 0; hand < handOffX.length; hand++) {
          const offX = handOffX[hand] ?? 0;
          const offY = handOffY[hand] ?? 0;
          const along = offX * rayX + offY * rayY;
          if (along < handNear || along > handFar) continue;
          if (Math.abs(offX * rayY - offY * rayX) <= handHold) {
            const alongSpans = along / probe.spanPixels;
            if (alongSpans < handAlongSpans) handAlongSpans = alongSpans;
          }
        }
        if (!Number.isFinite(handAlongSpans)) continue;
        // ...AND IS NOT AN ARM: a forearm is itself a straight line
        // through a hand, so rays aligned with one are out.
        let isArm = false;
        for (let arm = 0; arm < probe.armsX.length; arm++) {
          if (Math.abs(rayX * (probe.armsX[arm] ?? 0) +
              rayY * (probe.armsY[arm] ?? 0)) > LINE_ARM_ALIGN_LIMIT) {
            isArm = true;
            break;
          }
        }
        if (isArm) continue;
        const run = this.probeRay(grid, probe, rayX, rayY);
        // Too short to be the horn at all: a stub never competes, so it
        // can neither win nor shadow a qualifying line.
        if (run.count < LINE_MIN_STATIONS) continue;
        // THE LINE PASSES THROUGH THE HAND: a supported run that stops
        // short of every hand part on its ray is a background segment that
        // merely POINTS AT a hand. The horn is gripped, so its line reaches
        // the hand — with one station of slack, because the gripping hand
        // itself occludes the tube at its own station.
        if (run.reachSpans + LINE_STATION_SPANS + 1e-9 < handAlongSpans) {
          continue;
        }
        // The LOCK HOLDS: a candidate pays for its distance from the
        // currently tracked angle, for OFF-CENTER bands (the ray down the
        // real line beats its neighbours skimming it), and for CROOKEDNESS
        // (stitched clutter scatters off its own robust line) — and earns
        // the appearance bonus for matching the learned horn.
        const line = offsetLine(run.stations);
        const appearance = run.templateCount > 0
          ? LINE_TEMPLATE_COST *
            Math.max(0, run.templateSum / run.templateCount)
          : 0;
        const score = run.support -
          LINE_SWITCH_COST * Math.abs(angle - this.angleOffset) -
          LINE_CENTER_COST * (run.offsetSpans / run.count) -
          LINE_STRAIGHT_COST * line.residual +
          appearance;
        // DIRECTLY CONNECTED LINES WIN: the horn touches the lips, so a ray
        // whose run starts at the first station always beats one only
        // picked up farther out, however long — score, lock, and centering
        // decide only within a tier.
        const wins = best === null || run.connected !== best.connected
          ? best === null || run.connected
          : score > bestScore ||
            (score === bestScore && run.contrast > best.contrast);
        if (wins) {
          best = run;
          bestAngle = angle;
          bestScore = score;
          bestLine = line;
        }
      }
    }
    if (best && best.count >= LINE_MIN_STATIONS) {
      this.seen = true;
      this.lastSeenMs = timestampMs;
      // REGRESSION REFINEMENT: the fan is quantized, but the winning run's
      // stations MEASURED where the line lies — the Theil–Sen slope of
      // their offsets along the ray IS the angle between the ray and the
      // real line (robust to an outlier station), so the tracked angle
      // settles on the line itself, not on the nearest fan step.
      const refined = bestAngle + Math.max(-LINE_FAN_STEP_RADIANS,
        Math.min(LINE_FAN_STEP_RADIANS, Math.atan(bestLine?.slope ?? 0)));
      // Smoothed AND slew-limited: even an earned switch sweeps across the
      // image, it never teleports.
      const step = (refined - this.angleOffset) * LINE_ANGLE_BLEND;
      this.angleOffset += Math.max(-LINE_MAX_STEP_RADIANS,
        Math.min(LINE_MAX_STEP_RADIANS, step));
      this.lengthSpans = best.reachSpans;
      // THE APPEARANCE LOCK LEARNS: the winner's supported stations teach
      // the per-station templates with a slow blend, so candidates are
      // judged against how the horn actually LOOKS.
      for (const station of best.stations) {
        const existing = this.profileTemplates[station.index];
        if (existing && existing.length === station.normalized.length) {
          for (let bin = 0; bin < existing.length; bin++) {
            existing[bin] = (existing[bin] ?? 0) +
              ((station.normalized[bin] ?? 0) - (existing[bin] ?? 0)) *
              LINE_TEMPLATE_BLEND;
          }
        } else {
          this.profileTemplates[station.index] =
            Float64Array.from(station.normalized);
        }
      }
      this.measureBell(grid, probe, best);
      // The tube bundle rides the FINAL corrected line: the bell pull has
      // already nudged the angle when it fired.
      this.measureTubes(grid, probe, best);
    } else if (this.seen && timestampMs - this.lastSeenMs <= LINE_HOLD_MS) {
      // The horn is a physical object — undetected is not gone: the LAST
      // KNOWN fit stays in use (seen, angle, length; the bell stays a
      // per-frame measurement) while the jump budget grows so a horn that
      // really moved is re-acquired; only a long absence starts the decay.
    } else {
      this.seen = false;
      this.angleOffset *= 1 - LINE_UNSEEN_DECAY;
    }
    return {
      seen: this.seen,
      angleOffset: this.angleOffset,
      lengthSpans: this.lengthSpans,
      bellSeen: this.bellSeen,
      bellAlongSpans: this.bellAlongSpans,
      bellOffsetSpans: this.bellOffsetSpans,
      bellWidthSpans: this.bellWidthSpans,
      tubes: this.tubes,
    };
  }

  // THE BELL: slices across the tracked line straddling the trumpet's
  // fixed length, each MEASURING its polarity-consistent chord (full width
  // at half maximum); the chords must fit an ellipse (one outlier
  // trimmed), and the fitted rim must be CONFIRMED by image gradients.
  // Only then does the bell's centre pull the tracked angle, step-bounded,
  // and ride the fit for the overlay to show.
  private measureBell(grid: LuminanceGrid, probe: GridProbe, best: RayRun): void {
    if (best.reachSpans <= 1e-6) return;
    const half = (LINE_BELL_SLICES - 1) / 2;
    // THE TUBE MUST LEAD TO THE BELL: the slices hunt at the trumpet's
    // FIXED length (the bell's one possible place — the tube stations
    // themselves stop short of the bell, whose flare is far wider than any
    // tube template), so the detected tube must reach at least to where
    // the search begins. A short line's far ellipse is not its bell.
    if (best.reachSpans < probe.lengthSpans -
        LINE_BELL_LENGTH_TOLERANCE_SPANS - half * LINE_BELL_SLICE_SPANS) {
      return;
    }
    const trackedCos = Math.cos(this.angleOffset);
    const trackedSin = Math.sin(this.angleOffset);
    const rayX = probe.aimX * trackedCos - probe.aimY * trackedSin;
    const rayY = probe.aimX * trackedSin + probe.aimY * trackedCos;
    const polarity = best.polarity >= 0 ? 1 : -1;
    const chords: BellChord[] = [];
    for (let slice = -half; slice <= half; slice++) {
      // THE BELL SITS AT THE TRUMPET'S FIXED LENGTH: the slices straddle
      // the probe's fixed lengthSpans — 24 inches from the mouth — because
      // a wide ellipse anywhere else is some other object, never this
      // trumpet's bell (the length gate below trims the outermost slices).
      const along = probe.lengthSpans + slice * LINE_BELL_SLICE_SPANS;
      if (along <= LINE_FIRST_STATION_SPANS) continue;
      if (Math.abs(along - probe.lengthSpans) >
          LINE_BELL_LENGTH_TOLERANCE_SPANS) {
        continue;
      }
      const band = this.bellChord(grid, probe,
        probe.mouthX + rayX * along * probe.spanPixels,
        probe.mouthY + rayY * along * probe.spanPixels,
        rayX, rayY, -rayY, rayX, polarity);
      if (!band) continue;
      chords.push({
        alongSpans: along,
        offsetSpans: band.offsetSpans,
        halfSpans: band.widthSpans / 2,
      });
    }
    if (chords.length < LINE_BELL_MIN_SLICES) return;
    // Fit, trim the single worst chord if the fit fails, fit again: one
    // outlier slice (a sleeve, a wall highlight) cannot set the bell.
    let fit = this.validateBellFit(chords, probe);
    if (!fit && chords.length > LINE_BELL_MIN_SLICES) {
      const coefficients = fitChordParabola(chords);
      let worst = 0;
      let worstError = -Infinity;
      const centre = median(chords.map(chord => chord.offsetSpans));
      for (let index = 0; index < chords.length; index++) {
        const chord = chords[index];
        if (!chord) continue;
        const h2 = chord.halfSpans * chord.halfSpans;
        const error = coefficients
          ? Math.abs(h2 - ((coefficients[0] ?? 0) +
              (coefficients[1] ?? 0) * chord.alongSpans +
              (coefficients[2] ?? 0) * chord.alongSpans * chord.alongSpans))
          : Math.abs(chord.offsetSpans - centre);
        if (error > worstError) {
          worstError = error;
          worst = index;
        }
      }
      const trimmed = chords.filter((_, index) => index !== worst);
      if (trimmed.length >= LINE_BELL_MIN_SLICES) {
        fit = this.validateBellFit(trimmed, probe);
      }
    }
    if (!fit) return;
    // THE RIM CONFIRMS IN THE IMAGE: the radial gradient must agree around
    // the fitted rim — consistently inward (a bright bell) or outward (a
    // dark backlit one). A wide blob with no rim never confirms.
    if (this.bellRimScore(grid, probe, rayX, rayY, fit) <
        LINE_BELL_RIM_LEVELS * (grid.channels === 4 ? 3 : 1)) {
      return;
    }
    const correction =
      LINE_BELL_BLEND * Math.atan2(fit.offsetSpans, fit.alongSpans);
    const applied = Math.max(-LINE_MAX_STEP_RADIANS,
      Math.min(LINE_MAX_STEP_RADIANS, correction));
    this.angleOffset += applied;
    // The measured bell, rebased onto the corrected line (the nudge
    // rotated the line toward it), for the overlay to show.
    this.bellSeen = true;
    this.bellAlongSpans = fit.alongSpans;
    this.bellOffsetSpans = fit.offsetSpans - applied * fit.alongSpans;
    this.bellWidthSpans = fit.acrossAxisSpans * 2;
  }

  // The chords' parabola, solved and GATED: downward curvature (a constant-
  // width bar fits no ellipse), a bell-plausible along semi-axis, the
  // diameter within the bell bounds, the vertex at the trumpet's fixed
  // length, residuals within tolerance, and collinear midpoints.
  private validateBellFit(
    chords: readonly BellChord[], probe: GridProbe,
  ): BellFit | null {
    const coefficients = fitChordParabola(chords);
    if (!coefficients) return null;
    const [c0, c1, c2] = coefficients;
    if (!(c2 < -1e-6)) return null;
    const alongSpans = -c1 / (2 * c2);
    const acrossSquared = c0 - c2 * alongSpans * alongSpans;
    if (!(acrossSquared > 0)) return null;
    const acrossAxisSpans = Math.sqrt(acrossSquared);
    const alongAxisSpans = Math.sqrt(-acrossSquared / c2);
    if (acrossAxisSpans * 2 < LINE_BELL_MIN_WIDTH_SPANS ||
        acrossAxisSpans * 2 > LINE_BELL_MAX_WIDTH_SPANS ||
        alongAxisSpans < LINE_BELL_MIN_AXIS_SPANS ||
        alongAxisSpans > LINE_BELL_MAX_AXIS_SPANS ||
        Math.abs(alongSpans - probe.lengthSpans) >
          LINE_BELL_LENGTH_TOLERANCE_SPANS) {
      return null;
    }
    const tolerance = LINE_BELL_FIT_TOLERANCE * acrossSquared;
    for (const chord of chords) {
      const h2 = chord.halfSpans * chord.halfSpans;
      const fitted = c0 + c1 * chord.alongSpans +
        c2 * chord.alongSpans * chord.alongSpans;
      if (Math.abs(h2 - fitted) > tolerance) return null;
    }
    const offsetSpans = median(chords.map(chord => chord.offsetSpans));
    if (Math.abs(offsetSpans) > LINE_BELL_MAX_OFFSET_SPANS) return null;
    for (const chord of chords) {
      if (Math.abs(chord.offsetSpans - offsetSpans) >
          LINE_BELL_MIDPOINT_TOLERANCE_SPANS) {
        return null;
      }
    }
    return { alongSpans, offsetSpans, alongAxisSpans, acrossAxisSpans };
  }

  // The rim's gradient agreement: the mean SIGNED alignment of the image
  // gradient with the rim's outward normal around the fitted ellipse, in
  // raw luminance levels per pixel — large when one consistent rim
  // surrounds the fit (inward for a bright bell, outward for a dark one),
  // near zero over texture or a rimless blob.
  private bellRimScore(
    grid: LuminanceGrid, probe: GridProbe, rayX: number, rayY: number,
    fit: BellFit,
  ): number {
    const samples = 16;
    const perpX = -rayY;
    const perpY = rayX;
    let sum = 0;
    for (let sample = 0; sample < samples; sample++) {
      const theta = (sample / samples) * Math.PI * 2;
      const along = fit.alongSpans + fit.alongAxisSpans * Math.cos(theta);
      const across = fit.offsetSpans + fit.acrossAxisSpans * Math.sin(theta);
      const x = probe.mouthX + (rayX * along + perpX * across) * probe.spanPixels;
      const y = probe.mouthY + (rayY * along + perpY * across) * probe.spanPixels;
      const gradientX =
        (sampleBilinear(grid, x + 1, y) - sampleBilinear(grid, x - 1, y)) / 2;
      const gradientY =
        (sampleBilinear(grid, x, y + 1) - sampleBilinear(grid, x, y - 1)) / 2;
      // The outward normal of the axis-aligned ellipse at this sample.
      let normalX = (rayX * Math.cos(theta)) / fit.alongAxisSpans +
        (perpX * Math.sin(theta)) / fit.acrossAxisSpans;
      let normalY = (rayY * Math.cos(theta)) / fit.alongAxisSpans +
        (perpY * Math.sin(theta)) / fit.acrossAxisSpans;
      const length = Math.hypot(normalX, normalY);
      if (length < 1e-9) continue;
      normalX /= length;
      normalY /= length;
      sum += gradientX * normalX + gradientY * normalY;
    }
    return Math.abs(sum) / samples;
  }

  // THE TUBES OF THE TRUMPET EMANATING FROM THE MOUTH: a trumpet is a
  // BUNDLE of parallel tubes — the leadpipe from the lips, the
  // tuning-slide return, the bell tube — so stations marching along the
  // FINAL corrected line (the same along positions as the ray probe, the
  // same head gate) each measure one WIDE across-profile and extract ALL
  // tube-like bands IN THE RUN'S POLARITY (one instrument, one finish: a
  // bright horn has bright tubes, a silhouette dark ones — the background
  // GAPS between the tubes, which read as bands of the opposite polarity
  // with both edges, are not tubes, and neither are the matched filter's
  // opposite-sign sidelobes); the bands LINK across stations exactly like
  // the main run (offset continuity, misses forgiven up to the limit), and
  // a linked run is a TUBE when it supports enough stations and its
  // offsets lie on their own robust line. The strongest few are reported,
  // sorted across the line — the leadpipe among them at offset near zero.
  // A per-frame measurement like the bell.
  private measureTubes(
    grid: LuminanceGrid, probe: GridProbe, best: RayRun,
  ): void {
    const trackedCos = Math.cos(this.angleOffset);
    const trackedSin = Math.sin(this.angleOffset);
    const rayX = probe.aimX * trackedCos - probe.aimY * trackedSin;
    const rayY = probe.aimX * trackedSin + probe.aimY * trackedCos;
    const acrossX = -rayY;
    const acrossY = rayX;
    const polarity = best.polarity >= 0 ? 1 : -1;
    const headClear = probe.spanPixels * LINE_HEAD_CLEAR_SPANS;
    const voteCap = LINE_VOTE_CAP * LINE_MIN_CONTRAST;
    interface TubeRun {
      stations: { alongSpans: number; offsetSpans: number }[];
      lastOffsetSpans: number;
      misses: number;
      support: number;
    }
    const open: TubeRun[] = [];
    const ended: TubeRun[] = [];
    for (let spans = LINE_FIRST_STATION_SPANS;
         spans <= probe.lengthSpans + 1e-9; spans += LINE_STATION_SPANS) {
      const centerX = probe.mouthX + rayX * spans * probe.spanPixels;
      const centerY = probe.mouthY + rayY * spans * probe.spanPixels;
      // The same head gate as the rays: a station inside the head's
      // silhouette ends the march — tubes behind the head are background.
      if (probe.headX !== undefined && probe.headY !== undefined) {
        const headDx = centerX - probe.headX;
        const headDy = centerY - probe.headY;
        if (headDx * headDx + headDy * headDy < headClear * headClear) break;
      }
      const bands = this.stationBands(
        grid, probe, centerX, centerY, rayX, rayY, acrossX, acrossY, polarity);
      // Strongest bands claim their runs first (stationBands returns them
      // response-descending); each run extends at most once per station.
      const taken = new Set<TubeRun>();
      for (const band of bands) {
        let nearest: TubeRun | null = null;
        let nearestGap = Infinity;
        for (const run of open) {
          if (taken.has(run)) continue;
          const gap = Math.abs(band.offsetSpans - run.lastOffsetSpans);
          // A forgiven miss widens the link gate linearly: an unmeasured
          // tube drifts a little per station, it never teleports.
          if (gap > LINE_LINK_OFFSET_SPANS * (run.misses + 1)) continue;
          if (gap < nearestGap) {
            nearestGap = gap;
            nearest = run;
          }
        }
        if (nearest) {
          taken.add(nearest);
          nearest.stations.push(
            { alongSpans: spans, offsetSpans: band.offsetSpans });
          nearest.lastOffsetSpans = band.offsetSpans;
          nearest.misses = 0;
          nearest.support += Math.min(band.response, voteCap) / voteCap;
        } else {
          const run: TubeRun = {
            stations: [{ alongSpans: spans, offsetSpans: band.offsetSpans }],
            lastOffsetSpans: band.offsetSpans,
            misses: 0,
            support: Math.min(band.response, voteCap) / voteCap,
          };
          open.push(run);
          taken.add(run);
        }
      }
      for (let index = open.length - 1; index >= 0; index--) {
        const run = open[index];
        if (!run || taken.has(run)) continue;
        if (++run.misses >= LINE_MISS_LIMIT) {
          open.splice(index, 1);
          ended.push(run);
        }
      }
    }
    ended.push(...open);
    const measured: { tube: HornTube; support: number }[] = [];
    for (const run of ended) {
      if (run.stations.length < LINE_TUBES_MIN_STATIONS) continue;
      // A real tube is straight: its offsets lie on their own robust line
      // (the endpoints are read off that line, not off two noisy
      // stations); stitched clutter scatters and is rejected.
      const line = offsetLine(run.stations);
      if (line.residual > LINE_TUBES_STRAIGHT_SPANS) continue;
      const first = run.stations[0];
      const last = run.stations[run.stations.length - 1];
      if (!first || !last) continue;
      measured.push({
        support: run.support,
        tube: {
          startSpans: first.alongSpans,
          startOffsetSpans: line.intercept + line.slope * first.alongSpans,
          endSpans: last.alongSpans,
          endOffsetSpans: line.intercept + line.slope * last.alongSpans,
        },
      });
    }
    measured.sort((a, b) => b.support - a.support);
    this.tubes = measured.slice(0, LINE_TUBES_MAX)
      .map(entry => entry.tube)
      .sort((a, b) => (a.startOffsetSpans + a.endOffsetSpans) -
        (b.startOffsetSpans + b.endOffsetSpans));
  }

  // One tube-scan station: a WIDE across-profile (the main profile's bin
  // size, so the matched templates stay calibrated) measured once, then
  // EVERY qualifying band in it — the same matched filter, contrast, and
  // absolute floors as the ray stations, in the RUN'S polarity only — kept
  // strongest-first under non-maximum suppression, so one physical tube
  // reports one band. Offsets are sub-bin refined, in ear spans across the
  // line.
  private stationBands(
    grid: LuminanceGrid, probe: GridProbe, centerX: number, centerY: number,
    rayX: number, rayY: number, acrossX: number, acrossY: number,
    polarity: number,
  ): { offsetSpans: number; response: number }[] {
    const bins = LINE_TUBES_PROFILE_BINS;
    const centerBin = (bins - 1) / 2;
    const profile = acrossProfile(grid, probe, centerX, centerY,
      rayX, rayY, acrossX, acrossY, bins, LINE_BIN_SPANS);
    if (!profile) return [];
    const channels = grid.channels === 4 ? 3 : 1;
    const { deviation } = profileDeviation(profile);
    if (deviation < LINE_MIN_DEVIATION_LEVELS * channels) return [];
    const bandFloor = LINE_MIN_BAND_LEVELS * channels;
    const edgeFloor = LINE_MIN_EDGE_LEVELS * channels;
    const candidates: { center: number; response: number;
      template: TubeTemplate }[] = [];
    for (const template of TUBE_TEMPLATES) {
      const low = template.marginBins;
      const high = bins - 1 - template.marginBins;
      for (let center = low; center <= high + 1e-9; center += 0.5) {
        const response = polarity *
          templateRaw(profile, template, center) / deviation;
        if (response < LINE_MIN_CONTRAST) continue;
        if (response * deviation < bandFloor) continue;
        if (!bandEdges(profile, template, center, polarity, edgeFloor)) {
          continue;
        }
        candidates.push({ center, response, template });
      }
    }
    candidates.sort((a, b) => b.response - a.response);
    const separationBins =
      LINE_TUBES_MIN_SEPARATION_SPANS / LINE_BIN_SPANS;
    const accepted: { center: number; offsetSpans: number;
      response: number }[] = [];
    for (const candidate of candidates) {
      if (accepted.some(band =>
          Math.abs(band.center - candidate.center) < separationBins)) {
        continue;
      }
      const refined = refineBandCenter(profile, candidate.template,
        candidate.center, candidate.response, polarity, deviation);
      accepted.push({
        center: candidate.center,
        offsetSpans: (refined - centerBin) * LINE_BIN_SPANS,
        response: candidate.response,
      });
    }
    return accepted;
  }

  // One candidate ray: stations march from the mouth toward the horn's far
  // end; a station supports the ray when a matched tube ridge sits under
  // it — linked to the previous station's offset and polarity.
  private probeRay(
    grid: LuminanceGrid, probe: GridProbe, rayX: number, rayY: number,
  ): RayRun {
    const acrossX = -rayY;
    const acrossY = rayX;
    const run: RayRun = {
      count: 0, support: 0, contrast: 0, offsetSpans: 0, reachSpans: 0,
      polarity: 0, connected: false, templateSum: 0, templateCount: 0,
      stations: [],
    };
    const headClear = probe.spanPixels * LINE_HEAD_CLEAR_SPANS;
    const voteCap = LINE_VOTE_CAP * LINE_MIN_CONTRAST;
    let misses = 0;
    let link: { offsetSpans: number; polarity: number } | null = null;
    let stationIndex = -1;
    for (let spans = LINE_FIRST_STATION_SPANS;
         spans <= probe.lengthSpans + 1e-9; spans += LINE_STATION_SPANS) {
      stationIndex++;
      const centerX = probe.mouthX + rayX * spans * probe.spanPixels;
      const centerY = probe.mouthY + rayY * spans * probe.spanPixels;
      // A station inside the head ends the ray: the straight path from the
      // lips has crossed the head's silhouette, so everything farther out
      // is BEHIND THE HEAD — background, never the horn.
      if (probe.headX !== undefined && probe.headY !== undefined) {
        const headDx = centerX - probe.headX;
        const headDy = centerY - probe.headY;
        if (headDx * headDx + headDy * headDy < headClear * headClear) break;
      }
      const hit = this.stationRidge(
        grid, probe, centerX, centerY, rayX, rayY, acrossX, acrossY, link);
      if (hit) {
        if (spans === LINE_FIRST_STATION_SPANS) run.connected = true;
        run.count++;
        run.support += Math.min(hit.response, voteCap) / voteCap;
        run.contrast += hit.response;
        run.offsetSpans += Math.abs(hit.offsetSpans);
        run.reachSpans = spans;
        run.polarity += hit.polarity;
        const template = this.profileTemplates[stationIndex];
        if (template && template.length === hit.normalized.length) {
          let dot = 0;
          let normA = 0;
          let normB = 0;
          for (let bin = 0; bin < template.length; bin++) {
            const a = hit.normalized[bin] ?? 0;
            const b = template[bin] ?? 0;
            dot += a * b;
            normA += a * a;
            normB += b * b;
          }
          if (normA > 1e-9 && normB > 1e-9) {
            run.templateSum += dot / Math.sqrt(normA * normB);
            run.templateCount++;
          }
        }
        run.stations.push({
          alongSpans: spans,
          offsetSpans: hit.offsetSpans,
          index: stationIndex,
          normalized: hit.normalized,
        });
        link = { offsetSpans: hit.offsetSpans, polarity: hit.polarity };
        misses = 0;
      } else if (++misses >= LINE_MISS_LIMIT) {
        break;
      } else {
        // The gate re-opens after a miss: a genuine occlusion (or a
        // background change) should not lock the rest of the run to a
        // stale offset.
        link = null;
      }
    }
    return run;
  }

  // One station: a bilinear across-profile, averaged a little along the
  // ray, correlated with the matched tube templates — the strongest
  // ABSOLUTE response of either polarity near the ray wins, subject to the
  // raw floors (deviation, response, both edges) and the link gate.
  // Returns null when the station leaves the grid or nothing qualifies.
  private stationRidge(
    grid: LuminanceGrid, probe: GridProbe, centerX: number, centerY: number,
    rayX: number, rayY: number, acrossX: number, acrossY: number,
    link: { offsetSpans: number; polarity: number } | null,
  ): { response: number; offsetSpans: number; widthSpans: number;
       polarity: number; normalized: readonly number[] } | null {
    const bins = LINE_PROFILE_BINS;
    // The profile's center INDEX: bin b samples across (b − centerBin) bins
    // of the ray, so offsets convert through centerBin, never bins/2 (a
    // half-bin anchor error would bias every measured offset).
    const centerBin = (bins - 1) / 2;
    const profile = acrossProfile(grid, probe, centerX, centerY,
      rayX, rayY, acrossX, acrossY, bins, LINE_BIN_SPANS);
    if (!profile) return null;
    // FEATURELESS PATCHES SUPPORT NOTHING: the raw mean absolute deviation
    // (per channel) must clear the absolute floor BEFORE normalization —
    // otherwise dividing by a blank wall's own grain would rescale noise
    // into full-scale ridges.
    const channels = grid.channels === 4 ? 3 : 1;
    const { mean, deviation } = profileDeviation(profile);
    if (deviation < LINE_MIN_DEVIATION_LEVELS * channels) return null;
    const bandFloor = LINE_MIN_BAND_LEVELS * channels;
    const edgeFloor = LINE_MIN_EDGE_LEVELS * channels;
    const maxOffsetBins = LINE_MAX_OFFSET_SPANS / LINE_BIN_SPANS;
    // The link gate narrows the search onto the previous station's band.
    const linkLow = link
      ? centerBin + (link.offsetSpans - LINE_LINK_OFFSET_SPANS) / LINE_BIN_SPANS
      : -Infinity;
    const linkHigh = link
      ? centerBin + (link.offsetSpans + LINE_LINK_OFFSET_SPANS) / LINE_BIN_SPANS
      : Infinity;
    let bestResponse = 0;
    let bestCenter = 0;
    let bestTemplate: TubeTemplate | null = null;
    let bestPolarity = 0;
    for (const template of TUBE_TEMPLATES) {
      const low = Math.max(
        template.marginBins, centerBin - maxOffsetBins, linkLow);
      const high = Math.min(
        bins - 1 - template.marginBins, centerBin + maxOffsetBins, linkHigh);
      for (let center = low; center <= high + 1e-9; center += 0.5) {
        // The raw matched response; the template is zero-mean, so the
        // normalized response is the same sum over the normalized profile.
        const raw = templateRaw(profile, template, center);
        const response = raw / deviation;
        const magnitude = Math.abs(response);
        if (magnitude <= Math.max(bestResponse, LINE_MIN_CONTRAST - 1e-12)) {
          continue;
        }
        const polarity = response >= 0 ? 1 : -1;
        if (link && polarity !== link.polarity) continue;
        // The absolute floors: the raw response (a smooth gradient is not
        // a tube), and BOTH tube edges as opposing raw steps.
        if (Math.abs(raw) < bandFloor) continue;
        if (!bandEdges(profile, template, center, polarity, edgeFloor)) {
          continue;
        }
        bestResponse = magnitude;
        bestCenter = center;
        bestTemplate = template;
        bestPolarity = polarity;
      }
    }
    if (!bestTemplate || bestResponse < LINE_MIN_CONTRAST) return null;
    const refinedCenter = refineBandCenter(
      profile, bestTemplate, bestCenter, bestResponse, bestPolarity, deviation);
    const normalized = profile.map(value => (value - mean) / deviation);
    return {
      response: bestResponse,
      offsetSpans: (refinedCenter - centerBin) * LINE_BIN_SPANS,
      widthSpans: bestTemplate.widthSpans,
      polarity: bestPolarity,
      normalized,
    };
  }

  // One bell slice: the chord is MEASURED, never maximized — the strongest
  // in-range bin (in the run's polarity: a bright bell for a bright tube, a
  // dark one for a silhouette, heights measured from the window's MEDIAN —
  // the chord covers under half the window, so the median is background)
  // anchors the band, and its width is the FULL WIDTH AT HALF MAXIMUM with
  // the crossings interpolated between bins: a filled ellipse's chord
  // profile is a flat band, whose half-max width IS the chord — a wider
  // window cannot inflate it, and a band running past the window's edge is
  // unmeasurable and rejected. The band must still clear the absolute
  // floor and the normalized contrast, sit within the offset bound, and be
  // FILLED (its mean height a real fraction of its peak — two bridged
  // spikes are not a chord).
  private bellChord(
    grid: LuminanceGrid, probe: GridProbe, centerX: number, centerY: number,
    rayX: number, rayY: number, acrossX: number, acrossY: number,
    polarity: number,
  ): { contrast: number; offsetSpans: number; widthSpans: number } | null {
    const scan = BELL_SCAN;
    const bins = scan.bins;
    const centerBin = (bins - 1) / 2;
    const binSpans = scan.acrossSpans / bins;
    const profile = acrossProfile(grid, probe, centerX, centerY,
      rayX, rayY, acrossX, acrossY, bins, binSpans);
    if (!profile) return null;
    const channels = grid.channels === 4 ? 3 : 1;
    const { deviation } = profileDeviation(profile);
    if (deviation < LINE_MIN_DEVIATION_LEVELS * channels) return null;
    const baseline = median(profile);
    const heights = profile.map(value => polarity * (value - baseline));
    // The strongest bin whose chord could still center within the offset
    // bound anchors the band.
    const reachBins =
      (scan.maxOffsetSpans + scan.maxWidthSpans / 2) / binSpans;
    let peakBin = -1;
    let peak = 0;
    for (let bin = 0; bin < bins; bin++) {
      if (Math.abs(bin - centerBin) > reachBins) continue;
      const height = heights[bin] ?? 0;
      if (height > peak) {
        peak = height;
        peakBin = bin;
      }
    }
    if (peakBin < 0) return null;
    if (peak < LINE_MIN_BAND_LEVELS * channels) return null;
    if (peak / deviation < scan.minContrast) return null;
    const halfPeak = peak / 2;
    let left = peakBin;
    while (left > 0 && (heights[left - 1] ?? -Infinity) >= halfPeak) left--;
    let right = peakBin;
    while (right < bins - 1 && (heights[right + 1] ?? -Infinity) >= halfPeak) {
      right++;
    }
    // A band running past the window's edge cannot be measured as a chord.
    if (left === 0 || right === bins - 1) return null;
    const leftAbove = heights[left] ?? 0;
    const leftBelow = heights[left - 1] ?? 0;
    const leftEdge = leftAbove > leftBelow
      ? left - (leftAbove - halfPeak) / (leftAbove - leftBelow)
      : left - 0.5;
    const rightAbove = heights[right] ?? 0;
    const rightBelow = heights[right + 1] ?? 0;
    const rightEdge = rightAbove > rightBelow
      ? right + (rightAbove - halfPeak) / (rightAbove - rightBelow)
      : right + 0.5;
    const widthSpans = (rightEdge - leftEdge) * binSpans;
    if (widthSpans < scan.minWidthSpans || widthSpans > scan.maxWidthSpans) {
      return null;
    }
    const offsetSpans = ((leftEdge + rightEdge) / 2 - centerBin) * binSpans;
    if (Math.abs(offsetSpans) > scan.maxOffsetSpans) return null;
    // FILLED: the mean height across the half-max band must be a real
    // fraction of the peak.
    let sum = 0;
    for (let bin = left; bin <= right; bin++) sum += heights[bin] ?? 0;
    if (sum / (right - left + 1) < peak * scan.minFill) return null;
    return { contrast: peak / deviation, offsetSpans, widthSpans };
  }

  reset(): void {
    this.lastTimestampMs = Number.NEGATIVE_INFINITY;
    this.lastSeenMs = Number.NEGATIVE_INFINITY;
    this.lastAimAngle = Number.NaN;
    this.profileTemplates = [];
    this.seen = false;
    this.angleOffset = 0;
    this.lengthSpans = 0;
    this.bellSeen = false;
    this.bellAlongSpans = 0;
    this.bellOffsetSpans = 0;
    this.bellWidthSpans = 0;
    this.tubes = [];
  }
}

// The sampling wrapper: reads ONE downscaled frame per video frame (its
// RGBA bytes passed straight to the detector, which sums luminance only at
// the pixels it probes), maps the probe from scene convention into grid
// pixels (scene → image is toScenePoint's own inverse; the aim is
// angle-true, so its grid direction is the negated components scaled by
// the dimensions), gathers the HAND PARTS the horn must pass through (the
// probe's lifted grip plus every tracked arm's palm and
// wrist), the FOREARMS it must not be
// (elbow→wrist of each tracked arm), and the HEAD CENTRE it must not cross
// (the tracked face's ear midpoint), and feeds the pure detector. New
// video frames only.
export class HornLineTracker {
  private detector = new HornLineDetector();
  private canvas: HTMLCanvasElement | null = null;
  private context: CanvasRenderingContext2D | null = null;
  private lastVideoTime = -1;
  private lastFit: HornLineFit | null = null;

  update(
    video: HTMLVideoElement, probe: HornLineProbe | null,
    arms: readonly ArmPose[], face: FacePose | null, timestampMs: number,
  ): HornLineFit | null {
    if (!probe || video.videoWidth === 0 || video.readyState < 2) {
      this.lastFit = null;
      return null;
    }
    if (video.currentTime === this.lastVideoTime && this.lastFit) {
      return this.lastFit;
    }
    const gridWidth = Math.max(16,
      Math.round(GRID_HEIGHT * (video.videoWidth / video.videoHeight)));
    const context = this.ensureContext(gridWidth);
    const aimX = -probe.aim.x * gridWidth;
    const aimY = -probe.aim.y * GRID_HEIGHT;
    const aimLength = Math.hypot(aimX, aimY);
    if (!context || aimLength < 1e-6) {
      this.lastFit = null;
      return null;
    }
    this.lastVideoTime = video.currentTime;
    context.drawImage(video, 0, 0, gridWidth, GRID_HEIGHT);
    const data = context.getImageData(0, 0, gridWidth, GRID_HEIGHT).data;
    // The hand parts the horn must pass through, and the forearms it must
    // not be (coasted ghosts are predictions, not measurements).
    const handsX = [(0.5 - probe.grip.x) * gridWidth];
    const handsY = [(0.5 - probe.grip.y) * GRID_HEIGHT];
    const pushHandPart = (point: ScenePoint) => {
      handsX.push((0.5 - point.x) * gridWidth);
      handsY.push((0.5 - point.y) * GRID_HEIGHT);
    };
    const armsX: number[] = [];
    const armsY: number[] = [];
    for (const arm of arms) {
      if (arm.coasted) continue;
      pushHandPart(arm.palm);
      pushHandPart(arm.wrist);
      const forearmX = (arm.elbow.x - arm.wrist.x) * gridWidth;
      const forearmY = (arm.elbow.y - arm.wrist.y) * GRID_HEIGHT;
      const forearmLength = Math.hypot(forearmX, forearmY);
      if (forearmLength > 1e-6) {
        armsX.push(forearmX / forearmLength);
        armsY.push(forearmY / forearmLength);
      }
    }
    // The head centre the horn can never cross: lines behind the head are
    // background, so stations inside the head's silhouette end their ray.
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    let headX: number | undefined;
    let headY: number | undefined;
    if (rightEar && leftEar) {
      headX = (0.5 - (rightEar.x + leftEar.x) / 2) * gridWidth;
      headY = (0.5 - (rightEar.y + leftEar.y) / 2) * GRID_HEIGHT;
    }
    this.lastFit = this.detector.update(
      { data, width: gridWidth, height: GRID_HEIGHT, channels: 4 },
      {
        mouthX: (0.5 - probe.mouth.x) * gridWidth,
        mouthY: (0.5 - probe.mouth.y) * GRID_HEIGHT,
        handsX,
        handsY,
        aimX: aimX / aimLength,
        aimY: aimY / aimLength,
        armsX,
        armsY,
        spanPixels: probe.span * GRID_HEIGHT,
        lengthSpans: probe.lengthSpans,
        headX,
        headY,
      }, timestampMs);
    return this.lastFit;
  }

  private ensureContext(gridWidth: number): CanvasRenderingContext2D | null {
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.context = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (this.canvas.width !== gridWidth || this.canvas.height !== GRID_HEIGHT) {
      this.canvas.width = gridWidth;
      this.canvas.height = GRID_HEIGHT;
    }
    return this.context;
  }

  reset(): void {
    this.detector.reset();
    this.lastVideoTime = -1;
    this.lastFit = null;
  }
}
