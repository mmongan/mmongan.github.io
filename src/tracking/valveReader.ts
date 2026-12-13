// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE VALVE READER — the app's third narrow pixel measurement (the
// lead-pipe scan and the motion-energy gate are the others), built the
// same opposite way to the removed detectors: it never searches the frame
// — it reads ONLY inside the valve crop's already-located capture window
// (the square riding the mouth at the fixed seat distance), where the
// geometry says the three valves and the fingers on them must be. It
// ESTIMATES EACH VALVE'S POSITION AS THE DISTANCE FROM THE BUTTON TO THE
// CASING — the exposed VALVE STEM: the button rides its stem out of the
// casing's top cap, pressing swallows the stem into the casing, so the
// stem's visible length IS the button's distance from closed — MEASURED
// ABSOLUTELY EVERY FRAME, with no differential matching, no integration,
// and no self-taught travel extremes: nothing can drift, and a hand
// shifting on the pipe moves no reading. THE LANES: the three valve
// casings sit side by side along the pipe direction, a fixed spacing
// apart, valve 1 nearest the mouth. THE STEM SCAN: at each travel-axis
// offset above the pipe line (the travel axis is the pipe's
// perpendicular pointing screen-up — the buttons stick up out of the
// casing) the lane looks for the stem's THIN DARK RIDGE: the centre
// darker than BOTH side probes along the pipe — min-side contrast, so a
// one-sided edge (a finger's silhouette, a casing boundary) can never
// fake a stem — sought across a small lateral window, so a few pixels
// of geometric error never lose the stem. A STEM GROWS OUT OF THE CAP:
// of the contiguous stem-like runs, the LOWEST one touching the lane's
// CAP LINE is the exposed stem — the dark gaps BETWEEN FINGERS carry
// the same thin-ridge signature but float high above the casing, and
// they can never fake a stem. The accepted run's BOTTOM teaches the
// cap line (the casing top — rigid to the pipe the window is built
// around, so quasi-static in window coordinates: a first find snaps, a
// lower find re-snaps — the casing is never above a seen stem's foot —
// and the rest blends slowly), its TOP is the button's underside, and
// the reading is the distance from that top to the learned cap. A
// frame with NO run at the cap right after measurements means the
// button is PRESSED HOME (the stem swallowed — whatever finger gaps
// still hover above): the lane reads ZERO, for up to STEM_HOLD_FRAMES,
// before standing down to null — a horn gone from the window fades
// out instead of reading pressed forever — and without a learned cap
// a bare window reads null from the start.
// `fraction` scales the distance by the fixed real stroke
// (VALVE_STROKE_EAR_SPANS — a trumpet valve travels about 0.6 inch),
// and `fingerDrop` is THE RELATIVE DIFFERENCE IN FINGER HEIGHT ABOVE
// THE CAP: each finger rides its button, and every button stands a
// fixed cap height above its measured stem, so the lanes' stem
// differences ARE the fingers' relative heights — the HIGHEST measured
// finger is the reference and each measured lane carries its drop
// below it, null unless at least two lanes measured this frame.
// Deliberately NO direct finger-pixel measurement and NO skin model:
// luma features on the fingers (underside edges, profile alignment,
// skin-mass centroids) were prototyped against real footage and track
// finger curl and shadow, not the small press stroke — and a skin-COLOR
// feature besides reads darker skin and shadow thinner than pale skin
// in bright light, and a brass horn as skin, so the reader must not
// stand on one. The stems alone carry the fingers.
// A window jump (the crop clamped, the seat swung) forgets the cap
// lines: the geometry they were measured in has moved. reset() forgets
// everything (camera stop). On-device like everything else: the window
// is read into a private canvas and never leaves the page — and the
// PURE CORE (read()) takes a bare luma window, so checks and offline
// clip analysis drive the identical estimator with no canvas at all.

