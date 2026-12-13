// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The camera and recognition pipeline: getUserMedia lifecycle, the MediaPipe
// POSE LANDMARKER (the full model — the arms are the whole tracking story,
// so they get the strongest tracker; ONE model, run every frame), and the
// per-video-frame detection loop. There is deliberately NO hand or finger
// tracking: a playing grip wrapped around an instrument is exactly what a
// hand model loses, so each arm ends at the PALM DERIVED FROM THE ARM
// ITSELF — the hand-edge landmarks' midpoint when visible, otherwise an
// extrapolation past the wrist, either way ATTACHED TO THE FOREARM (only
// its reach past the wrist is kept). There is NO FACE LANDMARKER either:
// the dedicated 478-point face mesh (iris-centre eyes, traced contours)
// was REMOVED for its inference cost — the POSE MODEL'S OWN FACE LANDMARKS
// (eyes, nose, ears) carry the face every frame at no extra inference. The
// pose model fits the whole head, so the far eye and ear of a profile view
// still land on the head, and a horn and both hands over the lower face
// never cost the eyes and nose. A HORN ON THE LIPS CANNOT WOBBLE THE FACE:
// the delivered MOUTH IS ALWAYS CALCULATED FROM THE EYES AND THE NOSE (the
// face frame: eye-line axis, oriented by the nose; the canonical nose
// drop) — there are no lip landmarks at all, so no mouthpiece can drag the
// mouth, and FACE TRACKING NEVER REQUIRES THE MOUTH OR THE EARS.
// Everything is on-device — video frames and detections never leave the
// browser — and the camera starts only from an explicit user action
// reaching start(). The MediaPipe wasm runtime and the model are served
// from this app (src/public/mediapipe, populated by `npm run sync-assets`),
// so the deployed site needs no third-party CDN. This is the only module
// that touches MediaPipe types; consumers receive smoothed scene-space
// ArmPose and FacePose values.

import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { ArmPose, FacePose, ScenePoint, Side } from './bodyPose';
import {
  ArmSmoother, FACE_KEYPOINT_COUNT, FACE_LEFT_EAR, FACE_LEFT_EYE, FACE_MOUTH,
  FACE_NOSE, FACE_RIGHT_EAR, FACE_RIGHT_EYE, MouthCalibration,
  PointSmoother, PointStabilizer, faceFrame, observedValveGrip, toScenePoint,
} from './bodyPose';
import { ArmCoaster } from './armCoasting';
import { MotionGate } from './motionGate';
import { ArmSkeleton } from './armSkeleton';
import { findPreferredInput } from './mediaInputs';

const WASM_PATH = 'mediapipe/wasm';
const POSE_MODEL_PATH = 'mediapipe/pose_landmarker_full.task';

// BlazePose landmark indices for the arms. "index" and "pinky" are the
// hand edges used for palm reach and as independent valve-crop witnesses.
const ARM_LANDMARKS: Record<
  Side,
  { shoulder: number; elbow: number; wrist: number;
    index: number; pinky: number }
> = {
  left: { shoulder: 11, elbow: 13, wrist: 15, index: 19, pinky: 17 },
  right: { shoulder: 12, elbow: 14, wrist: 16, index: 20, pinky: 18 },
};
// BlazePose's face landmark indices (subject-anatomical, like the arms):
// THE POSE-MODEL FACE, the app's only face source. The body model keeps
// tracking the eyes, nose, and ears long after a horn and both hands cover
// the lower face, and it costs no inference beyond the pose model already
// running for the arms.
const POSE_NOSE = 0;
const POSE_LEFT_EYE = 2;
const POSE_RIGHT_EYE = 5;
const POSE_LEFT_EAR = 7;
const POSE_RIGHT_EAR = 8;
// The mouth corners are NEVER delivered or required — a mouthpiece covers
// and drags exactly these points — they only TEACH the lip calibration
// while both can be seen.
const POSE_MOUTH_LEFT = 9;
const POSE_MOUTH_RIGHT = 10;
// BlazePose's face landmarks (nose, eyes, ears, mouth: 0–10): their z is
// the DEPTH ORIGIN every delivered depth is rebased against — the face sits
// AT the z=0 view plane (hip-origin absolute z means nothing here, and a
// face carried toward the render camera balloons until it fills the frame)
// while arm depths keep their offsets RELATIVE to the face, so hands
// reaching toward the camera come forward relative to the face. Averaged
// over every visible one —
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
// barely moves and its landmarks jitter the most; shoulders and elbows get
// a tighter one; the face gets the TIGHTEST — on the full-window overlay a
// wide dead zone reads as the drawn face drifting off the real one.
const HAND_SLACK = 0.015;
const ARM_SLACK = 0.008;
const FACE_SLACK = 0.003;
// The MOUTH is DERIVED from the eyes and nose through the face frame, so
// keypoint noise is amplified by the frame's rotation and scale before the
// mouth's own stabilizer ever sees it; the mouth gets a WIDER slack than
// the other face points — it anchors the face-normal line, the contact
// sphere, and the lead-pipe scan's held contact, where sitting still on
// the lips matters more than instant response.
const MOUTH_SLACK = 0.006;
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

