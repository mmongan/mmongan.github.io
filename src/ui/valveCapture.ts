// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// CAPTURES VALVE-FINGER IMAGES FOR LABELING: while recording, ONE image per
// burst is cropped from the camera on a throttle and kept IN MEMORY. While
// the horn line detector SEES the instrument, THE EXACT HORN LINE finds
// the correct valve-caps window: the caps sit ON the detected line at the
// valves' distance from the mouth, and the window shifts ACROSS the line
// onto the BUTTONS SIDE, where the pressing fingers arch over the caps —
// the most reliable anchor there is.
// Without a seen line the target comes from the TRACKED PALMS — never from
// the tracked horn's geometry, which can sit far from the real hands: when
// the RIGHT palm is actually IN VIEW (its wrist genuinely seen this frame,
// not ridden from the forearm memory), the target is a fixed-size box
// BELOW it — the pressing fingers rest on the valve caps under the palm;
// when only the LEFT palm is in view, the target is the fixed-size box
// ABOVE it — the right fingers play above the gripping hand. The ear-span
// ruler comes straight from the face. Each image is tagged with the block detector's current
// reading (pressed and travel; there is deliberately NO per-valve
// detection) as a PROVISIONAL label to correct during annotation. "Save"
// packs everything into ONE uncompressed ZIP — the PNG crops plus a
// `labels.csv` — and downloads it; nothing ever leaves the device unless
// the user saves the file and shares it themselves. The `ValveCaptureStore`
// core (naming, CSV, the ZIP container, CRC-32) and `captureRect` are pure
// so the standalone check can drive them with synthetic poses and bytes;
// only the `ValveCaptureTool` wrapper touches the video, a canvas, and the
// download anchor.

import type { ArmPose, FacePose } from '../tracking/bodyPose';
import { FACE_LEFT_EAR, FACE_RIGHT_EAR } from '../tracking/bodyPose';
import type {
  HornLineFit, HornLineProbe,
} from '../body/trumpetVisualization';
import type { RegionRect } from '../tracking/valveButtonTracker';

// At most one capture per interval, and a memory cap: crops are a few KB
// each, so the cap stays well under ~50 MB.
export const CAPTURE_INTERVAL_MS = 250;
export const MAX_CAPTURES = 6000;
// The fixed-size crop relative to an in-view palm (ear spans): with the
// RIGHT palm in view the target sits BELOW it — the pressing fingers rest
// on the valve caps under the palm; with only the LEFT palm in view it
// sits ABOVE it — the gripped tube rides ~0.55 spans above the palm and
// the right fingers play on the caps above that.
export const CAPTURE_BELOW_HAND_SPANS = 0.5;
export const CAPTURE_ABOVE_HAND_SPANS = 0.8;
export const CAPTURE_TARGET_WIDTH_SPANS = 1.8;
export const CAPTURE_TARGET_HEIGHT_SPANS = 1.6;
// THE EXACT HORN LINE finds the window while the detector sees it: the
// valve caps sit ON the detected line this far from the mouth (ear spans —
// the valves ride at ~0.48 of the 4.4-span horn), and the window reaches
// this far along the line and across it (taken as the oriented rectangle's
// bounding box, angle-true at any tilt). The window is CENTERED ON THE
// PRESSING FINGERS, not on the tube: the caps row and the fingers arching
// over it sit on the BUTTONS SIDE of the line (the side the grip lift and
// the valve block region ride, ~0.21 spans up for the caps and up to a
// span for the finger arch), so the window's center sits that far ACROSS
// the line — the crop frames tube edge, caps, and the whole pressing hand
// instead of wasting half its area on the casing and background below.
export const CAPTURE_LINE_VALVES_SPANS = 2.1;
export const CAPTURE_LINE_ABOVE_SPANS = 0.5;
export const CAPTURE_LINE_ALONG_SPANS = 1.8;
export const CAPTURE_LINE_ACROSS_SPANS = 1.6;

// Intersect the crop with the frame; null when the visible part is too
// small or the bounds are empty.
const clampRect = (
  minX: number, minY: number, maxX: number, maxY: number,
  videoWidth: number, videoHeight: number,
): RegionRect | null => {
  if (!(minX < maxX) || !(minY < maxY)) return null;
  const left = Math.round(Math.max(0, minX));
  const top = Math.round(Math.max(0, minY));
  const width = Math.round(Math.min(videoWidth, maxX)) - left;
  const height = Math.round(Math.min(videoHeight, maxY)) - top;
  if (width < 6 || height < 6) return null;
  return { left, top, width, height };
};