// The captured window is read downscaled to this square.
export const VALVE_READ_PIXELS = 128;
// Valve casing spacing along the pipe, on the ear ruler (about 0.88
// inch on a trumpet); valve 1 sits nearest the mouth.
export const VALVE_SPACING_EAR_SPANS = 0.16;
// The stem search band, as travel-axis offsets above the pipe line
// through the lane centre: from just above the pipe to past the
// highest button (cap line plus a full stroke plus slack).
export const STEM_BAND_FROM_EAR_SPANS = 0.02;
export const STEM_BAND_TO_EAR_SPANS = 0.34;
export const STEM_STEP_EAR_SPANS = 0.02;
// The stem's ridge probes sit this far either side of the lane centre
// ALONG THE PIPE: a stem is thinner than this, a button or cap wider —
// so the stem reads dark against both probes and the masses read flat.
export const STEM_PROBE_EAR_SPANS = 0.05;
// Each sample seeks the stem laterally this far either side of the
// lane's nominal centreline (along the pipe): the lane geometry is only
// as exact as the crop's direction, and a stem missed by two pixels is
// a stem lost.
export const STEM_SEEK_EAR_SPANS = 0.04;
// A sample is stem-like only when the centre sits at least this much
// luma below BOTH side probes (min-side contrast: edges never qualify).
export const STEM_CONTRAST_LUMA = 12;
// A run shorter than this many samples is noise, not a stem.
export const MIN_STEM_SAMPLES = 2;
// The cap line (the casing top) is quasi-static in window coordinates:
// a first find snaps, then each run bottom blends in by this fraction.
export const CAP_BLEND = 0.1;
// A run counts as the stem only when its bottom lies within this reach
// of the learned cap line: a stem grows out of the cap, and a thin
// dark gap between fingers floats far above it.
export const CAP_TOLERANCE_EAR_SPANS = 0.06;
// A real trumpet valve's full stroke, on the ear ruler (about 0.6
// inch): the fixed scale between the measured distance and `fraction`.
export const VALVE_STROKE_EAR_SPANS = 0.11;
// A lane whose stem has vanished reads PRESSED (zero) for this many
// frames — a held note keeps reading — before standing down to null:
// a horn gone from the window fades out instead of reading pressed.
export const STEM_HOLD_FRAMES = 150;
// A window jump larger than this fraction of its side between scans
// (the crop clamped, the seat swung) forgets the cap lines: the next
// frames measure fresh geometry instead of a stale cap.
export const WINDOW_JUMP_FRACTION = 0.1;

// One valve's estimate. `distanceFromClosed`: the measured distance
// from the button to the casing — the exposed stem — in EAR SPANS: 0
// pressed home, about 0.11 at rest; `fraction`: the same scaled by the
// fixed full stroke, 0 closed to 1 fully open. Both null while the
// lane has nothing to read. `fingerDrop`: the finger's drop below the
// HIGHEST measured finger this frame, in ear spans — the relative
// difference in finger height above the cap (the fixed button-cap
// height cancels between lanes): 0 for the highest finger itself,
// about a stroke for a valve pressed while another stands open; null
// unless this lane and at least one other measured this frame.
export interface ValveEstimate {
  distanceFromClosed: number | null;
  fraction: number | null;
  fingerDrop: number | null;
}

// One lane's state: the learned cap line (the casing top's travel
// offset, quasi-static in window coordinates) and the pressed-hold
// countdown.
interface Lane {
  cap: number | null;
  hold: number;
}

const VALVE_COUNT = 3;

// The last window scan() actually read, for the labeled dataset
// capture: the raw (unmirrored) crop as the reader saw it — no gauge
// bars, no mirror — with the pipe direction, ear ruler, and seat offset
// in the window's own pixels. Null whenever the last scan read nothing.
export interface CapturedWindow {
  image: ImageData;
  pipeX: number;
  pipeY: number;
  earSpanPx: number;
  seatOffsetX: number;
  seatOffsetY: number;
}

function emptyLane(): Lane {
  return { cap: null, hold: 0 };
}

export class ValveReader {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  private lanes: Lane[] = [emptyLane(), emptyLane(), emptyLane()];
  private lastWindow: { x: number; y: number; side: number } | null = null;
  private window: CapturedWindow | null = null;

