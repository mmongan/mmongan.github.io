// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// CAPTURES VALVE-BLOCK IMAGES FOR LABELING: while recording, ONE image per
// burst of the WHOLE REGION OF ALL THE VALVES — anchored on the caps row
// like the press detector's region, reaching AGAINST the press direction
// over the buttons and the fingertips resting on them, and WITH the press
// direction past the caps and the tube to cover the VALVE CASINGS below,
// the reaches following the press axis and the along-horn perpendicular at
// whatever ANGLE they lie in the image (the crop is the oriented region's
// bounding box, so a tilted horn keeps the fingers on the caps in frame) —
// is cropped from the camera on a throttle and kept IN MEMORY. The crop
// additionally COVERS THE VALVE FINGERS — the TARGET is always the RIGHT
// FINGERS on the caps, never the whole hand: the right hand's tracked
// FINGER points near the block EXPAND it (a hand nearer the camera images
// larger than the ear-span allowance measured at the face, so fixed spans
// would cut its fingers off), and when the LEFT hand is unseen the crop
// falls back to the right fingers' own padded bounding box, so recording
// follows the fingers instead of stopping or trailing a stale anchor; held
// by the left hand, the block region itself sits ABOVE the left hand (the
// grip lift puts the caps row over the palm), right where those fingers
// rest. The block region only
// counts while the LEFT arm is currently TRACKED (captureRegion): the
// trumpet holds a REMEMBERED grip across losses, so with the left hand
// unseen its region freezes at the last-seen spot — a stale anchor that
// would crop the wrong pixels while only the right hand is visible. Each image is tagged with the block detector's current reading (pressed and
// travel; there is deliberately NO per-valve detection) as a PROVISIONAL
// label to correct during annotation. "Save" packs everything into ONE
// uncompressed ZIP — the PNG crops plus a `labels.csv` — and downloads it;
// nothing ever leaves the device unless the user saves the file and shares
// it themselves. The `ValveCaptureStore` core (naming, CSV, the ZIP
// container, CRC-32) is pure so the standalone check can drive it with
// synthetic bytes; only the `ValveCaptureTool` wrapper touches the video, a
// canvas, and the download anchor.

import type { ArmPose, FacePose, ScenePoint } from '../tracking/bodyPose';
import { FACE_LEFT_EAR, FACE_RIGHT_EAR } from '../tracking/bodyPose';
import type { ValveBlockRegion } from '../body/trumpetVisualization';
import type { RegionRect } from '../tracking/valveButtonTracker';

// At most one capture (one whole-block image) per interval, and a memory
// cap: crops are a few KB each, so the cap stays well under ~50 MB.
export const CAPTURE_INTERVAL_MS = 250;
export const MAX_CAPTURES = 6000;
// The crop's reach from the caps row, in ear spans: AGAINST the press
// direction it covers the valve buttons and the fingertips resting on them
// (a fingertip and its first knuckle sit well within 0.7 spans of the
// caps); ALONG the press direction it reaches past the tube to the bottom
// of the VALVE CASINGS (a casing hangs ~10 cm below the caps — ~0.7 spans —
// plus a pressed stroke).
export const CAPTURE_FINGER_SPANS = 0.7;
export const CAPTURE_VALVE_SPANS = 0.8;
// Context kept along the horn past the block's ends, in ear spans.
export const CAPTURE_MARGIN_SPANS = 0.3;
// The valve hand's reach into the crop: a tracked right-hand point within
// the gate of the block center (ear spans) EXPANDS the crop to cover it,
// padded — a lowered right hand beyond the gate changes nothing.
export const CAPTURE_HAND_GATE_SPANS = 2.0;
export const CAPTURE_HAND_PAD_SPANS = 0.3;

// The block region a capture may anchor on: only one whose grip is LIVE —
// the LEFT arm tracked THIS frame (a coasted ghost is a prediction). The
// trumpet remembers its grip indefinitely, so without a live left arm the
// region freezes at the last-seen spot while the player's hands move on;
// anchoring the crop there captures the wrong pixels. Gated out, the crop
// falls back to the valve hand alone (whose fingers cover the real caps
// even through a brief grip occlusion).
export function captureRegion(
  arms: readonly ArmPose[], region: ValveBlockRegion | null,
): ValveBlockRegion | null {
  return arms.some(arm => arm.side === 'left' && !arm.coasted) ? region : null;
}