// Precomputed stabilizer keys, built once: per-frame lookups allocate no
// strings.
interface SideKeys {
  shoulder: string;
  elbow: string;
  wrist: string;
  palm: string;
}

const buildSideKeys = (side: Side): SideKeys => ({
  shoulder: `${side}-shoulder`,
  elbow: `${side}-elbow`,
  wrist: `${side}-wrist`,
  palm: `${side}-palm`,
});

const SIDE_KEYS: Record<Side, SideKeys> = {
  left: buildSideKeys('left'),
  right: buildSideKeys('right'),
};

const FACE_KEYS: readonly string[] = Array.from(
  { length: FACE_KEYPOINT_COUNT }, (_, index) => `face-${index}`);

export interface BodyTrackerCallbacks {
  // `face` is the pose model's smoothed face keypoints in scene
  // coordinates, or null when no face has been seen.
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
  private stream: MediaStream | null = null;
  private running = false;
  private lastTimestampMs = -1;
  private smoother = new ArmSmoother();
  private coaster = new ArmCoaster();
  // The motion-energy gate: freezes a lost arm's coast clock while the
  // image provably holds still around its hand (see motionGate.ts).
  private motionGate = new MotionGate();
  private skeleton = new ArmSkeleton();
  private faceSmoothers = Array.from(
    { length: FACE_KEYPOINT_COUNT }, () => new PointSmoother());
  private depthSmoother = new PointSmoother(DEPTH_TIME_CONSTANT_MS);
  // The learned lip seat: the mouth corners teach it while visible, the
  // delivered mouth is placed through it (see MouthCalibration).
  private mouthCalibration = new MouthCalibration();
  private forearms = new Map<Side, ForearmMemory>();
  // The learned hand-vs-face depth offset (see DEPTH_CALIBRATION_RADIUS).
  private depthBias = 0;
  // Per-point slack-rope stabilizers (see HAND_SLACK/ARM_SLACK/FACE_SLACK),
  // keyed by side+joint for arms and by index for face keypoints.
  private pointStabilizers = new Map<string, PointStabilizer>();
  // The last delivered face, held through frames whose pose face drops out
  // (a fully turned-away head) so the face never flickers off.
  private lastFace: FacePose | null = null;
  // The pending detection callback (so stop() can cancel it) and whether a
  // detection failure was already logged (log once, keep retrying).
  private videoFrameCallbackId: number | null = null;
  private animationFrameId: number | null = null;
  private detectFailureLogged = false;

  constructor(
    private video: HTMLVideoElement,
    private callbacks: BodyTrackerCallbacks,
  ) {}

  get active(): boolean {
    return this.running;
  }

  // The opened camera's human name ('' while the camera is off): WHICH
  // device the browser picked, for the HUD's camera picker.
  get inputLabel(): string {
    return this.stream?.getVideoTracks()[0]?.label ?? '';
  }