// Everything a labeler (or a training script) needs to trust one crop: the
// block detector's provisional reading and the crop's place in the frame.
export interface CaptureMeta {
  timestampMs: number;
  pressed: boolean;
  shiftSpans: number;
  left: number;
  top: number;
  width: number;
  height: number;
  videoWidth: number;
  videoHeight: number;
}

// The capture crop, pure (scene → image is toScenePoint's own inverse):
// — THE EXACT HORN LINE, while the detector SEES it, finds the correct
//   valve-caps window: the caps sit ON the detected line at the valves'
//   distance from the mouth with the pressing fingers arching over them on
//   the BUTTONS SIDE, so the crop is the oriented window there — along the
//   line, centered across it on that side — taken as its bounding box. The
//   most reliable anchor there is, so it wins over everything else.
// — Otherwise the PALMS take over: the RIGHT palm actually IN VIEW (its
//   wrist SEEN this frame, not memory-ridden, never a coasted ghost) crops
//   the fixed-size box BELOW it — the pressing fingers rest on the caps
//   under the palm; else the LEFT palm in view crops the fixed-size box
//   ABOVE it. The ear-span ruler comes from the face.
// — No seen line, no in-view palm, or no ruler: no crop.
// Intersected with the frame; null when the visible part is too small.
export function captureRect(
  arms: readonly ArmPose[], face: FacePose | null,
  hornProbe: HornLineProbe | null, hornFit: HornLineFit | null,
  videoWidth: number, videoHeight: number,
): RegionRect | null {
  if (hornProbe && hornFit?.seen) {
    const spanPixels = hornProbe.span * videoHeight;
    const aimX = -hornProbe.aim.x * videoWidth;
    const aimY = -hornProbe.aim.y * videoHeight;
    const aimLength = Math.hypot(aimX, aimY);
    if (spanPixels > 1e-6 && aimLength > 1e-6) {
      const cos = Math.cos(hornFit.angleOffset);
      const sin = Math.sin(hornFit.angleOffset);
      const rayX = (aimX * cos - aimY * sin) / aimLength;
      const rayY = (aimX * sin + aimY * cos) / aimLength;
      // The buttons side of the line in video pixels: the image of the
      // world +perp the grip lift and the valve block region ride, so the
      // window centers on the caps row and the pressing fingers above it.
      const acrossX = -rayY;
      const acrossY = rayX;
      const centerX = (0.5 - hornProbe.mouth.x) * videoWidth +
        rayX * spanPixels * CAPTURE_LINE_VALVES_SPANS +
        acrossX * spanPixels * CAPTURE_LINE_ABOVE_SPANS;
      const centerY = (0.5 - hornProbe.mouth.y) * videoHeight +
        rayY * spanPixels * CAPTURE_LINE_VALVES_SPANS +
        acrossY * spanPixels * CAPTURE_LINE_ABOVE_SPANS;
      const halfAlong = spanPixels * CAPTURE_LINE_ALONG_SPANS / 2;
      const halfAcross = spanPixels * CAPTURE_LINE_ACROSS_SPANS / 2;
      const extentX = Math.abs(rayX) * halfAlong + Math.abs(rayY) * halfAcross;
      const extentY = Math.abs(rayY) * halfAlong + Math.abs(rayX) * halfAcross;
      return clampRect(centerX - extentX, centerY - extentY,
        centerX + extentX, centerY + extentY, videoWidth, videoHeight);
    }
  }
  const rightEar = face?.keypoints[FACE_RIGHT_EAR];
  const leftEar = face?.keypoints[FACE_LEFT_EAR];
  if (!rightEar || !leftEar) return null;
  const spanPixels = Math.hypot(
    (rightEar.x - leftEar.x) * videoWidth,
    (rightEar.y - leftEar.y) * videoHeight);
  if (!(spanPixels > 1e-6)) return null;
  // The palm-anchored fixed-size box: an in-view RIGHT palm wins (the
  // pressing fingers rest on the caps BELOW it); else an in-view LEFT palm
  // crops ABOVE itself. "In view" means tracked this frame, never a
  // coasted ghost, with the wrist genuinely SEEN (not memory-ridden).
  const right = arms.find(arm =>
    arm.side === 'right' && !arm.coasted && arm.wristSeen);
  const anchor = right ?? arms.find(arm =>
    arm.side === 'left' && !arm.coasted && arm.wristSeen);
  if (!anchor) return null;
  const palmX = (0.5 - anchor.palm.x) * videoWidth;
  // Scene y points up, image y down: BELOW the palm is larger image y.
  const palmY = (0.5 - anchor.palm.y) * videoHeight;
  const centerY = right
    ? palmY + spanPixels * CAPTURE_BELOW_HAND_SPANS
    : palmY - spanPixels * CAPTURE_ABOVE_HAND_SPANS;
  const halfWidth = spanPixels * CAPTURE_TARGET_WIDTH_SPANS / 2;
  const halfHeight = spanPixels * CAPTURE_TARGET_HEIGHT_SPANS / 2;
  return clampRect(palmX - halfWidth, centerY - halfHeight,
    palmX + halfWidth, centerY + halfHeight, videoWidth, videoHeight);
}

