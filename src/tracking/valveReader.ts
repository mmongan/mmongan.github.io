// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Captures the valve-stem window only. Pipe and tube line detection are
// deliberately absent: the stem block is placed by the face and arm pose.

import type { ValveClassifier } from './valveClassifier';

export const VALVE_READ_PIXELS = 128;
export const WINDOW_JUMP_FRACTION = 0.1;

export interface ValveEstimate {
  distanceFromClosed: number | null;
  fraction: number | null;
  fingerDrop: number | null;
  pressedProbability?: number;
}

export interface WindowPlacement {
  x: number;
  y: number;
  scale: number;
}

export interface FingerTipWitness {
  left: { x: number; y: number };
  handTopY: number;
  facingX?: number;
  facingY?: number;
  mouthX?: number;
  mouthY?: number;
}

export interface CapturedWindow {
  image: ImageData;
  earSpanPx: number;
  pipeLocated?: false;
}

export class ValveReader {
  private canvas: HTMLCanvasElement;
  private context: CanvasRenderingContext2D | null;
  private window: CapturedWindow | null = null;

  constructor(doc: Document = document) {
    this.canvas = doc.createElement('canvas');
    this.canvas.width = VALVE_READ_PIXELS;
    this.canvas.height = VALVE_READ_PIXELS;
    this.context = this.canvas.getContext('2d', { willReadFrequently: true });
  }

  setClassifier(_classifier: ValveClassifier | null): void {}

  reset(): void {
    this.window = null;
  }

  takeCapturedWindow(): CapturedWindow | null {
    const window = this.window;
    this.window = null;
    return window;
  }

  read(
    _luma: Float32Array,
    _size: number,
    _earSpanPx: number,
  ): ValveEstimate[] {
    return Array.from({ length: 3 }, () => ({
      distanceFromClosed: null,
      fraction: null,
      fingerDrop: null,
    }));
  }

  scan(
    video: HTMLVideoElement,
    sourceX: number,
    sourceY: number,
    cropSide: number,
    earSpan: number,
    _fingerWitness: FingerTipWitness | null = null,
  ): ValveEstimate[] {
    const context = this.context;
    if (!context ||
        !(video.videoWidth > 0) ||
        !(video.videoHeight > 0) ||
        !(cropSide > 0) ||
        !(earSpan > 0)) {
      this.reset();
      return this.read(new Float32Array(), 0, 0);
    }
    context.drawImage(video, sourceX, sourceY, cropSide, cropSide,
      0, 0, VALVE_READ_PIXELS, VALVE_READ_PIXELS);
    const image = context.getImageData(0, 0, VALVE_READ_PIXELS, VALVE_READ_PIXELS);
    const earSpanPx = earSpan * video.videoHeight *
      (VALVE_READ_PIXELS / cropSide);
    this.window = { image, earSpanPx, pipeLocated: false };
    return this.read(new Float32Array(), 0, earSpanPx);
  }
}