// The VALVE HAND for the capture crop: the tracked FINGER points of the
// right hand (the hand whose fingers ride the buttons) plus the ear-span
// ruler as a frame-height fraction. The TARGET is always the right fingers
// on the valve caps, so the wrist and palm are deliberately left out — a
// crop stretched down the hand frames the hand, not the fingers.
export interface CaptureHand {
  points: readonly ScenePoint[];
  span: number;
}

// Hand Landmarker indexing: landmark 0 is the wrist and 1 the thumb's
// palm-base joint; everything from here up is the five FINGERS, knuckle
// (MCP) to tip.
export const HAND_FINGER_FIRST = 2;

// Builds the valve hand from the tracked poses: the RIGHT side, only while
// currently TRACKED (a coasted ghost is a prediction, not a measurement) —
// its FINGERS only: from the full 21-landmark hand, every finger landmark
// from knuckle to tip (the wrist and the thumb's palm base stay out);
// otherwise the pose's thumb/index/pinky finger points (the palm stays
// out). The ruler comes from the block region or, when the left hand is
// unseen and the trumpet offers no region, straight from the face's ear
// span (scene x is a width fraction, so aspect makes the distance a height
// fraction). Null without a tracked right hand or ruler.
export function captureHand(
  arms: readonly ArmPose[], face: FacePose | null,
  region: ValveBlockRegion | null, aspect: number,
): CaptureHand | null {
  const right = arms.find(arm => arm.side === 'right' && !arm.coasted);
  if (!right) return null;
  const points = right.hand && right.hand.length > HAND_FINGER_FIRST
    ? right.hand.slice(HAND_FINGER_FIRST)
    : [right.thumb, right.index, right.pinky];
  let span = region?.span ?? 0;
  if (!(span > 0)) {
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    if (rightEar && leftEar) {
      span = Math.hypot(
        (rightEar.x - leftEar.x) * aspect, rightEar.y - leftEar.y);
    }
  }
  return span > 1e-6 ? { points, span } : null;
}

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

