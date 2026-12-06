// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The camera and recognition pipeline: getUserMedia lifecycle, the MediaPipe
// POSE LANDMARKER (the full model — the arms are the whole tracking story,
// so they get the strongest tracker) and FACE LANDMARKER, and the
// per-video-frame detection loop. There is deliberately NO hand or finger
// tracking: a playing grip wrapped around an instrument is exactly what a
// hand model loses, so each arm ends at the PALM DERIVED FROM THE ARM
// ITSELF — the hand-edge landmarks' midpoint when visible, otherwise an
// extrapolation past the wrist, either way ATTACHED TO THE FOREARM (only
// its reach past the wrist is kept). The face is ALIGNED, not just
// detected: the Face Landmarker's 478-point mesh supplies true iris
// centres, the inner-lip mouth, and the REAL CONTOURS (face oval, eyes,
// lips) so the drawn face lies on the camera image. A HORN ON THE LIPS
// CANNOT WOBBLE THE FACE: the delivered MOUTH IS ALWAYS CALCULATED FROM THE
// EYES AND THE NOSE (the face frame: eye-line axis, oriented by the nose) —
// the live lips only CALIBRATE its seat, and only while no hand is near —
// and FACE TRACKING NEVER REQUIRES THE MOUTH, THE EARS, OR EVEN THE MESH:
// when the face mesh is missing, fails at runtime, or loses the occluded
// face (a horn and both hands over the lower face defeat it), the POSE
// MODEL'S own face landmarks carry the keypoints every frame — the eyes and
// nose keep tracking on the body model — so the face never freezes and
// keeps its mouth anchor and ear ruler; only the drawn contours
// pause. Everything is on-device —
// video frames and detections
// never leave the browser — and the camera starts only from an explicit
// user action reaching start(). The MediaPipe wasm runtime and the models
// are served from this app (src/public/mediapipe, populated by
// `npm run sync-assets`), so the deployed site needs no third-party CDN.
// This is the only module that touches MediaPipe types; consumers receive
// smoothed scene-space ArmPose and FacePose values.

import {
  FaceLandmarker, FilesetResolver, PoseLandmarker,
} from '@mediapipe/tasks-vision';
import type { ArmPose, FaceContours, FacePose, ScenePoint, Side } from './bodyPose';
import type { HeadFrame } from './bodyPose';
import {
  ArmSmoother, FACE_KEYPOINT_COUNT, FACE_LEFT_EAR, FACE_LEFT_EYE, FACE_MOUTH,
  FACE_NOSE, FACE_RIGHT_EAR, FACE_RIGHT_EYE, HeadSeatMemory, PointSmoother,
  PointStabilizer, connectionRings, faceFrame, nominalMouth, toScenePoint,
} from './bodyPose';
import { ArmCoaster } from './armCoasting';
import { ArmSkeleton } from './armSkeleton';

const WASM_PATH = 'mediapipe/wasm';
const POSE_MODEL_PATH = 'mediapipe/pose_landmarker_full.task';
const FACE_MODEL_PATH = 'mediapipe/face_landmarker.task';

// INFERENCE CADENCE: the pose model runs every video frame (the arms drive
// everything); the face landmarker — the other heavy model — runs every
// second frame, the skipped frames REUSING the last delivered face. Safe by
// design: the face is smoothed and the ear-span ruler keeps a slow maximum,
// so no consumer needs model-rate face updates. While the MESH is absent,
// the pose-model stand-in face refreshes EVERY frame instead — it rides the
// pose result already in hand, so the fallback costs no inference.
const FACE_DETECT_INTERVAL = 2;

// BlazePose landmark indices for the arms. "index" and "pinky" are the
// hand-edge knuckle points, whose midpoint estimates the palm — the only
// use this app makes of hand-area landmarks.
const ARM_LANDMARKS: Record<
  Side,
  { shoulder: number; elbow: number; wrist: number;
    index: number; pinky: number }
