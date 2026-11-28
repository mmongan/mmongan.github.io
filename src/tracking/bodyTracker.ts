// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The camera and recognition pipeline: getUserMedia lifecycle, the MediaPipe
// Pose Landmarker and Face Detector, and the per-video-frame detection loop.
// There is deliberately NO full hand tracking: a playing grip wrapped around
// an instrument is exactly what a hand tracker loses, so each arm is tracked
// as ELBOW, WRIST, and PALM from the body pose — the palm from BlazePose's
// hand-edge landmarks when they are visible, otherwise extrapolated a short
// way along the forearm, which keeps a palm estimate even with the hand
// buried in the instrument. Everything is on-device — video frames and
// detections never leave the browser — and the camera starts only from an
// explicit user action reaching start(). The MediaPipe wasm runtime and the
// models are served from this app (src/public/mediapipe, populated by
// `npm run sync-assets`), so the deployed site needs no third-party CDN.
// This is the only module that touches MediaPipe types; consumers receive
// smoothed scene-space ArmPose and FacePose values.

import { FaceDetector, FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { ArmPose, FacePose, ScenePoint, Side } from './bodyPose';
import {
  ArmSmoother, FACE_KEYPOINT_COUNT, FACE_MOUTH, PointSmoother, toScenePoint,
} from './bodyPose';
import { ArmCoaster } from './armCoasting';

const WASM_PATH = 'mediapipe/wasm';
const POSE_MODEL_PATH = 'mediapipe/pose_landmarker_lite.task';
const FACE_MODEL_PATH = 'mediapipe/blaze_face_short_range.tflite';

// BlazePose landmark indices for the arms. "index" and "pinky" are the
// knuckle-edge points of the hand, whose midpoint approximates the palm.
const ARM_LANDMARKS: Record<Side, { elbow: number; wrist: number; index: number; pinky: number }> = {
  left: { elbow: 13, wrist: 15, index: 19, pinky: 17 },
  right: { elbow: 14, wrist: 16, index: 20, pinky: 18 },
};
// An arm counts as seen when its wrist is at least this visible.
const MIN_VISIBILITY = 0.5;
// Palm fallback: how far past the wrist, in forearm lengths, the palm sits
// when the hand-edge landmarks are hidden (by the instrument, say).
const PALM_FOREARM_FRACTION = 0.25;

export interface BodyTrackerCallbacks {
  // `face` is the face detector's smoothed keypoints in scene coordinates,
  // or null when no face (or no face model) is available. Its mouth centre
  // anchors the trumpet.
  onFrame: (arms: ArmPose[], timestampMs: number, face: FacePose | null) => void;
  onStatus: (text: string) => void;
}

interface PoseLandmarkPoint {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export class BodyTracker {
  private landmarker: PoseLandmarker | null = null;
  private faceDetector: FaceDetector | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastTimestampMs = -1;
  private smoother = new ArmSmoother();
  private coaster = new ArmCoaster();
  private faceSmoothers = Array.from(
    { length: FACE_KEYPOINT_COUNT }, () => new PointSmoother());

  constructor(
    private video: HTMLVideoElement,
    private callbacks: BodyTrackerCallbacks,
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
    this.callbacks.onStatus('Loading body model…');
    const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
    this.landmarker = await this.createLandmarker(fileset);
    this.faceDetector = await this.createFaceDetector(fileset);
    this.running = true;
    this.lastTimestampMs = -1;
    this.smoother.forget();
    this.coaster.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.scheduleDetect();
    this.callbacks.onStatus('Tracking. Video stays on this device.');
  }

  private async createLandmarker(
    fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
  ): Promise<PoseLandmarker> {
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: POSE_MODEL_PATH, delegate },
      runningMode: 'VIDEO' as const,
      numPoses: 1,
    });
    try {
      return await PoseLandmarker.createFromOptions(fileset, options('GPU'));
    } catch {
      this.callbacks.onStatus('GPU unavailable; tracking on CPU…');
      return await PoseLandmarker.createFromOptions(fileset, options('CPU'));
    }
  }

  // Face detection is an enhancement, not a requirement: without it the app
  // runs arms-only and the horn loses its mouth anchor.
  private async createFaceDetector(
    fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
  ): Promise<FaceDetector | null> {
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: FACE_MODEL_PATH, delegate },
      runningMode: 'VIDEO' as const,
    });
    try {
      return await FaceDetector.createFromOptions(fileset, options('GPU'));
    } catch {
      try {
        return await FaceDetector.createFromOptions(fileset, options('CPU'));
      } catch (error) {
        console.warn('Face detection unavailable; the horn will not anchor to the mouth.', error);
        return null;
      }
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
    const landmarks = this.landmarker.detectForVideo(this.video, timestampMs)
      .landmarks[0] ?? null;
    const arms: ArmPose[] = [];
    for (const side of ['left', 'right'] as const) {
      const arm = landmarks && this.buildArm(side, landmarks, timestampMs);
      if (arm) arms.push(this.smoother.smooth(arm));
    }
    // Arms the tracker lost this frame coast through brief occlusions.
    this.callbacks.onFrame(
      this.coaster.apply(arms, timestampMs), timestampMs, this.detectFace(timestampMs));
  }

  private buildArm(
    side: Side, landmarks: PoseLandmarkPoint[], timestampMs: number,
  ): ArmPose | null {
    const indices = ARM_LANDMARKS[side];
    const elbowRaw = landmarks[indices.elbow];
    const wristRaw = landmarks[indices.wrist];
    if (!elbowRaw || !wristRaw) return null;
    if ((wristRaw.visibility ?? 1) < MIN_VISIBILITY ||
      (elbowRaw.visibility ?? 1) < MIN_VISIBILITY) return null;
    const elbow = toScenePoint({ x: elbowRaw.x, y: elbowRaw.y, z: 0 });
    const wrist = toScenePoint({ x: wristRaw.x, y: wristRaw.y, z: 0 });
    // Palm: the hand-edge midpoint when the hand is visible, otherwise a
    // short extrapolation along the forearm — so an instrument hiding the
    // hand never hides the palm estimate.
    const indexRaw = landmarks[indices.index];
    const pinkyRaw = landmarks[indices.pinky];
    const handVisible = !!indexRaw && !!pinkyRaw &&
      (indexRaw.visibility ?? 1) >= MIN_VISIBILITY &&
      (pinkyRaw.visibility ?? 1) >= MIN_VISIBILITY;
    const palm: ScenePoint = handVisible
      ? toScenePoint({
        x: (indexRaw.x + pinkyRaw.x) / 2, y: (indexRaw.y + pinkyRaw.y) / 2, z: 0,
      })
      : {
        x: wrist.x + (wrist.x - elbow.x) * PALM_FOREARM_FRACTION,
        y: wrist.y + (wrist.y - elbow.y) * PALM_FOREARM_FRACTION,
        z: 0,
      };
    return { side, elbow, wrist, palm, timestampMs };
  }

  private detectFace(timestampMs: number): FacePose | null {
    if (!this.faceDetector) return null;
    const keypoints = this.faceDetector.detectForVideo(this.video, timestampMs)
      .detections[0]?.keypoints;
    if (!keypoints || keypoints.length < FACE_KEYPOINT_COUNT) return null;
    const scenePoints = keypoints.slice(0, FACE_KEYPOINT_COUNT).map((keypoint, index) =>
      this.faceSmoothers[index]?.smooth(
        toScenePoint({ x: keypoint.x, y: keypoint.y, z: 0 }), timestampMs) ??
      toScenePoint({ x: keypoint.x, y: keypoint.y, z: 0 }));
    const mouth = scenePoints[FACE_MOUTH];
    if (!mouth) return null;
    return { keypoints: scenePoints, mouth, timestampMs };
  }

  stop(): void {
    this.running = false;
    this.landmarker?.close();
    this.landmarker = null;
    this.faceDetector?.close();
    this.faceDetector = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.smoother.forget();
    this.coaster.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.callbacks.onFrame([], this.lastTimestampMs + 1, null);
    this.callbacks.onStatus('Camera off.');
  }
}