  constructor(doc: Document = document) {
    this.canvas = doc.createElement('canvas');
    this.canvas.width = VALVE_READ_PIXELS;
    this.canvas.height = VALVE_READ_PIXELS;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  // Forgets the measured geometry (the window jumped or vanished): the
  // cap lines were measured in coordinates that no longer hold.
  private flush(): void {
    this.lanes = [emptyLane(), emptyLane(), emptyLane()];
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
  // window downscaled to `size` square (row-major luma), `pipeX`/`pipeY`
  // the pipe direction out of the mouth in the window's own pixel axes
  // (x right, y down; the seat may be offset from the window centre),
  // `earSpanPx` one ear span in those pixels, and the seat offset from
  // the window centre in ear spans. Returns the three estimates (valve
  // 1, nearest the mouth, first).
  read(
    luma: Float32Array, size: number, pipeX: number, pipeY: number,
    earSpanPx: number, seatOffsetX = 0, seatOffsetY = 0,
  ): ValveEstimate[] {
    const pipeNorm = Math.hypot(pipeX, pipeY);
    if (!(earSpanPx > 0) || !(pipeNorm > 1e-6) ||
        !Number.isFinite(seatOffsetX) || !Number.isFinite(seatOffsetY) ||
        luma.length !== size * size) {
      this.flush();
      return ValveReader.nothing();
    }
    const dX = pipeX / pipeNorm;
    const dY = pipeY / pipeNorm;
    // The travel axis: the pipe's perpendicular pointing screen-up (y
    // down in pixel axes, so up is negative y) — the buttons stick up
    // out of the casing for a horn held normally.
    let tX = -dY;
    let tY = dX;
    if (tY > 0) {
      tX = -tX;
      tY = -tY;
    }
    const centreX = size / 2 + seatOffsetX * earSpanPx;
    const centreY = size / 2 + seatOffsetY * earSpanPx;
    const count = Math.round(
      (STEM_BAND_TO_EAR_SPANS - STEM_BAND_FROM_EAR_SPANS) /
      STEM_STEP_EAR_SPANS) + 1;
    const probePx = STEM_PROBE_EAR_SPANS * earSpanPx;
    const seekPx = Math.round(STEM_SEEK_EAR_SPANS * earSpanPx);
    const bandSpan = STEM_BAND_TO_EAR_SPANS - STEM_BAND_FROM_EAR_SPANS;
    const estimates: ValveEstimate[] = [];
    for (let i = 0; i < VALVE_COUNT; i += 1) {
      const lane = this.lanes[i];
      if (!lane) continue;
      const along = (i - 1) * VALVE_SPACING_EAR_SPANS * earSpanPx;
      const laneX = centreX + dX * along;
      const laneY = centreY + dY * along;
      // The stem scan: at each travel offset, the best min-side ridge
      // contrast across the lateral seek window — the stem's thin dark
      // line against both pipe-direction probes.
      let missing = 0;
      const stemLike: boolean[] = [];
      for (let k = 0; k < count; k += 1) {
        const o = (STEM_BAND_FROM_EAR_SPANS + k * STEM_STEP_EAR_SPANS) *
          earSpanPx;
        const baseX = laneX + tX * o;
        const baseY = laneY + tY * o;
        let best = -Infinity;
        for (let l = -seekPx; l <= seekPx; l += 1) {
          const cX = Math.round(baseX + dX * l);
          const cY = Math.round(baseY + dY * l);
          const aX = Math.round(baseX + dX * (l + probePx));
          const aY = Math.round(baseY + dY * (l + probePx));
          const bX = Math.round(baseX + dX * (l - probePx));
          const bY = Math.round(baseY + dY * (l - probePx));
          if (cX < 0 || cY < 0 || cX >= size || cY >= size ||
              aX < 0 || aY < 0 || aX >= size || aY >= size ||
              bX < 0 || bY < 0 || bX >= size || bY >= size) continue;
          const contrast = Math.min(
            luma[aY * size + aX] ?? 0, luma[bY * size + bX] ?? 0) -
            (luma[cY * size + cX] ?? 0);
          if (contrast > best) best = contrast;
        }
        if (best === -Infinity) {
          missing += 1;
          stemLike.push(false);
        } else {
          stemLike.push(best >= STEM_CONTRAST_LUMA);
        }
      }
      if (missing * 3 > count) {
        // The lane fell off the window: nothing readable, nothing
        // changed.
        estimates.push({
          distanceFromClosed: null, fraction: null, fingerDrop: null,
        });
        continue;
      }
      // A stem grows out of the cap: collect the contiguous stem-like
      // runs bottom-up and take the LOWEST one touching the cap line —
      // the dark gaps between fingers float high above the casing and
      // never qualify.
      const runs: { start: number; length: number }[] = [];
      let start = -1;
      for (let k = 0; k <= count; k += 1) {
        if (k < count && stemLike[k]) {
          if (start < 0) start = k;
        } else if (start >= 0) {
          if (k - start >= MIN_STEM_SAMPLES) {
            runs.push({ start, length: k - start });
          }
          start = -1;
        }
      }
      let stem: { start: number; length: number } | null = null;
      if (lane.cap === null) {
        stem = runs[0] ?? null;
      } else {
        for (const run of runs) {
          const bottom = STEM_BAND_FROM_EAR_SPANS +
            run.start * STEM_STEP_EAR_SPANS;
          if (bottom <= lane.cap + CAP_TOLERANCE_EAR_SPANS) {
            stem = run;
            break;
          }
        }
      }
      if (stem) {
        const bottom = STEM_BAND_FROM_EAR_SPANS +
          stem.start * STEM_STEP_EAR_SPANS;
        const top = STEM_BAND_FROM_EAR_SPANS +
          (stem.start + stem.length - 1) * STEM_STEP_EAR_SPANS;
        // The run bottom is the casing top: quasi-static in window
        // coordinates — snapped first, RE-SNAPPED by a clearly lower
        // find (the casing is never above a seen stem's foot), blended
        // slowly otherwise.
        lane.cap = lane.cap === null ||
          bottom < lane.cap - CAP_TOLERANCE_EAR_SPANS ? bottom
          : lane.cap + CAP_BLEND * (bottom - lane.cap);
        lane.hold = STEM_HOLD_FRAMES;
        const distance = Math.min(Math.max(top - lane.cap, 0), bandSpan);
        estimates.push({
          distanceFromClosed: distance,
          fraction: Math.min(distance / VALVE_STROKE_EAR_SPANS, 1),
          fingerDrop: null,
        });
      } else if (lane.cap !== null && lane.hold > 0) {
        // No stem where stems were just measured: the button is pressed
        // home and the stem is swallowed. Held for a while, then the
        // lane stands down — a horn gone from the window must not read
        // pressed forever.
        lane.hold -= 1;
        estimates.push({ distanceFromClosed: 0, fraction: 0, fingerDrop: null });
      } else {
        estimates.push({
          distanceFromClosed: null, fraction: null, fingerDrop: null,
        });
      }
    }
    // The relative difference in finger height above the cap: the
    // highest measured finger is the reference, each measured lane's
    // drop below it is the lanes' stem difference (the fixed button-cap
    // height cancels). One measured lane alone has no other finger to
    // stand relative to.
    let highest: number | null = null;
    let measured = 0;
    for (const estimate of estimates) {
      const distance = estimate.distanceFromClosed;
      if (distance === null) continue;
      measured += 1;
      if (highest === null || distance > highest) highest = distance;
    }
    if (highest !== null && measured >= 2) {
      for (const estimate of estimates) {
        if (estimate.distanceFromClosed === null) continue;
        estimate.fingerDrop = highest - estimate.distanceFromClosed;
      }
    }
    return estimates;
  }

  // The canvas wrapper the app uses: crops the capture window out of the
  // live frame into the private canvas (on-device, never uploaded), maps
  // the facing direction into window pixels (aspect-corrected scene axes
  // map into pixels by negating both axes — the same point reflection
  // the lead-pipe scan documents), and runs the pure core. `sourceX`,
  // `sourceY`, `cropSide` are the window in video pixels (exactly what
  // the valve crop draws), `dirX`/`dirY` the unit facing direction and
  // `earSpan` the ear ruler, both in aspect-corrected scene axes.
  scan(
    video: HTMLVideoElement, sourceX: number, sourceY: number,
    cropSide: number, dirX: number, dirY: number, earSpan: number,
    seatOffsetX = 0, seatOffsetY = 0,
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
    const pixels = image.data;
    const luma = new Float32Array(size * size);
    for (let i = 0; i < luma.length; i += 1) {
      const base = i * 4;
      luma[i] = ((pixels[base] ?? 0) + (pixels[base + 1] ?? 0) +
        (pixels[base + 2] ?? 0)) / 3;
    }
    const earSpanPx = earSpan * video.videoHeight * (size / cropSide);
    this.window = {
      image, pipeX: -dirX, pipeY: -dirY, earSpanPx,
      seatOffsetX, seatOffsetY,
    };
    return this.read(luma, size, -dirX, -dirY, earSpanPx,
      seatOffsetX, seatOffsetY);
  }
}