> = {
  left: { shoulder: 11, elbow: 13, wrist: 15, index: 19, pinky: 17 },
  right: { shoulder: 12, elbow: 14, wrist: 16, index: 20, pinky: 18 },
};
// BlazePose's face landmark indices (subject-anatomical, like the arms):
// the POSE-MODEL FACE the tracker falls back onto while the mesh is absent.
// The body model keeps tracking the eyes, nose, and ears long after a horn
// and both hands over the lower face defeat the dedicated face mesh.
const POSE_NOSE = 0;
const POSE_LEFT_EYE = 2;
const POSE_RIGHT_EYE = 5;
const POSE_LEFT_EAR = 7;
const POSE_RIGHT_EAR = 8;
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
// a tighter one; the face gets the TIGHTEST — the face mesh is the
// stablest tracker here, and on the full-window overlay a wide dead zone
// reads as the drawn face drifting off the real one.
const HAND_SLACK = 0.015;
const ARM_SLACK = 0.008;
const FACE_SLACK = 0.003;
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
// THE MOUTHPIECE GUARD: while any palm — this frame's freshly TRACKED
// palms or the last DELIVERED set — sits within this many EYE spans (about
// 2.5 ear spans; the eye span is the face frame's own scale) of the
// CALCULATED mouth, a horn is (or may be) held to the lips. The delivered
// mouth keypoint is always calculated from the eyes and nose (see
// calculatedMouth), so the guard protects the CALIBRATION and the DRAWING,
// never the anchor: while guarded, lip-seat LEARNING pauses (a mouthpiece
// is pressing on the lips — exactly the measurement not to trust) and the
// lips CONTOURS ride their remembered face-frame seats instead of the live
// landmarks; a lips ring has no nominal shape, so an unlearned ring stays
// live until first learned clear. The guard is generous: the grip holds
// the horn well inside this reach whenever the mouthpiece touches the lips.
const MOUTH_GUARD_EYE_SPANS = 5.5;
const MOUTH_SEAT_BLEND = 0.2;
// THE STAND-IN CALIBRATION BLEND: while the mesh delivers, each delivered
// face keypoint's seat in the POSE-face frame is learned slowly; while the
// mesh is absent, the stand-in PLACES those seats instead of the raw pose
// landmarks, so the face lands exactly where the mesh face would be. The
// two sources put their landmarks in slightly different places (pose ears
// vs the oval's ear-level edges, pose eye points vs iris centres) — without
// the calibration, every mesh dropout over a horn-covered face would STEP
// the mouth apex and the ear ruler exactly while the face is covered.
const POSE_SEAT_BLEND = 0.2;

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

// The canonical face-mesh indices the six FacePose keypoints are derived
// from: the nose tip, the inner-lip midpoints (their midpoint is the
// mouth), and the face oval's ear-level
// edges (the old box detector's tragions' counterparts, keeping the
// ear-span ruler meaningful). The EYES come from the iris rings below. A
// result with fewer landmarks than the full mesh is malformed.
const NOSE_TIP_LANDMARK = 1;
const UPPER_LIP_LANDMARK = 13;
const LOWER_LIP_LANDMARK = 14;
const RIGHT_EAR_LANDMARK = 234;
const LEFT_EAR_LANDMARK = 454;
const FACE_LANDMARK_MIN_COUNT = 478;

// Ordered closed RINGS walked (undirected — see connectionRings in
// bodyPose.ts: the landmarker lists each eye and each lip ring as TWO open
// arcs sharing endpoints, which merge into one closed ring) from the
// landmarker's own static connection lists, so no contour's landmark
// indices are ever hardcoded: the face oval, each eye outline, each iris
// rim (averaged into the true eye centre), and the lips (an outer and an
// inner ring).
const FACE_OVAL_RING: readonly number[] =
  connectionRings(FaceLandmarker.FACE_LANDMARKS_FACE_OVAL)[0] ?? [];
const RIGHT_EYE_RING: readonly number[] =
  connectionRings(FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE)[0] ?? [];
const LEFT_EYE_RING: readonly number[] =
  connectionRings(FaceLandmarker.FACE_LANDMARKS_LEFT_EYE)[0] ?? [];
const RIGHT_IRIS_RING: readonly number[] =
  connectionRings(FaceLandmarker.FACE_LANDMARKS_RIGHT_IRIS)[0] ?? [];
const LEFT_IRIS_RING: readonly number[] =
  connectionRings(FaceLandmarker.FACE_LANDMARKS_LEFT_IRIS)[0] ?? [];
const LIPS_RINGS: readonly (readonly number[])[] =
  connectionRings(FaceLandmarker.FACE_LANDMARKS_LIPS);