// Standard CRC-32 (the ZIP polynomial), table built once on demand.
let crcTable: Uint32Array | null = null;

export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let value = 0; value < 256; value++) {
      let entry = value;
      for (let bit = 0; bit < 8; bit++) {
        entry = entry & 1 ? 0xedb88320 ^ (entry >>> 1) : entry >>> 1;
      }
      crcTable[value] = entry >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crcTable[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface CaptureEntry {
  name: string;
  bytes: Uint8Array;
  meta: CaptureMeta;
}

// The pure capture store: accepts encoded crops with their metadata, names
// them, writes the labels CSV, and packs one ZIP (STORE method — PNGs are
// already compressed) with the CSV alongside.
export class ValveCaptureStore {
  private entries: CaptureEntry[] = [];

  get count(): number {
    return this.entries.length;
  }

  // False once the cap is reached: recording should stop, not silently
  // drop. The name carries the block's provisional reading (-down / -up).
  add(bytes: Uint8Array, meta: CaptureMeta): boolean {
    if (this.entries.length >= MAX_CAPTURES) return false;
    const name = `${String(this.entries.length).padStart(5, '0')}` +
      `-${meta.pressed ? 'down' : 'up'}.png`;
    this.entries.push({ name, bytes, meta });
    return true;
  }

  // One row per image: the file, the block's PROVISIONAL label (the
  // detector's own reading, to be corrected by hand), and the crop's place
  // in the frame.
  labelsCsv(): string {
    const rows = ['file,timestampMs,pressed,shiftSpans,' +
      'left,top,width,height,videoWidth,videoHeight'];
    for (const { name, meta } of this.entries) {
      rows.push([
        name, Math.round(meta.timestampMs),
        meta.pressed ? 1 : 0, meta.shiftSpans.toFixed(4),
        meta.left, meta.top, meta.width, meta.height,
        meta.videoWidth, meta.videoHeight,
      ].join(','));
    }
    return `${rows.join('\n')}\n`;
  }

  // The ZIP container, STORE method: local header + data per file, then the
  // central directory and the end record. ASCII names only, so name bytes
  // need no encoder.
  buildZip(): Uint8Array<ArrayBuffer> {
    const ascii = (text: string): Uint8Array => {
      const bytes = new Uint8Array(text.length);
      for (let index = 0; index < text.length; index++) {
        bytes[index] = text.charCodeAt(index) & 0x7f;
      }
      return bytes;
    };
    const files = [
      ...this.entries.map(entry => ({ name: entry.name, data: entry.bytes })),
      { name: 'labels.csv', data: ascii(this.labelsCsv()) },
    ].map(file => ({ ...file, nameBytes: ascii(file.name), crc: crc32(file.data) }));
    const localSize = files.reduce(
      (total, file) => total + 30 + file.nameBytes.length + file.data.length, 0);
    const centralSize = files.reduce(
      (total, file) => total + 46 + file.nameBytes.length, 0);
    const zip = new Uint8Array(localSize + centralSize + 22);
    const view = new DataView(zip.buffer);
    let offset = 0;
    const offsets: number[] = [];
    for (const file of files) {
      offsets.push(offset);
      view.setUint32(offset, 0x04034b50, true);       // local header
      view.setUint16(offset + 4, 20, true);           // version needed
      view.setUint16(offset + 6, 0, true);            // flags
      view.setUint16(offset + 8, 0, true);            // method: STORE
      view.setUint32(offset + 10, 0, true);           // time/date
      view.setUint32(offset + 14, file.crc, true);
      view.setUint32(offset + 18, file.data.length, true);
      view.setUint32(offset + 22, file.data.length, true);
      view.setUint16(offset + 26, file.nameBytes.length, true);
      view.setUint16(offset + 28, 0, true);           // extra length
      zip.set(file.nameBytes, offset + 30);
      zip.set(file.data, offset + 30 + file.nameBytes.length);
      offset += 30 + file.nameBytes.length + file.data.length;
    }
    const centralStart = offset;
    files.forEach((file, index) => {
      view.setUint32(offset, 0x02014b50, true);       // central header
      view.setUint16(offset + 4, 20, true);           // version made by
      view.setUint16(offset + 6, 20, true);           // version needed
      view.setUint16(offset + 8, 0, true);            // flags
      view.setUint16(offset + 10, 0, true);           // method: STORE
      view.setUint32(offset + 12, 0, true);           // time/date
      view.setUint32(offset + 16, file.crc, true);
      view.setUint32(offset + 20, file.data.length, true);
      view.setUint32(offset + 24, file.data.length, true);
      view.setUint16(offset + 28, file.nameBytes.length, true);
      // extra, comment, disk, internal/external attributes: all zero.
      view.setUint32(offset + 42, offsets[index] ?? 0, true);
      zip.set(file.nameBytes, offset + 46);
      offset += 46 + file.nameBytes.length;
    });
    view.setUint32(offset, 0x06054b50, true);         // end of central dir
    view.setUint16(offset + 8, files.length, true);   // entries on disk
    view.setUint16(offset + 10, files.length, true);  // entries total
    view.setUint32(offset + 12, centralSize, true);
    view.setUint32(offset + 16, centralStart, true);
    return zip;
  }

  clear(): void {
    this.entries = [];
  }
}

// The DOM wrapper: crops the valve block off the live video into PNGs on
// a throttle while recording, and downloads the store as one ZIP on save.
export class ValveCaptureTool {
  private store = new ValveCaptureStore();
  private canvas: HTMLCanvasElement | null = null;
  private lastCaptureMs = -Infinity;
  private lastVideoTime = -1;
  recording = false;

  get count(): number {
    return this.store.count;
  }

  // Called every render frame: captures ONE image per interval — the
  // valve-caps window on the EXACT detected horn line, or the hands-derived
  // target without one — on new video frames only, while recording.
  // Returns whether the store filled up (recording should stop).
  update(
    video: HTMLVideoElement, arms: readonly ArmPose[], face: FacePose | null,
    hornProbe: HornLineProbe | null, hornFit: HornLineFit | null,
    pressed: boolean, shiftSpans: number, timestampMs: number,
  ): boolean {
    if (!this.recording ||
        video.videoWidth === 0 || video.readyState < 2) {
      return false;
    }
    if (timestampMs - this.lastCaptureMs < CAPTURE_INTERVAL_MS) return false;
    if (video.currentTime === this.lastVideoTime) return false;
    if (this.store.count >= MAX_CAPTURES) {
      this.recording = false;
      return true;
    }
    this.lastVideoTime = video.currentTime;
    this.lastCaptureMs = timestampMs;
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    const crop =
      captureRect(arms, face, hornProbe, hornFit, videoWidth, videoHeight);
    if (!crop) return false;
    this.encodeCrop(video, crop, {
      timestampMs,
      pressed,
      shiftSpans,
      ...crop,
      videoWidth,
      videoHeight,
    });
    return false;
  }

  // Encodes and stores the crop ASYNCHRONOUSLY: toBlob snapshots the canvas
  // bitmap at call time and encodes the PNG off the critical path, so
  // recording never janks the render loop the way a synchronous toDataURL
  // (plus its base64 round-trip) did. Completions may land slightly out of
  // order under load; every label row carries its own timestamp, so
  // ordering never matters to training.
  private encodeCrop(
    video: HTMLVideoElement, rect: RegionRect, meta: CaptureMeta,
  ): void {
    if (!this.canvas) this.canvas = document.createElement('canvas');
    this.canvas.width = rect.width;
    this.canvas.height = rect.height;
    const context = this.canvas.getContext('2d');
    if (!context) return;
    context.drawImage(
      video, rect.left, rect.top, rect.width, rect.height,
      0, 0, rect.width, rect.height);
    this.canvas.toBlob(blob => {
      if (!blob) return;
      void blob.arrayBuffer().then(buffer => {
        this.store.add(new Uint8Array(buffer), meta);
      });
    }, 'image/png');
  }

  // Downloads everything captured so far as one ZIP; keeps the captures so
  // a save never loses work (clear() is separate and explicit).
  saveZip(): void {
    if (this.store.count === 0) return;
    const zip = this.store.buildZip();
    const blob = new Blob([zip], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download =
      `valve-captures-${new Date().toISOString().replace(/[:.]/g, '-')}.zip`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  clear(): void {
    this.store.clear();
    this.lastCaptureMs = -Infinity;
    this.lastVideoTime = -1;
  }
}