// The valve-block crop, pure: anchored on the caps row (the block region's
// center), reaching CAPTURE_FINGER_SPANS against the press direction —
// over the valve buttons and the fingertips on them — and
// CAPTURE_VALVE_SPANS past the caps toward the tube — down the valve
// casings — with CAPTURE_MARGIN_SPANS of context along the horn (scene →
// image is toScenePoint's own inverse, as in the press detector's own
// rect). The reaches follow the region's ACTUAL DIRECTIONS in the image —
// the press axis and the along-horn perpendicular — and the crop is that
// oriented rectangle's bounding box, so the fingers on the caps stay in
// frame AT ANY VIEW ANGLE. The VALVE FINGERS correct the crop: tracked
// right-FINGER points within CAPTURE_HAND_GATE_SPANS of the block center
// EXPAND it, padded — a right hand nearer the camera images larger than
// the ear-span allowance, so fixed spans alone would cut its fingers off —
// and with NO region (the left hand unseen) the crop is the finger points'
// own padded bounding box. Intersected with the frame; null when degenerate or when
// the visible part is too small.
export function captureRect(
  region: ValveBlockRegion | null, hand: CaptureHand | null,
  videoWidth: number, videoHeight: number,
): RegionRect | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let spanPixels = 0;
  let blockX = 0;
  let blockY = 0;
  let hasRegion = false;
  if (region) {
    const pressX = -region.press.x * videoWidth;
    const pressY = -region.press.y * videoHeight;
    const pressLength = Math.hypot(pressX, pressY);
    const regionSpan = region.span * videoHeight;
    if (pressLength >= 1e-6 && regionSpan > 0) {
      hasRegion = true;
      spanPixels = regionSpan;
      blockX = (0.5 - region.center.x) * videoWidth;
      blockY = (0.5 - region.center.y) * videoHeight;
      const pressUnitX = pressX / pressLength;
      const pressUnitY = pressY / pressLength;
      // The along-horn direction: perpendicular to the press in the image.
      const alongUnitX = -pressUnitY;
      const alongUnitY = pressUnitX;
      // The caps row sits off-centre: the crop's middle moves AGAINST the
      // press direction by half the finger/valve imbalance.
      const shift =
        spanPixels * (CAPTURE_FINGER_SPANS - CAPTURE_VALVE_SPANS) / 2;
      const centerX = blockX - pressUnitX * shift;
      const centerY = blockY - pressUnitY * shift;
      const halfAlong =
        spanPixels * (region.alongSpans + 2 * CAPTURE_MARGIN_SPANS) / 2;
      const halfPress =
        spanPixels * (CAPTURE_FINGER_SPANS + CAPTURE_VALVE_SPANS) / 2;
      // The region of interest is ORIENTED — the finger/valve reach runs
      // along the PRESS direction and the block's reach along the HORN, at
      // whatever angle they lie in the image — and the crop is its
      // axis-aligned bounding box, so the fingers on the caps stay in frame
      // at any view angle (a box sized as if the horn were horizontal cuts
      // them off once the horn tilts).
      const extentX =
        Math.abs(alongUnitX) * halfAlong + Math.abs(pressUnitX) * halfPress;
      const extentY =
        Math.abs(alongUnitY) * halfAlong + Math.abs(pressUnitY) * halfPress;
      minX = centerX - extentX;
      maxX = centerX + extentX;
      minY = centerY - extentY;
      maxY = centerY + extentY;
    }
  }
  if (hand && hand.points.length > 0 && hand.span > 0) {
    if (!hasRegion) spanPixels = hand.span * videoHeight;
    const gate = spanPixels * CAPTURE_HAND_GATE_SPANS;
    const pad = spanPixels * CAPTURE_HAND_PAD_SPANS;
    for (const point of hand.points) {
      const x = (0.5 - point.x) * videoWidth;
      const y = (0.5 - point.y) * videoHeight;
      if (hasRegion && Math.hypot(x - blockX, y - blockY) > gate) continue;
      if (x - pad < minX) minX = x - pad;
      if (x + pad > maxX) maxX = x + pad;
      if (y - pad < minY) minY = y - pad;
      if (y + pad > maxY) maxY = y + pad;
    }
  }
  if (!(minX < maxX) || !(minY < maxY)) return null;
  const left = Math.round(Math.max(0, minX));
  const top = Math.round(Math.max(0, minY));
  const width = Math.round(Math.min(videoWidth, maxX)) - left;
  const height = Math.round(Math.min(videoHeight, maxY)) - top;
  if (width < 6 || height < 6) return null;
  return { left, top, width, height };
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

  // Called every render frame: captures ONE image per interval — the whole
  // block of valves, from the fingertips on the buttons down the valve
  // casings, expanded over the tracked valve hand (which alone anchors the
  // crop while the left hand is unseen) — on new video frames only, while
  // recording. Returns whether the store filled up (recording should stop).
  update(
    video: HTMLVideoElement, region: ValveBlockRegion | null,
    hand: CaptureHand | null,
    pressed: boolean, shiftSpans: number, timestampMs: number,
  ): boolean {
    if (!this.recording ||
        video.videoWidth === 0 || video.readyState < 2) {
      return false;
    }
    if (timestampMs - this.lastCaptureMs < CAPTURE_INTERVAL_MS) return false;
    if (video.currentTime === this.lastVideoTime) return false;
    this.lastVideoTime = video.currentTime;
    this.lastCaptureMs = timestampMs;
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    const crop = captureRect(region, hand, videoWidth, videoHeight);
    if (!crop) return false;
    const bytes = this.cropPng(video, crop);
    if (!bytes) return false;
    const added = this.store.add(bytes, {
      timestampMs,
      pressed,
      shiftSpans,
      ...crop,
      videoWidth,
      videoHeight,
    });
    if (!added) {
      this.recording = false;
      return true;
    }
    return false;
  }

  private cropPng(
    video: HTMLVideoElement,
    rect: { left: number; top: number; width: number; height: number },
  ): Uint8Array | null {
    if (!this.canvas) this.canvas = document.createElement('canvas');
    this.canvas.width = rect.width;
    this.canvas.height = rect.height;
    const context = this.canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(
      video, rect.left, rect.top, rect.width, rect.height,
      0, 0, rect.width, rect.height);
    const dataUrl = this.canvas.toDataURL('image/png');
    const base64 = dataUrl.split(',')[1];
    if (!base64) return null;
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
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
