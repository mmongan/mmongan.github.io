// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The camera and recognition pipeline: getUserMedia lifecycle, the MediaPipe
// Pose Landmarker, Face Detector, and HAND LANDMARKER, and the
// per-video-frame detection loop. Hands are PROPERLY tracked: when the Hand
// Landmarker sees a hand (matched to its arm by wrist proximity, never by
// its handedness label — selfie feeds flip it), its landmarks supply the
// true knuckle-midpoint palm reach and real FINGERTIPS; the palm itself is
// ATTACHED TO THE FOREARM (it keeps only the estimate's distance past the
// wrist, placed along the elbow→wrist line). A hand wrapped around an
// instrument is exactly what a hand model loses, so BlazePose's own
// hand-edge estimates and the wrist-offset memories remain underneath as
// the fallback. Everything is on-device — video frames and
// detections never leave the browser — and the camera starts only from an
// explicit user action reaching start(). The MediaPipe wasm runtime and the
// models are served from this app (src/public/mediapipe, populated by
// `npm run sync-assets`), so the deployed site needs no third-party CDN.
// This is the only module that touches MediaPipe types; consumers receive
// smoothed scene-space ArmPose and FacePose values.

import {
  FaceDetector, FilesetResolver, HandLandmarker, PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type { ArmPose, FacePose, ScenePoint, Side } from './bodyPose';
import {
  ArmSmoother, FACE_KEYPOINT_COUNT, FACE_MOUTH, PointSmoother, PointStabilizer, toScenePoint,
} from './bodyPose';
import { ArmCoaster } from './armCoasting';
import { ArmSkeleton } from './armSkeleton';

const WASM_PATH = 'mediapipe/wasm';
const POSE_MODEL_PATH = 'mediapipe/pose_landmarker_lite.task';
const FACE_MODEL_PATH = 'mediapipe/blaze_face_short_range.tflite';
const HAND_MODEL_PATH = 'mediapipe/hand_landmarker.task';

// Hand Landmarker indices: the wrist, the thumb/index/pinky TIPS, and the
// index/pinky knuckles (MCP) whose midpoint is the true palm.
const HAND_THUMB_TIP = 4;
const HAND_INDEX_KNUCKLE = 5;
const HAND_INDEX_TIP = 8;
const HAND_PINKY_KNUCKLE = 17;
const HAND_PINKY_TIP = 20;
const HAND_WRIST = 0;
// A detected hand belongs to the arm whose pose wrist is within this image
// distance of the hand's own wrist; otherwise it is ignored.
const HAND_MATCH_RADIUS = 0.15;

// BlazePose landmark indices for the arms. "index" and "pinky" are the
// knuckle-edge points of the hand, whose midpoint approximates the palm;
// with "thumb" they are also the FINGER points each arm carries.
const ARM_LANDMARKS: Record<
  Side,
  { shoulder: number; elbow: number; wrist: number;
    index: number; pinky: number; thumb: number }
> = {
  left: { shoulder: 11, elbow: 13, wrist: 15, index: 19, pinky: 17, thumb: 21 },
  right: { shoulder: 12, elbow: 14, wrist: 16, index: 20, pinky: 18, thumb: 22 },
};
// BlazePose's face landmarks (nose, eyes, ears, mouth: 0–10): their z is
// the DEPTH ORIGIN every delivered depth is rebased against — the face sits
// AT the z=0 view plane (hip-origin absolute z means nothing here, and a
// face carried toward the render camera balloons until it fills the frame)
// while arm depths keep their offsets RELATIVE to the face, so the horn's
// axis can still leave the image plane. Averaged over every visible one —
// single-landmark z is the noisiest thing BlazePose produces, and averaging
// steadies it.
const FACE_DEPTH_LANDMARK_COUNT = 11;
// Depth gets its own slow smoothing on top: x/y must follow the player
// quickly, but the face's distance from the camera changes slowly, so a
// long time constant trades lag nobody sees for stability everyone does.
const DEPTH_TIME_CONSTANT_MS = 500;
// A landmark counts as seen when it is at least this visible.
const MIN_VISIBILITY = 0.5;
// Every delivered point rides a slack rope (see PointStabilizer): jitter
// inside the slack radius (scene units, fractions of the frame height)
// never moves the stabilized point at all, while real motion follows with
// at most the slack as lag. Hands get the widest slack — a playing grip
// barely moves and its landmarks jitter the most; shoulders, elbows, and
// face keypoints get a tighter one.
const HAND_SLACK = 0.015;
const ARM_SLACK = 0.008;
const FACE_SLACK = 0.008;
// Hands and the face come from different depth estimates, and BlazePose's
// hand depth is systematically offset from the face's. TOUCHING YOUR FACE
// CALIBRATES it: whenever a palm sits on the face in the image (within
// this radius of the mouth, in normalized scene units), the remaining depth
// gap feeds a slowly-learned bias that is subtracted from every arm depth —
// so a hand at your face reads AT your face's depth.
const DEPTH_CALIBRATION_RADIUS = 0.08;
const DEPTH_CALIBRATION_BLEND = 0.05;
// A hand obscured by the instrument is STABILIZED from the arm: the forearm
// (elbow→wrist offset) remembered from the last frame whose wrist was
// visible rides the live elbow for up to this long, so the hidden hand
// follows the still-tracked elbow instead of dropping out. While playing,
// the grip's forearm geometry barely changes, so the memory is generous.
const FOREARM_MEMORY_MS = 10_000;
// Palm fallback: how far past the wrist, in forearm lengths, the palm sits
// when the hand-edge landmarks are hidden (by the instrument, say).
const PALM_FOREARM_FRACTION = 0.25;

export interface BodyTrackerCallbacks {
  // `face` is the face detector's smoothed keypoints in scene coordinates,
  // or null when no face (or no face model) is available.
  onFrame: (arms: ArmPose[], timestampMs: number, face: FacePose | null) => void;
  onStatus: (text: string) => void;
}

interface PoseLandmarkPoint {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

// The last well-tracked forearm per side (scene-space elbow→wrist offset):
// the anchor that stabilizes an instrument-obscured hand.
interface ForearmMemory {
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  timestampMs: number;
}

export class BodyTracker {
  private landmarker: PoseLandmarker | null = null;
  private faceDetector: FaceDetector | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastTimestampMs = -1;
  private smoother = new ArmSmoother();
  private coaster = new ArmCoaster();
  private skeleton = new ArmSkeleton();
  private faceSmoothers = Array.from(
    { length: FACE_KEYPOINT_COUNT }, () => new PointSmoother());
  private depthSmoother = new PointSmoother(DEPTH_TIME_CONSTANT_MS);
  private handLandmarker: HandLandmarker | null = null;
  private forearms = new Map<Side, ForearmMemory>();
  // Each finger's last tracked offset FROM THE WRIST (per `${side}-${key}`):
  // a gripping hand hides its fingers, which then ride the wrist rigidly —
  // the same idea as the forearm memory.
  private fingerOffsets = new Map<string, ForearmMemory>();
  // The learned hand-vs-face depth offset (see DEPTH_CALIBRATION_RADIUS).
  private depthBias = 0;
  // Per-point slack-rope stabilizers (see HAND_SLACK/ARM_SLACK/FACE_SLACK),
  // keyed by side+joint for arms and by index for face keypoints.
  private pointStabilizers = new Map<string, PointStabilizer>();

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
    this.handLandmarker = await this.createHandLandmarker(fileset);
    this.running = true;
    this.lastTimestampMs = -1;
    this.smoother.forget();
    this.coaster.forget();
    this.skeleton.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.depthSmoother.forget();
    this.forearms.clear();
    this.fingerOffsets.clear();
    this.pointStabilizers.forEach(stabilizer => stabilizer.forget());
    this.depthBias = 0;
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
  // simply runs arms-only.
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
        console.warn('Face detection unavailable; running arms-only.', error);
        return null;
      }
    }
  }

  // Hand tracking is an enhancement, not a requirement: without it the
  // hands fall back to BlazePose's own estimates.
  private async createHandLandmarker(
    fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
  ): Promise<HandLandmarker | null> {
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: HAND_MODEL_PATH, delegate },
      runningMode: 'VIDEO' as const,
      numHands: 2,
    });
    try {
      return await HandLandmarker.createFromOptions(fileset, options('GPU'));
    } catch {
      try {
        return await HandLandmarker.createFromOptions(fileset, options('CPU'));
      } catch (error) {
        console.warn('Hand tracking unavailable; using pose-based hands.', error);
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
    const hands = this.matchHands(landmarks,
      this.handLandmarker?.detectForVideo(this.video, timestampMs).landmarks ?? []);
    // The face DEFINES the depth origin: its pose-model depth is subtracted
    // from every arm point, so the face sits at the z=0 view plane and the
    // arms keep only their depth relative to it.
    const depthOrigin = this.faceDepth(landmarks, timestampMs);
    const arms: ArmPose[] = [];
    for (const side of ['left', 'right'] as const) {
      const arm = landmarks &&
        this.buildArm(side, landmarks, hands.get(side) ?? null, timestampMs, depthOrigin);
      if (arm) arms.push(this.skeleton.constrain(this.smoother.smooth(arm)));
    }
    const face = this.detectFace(timestampMs);
    // Arms the tracker lost this frame coast through brief occlusions.
    this.callbacks.onFrame(
      this.coaster.apply(this.calibrateArmDepth(arms, face), timestampMs),
      timestampMs, face);
  }

  // Assigns each detected hand to the arm whose POSE wrist is nearest its
  // own wrist — never by the handedness label, which selfie feeds flip.
  // Hands too far from any pose wrist are ignored.
  private matchHands(
    pose: PoseLandmarkPoint[] | null, hands: PoseLandmarkPoint[][],
  ): Map<Side, PoseLandmarkPoint[]> {
    const matched = new Map<Side, PoseLandmarkPoint[]>();
    if (!pose) return matched;
    for (const hand of hands) {
      const handWrist = hand[HAND_WRIST];
      if (!handWrist) continue;
      let bestSide: Side | null = null;
      let bestDistance = HAND_MATCH_RADIUS;
      for (const side of ['left', 'right'] as const) {
        if (matched.has(side)) continue;
        const poseWrist = pose[ARM_LANDMARKS[side].wrist];
        if (!poseWrist) continue;
        const distance = Math.hypot(
          handWrist.x - poseWrist.x, handWrist.y - poseWrist.y);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestSide = side;
        }
      }
      if (bestSide) matched.set(bestSide, hand);
    }
    return matched;
  }

  // Touching your face calibrates hand depth: the learned bias is removed
  // from every arm point, and while a palm sits on the face in the image,
  // the remaining palm-vs-mouth depth gap feeds the bias — integrating the
  // residual to zero, so a hand at your face reads at your face's depth.
  private calibrateArmDepth(arms: ArmPose[], face: FacePose | null): ArmPose[] {
    const lower = (point: ScenePoint): ScenePoint =>
      ({ x: point.x, y: point.y, z: point.z - this.depthBias });
    const corrected = this.depthBias === 0 ? arms : arms.map(arm => ({
      ...arm,
      shoulder: lower(arm.shoulder),
      elbow: lower(arm.elbow),
      wrist: lower(arm.wrist),
      palm: lower(arm.palm),
      thumb: lower(arm.thumb),
      index: lower(arm.index),
      pinky: lower(arm.pinky),
      hand: arm.hand?.map(lower),
    }));
    const mouth = face?.mouth;
    if (mouth) {
      for (const arm of corrected) {
        const planar = Math.hypot(arm.palm.x - mouth.x, arm.palm.y - mouth.y);
        if (planar <= DEPTH_CALIBRATION_RADIUS) {
          this.depthBias += (arm.palm.z - mouth.z) * DEPTH_CALIBRATION_BLEND;
        }
      }
    }
    return corrected;
  }

  // The face's depth from the pose model's face landmarks — the DEPTH
  // ORIGIN every arm point is rebased against, putting the face at the z=0
  // view plane while hands keep their depth relative to it, so the
  // mouth→grip axis can still point out of the image plane — a corridor
  // that extends away from the FRONT of the face, not sideways. Averaged
  // over every visible face landmark and smoothed slowly, because raw
  // BlazePose z jitters far more than x/y.
  private faceDepth(landmarks: PoseLandmarkPoint[] | null, timestampMs: number): number {
    let sum = 0;
    let count = 0;
    for (let index = 0; index < FACE_DEPTH_LANDMARK_COUNT; index++) {
      const landmark = landmarks?.[index];
      if (!landmark || (landmark.visibility ?? 1) < MIN_VISIBILITY) continue;
      sum += landmark.z;
      count++;
    }
    if (count === 0) return 0;
    return this.depthSmoother.smooth(
      { x: 0, y: 0, z: sum / count }, timestampMs).z;
  }

  private buildArm(
    side: Side, landmarks: PoseLandmarkPoint[],
    hand: PoseLandmarkPoint[] | null, timestampMs: number, depthOrigin: number,
  ): ArmPose | null {
    const indices = ARM_LANDMARKS[side];
    const elbowRaw = landmarks[indices.elbow];
    if (!elbowRaw || (elbowRaw.visibility ?? 1) < MIN_VISIBILITY) return null;
    // Landmark z is kept, REBASED to the face (negative toward the camera,
    // in roughly the same normalized scale as x), so hands reaching toward
    // the camera really come forward in the scene — forward of the face at
    // the z=0 view plane, not of BlazePose's hip origin.
    const scene = (raw: PoseLandmarkPoint): ScenePoint =>
      toScenePoint({ x: raw.x, y: raw.y, z: raw.z - depthOrigin });
    const elbow = this.stabilize(`${side}-elbow`, ARM_SLACK,
      scene(elbowRaw), timestampMs);
    // Shoulder: the upper arm's root, and the torso's facing when paired
    // with the other side. Falls back onto the elbow (a collapsed upper
    // arm) rather than dropping a trackable arm.
    const shoulderRaw = landmarks[indices.shoulder];
    const shoulder = shoulderRaw && (shoulderRaw.visibility ?? 1) >= MIN_VISIBILITY
      ? this.stabilize(`${side}-shoulder`, ARM_SLACK, scene(shoulderRaw), timestampMs)
      : elbow;
    // Wrist: tracked when visible — and its forearm offset remembered — or
    // STABILIZED when the instrument obscures it: the remembered forearm
    // rides the live elbow, so the hidden hand follows the arm rigidly
    // (like a grip on a horn) instead of jittering or dropping to a ghost.
    const wristRaw = landmarks[indices.wrist];
    const wristVisible = !!wristRaw && (wristRaw.visibility ?? 1) >= MIN_VISIBILITY;
    let wrist: ScenePoint;
    if (wristVisible) {
      wrist = this.stabilize(`${side}-wrist`, HAND_SLACK,
        scene(wristRaw), timestampMs);
      this.forearms.set(side, {
        offsetX: wrist.x - elbow.x,
        offsetY: wrist.y - elbow.y,
        offsetZ: wrist.z - elbow.z,
        timestampMs,
      });
    } else {
      const memory = this.forearms.get(side);
      if (!memory || timestampMs - memory.timestampMs > FOREARM_MEMORY_MS) return null;
      wrist = this.stabilize(`${side}-wrist`, HAND_SLACK, {
        x: elbow.x + memory.offsetX,
        y: elbow.y + memory.offsetY,
        z: elbow.z + memory.offsetZ,
      }, timestampMs);
    }
    // The PROPERLY tracked hand: when the Hand Landmarker sees this hand,
    // ALL 21 of its landmarks are converted and ATTACHED to the pose model's
    // wrist — the two models disagree slightly, so each landmark is kept as
    // its OFFSET from the hand's own wrist landmark, stabilized in that
    // wrist-relative space, and planted on the pose wrist (depth included:
    // hand-landmark z is wrist-relative already). The wrist landmark's
    // offset is zero by construction, so the hand's wrist sits EXACTLY on
    // the arm's wrist — stabilizing absolute positions instead lets two
    // slack ropes (the pose wrist's and the hand wrist's) disagree by up to
    // their slack, visibly detaching the drawn hand from the arm.
    const handAnchor = hand?.[HAND_WRIST];
    const handWristScene = handAnchor
      ? toScenePoint({ x: handAnchor.x, y: handAnchor.y, z: 0 })
      : null;
    const handPoints = hand && handWristScene
      ? hand.map((landmark, landmarkIndex) => {
        const point = toScenePoint({ x: landmark.x, y: landmark.y, z: 0 });
        const offset = this.stabilize(`${side}-hand-${landmarkIndex}`, HAND_SLACK, {
          x: point.x - handWristScene.x,
          y: point.y - handWristScene.y,
          z: landmark.z,
        }, timestampMs);
        return {
          x: wrist.x + offset.x,
          y: wrist.y + offset.y,
          z: wrist.z + offset.z,
        };
      })
      : undefined;
    const handPoint = (index: number): ScenePoint | null =>
      handPoints?.[index] ?? null;
    // Palm: the TRUE knuckle midpoint (index/pinky MCP) when the hand model
    // sees the hand; the BlazePose hand-edge midpoint when only the pose
    // does; otherwise a short extrapolation along the forearm — so an
    // instrument hiding the hand never hides the palm estimate. Whatever
    // produced it, the palm is then ATTACHED TO THE FOREARM below.
    const indexRaw = landmarks[indices.index];
    const pinkyRaw = landmarks[indices.pinky];
    const handVisible = wristVisible && !!indexRaw && !!pinkyRaw &&
      (indexRaw.visibility ?? 1) >= MIN_VISIBILITY &&
      (pinkyRaw.visibility ?? 1) >= MIN_VISIBILITY;
    const indexKnuckle = handPoint(HAND_INDEX_KNUCKLE);
    const pinkyKnuckle = handPoint(HAND_PINKY_KNUCKLE);
    let palmTarget: ScenePoint;
    if (indexKnuckle && pinkyKnuckle) {
      palmTarget = {
        x: (indexKnuckle.x + pinkyKnuckle.x) / 2,
        y: (indexKnuckle.y + pinkyKnuckle.y) / 2,
        z: (indexKnuckle.z + pinkyKnuckle.z) / 2,
      };
    } else if (handVisible) {
      palmTarget = toScenePoint({
        x: (indexRaw.x + pinkyRaw.x) / 2,
        y: (indexRaw.y + pinkyRaw.y) / 2,
        z: (indexRaw.z + pinkyRaw.z) / 2 - depthOrigin,
      });
    } else {
      palmTarget = {
        x: wrist.x + (wrist.x - elbow.x) * PALM_FOREARM_FRACTION,
        y: wrist.y + (wrist.y - elbow.y) * PALM_FOREARM_FRACTION,
        z: wrist.z + (wrist.z - elbow.z) * PALM_FOREARM_FRACTION,
      };
    }
    // The palm is ATTACHED TO THE FOREARM: only the estimate's REACH (its
    // distance past the wrist) is kept, and the palm sits that far along
    // the elbow→wrist line — a hand model reading a playing grip flails in
    // orientation, but the arm the hand hangs from does not. A degenerate
    // forearm passes the estimate through untouched.
    const forearmX = wrist.x - elbow.x;
    const forearmY = wrist.y - elbow.y;
    const forearmZ = wrist.z - elbow.z;
    const forearmLength = Math.hypot(forearmX, forearmY, forearmZ);
    if (forearmLength > 1e-6) {
      const reach = Math.hypot(
        palmTarget.x - wrist.x, palmTarget.y - wrist.y, palmTarget.z - wrist.z);
      palmTarget = {
        x: wrist.x + (forearmX / forearmLength) * reach,
        y: wrist.y + (forearmY / forearmLength) * reach,
        z: wrist.z + (forearmZ / forearmLength) * reach,
      };
    }
    const palm = this.stabilize(`${side}-palm`, HAND_SLACK, palmTarget, timestampMs);
    // Fingers: REAL fingertips from the hand model when it sees the hand;
    // BlazePose's own thumb/index/pinky points when only the pose does (and
    // either way the offsets from the WRIST — the hand's anatomical root —
    // are remembered); a gripping hand hides them, and they then ride the
    // wrist rigidly on the remembered offset — collapsing onto the palm
    // only if they have never been seen.
    const poseFinger = (raw: PoseLandmarkPoint | undefined): ScenePoint | null =>
      raw && (raw.visibility ?? 1) >= MIN_VISIBILITY ? scene(raw) : null;
    const finger = (
      key: 'thumb' | 'index' | 'pinky', tracked: ScenePoint | null,
    ): ScenePoint => {
      const memoryKey = `${side}-${key}`;
      if (tracked) {
        const point = this.stabilize(memoryKey, HAND_SLACK, tracked, timestampMs);
        this.fingerOffsets.set(memoryKey, {
          offsetX: point.x - wrist.x,
          offsetY: point.y - wrist.y,
          offsetZ: point.z - wrist.z,
          timestampMs,
        });
        return point;
      }
      const memory = this.fingerOffsets.get(memoryKey);
      if (memory && timestampMs - memory.timestampMs <= FOREARM_MEMORY_MS) {
        return this.stabilize(memoryKey, HAND_SLACK, {
          x: wrist.x + memory.offsetX,
          y: wrist.y + memory.offsetY,
          z: wrist.z + memory.offsetZ,
        }, timestampMs);
      }
      return { x: palm.x, y: palm.y, z: palm.z };
    };
    return {
      side, shoulder, elbow, wrist, palm,
      thumb: finger('thumb',
        handPoint(HAND_THUMB_TIP) ?? poseFinger(landmarks[indices.thumb])),
      index: finger('index', handPoint(HAND_INDEX_TIP) ?? poseFinger(indexRaw)),
      pinky: finger('pinky', handPoint(HAND_PINKY_TIP) ?? poseFinger(pinkyRaw)),
      hand: handPoints,
      timestampMs,
    };
  }

  private stabilize(
    key: string, slack: number, point: ScenePoint, timestampMs: number,
  ): ScenePoint {
    let stabilizer = this.pointStabilizers.get(key);
    if (!stabilizer) {
      stabilizer = new PointStabilizer(slack);
      this.pointStabilizers.set(key, stabilizer);
    }
    return stabilizer.stabilize(point, timestampMs);
  }

  private detectFace(timestampMs: number): FacePose | null {
    if (!this.faceDetector) return null;
    const keypoints = this.faceDetector.detectForVideo(this.video, timestampMs)
      .detections[0]?.keypoints;
    if (!keypoints || keypoints.length < FACE_KEYPOINT_COUNT) return null;
    // The face DEFINES the depth origin, so its keypoints sit at z=0 — the
    // view plane — by construction; every arm depth is rebased to match.
    // Each keypoint is STABILIZED (jitter inside the slack never moves it)
    // and then smoothed.
    const scenePoints = keypoints.slice(0, FACE_KEYPOINT_COUNT).map((keypoint, index) => {
      const stabilized = this.stabilize(`face-${index}`, FACE_SLACK,
        toScenePoint({ x: keypoint.x, y: keypoint.y, z: 0 }), timestampMs);
      return this.faceSmoothers[index]?.smooth(stabilized, timestampMs) ?? stabilized;
    });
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
    this.handLandmarker?.close();
    this.handLandmarker = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.smoother.forget();
    this.coaster.forget();
    this.skeleton.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.depthSmoother.forget();
    this.forearms.clear();
    this.fingerOffsets.clear();
    this.pointStabilizers.forEach(stabilizer => stabilizer.forget());
    this.depthBias = 0;
    this.callbacks.onFrame([], this.lastTimestampMs + 1, null);
    this.callbacks.onStatus('Camera off.');
  }
}