  // A deviceId (from mediaInputs' listInputs) opens that exact camera;
  // null prefers a PREFERRED_INPUT_PATTERN match (the C920 webcam —
  // see mediaInputs.ts), the user-facing default when none matches.
  async start(deviceId: string | null = null): Promise<void> {
    if (this.running) return;
    this.callbacks.onStatus('Requesting camera…');
    const chosen = deviceId ??
      await findPreferredInput(navigator.mediaDevices ?? null, 'videoinput');
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 1280 },
        height: { ideal: 720 },
        ...(chosen === null
          ? { facingMode: 'user' }
          : { deviceId: { exact: chosen } }),
      },
      audio: false,
    });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.callbacks.onStatus('Loading body model…');
    const fileset = await FilesetResolver.forVisionTasks(WASM_PATH);
    this.landmarker = await this.createLandmarker(fileset);
    this.running = true;
    this.lastTimestampMs = -1;
    this.smoother.forget();
    this.coaster.forget();
    this.motionGate.reset();
    this.skeleton.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.depthSmoother.forget();
    this.mouthCalibration.forget();
    this.forearms.clear();
    this.pointStabilizers.forEach(stabilizer => stabilizer.forget());
    this.depthBias = 0;
    this.lastFace = null;
    this.detectFailureLogged = false;
    this.scheduleDetect();
    // While tracking runs the status stays EMPTY (and takes no HUD
    // room): the on-device promise reads on the idle screen, and the
    // status line is kept for progress and errors.
    this.callbacks.onStatus('');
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

  // Detection rides the video's own frames when the browser offers
  // requestVideoFrameCallback; otherwise it falls back to the display clock.
  // The pending callback is remembered so stop() can CANCEL it — otherwise
  // each stop/start cycle would leave one more dormant chain re-registering
  // itself on the next start. A throwing detect() must not end the chain
  // either (a lost GPU context would otherwise silently freeze tracking
  // with the camera still on), so the step is guarded: logged once, status
  // shown, and the loop keeps riding.
  private scheduleDetect(): void {
    if (!this.running) return;
    if ('requestVideoFrameCallback' in this.video) {
      this.videoFrameCallbackId =
        this.video.requestVideoFrameCallback((_now, metadata) => {
          this.videoFrameCallbackId = null;
          this.guardedDetect(metadata.mediaTime * 1000);
          this.scheduleDetect();
        });
    } else {
      this.animationFrameId = requestAnimationFrame(() => {
        this.animationFrameId = null;
        this.guardedDetect(performance.now());
        this.scheduleDetect();
      });
    }
  }

  private guardedDetect(timestampMs: number): void {
    try {
      this.detect(timestampMs);
    } catch (error) {
      if (!this.detectFailureLogged) {
        this.detectFailureLogged = true;
        console.error('Body detection failed; tracking continues retrying.', error);
        this.callbacks.onStatus('Tracking hit an error — retrying (see console).');
      }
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
    // The face DEFINES the depth origin: its pose-model depth is subtracted
    // from every arm point, so the face sits at the z=0 view plane and the
    // arms keep only their depth relative to it.
    const depthOrigin = this.faceDepth(landmarks, timestampMs);
    const arms: ArmPose[] = [];
    for (const side of ['left', 'right'] as const) {
      const arm = landmarks &&
        this.buildArm(side, landmarks, timestampMs, depthOrigin);
      if (arm) arms.push(this.skeleton.constrain(this.smoother.smooth(arm)));
    }
    // THE POSE-MODEL FACE, refreshed every frame at no extra inference; a
    // frame whose pose face drops out (a fully turned-away head) keeps the
    // last delivered face, so the face never flickers off mid-track.
    this.lastFace = this.poseFace(landmarks, timestampMs) ?? this.lastFace;
    const face = this.lastFace;
    // Arms the tracker lost this frame coast through brief occlusions —
    // and the MOTION-ENERGY GATE freezes a lost arm's coast clock while
    // the image provably holds still around its hand (a player holding
    // the pose behind the instrument), so an arm obscured at rest stays
    // held instead of expiring. The gate reads pixels only when asked:
    // a fully tracked frame costs nothing.
    const delivered = this.coaster.apply(
      this.calibrateArmDepth(arms, face), timestampMs,
      pose => this.motionGate.still(this.video, pose, timestampMs));
    this.callbacks.onFrame(delivered, timestampMs, face);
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
    timestampMs: number, depthOrigin: number,
  ): ArmPose | null {
    const indices = ARM_LANDMARKS[side];
    const keys = SIDE_KEYS[side];
    const elbowRaw = landmarks[indices.elbow];
    if (!elbowRaw || (elbowRaw.visibility ?? 1) < MIN_VISIBILITY) return null;
    // Landmark z is kept, REBASED to the face (negative toward the camera,
    // in roughly the same normalized scale as x), so hands reaching toward
    // the camera really come forward in the scene — forward of the face at
    // the z=0 view plane, not of BlazePose's hip origin.
    const scene = (raw: PoseLandmarkPoint): ScenePoint =>
      toScenePoint({ x: raw.x, y: raw.y, z: raw.z - depthOrigin });
    const elbow = this.stabilize(keys.elbow, ARM_SLACK,
      scene(elbowRaw), timestampMs);
    // Shoulder: the upper arm's root, and the torso's facing when paired
    // with the other side. Falls back onto the elbow (a collapsed upper
    // arm) rather than dropping a trackable arm.
    const shoulderRaw = landmarks[indices.shoulder];
    const shoulder = shoulderRaw && (shoulderRaw.visibility ?? 1) >= MIN_VISIBILITY
      ? this.stabilize(keys.shoulder, ARM_SLACK, scene(shoulderRaw), timestampMs)
      : elbow;
    // Wrist: tracked when visible — and its forearm offset remembered — or
    // STABILIZED when the instrument obscures it: the remembered forearm
    // rides the live elbow, so the hidden hand follows the arm rigidly
    // (like a grip on a horn) instead of jittering or dropping to a ghost.
    const wristRaw = landmarks[indices.wrist];
    const wristVisible = !!wristRaw && (wristRaw.visibility ?? 1) >= MIN_VISIBILITY;
    let wrist: ScenePoint;
    if (wristVisible) {
      wrist = this.stabilize(keys.wrist, HAND_SLACK,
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
      wrist = this.stabilize(keys.wrist, HAND_SLACK, {
        x: elbow.x + memory.offsetX,
        y: elbow.y + memory.offsetY,
        z: elbow.z + memory.offsetZ,
      }, timestampMs);
    }
    // Palm: the hand-edge landmarks' midpoint when the pose sees them;
    // otherwise a short extrapolation along the forearm — so an instrument
    // hiding the hand never hides the palm estimate. Whatever produced it,
    // the palm is then ATTACHED TO THE FOREARM below.
    const indexRaw = landmarks[indices.index];
    const pinkyRaw = landmarks[indices.pinky];
    const handVisible = wristVisible && !!indexRaw && !!pinkyRaw &&
      (indexRaw.visibility ?? 1) >= MIN_VISIBILITY &&
      (pinkyRaw.visibility ?? 1) >= MIN_VISIBILITY;
    let palmTarget: ScenePoint;
    if (handVisible) {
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
    // the elbow→wrist line — a hand estimate reading a playing grip flails
    // in orientation, but the arm the hand hangs from does not. A
    // degenerate forearm passes the estimate through untouched.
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
    const palm = this.stabilize(keys.palm, HAND_SLACK, palmTarget, timestampMs);
    // The HAND's confidence: the mean visibility of the landmarks the palm
    // actually came from — the wrist and both hand edges when they were
    // seen, the wrist alone under an extrapolated palm — and 0 for a
    // memory-ridden wrist: that hand cannot be seen this frame.
    const handConfidence = handVisible
      ? ((wristRaw?.visibility ?? 1) + (indexRaw?.visibility ?? 1) +
        (pinkyRaw?.visibility ?? 1)) / 3
      : wristVisible ? (wristRaw?.visibility ?? 1) : 0;
    return {
      side, shoulder, elbow, wrist, palm,
      valveGrip: wristVisible ? observedValveGrip(indexRaw, pinkyRaw) : undefined,
      wristSeen: wristVisible, handConfidence, timestampMs,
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

  // THE POSE-MODEL FACE: the body model's own eye, nose, and ear landmarks
  // in scene convention — the app's only face source, free with the pose
  // inference already running for the arms. Gated only on the face being IN
  // VIEW (the nose and at least one eye visible); every point's POSITION is
  // used regardless of its own visibility, because the pose model fits the
  // whole head, so the far eye and ear of a PROFILE VIEW (invisible by
  // nature) still land on the head — a face viewed from the side keeps
  // tracking. THE MOUTH IS ALWAYS PLACED from the eyes and the nose through
  // the LEARNED LIP SEAT (MouthCalibration: the pose model's mouth corners
  // teach it their midpoint while both can be seen, and are never delivered
  // or required — so a mouthpiece pressing on the lips cannot drag the
  // mouth, and the face never gates on the mouth being measurable; the
  // canonical nose drop stands in until the lips have been seen). Each
  // keypoint is
  // STABILIZED (jitter inside the slack never moves it) and then smoothed,
  // like every other delivered point. Null while the face is out of view or
  // its frame degenerate (merged eyes, a nose on the eye line).
  private poseFace(
    landmarks: PoseLandmarkPoint[] | null, timestampMs: number,
  ): FacePose | null {
    if (!landmarks) return null;
    const visible = (index: number): boolean => {
      const raw = landmarks[index];
      return !!raw && (raw.visibility ?? 1) >= MIN_VISIBILITY;
    };
    if (!visible(POSE_NOSE) ||
        (!visible(POSE_RIGHT_EYE) && !visible(POSE_LEFT_EYE))) {
      return null;
    }
    const scene = (index: number): ScenePoint | null => {
      const raw = landmarks[index];
      if (!raw) return null;
      // The face IS the depth origin: its points sit at z=0 by definition.
      return toScenePoint({ x: raw.x, y: raw.y, z: 0 });
    };
    const rightEye = scene(POSE_RIGHT_EYE);
    const leftEye = scene(POSE_LEFT_EYE);
    const nose = scene(POSE_NOSE);
    const rightEar = scene(POSE_RIGHT_EAR);
    const leftEar = scene(POSE_LEFT_EAR);
    if (!rightEye || !leftEye || !nose || !rightEar || !leftEar) return null;
    const frame = faceFrame(rightEye, leftEye, nose);
    if (!frame) return null;
    // While BOTH mouth corners can be seen, their midpoint teaches the lip
    // calibration the subject's own lip seat; the delivered mouth is then
    // always PLACED through that seat from the eyes and the nose.
    const mouthRight = landmarks[POSE_MOUTH_RIGHT];
    const mouthLeft = landmarks[POSE_MOUTH_LEFT];
    if (mouthRight && mouthLeft &&
        visible(POSE_MOUTH_RIGHT) && visible(POSE_MOUTH_LEFT)) {
      this.mouthCalibration.learn(frame, toScenePoint({
        x: (mouthRight.x + mouthLeft.x) / 2,
        y: (mouthRight.y + mouthLeft.y) / 2,
        z: 0,
      }), nose);
    }
    // Every keypoint is stabilized and smoothed — and THE MOUTH IS PLACED
    // FROM THE DELIVERED (already stabilized and smoothed) EYES AND NOSE,
    // so the face-frame math amplifies cleaned inputs instead of raw
    // jitter, and the placed mouth then rides its own WIDER slack
    // (MOUTH_SLACK): the mouth must sit still on the lips.
    const deliver = (
      index: number, point: ScenePoint, slack = FACE_SLACK,
    ): ScenePoint => {
      const stabilized = this.stabilize(FACE_KEYS[index] ?? `face-${index}`,
        slack, point, timestampMs);
      return this.faceSmoothers[index]?.smooth(stabilized, timestampMs) ?? stabilized;
    };
    const steadyRightEye = deliver(FACE_RIGHT_EYE, rightEye);
    const steadyLeftEye = deliver(FACE_LEFT_EYE, leftEye);
    const steadyNose = deliver(FACE_NOSE, nose);
    const steadyFrame = faceFrame(steadyRightEye, steadyLeftEye, steadyNose);
    const mouth = deliver(FACE_MOUTH, steadyFrame
      ? this.mouthCalibration.place(steadyFrame, steadyNose)
      : this.mouthCalibration.place(frame, nose), MOUTH_SLACK);
    const keypoints: ScenePoint[] = [];
    keypoints[FACE_RIGHT_EYE] = steadyRightEye;
    keypoints[FACE_LEFT_EYE] = steadyLeftEye;
    keypoints[FACE_NOSE] = steadyNose;
    keypoints[FACE_MOUTH] = mouth;
    keypoints[FACE_RIGHT_EAR] = deliver(FACE_RIGHT_EAR, rightEar);
    keypoints[FACE_LEFT_EAR] = deliver(FACE_LEFT_EAR, leftEar);
    return { keypoints, mouth, timestampMs };
  }

  stop(): void {
    this.running = false;
    if (this.videoFrameCallbackId !== null &&
        'cancelVideoFrameCallback' in this.video) {
      this.video.cancelVideoFrameCallback(this.videoFrameCallbackId);
    }
    this.videoFrameCallbackId = null;
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
    }
    this.animationFrameId = null;
    this.detectFailureLogged = false;
    this.landmarker?.close();
    this.landmarker = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.smoother.forget();
    this.coaster.forget();
    this.motionGate.reset();
    this.skeleton.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.depthSmoother.forget();
    this.mouthCalibration.forget();
    this.forearms.clear();
    this.pointStabilizers.forEach(stabilizer => stabilizer.forget());
    this.depthBias = 0;
    this.lastFace = null;
    this.callbacks.onFrame([], this.lastTimestampMs + 1, null);
    this.callbacks.onStatus('Camera off.');
  }
}