export interface BodyTrackerCallbacks {
  // `face` is the face landmarker's smoothed keypoints and contours in
  // scene coordinates, or null when no face (or no face model) is available.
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
  private faceLandmarker: FaceLandmarker | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private lastTimestampMs = -1;
  private smoother = new ArmSmoother();
  private coaster = new ArmCoaster();
  private skeleton = new ArmSkeleton();
  private faceSmoothers = Array.from(
    { length: FACE_KEYPOINT_COUNT }, () => new PointSmoother());
  // The contour points get LIGHT smoothing only — no slack-rope: the mesh
  // is stable, and a dead zone would read as the drawn face drifting off
  // the image on the full-window overlay. Keyed per ring point.
  private contourSmoothers = new Map<string, PointSmoother>();
  private depthSmoother = new PointSmoother(DEPTH_TIME_CONSTANT_MS);
  private forearms = new Map<Side, ForearmMemory>();
  // The learned hand-vs-face depth offset (see DEPTH_CALIBRATION_RADIUS).
  private depthBias = 0;
  // Per-point slack-rope stabilizers (see HAND_SLACK/ARM_SLACK/FACE_SLACK),
  // keyed by side+joint for arms and by index for face keypoints.
  private pointStabilizers = new Map<string, PointStabilizer>();
  // Inference cadence state: the frame counter, and the last face reused on
  // the frames whose model is skipped.
  private frameIndex = 0;
  private lastFace: FacePose | null = null;
  // The pending detection callback (so stop() can cancel it) and whether a
  // detection failure was already logged (log once, keep retrying).
  private videoFrameCallbackId: number | null = null;
  private animationFrameId: number | null = null;
  private detectFailureLogged = false;
  // The mouthpiece guard's state: the last DELIVERED palms — coasted arms
  // included, so a briefly lost arm still holding the horn to the lips
  // keeps the guard up (this frame's freshly TRACKED palms are passed into
  // the face step directly, so the guard never waits a frame) — and the
  // remembered face-frame seats of the mouth and the lips contours. Plus
  // whether the last delivered face came from the MESH (while it did not,
  // the pose-model stand-in refreshes every frame until the mesh returns)
  // and the once-only log flag for a face mesh failing at runtime.
  private lastPalms: ScenePoint[] = [];
  private faceSeats = new HeadSeatMemory(MOUTH_SEAT_BLEND);
  // The stand-in calibration: each mesh-derived keypoint's seat in the
  // pose-face frame (see POSE_SEAT_BLEND).
  private poseSeats = new HeadSeatMemory(POSE_SEAT_BLEND);
  private lastFaceFromMesh = false;
  private faceFailureLogged = false;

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
    this.faceLandmarker = await this.createFaceLandmarker(fileset);
    this.running = true;
    this.lastTimestampMs = -1;
    this.smoother.forget();
    this.coaster.forget();
    this.skeleton.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.contourSmoothers.clear();
    this.depthSmoother.forget();
    this.forearms.clear();
    this.pointStabilizers.forEach(stabilizer => stabilizer.forget());
    this.depthBias = 0;
    this.frameIndex = 0;
    this.lastFace = null;
    this.lastFaceFromMesh = false;
    this.lastPalms = [];
    this.faceSeats.forget();
    this.poseSeats.forget();
    this.detectFailureLogged = false;
    this.faceFailureLogged = false;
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

