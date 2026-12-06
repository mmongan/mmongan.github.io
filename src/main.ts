// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Application entrypoint: composes the scene, wires the camera toggle to the
// body tracker, and runs the guarded render loop.

import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { engine, scene } from './scene/engine';
import { runFrameStage } from './scene/frameStages';
import { ArmVisualization, VIEW_HEIGHT } from './body/armVisualization';
import { FaceVisualization } from './body/faceVisualization';
import {
  HandCylinder, INSTRUMENT_LENGTH_EAR_SPANS,
} from './body/handCylinder';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { BodyTracker } from './tracking/bodyTracker';
import { TubeTracker } from './tracking/tubeTracker';
import type { TubeFit } from './tracking/tubeTracker';
import type { ArmPose, FacePose, Side } from './tracking/bodyPose';
import { PoseOverlay } from './ui/poseOverlay';
import {
  cameraPreview, cameraToggle, poseOverlayCanvas, trackingStatus,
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
// keeps its ordering.
camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
new HemisphericLight('sky', new Vector3(0, 1, 0), scene);
// The render canvas is TRANSPARENT and sits OVER the full-window camera
// preview: all drawing — the arm line figure and the face contours — is
// overlaid on the camera image.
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
let latestFace: FacePose | null = null;
const arms = new ArmVisualization(scene);
const faceVisualization = new FaceVisualization(scene);
const handCylinder = new HandCylinder(scene);
const poseOverlay = new PoseOverlay(poseOverlayCanvas, cameraPreview);
// The tube from the image: the closest long tube emanating from the mouth
// toward the hands, which the cylinder's aim rotates onto.
const tubeTracker = new TubeTracker();
let tubeFit: TubeFit | null = null;

function videoAspect(): number {
  return cameraPreview.videoWidth > 0
    ? cameraPreview.videoWidth / cameraPreview.videoHeight
    : 16 / 9;
}

// The render loop repeats the tracking-dependent stages only when a NEW
// detection has arrived: a high-refresh display outpaces the camera, and
// redoing identical geometry and overlay work between video frames is pure
// waste.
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
  latestFace = null;
  rememberedArms.clear();
  tubeTracker.reset();
  tubeFit = null;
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
  // The closest long tube emanating from the mouth toward the hands,
  // sampled from the video around the mouth→hand aim.
  runFrameStage('tube', () => {
    tubeFit = tubeTracker.update(cameraPreview, latestFace, rememberedPoses,
      INSTRUMENT_LENGTH_EAR_SPANS, performance.now());
  });
  // The cylinder from the mouth toward the most confident hand that can
  // be seen, rotated onto the detected tube — hidden while no fresh hand
  // qualifies.
  runFrameStage('cylinder', () => handCylinder.update(
    latestFace, rememberedPoses, videoAspect(), tubeFit));
  // The preview shows the detection area: a box around every tracked point.
  runFrameStage('overlay', () => poseOverlay.update(rememberedPoses, latestFace));
  runFrameStage('render', () => scene.render());
});
