// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// CAPTURES VALVE-BLOCK IMAGES FOR LABELING: while recording, ONE image per
// burst of the WHOLE REGION OF ALL THE VALVES, FOCUSED ON THE FINGERS AND
// THE VALVE BUTTONS — anchored on the caps row like the press detector's
// region, but reaching AGAINST the press direction over the buttons and the
// fingertips resting on them, with only a thin strip kept past the caps
// toward the tube — is cropped from the camera on a throttle and kept IN
// MEMORY, tagged with the block detector's current reading (pressed and
// travel; there is deliberately NO per-valve detection) as a PROVISIONAL
// label to correct during annotation. "Save" packs everything into ONE
// uncompressed ZIP — the PNG crops plus a `labels.csv` — and downloads it;
// nothing ever leaves the device unless the user saves the file and shares
// it themselves. The `ValveCaptureStore` core (naming, CSV, the ZIP
// container, CRC-32) is pure so the standalone check can drive it with
// synthetic bytes; only the `ValveCaptureTool` wrapper touches the video, a
// canvas, and the download anchor.

import type { ValveBlockRegion } from '../body/trumpetVisualization';
import type { RegionRect } from '../tracking/valveButtonTracker';

// At most one capture (one whole-block image) per interval, and a memory
// cap: crops are a few KB each, so the cap stays well under ~50 MB.
export const CAPTURE_INTERVAL_MS = 250;
export const MAX_CAPTURES = 6000;
// The crop's reach from the caps row, in ear spans: AGAINST the press
// direction it covers the valve buttons and the fingertips resting on them
// (a fingertip and its first knuckle sit well within 0.7 spans of the
// caps); toward the tube only a thin strip past a full pressed stroke
// (~0.1 spans) is kept, so the images show fingers and buttons, not tube.
export const CAPTURE_FINGER_SPANS = 0.7;
export const CAPTURE_TUBE_SPANS = 0.25;
// Context kept along the horn past the block's ends, in ear spans.
export const CAPTURE_MARGIN_SPANS = 0.15;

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

// The finger-focused crop, pure: anchored on the caps row (the block
// region's center), reaching CAPTURE_FINGER_SPANS against the press
// direction — over the valve buttons and the fingertips on them — and
// CAPTURE_TUBE_SPANS past the caps toward the tube, with
// CAPTURE_MARGIN_SPANS of context along the horn (scene → image is
// toScenePoint's own inverse, as in the press detector's own rect). Clamped
// inside the frame; null when degenerate, too small, or off the frame.
export function captureRect(
  region: ValveBlockRegion, videoWidth: number, videoHeight: number,
): RegionRect | null {
  const spanPixels = region.span * videoHeight;
  const pressX = -region.press.x * videoWidth;
  const pressY = -region.press.y * videoHeight;
  const pressLength = Math.hypot(pressX, pressY);
  if (pressLength < 1e-6) return null;
  const width = Math.round(
    spanPixels * (region.alongSpans + 2 * CAPTURE_MARGIN_SPANS));
  const height = Math.round(
    spanPixels * (CAPTURE_FINGER_SPANS + CAPTURE_TUBE_SPANS));
  if (width < 6 || height < 6) return null;
  // The caps row sits off-centre: the crop's middle moves AGAINST the press
  // direction by half the finger/tube imbalance.
  const shift = spanPixels * (CAPTURE_FINGER_SPANS - CAPTURE_TUBE_SPANS) / 2;
  const centerX =
    (0.5 - region.center.x) * videoWidth - (pressX / pressLength) * shift;
  const centerY =
    (0.5 - region.center.y) * videoHeight - (pressY / pressLength) * shift;
  const left = Math.round(
    Math.max(0, Math.min(centerX - width / 2, videoWidth - width)));
  const top = Math.round(
    Math.max(0, Math.min(centerY - height / 2, videoHeight - height)));
  if (left + width > videoWidth || top + height > videoHeight) return null;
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
  // block of valves, focused on the fingers and buttons — on new video
  // frames only, while recording. Returns whether the store filled up
  // (recording should stop).
  update(
    video: HTMLVideoElement, region: ValveBlockRegion | null,
    pressed: boolean, shiftSpans: number, timestampMs: number,
  ): boolean {
    if (!this.recording || !region ||
        video.videoWidth === 0 || video.readyState < 2) {
      return false;
    }
    if (timestampMs - this.lastCaptureMs < CAPTURE_INTERVAL_MS) return false;
    if (video.currentTime === this.lastVideoTime) return false;
    this.lastVideoTime = video.currentTime;
    this.lastCaptureMs = timestampMs;
    const videoWidth = video.videoWidth;
    const videoHeight = video.videoHeight;
    const crop = captureRect(region, videoWidth, videoHeight);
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
