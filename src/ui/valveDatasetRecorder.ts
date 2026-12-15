// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE LABELED DATASET CAPTURE: while a take runs, every frame the
// valve reader actually scanned is stamped with the SOUNDING NOTE'S
// STANDARD FINGERING (pitch detection is the ground truth: play
// standard fingerings — a slow chromatic scale covers all seven valve
// combinations) and kept; stopping downloads ONE JSON-LINES file, a
// record per frame — the raw 128-square read window as a PNG data URL
// (unmirrored, no gauge bars: exactly what the reader saw), the note,
// its frequency, cents and clarity, the implied fingering, the ear ruler
// in window pixels, and the reader's own estimates for comparison
// (including any attached valve classifier probability), plus `stableMs`: how long the same note has been
// sounding, so a trainer can drop frames near note changes. TWO KINDS
// of record: `held` frames carry a sounding, fingered note — and
// TRANSITIONS are kept too, BY LOOKAHEAD: the gap between two notes is
// exactly where the fingers are MID-FLIGHT, so a scanned frame WITHOUT
// a fingered note is held PENDING, and when the next fingered note
// arrives within TRANSITION_MAX_MS of the last one, the pending frames
// are written as `transition` records labeled FROM the last note's
// fingering TO the new one's (half-valve pitch smears with no standard
// fingering buffer the same way — they are the transition sounding).
// A gap that grows past the window is no transition — the pending
// frames are dropped, and so are gap frames before the first note or
// left unresolved at stop. Frames the reader never scanned are never
// kept at all. ENTIRELY ON-DEVICE like everything else: the dataset
// becomes a local browser download and is never uploaded anywhere.

import type { CapturedWindow, ValveEstimate } from '../tracking/valveReader';
import type { PitchReading } from '../tracking/pitchDetector';
import { fingeringForFrequency } from '../tracking/trumpetFingering';

// A gap longer than this between two fingered notes is a rest, not a
// transition: pending frames past it are dropped, never mislabeled.
export const TRANSITION_MAX_MS = 800;

type Fingering = [number, number, number];

// A scanned gap frame, encoded at capture time, waiting for the next
// fingered note to say what it was a transition INTO.
interface PendingFrame {
  timeMs: number;
  note: string | null;
  frequency: number | null;
  cents: number | null;
  clarity: number | null;
  earSpanPx: number;
  estimates: ReturnType<typeof mapEstimates>;
  window: string;
}

// The estimates as written to a record; `pressedProbability` appears
// only when a classifier was attached and had a result (JSON drops an
// undefined field), so records from before it keep their shape.
function mapEstimates(
  estimates: readonly ValveEstimate[] | null,
): { distanceFromClosed: number | null; fraction: number | null;
  fingerDrop: number | null; fingerTip?: boolean;
  fingerTipMatched?: boolean;
  orthogonalReference?: { startX: number; startY: number;
    endX: number; endY: number };
  fingerTipPoint?: { x: number; y: number };
  pressedProbability?: number }[] | null {
  return estimates ? estimates.map(estimate => ({
    distanceFromClosed: estimate.distanceFromClosed,
    fraction: estimate.fraction,
    fingerDrop: estimate.fingerDrop,
    fingerTip: estimate.fingerTip,
    fingerTipPoint: estimate.fingerTipPoint,
    fingerTipMatched: estimate.fingerTipMatched,
    orthogonalReference: estimate.orthogonalReference,
    pressedProbability: estimate.pressedProbability === undefined
      ? undefined : Math.round(estimate.pressedProbability * 1000) / 1000,
  })) : null;
}

export class ValveDatasetRecorder {
  private doc: Document;
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  private lines: string[] = [];
  private pending: PendingFrame[] = [];
  private capturing = false;
  private lastNote: string | null = null;
  private noteSinceMs = 0;
  private lastFingering: Fingering | null = null;
  private lastFingeredNote: string | null = null;
  private lastFingeredMs = 0;
  private frameIndex = 0;

  constructor(doc: Document = document) {
    this.doc = doc;
    this.canvas = doc.createElement('canvas');
    this.context = this.canvas.getContext('2d');
  }

  get recording(): boolean {
    return this.capturing;
  }

  // The number of labeled frames held so far (shown while capturing).
  get frames(): number {
    return this.lines.length;
  }

  // Starts a capture. False without a 2d context to encode PNGs with.
  start(): boolean {
    if (this.capturing) return true;
    if (!this.context) return false;
    this.lines = [];
    this.pending = [];
    this.lastNote = null;
    this.lastFingering = null;
    this.lastFingeredNote = null;
    this.frameIndex = 0;
    this.capturing = true;
    return true;
  }