  // Face tracking is an enhancement, not a requirement: without it the app
  // simply runs arms-only.
  private async createFaceLandmarker(
    fileset: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>,
  ): Promise<FaceLandmarker | null> {
    const options = (delegate: 'GPU' | 'CPU') => ({
      baseOptions: { modelAssetPath: FACE_MODEL_PATH, delegate },
      runningMode: 'VIDEO' as const,
      numFaces: 1,
    });
    try {
      return await FaceLandmarker.createFromOptions(fileset, options('GPU'));
    } catch {
      try {
        return await FaceLandmarker.createFromOptions(fileset, options('CPU'));
      } catch (error) {
        console.warn('Face tracking unavailable; running arms-only.', error);
        return null;
      }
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
    const frame = this.frameIndex++;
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
    // The face mesh runs on its cadence; skipped frames reuse the last
    // delivered (already smoothed) mesh face. When the MESH yields nothing
    // (model absent, a runtime failure, or the occluded face lost), the
    // POSE MODEL'S face landmarks stand in — refreshed EVERY frame, so the
    // face never freezes while the body still tracks. The mouthpiece guard
    // inside the mesh path reads THIS frame's freshly tracked palms (so the
    // guard is up from the VERY FIRST frame — while a palm tracks, a horn
    // already at the lips at camera start never gets an unguarded frame to
    // learn the dragged lips as a seat; with no trackable palm at all the
    // guard has no evidence of a horn, the palm-based model's inherent
    // limit) PLUS the LAST DELIVERED palms (set below — one frame old,
    // coasted arms included): a briefly lost arm still holding the horn to
    // the lips keeps the guard up through the coast window.
    if (frame % FACE_DETECT_INTERVAL === 0) {
      const meshFace = this.meshFaceSafe(timestampMs, arms.map(arm => arm.palm));
      this.lastFaceFromMesh = meshFace !== null;
      if (meshFace) this.calibrateStandIn(landmarks, meshFace);
      this.lastFace = meshFace ?? this.poseFace(landmarks, timestampMs);
    } else if (!this.lastFaceFromMesh) {
      this.lastFace = this.poseFace(landmarks, timestampMs) ?? this.lastFace;
    }
    const face = this.lastFace;
    // Arms the tracker lost this frame coast through brief occlusions.
    const delivered =
      this.coaster.apply(this.calibrateArmDepth(arms, face), timestampMs);
    this.lastPalms = delivered.map(arm => arm.palm);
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

  // A face mesh failing at RUNTIME (a lost GPU context, a bad frame) must
  // cost only the mesh, never the frame's arms or the pose-model stand-in:
  // logged once, and the loop keeps riding.
  private meshFaceSafe(
    timestampMs: number, trackedPalms: readonly ScenePoint[],
  ): FacePose | null {
    try {
      return this.detectMeshFace(timestampMs, trackedPalms);
    } catch (error) {
      if (!this.faceFailureLogged) {
        this.faceFailureLogged = true;
        console.warn(
          'Face mesh failed; tracking continues on pose-model face points.',
          error);
      }
      return null;
    }
  }

  // The delivered mouth is ALWAYS CALCULATED from the face frame (the eyes
  // and the nose): the learned seat when the clear lips have taught one,
  // the canonical nose drop otherwise. The lips only ever CALIBRATE the
  // seat — no delivery rides them, so a mouthpiece pressing on them moves
  // nothing.
  private calculatedMouth(frame: HeadFrame, nose: ScenePoint): ScenePoint {
    return this.faceSeats.has('mouth')
      ? this.faceSeats.place('mouth', frame, nose)
      : nominalMouth(frame, nose);
  }

  // The raw POSE-MODEL FACE: the body model's own eye, nose, and ear
  // landmarks in scene convention, plus the face frame they define — the
  // shared base of the stand-in and its calibration. Gated only on the face
  // being IN VIEW (the nose and at least one eye visible); every point's
  // POSITION is used regardless of its own visibility, because the pose
  // model fits the whole head, so the far eye and ear of a PROFILE VIEW
  // (invisible by nature, and exactly where the mesh gives up) still land
  // on the head — a face viewed from the side keeps tracking.
  private rawPoseFace(landmarks: PoseLandmarkPoint[] | null): {
    frame: HeadFrame;
    rightEye: ScenePoint;
    leftEye: ScenePoint;
    nose: ScenePoint;
    rightEar: ScenePoint;
    leftEar: ScenePoint;
  } | null {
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
    return { frame, rightEye, leftEye, nose, rightEar, leftEar };
  }

  // THE STAND-IN CALIBRATION (see POSE_SEAT_BLEND): while the mesh
  // delivers, learn each delivered keypoint's seat in the pose-face frame —
  // except the mouth, which is always recalculated from the eyes and nose.
  private calibrateStandIn(
    landmarks: PoseLandmarkPoint[] | null, meshFace: FacePose,
  ): void {
    const pose = this.rawPoseFace(landmarks);
    if (!pose) return;
    meshFace.keypoints.forEach((keypoint, index) => {
      if (index === FACE_MOUTH) return;
      this.poseSeats.learn(FACE_KEYS[index] ?? `face-${index}`,
        pose.frame, keypoint);
    });
  }

  // THE POSE-MODEL FACE: while the mesh is absent, the body model's own
  // face landmarks carry the six keypoints — the eyes and nose keep
  // tracking on the pose model long after a horn and both hands defeat the
  // mesh — each point PLACED AT ITS CALIBRATED SEAT (where the mesh put it,
  // learned while the mesh delivered; the raw pose landmark before any
  // calibration), the MOUTH CALCULATED from the eyes and nose like always,
  // the ears keeping the ruler. No contours: the face drawing hides (empty
  // rings), tracking continues.
  private poseFace(
    landmarks: PoseLandmarkPoint[] | null, timestampMs: number,
  ): FacePose | null {
    const pose = this.rawPoseFace(landmarks);
    if (!pose) return null;
    const calibrated = (index: number, point: ScenePoint): ScenePoint => {
      const key = FACE_KEYS[index] ?? `face-${index}`;
      return this.poseSeats.has(key)
        ? this.poseSeats.place(key, pose.frame, point)
        : point;
    };
    const rightEye = calibrated(FACE_RIGHT_EYE, pose.rightEye);
    const leftEye = calibrated(FACE_LEFT_EYE, pose.leftEye);
    const nose = calibrated(FACE_NOSE, pose.nose);
    const rightEar = calibrated(FACE_RIGHT_EAR, pose.rightEar);
    const leftEar = calibrated(FACE_LEFT_EAR, pose.leftEar);
    // The mouth rides the CALIBRATED frame, so its seat (learned against
    // the mesh's eyes and nose) places consistently across the source hop.
    const frame = faceFrame(rightEye, leftEye, nose) ?? pose.frame;
    // No lips to calibrate from and no lips drawing to guard: the
    // calculated mouth is delivered as is, through the same stabilizers and
    // smoothers as the mesh keypoints (source hops stay seamless).
    const raw: readonly ScenePoint[] = [
      rightEye, leftEye, nose, this.calculatedMouth(frame, nose),
      rightEar, leftEar,
    ];
    const scenePoints = raw.map((keypoint, index) => {
      const stabilized = this.stabilize(FACE_KEYS[index] ?? `face-${index}`,
        FACE_SLACK, keypoint, timestampMs);
      return this.faceSmoothers[index]?.smooth(stabilized, timestampMs) ?? stabilized;
    });
    const mouth = scenePoints[FACE_MOUTH] ?? raw[FACE_MOUTH] ?? nose;
    return {
      keypoints: scenePoints,
      contours: { oval: [], rightEye: [], leftEye: [], lips: [] },
      mouth,
      timestampMs,
    };
  }

  private detectMeshFace(
    timestampMs: number, trackedPalms: readonly ScenePoint[],
  ): FacePose | null {
    if (!this.faceLandmarker) return null;
    const landmarks =
      this.faceLandmarker.detectForVideo(this.video, timestampMs).faceLandmarks[0];
    if (!landmarks || landmarks.length < FACE_LANDMARK_MIN_COUNT) return null;
    // The face DEFINES the depth origin, so every face point sits at z=0 —
    // the view plane — by construction; every arm depth is rebased to match.
    const image = (index: number): { x: number; y: number } =>
      landmarks[index] ?? { x: 0.5, y: 0.5 };
    const scenePoint = (point: { x: number; y: number }): ScenePoint =>
      toScenePoint({ x: point.x, y: point.y, z: 0 });
    const ringCentre = (ring: readonly number[]): { x: number; y: number } => {
      let x = 0;
      let y = 0;
      for (const index of ring) {
        const landmark = image(index);
        x += landmark.x;
        y += landmark.y;
      }
      const count = Math.max(1, ring.length);
      return { x: x / count, y: y / count };
    };
    const upperLip = image(UPPER_LIP_LANDMARK);
    const lowerLip = image(LOWER_LIP_LANDMARK);
    // THE CALCULATED MOUTH AND THE MOUTHPIECE GUARD: the face frame comes
    // from the raw EYE CENTRES and NOSE TIP — the features a horn at the
    // lips never hides and the mesh holds most reliably; FACE ORIENTATION
    // NEVER REQUIRES THE MOUTH OR THE EARS. The delivered mouth is ALWAYS
    // CALCULATED in that frame (the learned seat, or the canonical nose
    // drop before the lips were ever seen clear); the live lips only
    // CALIBRATE the seat, and only while no palm sits within playing reach
    // of the calculated mouth — under a horn they are exactly the
    // measurement not to trust. The lips CONTOURS ride their own remembered
    // seats while guarded (live while clear).
    const rightEyeScene = scenePoint(ringCentre(RIGHT_IRIS_RING));
    const leftEyeScene = scenePoint(ringCentre(LEFT_IRIS_RING));
    const noseScene = scenePoint(image(NOSE_TIP_LANDMARK));
    const rightEarScene = scenePoint(image(RIGHT_EAR_LANDMARK));
    const leftEarScene = scenePoint(image(LEFT_EAR_LANDMARK));
    const rawMouth = scenePoint({
      x: (upperLip.x + lowerLip.x) / 2,
      y: (upperLip.y + lowerLip.y) / 2,
    });
    const frame = faceFrame(rightEyeScene, leftEyeScene, noseScene);
    let mouthGuarded = false;
    // Only an unorientable face (merged eyes, nose on the eye line) leaves
    // the live lips as the one remaining mouth estimate.
    let mouth = rawMouth;
    if (frame) {
      mouth = this.calculatedMouth(frame, noseScene);
      const guard = frame.span * MOUTH_GUARD_EYE_SPANS;
      const nearMouth = (palm: ScenePoint): boolean =>
        Math.hypot(palm.x - mouth.x, palm.y - mouth.y) <= guard;
      mouthGuarded = trackedPalms.some(nearMouth) ||
        this.lastPalms.some(nearMouth);
      if (!mouthGuarded) {
        // Clear lips teach the seat; the delivery still rides the (freshly
        // blended) seat, never the lips themselves.
        this.faceSeats.learn('mouth', frame, rawMouth);
        mouth = this.calculatedMouth(frame, noseScene);
      }
    }
    const seated = (key: string, point: ScenePoint): ScenePoint => {
      if (!frame) return point;
      return mouthGuarded
        ? this.faceSeats.place(key, frame, point)
        : this.faceSeats.learn(key, frame, point);
    };
    // The six canonical keypoints — iris centres for the TRUE eye centres,
    // the nose tip, the CALCULATED mouth, the oval's ear-level edges for
    // the ears — each STABILIZED (jitter inside the slack never moves it)
    // and then smoothed, exactly like every other delivered point.
    const raw: readonly ScenePoint[] = [
      rightEyeScene,
      leftEyeScene,
      noseScene,
      mouth,
      rightEarScene,
      leftEarScene,
    ];
    const scenePoints = raw.map((keypoint, index) => {
      const stabilized = this.stabilize(FACE_KEYS[index] ?? `face-${index}`,
        FACE_SLACK, keypoint, timestampMs);
      return this.faceSmoothers[index]?.smooth(stabilized, timestampMs) ?? stabilized;
    });
    // Always present by construction (six raw points in, six out): the face
    // NEVER gates on the mouth — a covered mouth cannot cost the eyes, the
    // nose, the ears, or the contours, and no delivery ever rode the lips.
    mouth = scenePoints[FACE_MOUTH] ?? mouth;
    // The CONTOURS: the face's real outlines in scene convention, each
    // point lightly smoothed (keyed per ring point; no slack-rope — see
    // contourSmoothers), so the drawn face traces the camera image. The
    // lips rings ride the mouthpiece guard's seats like the mouth keypoint.
    const contourRing = (
      name: string, ring: readonly number[], guarded = false,
    ): ScenePoint[] =>
      ring.map((landmarkIndex, pointIndex) => {
        let point = scenePoint(image(landmarkIndex));
        if (guarded) point = seated(`${name}-${pointIndex}`, point);
        const key = `${name}-${pointIndex}`;
        let smoother = this.contourSmoothers.get(key);
        if (!smoother) {
          smoother = new PointSmoother();
          this.contourSmoothers.set(key, smoother);
        }
        return smoother.smooth(point, timestampMs);
      });
    const contours: FaceContours = {
      oval: contourRing('oval', FACE_OVAL_RING),
      rightEye: contourRing('eye-r', RIGHT_EYE_RING),
      leftEye: contourRing('eye-l', LEFT_EYE_RING),
      lips: LIPS_RINGS.map((ring, ringIndex) =>
        contourRing(`lips-${ringIndex}`, ring, true)),
    };
    return { keypoints: scenePoints, contours, mouth, timestampMs };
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
    this.faceLandmarker?.close();
    this.faceLandmarker = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.smoother.forget();
    this.coaster.forget();
    this.skeleton.forget();
    this.faceSmoothers.forEach(smoother => smoother.forget());
    this.contourSmoothers.clear();
    this.depthSmoother.forget();
    this.forearms.clear();
    this.pointStabilizers.forEach(stabilizer => stabilizer.forget());
    this.depthBias = 0;
    this.frameIndex = 0;
    this.lastFace = null;
    this.lastFaceFromMesh = false;
    this.lastPalms = [];
    this.faceSeats.forget();
    this.poseSeats.forget();
    this.faceFailureLogged = false;
    this.callbacks.onFrame([], this.lastTimestampMs + 1, null);
    this.callbacks.onStatus('Camera off.');
  }
}
