// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Application entrypoint: composes the scene, wires the camera toggle to the
// hand tracker, and runs the guarded render loop.

import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { engine, scene } from './scene/engine';
import { runFrameStage } from './scene/frameStages';
import { HandVisualization } from './hands/handVisualization';
import { HandTracker } from './tracking/handTracker';
import { PinchDetector } from './tracking/gestures';
import type { HandPose } from './tracking/handPose';
import { cameraPreview, cameraToggle, trackingStatus } from './ui/dom';

const camera = new FreeCamera('viewer', new Vector3(0, 0, -10), scene);
camera.setTarget(Vector3.Zero());
new HemisphericLight('sky', new Vector3(0, 1, 0), scene);
scene.clearColor = new Color4(0.04, 0.05, 0.08, 1);

let latestHands: HandPose[] = [];
const visualization = new HandVisualization(scene);
const pinch = new PinchDetector({
  onPinchStart: handedness => visualization.setPinching(handedness, true),
  onPinchEnd: handedness => visualization.setPinching(handedness, false),
});

const tracker = new HandTracker(cameraPreview, {
  onFrame: hands => {
    latestHands = hands;
    for (const hand of hands) pinch.update(hand);
    for (const handedness of ['left', 'right'] as const) {
      if (!hands.some(hand => hand.handedness === handedness)) pinch.lost(handedness);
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

cameraToggle.addEventListener('click', () => {
  void (async () => {
    cameraToggle.disabled = true;
    try {
      if (tracker.active) {
        tracker.stop();
        document.body.classList.remove('tracking');
        cameraToggle.textContent = 'Start camera';
      } else {
        await tracker.start();
        document.body.classList.add('tracking');
        cameraToggle.textContent = 'Stop camera';
      }
    } catch (error) {
      tracker.stop();
      document.body.classList.remove('tracking');
      cameraToggle.textContent = 'Start camera';
      trackingStatus.textContent = describeCameraError(error);
    } finally {
      cameraToggle.disabled = false;
    }
  })();
});

engine.runRenderLoop(() => {
  runFrameStage('hands', () => {
    const aspect = cameraPreview.videoWidth > 0
      ? cameraPreview.videoWidth / cameraPreview.videoHeight
      : 16 / 9;
    visualization.update(latestHands, aspect);
  });
  runFrameStage('render', () => scene.render());
});
