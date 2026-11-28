// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The camera and recognition pipeline: getUserMedia lifecycle, the MediaPipe
// HandLandmarker, and the per-video-frame detection loop. Everything is
// on-device — video frames and landmarks never leave the browser — and the
// camera starts only from an explicit user action reaching start(). The
// MediaPipe wasm runtime and the hand model are served from this app
// (src/public/mediapipe, populated by `npm run sync-assets`), so the deployed
// site needs no third-party CDN. This is the only module that touches
// MediaPipe types; consumers receive smoothed scene-space HandPose frames.

import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandPose } from './handPose';
import { HandSmoother, toScenePose } from './handPose';

const WASM_PATH = 'mediapipe/wasm';
const MODEL_PATH = 'mediapipe/hand_landmarker.task';

export interface HandTrackerCallbacks {
  onFrame: (hands: HandPose[], timestampMs: number) => void;
  onStatus: (text: string) => void;
}

export class HandTracker {
  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastTimestampMs = -1;
  private smoother = new HandSmoother();

  constructor(
    private video: HTMLVideoElement,
    private callbacks: HandTrackerCallbacks,
  ) {}

  get active(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.callbacks.onStatus('Requesting camera…');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.callbacks.onStatus('Loading hand model…');
    const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
    this.landmarker = await this.createLandmarker(fileset);
    this.running = true;
    this.lastTimestampMs = -1;
    this.smoother.forget();
    this.scheduleDetect();
    this.callbacks.onStatus('Tracking. Video stays on this device.');
  }

  private async createLandmarker(
    fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
  ): Promise<HandLandmarker> {
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: MODEL_PATH, delegate },
      runningMode: 'VIDEO' as const,
      numHands: 2,
    });
    try {
      return await HandLandmarker.createFromOptions(fileset, options('GPU'));
    } catch {
      this.callbacks.onStatus('GPU unavailable; tracking on CPU…');
      return await HandLandmarker.createFromOptions(fileset, options('CPU'));
    }
  }

  // Detection rides the video's own frames when the browser offers
  // requestVideoFrameCallback; otherwise it falls back to the display clock.
  private scheduleDetect(): void {
    if (!this.running) return;
    if ('requestVideoFrameCallback' in this.video) {
      this.video.requestVideoFrameCallback((_now, metadata) => {
        this.detect(metadata.mediaTime * 1000);
        this.scheduleDetect();
      });
    } else {
      requestAnimationFrame(() => {
        this.detect(performance.now());
        this.scheduleDetect();
      });
    }
  }

  private detect(timestampMs: number): void {
    if (!this.running || !this.landmarker) return;
    // detectForVideo requires strictly increasing timestamps; a repeated or
    // rewound mediaTime is skipped rather than passed twice.
    if (timestampMs <= this.lastTimestampMs) return;
    this.lastTimestampMs = timestampMs;
    const result = this.landmarker.detectForVideo(this.video, timestampMs);
    const hands = result.landmarks.map((landmarks, index) =>
      this.smoother.smooth(toScenePose(
        result.handedness[index]?.[0]?.categoryName ?? 'Right',
        landmarks,
        timestampMs,
      )));
    this.callbacks.onFrame(hands, timestampMs);
  }

  stop(): void {
    this.running = false;
    this.landmarker?.close();
    this.landmarker = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.smoother.forget();
    this.callbacks.onFrame([], this.lastTimestampMs + 1);
    this.callbacks.onStatus('Camera off.');
  }
}
