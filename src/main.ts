// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Application entrypoint: composes the scene, wires the camera toggle to the
// body tracker, and runs the guarded render loop.

import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { engine, scene } from './scene/engine';
import { runFrameStage } from './scene/frameStages';
import { ArmVisualization, VIEW_HEIGHT } from './body/armVisualization';
import { FaceVisualization } from './body/faceVisualization';
import { TrumpetVisualization } from './body/trumpetVisualization';
import { BodyTracker } from './tracking/bodyTracker';
import { ValveBlockTracker } from './tracking/valveButtonTracker';
import { HornLineTracker } from './tracking/hornLineTracker';
import type { HornLineFit } from './body/trumpetVisualization';
import type { ArmPose, FacePose, ScenePoint, Side } from './tracking/bodyPose';
import { PoseOverlay } from './ui/poseOverlay';
import { ValveCaptureTool } from './ui/valveCapture';
import {
  cameraPreview, cameraToggle, captureSave, captureToggle,
  poseOverlayCanvas, trackingStatus, valveStatus,
} from './ui/dom';

const CAMERA_DISTANCE = 10;
const camera = new FreeCamera('viewer', new Vector3(0, 0, -CAMERA_DISTANCE), scene);
camera.setTarget(Vector3.Zero());
// ORTHOGRAPHIC: tracked x/y are ALREADY camera-projected image
// coordinates, so a perspective render camera would project them a SECOND
// time — any point off the z=0 plane (hands and arms carry real depth)
// slides toward or away from the screen centre and off the camera image.
// Under an orthographic camera a point's screen position is exactly its
// world x/y at ANY depth: everything drawn lies on the image, while depth
// keeps its ordering and the trumpet's 3D aim keeps working.
camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
new HemisphericLight('sky', new Vector3(0, 1, 0), scene);
// The render canvas is TRANSPARENT and sits OVER the full-window camera
// preview: all drawing — the arm line figure, the face contours, and the
// tracked trumpet's BELL — is overlaid on the camera image (the full
// detected instrument shows on the DOM detection overlay).
scene.clearColor = new Color4(0, 0, 0, 0);

// The render view is REGISTERED to the video: the preview fills the window
// letterboxed (object-fit: contain), and the camera's orthographic extents
// are set so the view spans exactly VIEW_HEIGHT world units — the range
// landmarkToWorld places tracked points over — across the DISPLAYED video
// height, the width following the window's aspect so the video rect maps
// onto the world rect exactly: the drawn body lies ON the camera image.
function frameCameraToVideo(): void {
  const windowAspect = window.innerWidth / Math.max(1, window.innerHeight);
  const aspect = videoAspect();
  // With object-fit: contain the video's displayed height fills the window
  // unless the window is narrower than the video is wide.
  const heightFraction = windowAspect < aspect ? windowAspect / aspect : 1;
  const halfHeight = VIEW_HEIGHT / heightFraction / 2;
  camera.orthoTop = halfHeight;
  camera.orthoBottom = -halfHeight;
  camera.orthoRight = halfHeight * windowAspect;
  camera.orthoLeft = -halfHeight * windowAspect;
}

// Lost tracking remembers its last position: arms and the face keep
// rendering where they were last seen until tracking returns or the camera
// stops. An arm no longer tracked ghosts like a coasted one.
const rememberedArms = new Map<Side, ArmPose>();
// The trumpet's grip: the LEFT hand holds a trumpet at its valve case
// (the right hand's fingers ride the buttons), so the grip is the LEFT
// PALM, remembered across brief losses.
let rememberedGrip: ScenePoint | null = null;
let latestFace: FacePose | null = null;
const arms = new ArmVisualization(scene);
const faceVisualization = new FaceVisualization(scene);
const trumpetVisualization = new TrumpetVisualization(scene);
const poseOverlay = new PoseOverlay(poseOverlayCanvas, cameraPreview);
// Valve presses, tracked from the IMAGE as ONE WHOLE BLOCK (never single
// valves — that is what the captured training images are for): the
// fingertips of the valve hand rest on the caps, so the block's image
// region — anchored on the tracked valve block — travels when pressed.
const valveBlockTracker = new ValveBlockTracker();
let valvePressed = false;
// The horn line, tracked from the IMAGE: the longest straight line
// connected to the mouth IS the trumpet being played, and the tracked
// horn's aim rotates onto it (bounded).
const hornLineTracker = new HornLineTracker();
let hornLine: HornLineFit | null = null;
// Valve images captured for LABELING: crops of the valve block focused on
// the fingers and buttons, held in memory (surviving camera stop, so work
// is never lost) until the user saves them as one ZIP with provisional
// labels. All on-device.
const valveCapture = new ValveCaptureTool();