  private encodeWindow(
    context: CanvasRenderingContext2D, window: CapturedWindow,
  ): string {
    const { image } = window;
    if (this.canvas.width !== image.width ||
        this.canvas.height !== image.height) {
      this.canvas.width = image.width;
      this.canvas.height = image.height;
    }
    context.putImageData(image, 0, 0);
    return this.canvas.toDataURL('image/png');
  }

  // One frame. A frame with a fingered sounding note is kept as a
  // `held` record (true exactly then — the training guide counts its
  // progress by this); a scanned frame without one is held pending and
  // becomes a `transition` record when the next fingered note resolves
  // what the fingers were flying toward.
  capture(
    window: CapturedWindow | null, reading: PitchReading | null,
    estimates: readonly ValveEstimate[] | null, timeMs: number,
  ): boolean {
    const context = this.context;
    if (!this.capturing || !context || !window) return false;
    const note = reading ? reading.note : null;
    if (note !== this.lastNote) {
      this.lastNote = note;
      this.noteSinceMs = timeMs;
    }
    const fingering = reading ? fingeringForFrequency(reading.frequency)
      : null;
    if (!reading || !fingering) {
      // A gap frame: the fingers may be mid-flight between two notes.
      // Worth keeping only while a transition can still resolve — a
      // gap past the window is a rest, and its frames carry no label.
      if (this.lastFingering !== null) {
        if (timeMs - this.lastFingeredMs > TRANSITION_MAX_MS) {
          this.pending = [];
          this.lastFingering = null;
          this.lastFingeredNote = null;
        } else {
          this.pending.push({
            timeMs,
            note,
            frequency: reading ? reading.frequency : null,
            cents: reading ? reading.cents : null,
            clarity: reading ? reading.clarity : null,
            earSpanPx: window.earSpanPx,
            estimates: mapEstimates(estimates),
            window: this.encodeWindow(context, window),
          });
        }
      }
      return false;
    }
    // A fingered note: LOOKAHEAD RESOLUTION — the pending gap frames
    // were the flight from the last fingered note into this one.
    if (this.pending.length > 0) {
      if (this.lastFingering !== null &&
          timeMs - this.lastFingeredMs <= TRANSITION_MAX_MS) {
        for (const frame of this.pending) {
          this.lines.push(JSON.stringify({
            frame: this.frameIndex,
            timeMs: Math.round(frame.timeMs),
            kind: 'transition',
            noteFrom: this.lastFingeredNote,
            noteTo: reading.note,
            fingeringFrom: this.lastFingering,
            fingeringTo: fingering,
            note: frame.note,
            frequency: frame.frequency,
            cents: frame.cents,
            clarity: frame.clarity,
            earSpanPx: frame.earSpanPx,
            estimates: frame.estimates,
            window: frame.window,
          }));
          this.frameIndex += 1;
        }
      }
      this.pending = [];
    }
    this.lines.push(JSON.stringify({
      frame: this.frameIndex,
      timeMs: Math.round(timeMs),
      kind: 'held',
      note: reading.note,
      frequency: reading.frequency,
      cents: reading.cents,
      clarity: reading.clarity,
      stableMs: Math.round(timeMs - this.noteSinceMs),
      fingering,
      earSpanPx: window.earSpanPx,
      estimates: mapEstimates(estimates),
      window: this.encodeWindow(context, window),
    }));
    this.frameIndex += 1;
    this.lastFingering = fingering;
    this.lastFingeredNote = reading.note;
    this.lastFingeredMs = timeMs;
    return true;
  }

  // Stops the capture and downloads the dataset as one local
  // JSON-LINES file; unresolved pending frames are dropped (no next
  // note ever said where they were flying), and an empty capture
  // downloads nothing.
  stop(): void {
    if (!this.capturing) return;
    this.capturing = false;
    this.lastNote = null;
    this.lastFingering = null;
    this.lastFingeredNote = null;
    this.pending = [];
    const lines = this.lines;
    this.lines = [];
    if (lines.length === 0) return;
    const blob = new Blob([lines.join('\n'), '\n'],
      { type: 'application/jsonl' });
    const anchor = this.doc.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    anchor.download = `valve-dataset-${stamp}.jsonl`;
    anchor.click();
    // Let the download begin before the object URL dies.
    setTimeout(() => URL.revokeObjectURL(anchor.href), 10_000);
  }
}
