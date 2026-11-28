// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Application entrypoint: composes the scene, wires the camera toggle to the
// body tracker, and runs the guarded render loop.

import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { engine, scene } from './scene/engine';
import { runFrameStage } from './scene/frameStages';
import { ArmVisualization } from './body/armVisualization';
import { FaceVisualization } from './body/faceVisualization';
import { HornAlignmentLine } from './body/hornAlignmentLine';
import { TrumpetValves } from './body/trumpetValves';
import { BodyTracker } from './tracking/bodyTracker';
import { HornTracker } from './tracking/hornTracker';
import type { HornEstimate } from './tracking/hornTracker';
import type { ArmPose, FacePose } from './tracking/bodyPose';
import { cameraPreview, cameraToggle, trackingStatus } from './ui/dom';

const camera = new FreeCamera('viewer', new Vector3(0, 0, -10), scene);
camera.setTarget(Vector3.Zero());
new HemisphericLight('sky', new Vector3(0, 1, 0), scene);
scene.clearColor = new Color4(0.04, 0.05, 0.08, 1);

let latestArms: ArmPose[] = [];
let latestFace: FacePose | null = null;
const arms = new ArmVisualization(scene);
const faceVisualization = new FaceVisualization(scene);
const trumpetValves = new TrumpetValves(scene);
const alignmentLine = new HornAlignmentLine(scene);

function videoAspect(): number {
  return cameraPreview.videoWidth > 0
    ? cameraPreview.videoWidth / cameraPreview.videoHeight
    : 16 / 9;
}

const hornTracker = new HornTracker(cameraPreview);
let hornEstimate: HornEstimate | null = null;
let shownHornStatus = '';

const tracker = new BodyTracker(cameraPreview, {
  onFrame: (trackedArms, timestampMs, face) => {
    latestArms = trackedArms;
    latestFace = face;
    // The horn anchors to the detected mouth; the tracked LEFT palm (a
    // trumpet is held in the left hand) lets the shape model confirm the
    // horn is actually in that palm. Coasted arms are predictions, not
    // anchors.
    const leftPalm = trackedArms.find(
      arm => arm.side === 'left' && !arm.coasted)?.palm ?? null;
    hornEstimate = hornTracker.update(face?.mouth ?? null, leftPalm, timestampMs);
    // Live horn readout: finish, bell facing, and whether it is in hand.
    const hornStatus = hornEstimate
      ? `Tracking — ${hornEstimate.metal} trumpet, bell facing ${hornEstimate.facing}` +
        `${hornEstimate.held ? ', held in the left hand' : ''}.`
      : '';
    if (hornStatus !== shownHornStatus) {
      shownHornStatus = hornStatus;
      if (tracker.active) {
        trackingStatus.textContent = hornStatus || 'Tracking. Video stays on this device.';
      }
    }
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
  return `Could not start tracking: ${error instanceof Error ? error.message : String(error)}`;
}

function clearTrackingState(): void {
  hornTracker.reset();
  hornEstimate = null;
  latestFace = null;
  latestArms = [];
  shownHornStatus = '';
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
  runFrameStage('arms', () => arms.update(latestArms, videoAspect()));
  runFrameStage('face', () => faceVisualization.update(latestFace, videoAspect()));
  runFrameStage('valves', () =>
    trumpetValves.update(videoAspect(), hornEstimate, latestFace?.mouth ?? null));
  // The playing line: mouth → right palm → bell, when all three align.
  runFrameStage('alignment', () => alignmentLine.update(
    hornEstimate,
    latestFace?.mouth ?? null,
    latestArms.find(arm => arm.side === 'right' && !arm.coasted)?.palm ?? null,
    videoAspect()));
  runFrameStage('render', () => scene.render());
});