function updateCaptureUi(): void {
  const count = valveCapture.count;
  captureToggle.textContent = valveCapture.recording
    ? `Recording valve images… (${count})` : 'Record valve images';
  captureToggle.classList.toggle('recording', valveCapture.recording);
  captureSave.textContent = `Save ${count} captures`;
  captureSave.disabled = count === 0;
  document.body.classList.toggle('captures', count > 0);
}

captureToggle.addEventListener('click', () => {
  valveCapture.recording = !valveCapture.recording;
  updateCaptureUi();
});
captureSave.addEventListener('click', () => valveCapture.saveZip());
updateCaptureUi();

// Coasted arms are predictions for an arm obscured by the trumpet itself —
// not trusted as grip anchors; the remembered grip holds instead.
function leftGrip(arms: ArmPose[]): ScenePoint | null {
  const left = arms.find(arm => arm.side === 'left' && !arm.coasted);
  return left ? { ...left.palm } : null;
}

function videoAspect(): number {
  return cameraPreview.videoWidth > 0
    ? cameraPreview.videoWidth / cameraPreview.videoHeight
    : 16 / 9;
}

// The render loop repeats the tracking-dependent stages only when a NEW
// detection has arrived: a high-refresh display outpaces the camera, and
// redoing identical geometry, sampling, and overlay work between video
// frames is pure waste.
let trackingDirty = false;

const tracker = new BodyTracker(cameraPreview, {
  onFrame: (trackedArms, _timestampMs, face) => {
    for (const arm of trackedArms) rememberedArms.set(arm.side, arm);
    // A side absent from this frame holds its last pose as a ghost.
    for (const [side, arm] of rememberedArms) {
      if (!arm.coasted && !trackedArms.some(tracked => tracked.side === side)) {
        rememberedArms.set(side, { ...arm, coasted: true });
      }
    }
    if (face) latestFace = face;
    const grip = leftGrip(trackedArms);
    if (grip) rememberedGrip = grip;
    trackingDirty = true;
  },
  onStatus: text => {
    trackingStatus.textContent = text;
  },
});

function describeCameraError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') {
      return 'Camera permission was denied. Allow camera access in the ' +
        'browser and try again — video is processed on this device only.';
    }
    if (error.name === 'NotFoundError') return 'No camera was found on this device.';
    if (error.name === 'NotReadableError') {
      return 'The camera is in use by another application.';
    }
  }
  const message = error instanceof Error ? error.message : String(error);
  // A model that fails to parse usually means the bundled model files are
  // missing or stale (a missing file falls back to the HTML page): the fix
  // is re-syncing the assets, so say so instead of surfacing zip internals.
  if (/zip archive|model asset|modelassetbundle/i.test(message)) {
    return 'The tracking model failed to load — the bundled model files look ' +
      'missing or stale. Run `npm run sync-assets` and reload the page.';
  }
  return `Could not start tracking: ${message}`;
}

function clearTrackingState(): void {
  trumpetVisualization.reset();
  valveBlockTracker.reset();
  valvePressed = false;
  hornLineTracker.reset();
  hornLine = null;
  // Stopping the camera stops recording; the captures themselves are kept.
  valveCapture.recording = false;
  updateCaptureUi();
  valveStatus.textContent = '';
  latestFace = null;
  rememberedArms.clear();
  rememberedGrip = null;
  // One gated pass redraws the cleared state (hidden visuals, empty boxes).
  trackingDirty = true;
}

cameraToggle.addEventListener('click', () => {
  void (async () => {
    cameraToggle.disabled = true;
    try {
      if (tracker.active) {
        tracker.stop();
        clearTrackingState();
        document.body.classList.remove('tracking');
        cameraToggle.textContent = 'Start camera';
      } else {
        await tracker.start();
        document.body.classList.add('tracking');
        cameraToggle.textContent = 'Stop camera';
      }
    } catch (error) {
      tracker.stop();
      clearTrackingState();
      document.body.classList.remove('tracking');
      cameraToggle.textContent = 'Start camera';
      trackingStatus.textContent = describeCameraError(error);
    } finally {
      cameraToggle.disabled = false;
    }
  })();
});

engine.runRenderLoop(() => {
  // Keep the view registered to the displayed video rect (window resizes
  // and the video's metadata arriving both change the framing).
  frameCameraToVideo();
  // The tracking-dependent stages run only when a new detection arrived;
  // the scene itself still presents every display frame below.
  if (!trackingDirty) {
    runFrameStage('render', () => scene.render());
    return;
  }
  trackingDirty = false;
  // BOTH arms are drawn (ghosted from memory while obscured or lost).
  const rememberedPoses = [...rememberedArms.values()];
  runFrameStage('arms', () => arms.update(rememberedPoses, videoAspect()));
  runFrameStage('face', () => faceVisualization.update(latestFace, videoAspect()));
  // The horn line from the image: the STRAIGHTEST LINE FROM THE MOUTH TO A
  // HAND identifies the trumpet being played — last frame's probe (mouth,
  // lifted grip, geometric aim) plus the tracked arms (whose hands connect
  // the horn and whose forearms are excluded) and the tracked face (lines
  // behind the head are background, never the horn), sampled from the
  // video; the trumpet redraw below rotates its aim onto the detected line.
  runFrameStage('hornline', () => {
    hornLine = hornLineTracker.update(
      cameraPreview, trumpetVisualization.hornLineProbe(), rememberedPoses,
      latestFace, performance.now());
  });
  // The trumpet the player holds — TRACKED, with only its BELL drawn (a
  // gold rim ring at the detected bell while the line confirms the horn):
  // anchored on the tracked mouth and grip, held in place by the remembered
  // anchors while tracking briefly drops, aimed along the detected horn
  // line. This stage places THIS frame's valve block region and horn line
  // probe, so the valves stage below samples a freshly placed block region
  // and tracks a moving horn without trailing it.
  runFrameStage('trumpet', () => trumpetVisualization.update(
    latestFace?.mouth ?? null, rememberedGrip, latestFace, videoAspect(),
    hornLine));
  // The valve block press from the image: THIS frame's block region, just
  // placed by the trumpet stage, sampled from the video.
  runFrameStage('valves', () => {
    valvePressed = valveBlockTracker.update(
      cameraPreview, trumpetVisualization.valveBlockRegion(), performance.now());
    const { seen, shiftSpans } = valveBlockTracker.diagnostics;
    // With the camera off this stage still runs once (the cleared-state
    // pass): leave the readout empty rather than reporting a missing block.
    valveStatus.textContent = seen
      ? `Valves ${valvePressed ? '●' : '○'} · ${shiftSpans.toFixed(2)}`
      : tracker.active ? 'Valve block not in view' : '';
  });
  // Valve-finger images for labeling: while recording, crop the valve-caps
  // window on the EXACT detected horn line — or, without a seen line, the
  // target the PALMS define (the box BELOW an in-view RIGHT palm, or ABOVE
  // an in-view LEFT palm) — on a throttle, provisionally labeled by the
  // block detector.
  runFrameStage('capture', () => {
    if (!valveCapture.recording) return;
    valveCapture.update(
      cameraPreview, rememberedPoses, latestFace,
      trumpetVisualization.hornLineProbe(), hornLine,
      valvePressed, valveBlockTracker.diagnostics.shiftSpans, performance.now());
    updateCaptureUi();
  });
  // The preview shows the detection area — a box around every tracked
  // point — the valve block (a gold box where the whole block is sampled,
  // filled while pressed), the detected instrument (a gold line from the
  // mouth to the bell along the detected horn line), and, while
  // recording, the capture crop (dashed gold: exactly the saved image).
  runFrameStage('overlay', () => poseOverlay.update(
    rememberedPoses, latestFace,
    trumpetVisualization.valveBlockRegion(), valvePressed,
    trumpetVisualization.hornLineProbe(), hornLine,
    valveCapture.recording));
  runFrameStage('render', () => scene.render());
});
