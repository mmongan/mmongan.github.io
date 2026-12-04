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
import { TrumpetVisualization } from './body/trumpetVisualization';
import { BodyTracker } from './tracking/bodyTracker';
import { ValveBlockTracker } from './tracking/valveButtonTracker';
import { PipeTracker } from './tracking/pipeTracker';
import { HornLineTracker } from './tracking/hornLineTracker';
import type {
  GripPose, HornLineFit, PipeStationFit,
} from './body/trumpetVisualization';
import type { ArmPose, FacePose, Side } from './tracking/bodyPose';
import { PoseOverlay } from './ui/poseOverlay';
import { ValveCaptureTool, captureHand, captureRegion } from './ui/valveCapture';
import {
  cameraPreview, cameraToggle, captureSave, captureToggle, poseOverlayCanvas,
  trackingStatus, valveStatus,
} from './ui/dom';

const camera = new FreeCamera('viewer', new Vector3(0, 0, -10), scene);
camera.setTarget(Vector3.Zero());
new HemisphericLight('sky', new Vector3(0, 1, 0), scene);
scene.clearColor = new Color4(0.04, 0.05, 0.08, 1);

// Lost tracking remembers its last position: arms and the face keep
// rendering where they were last seen until tracking returns or the camera
// stops. An arm no longer tracked ghosts like a coasted one.
const rememberedArms = new Map<Side, ArmPose>();
// The trumpet's grip: the LEFT hand holds a trumpet at its valve case
// (the right hand's fingers ride the buttons), so the grip is the left
// palm — with the hand's wrist/index/pinky carrying the PLANE of the palm
// the horn's axis follows — remembered across brief losses.
let rememberedGrip: GripPose | null = null;
let latestFace: FacePose | null = null;
const arms = new ArmVisualization(scene);
const faceVisualization = new FaceVisualization(scene);
const trumpetVisualization = new TrumpetVisualization(scene);
const poseOverlay = new PoseOverlay(poseOverlayCanvas, cameraPreview);
// Valve presses, tracked from the IMAGE as ONE WHOLE BLOCK (never single
// valves — that is what the captured training images are for): the
// fingertips of the valve hand rest on the caps, so the block's image
// region — anchored on the drawn valve block — travels when pressed.
const valveBlockTracker = new ValveBlockTracker();
let valvePressed = false;
// The instrument pipes, tracked from the IMAGE: cross-tube profiles at the
// pipe stations find the real trumpet's tube and bell, and the drawn horn
// bends and sizes itself to match.
const pipeTracker = new PipeTracker();
let pipeFit: PipeStationFit[] | null = null;
// The horn line, tracked from the IMAGE: the longest straight line
// connected to the mouth IS the trumpet being played, and the drawn horn's
// aim rotates onto it (bounded).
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
function leftGrip(arms: ArmPose[]): GripPose | null {
  const left = arms.find(arm => arm.side === 'left' && !arm.coasted);
  return left
    ? {
        palm: { ...left.palm }, wrist: { ...left.wrist },
        index: { ...left.index }, pinky: { ...left.pinky },
      }
    : null;
}

function videoAspect(): number {
  return cameraPreview.videoWidth > 0
    ? cameraPreview.videoWidth / cameraPreview.videoHeight
    : 16 / 9;
}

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
  trumpetVisualization.reset();
  valveBlockTracker.reset();
  valvePressed = false;
  pipeTracker.reset();
  pipeFit = null;
  hornLineTracker.reset();
  hornLine = null;
  // Stopping the camera stops recording; the captures themselves are kept.
  valveCapture.recording = false;
  updateCaptureUi();
  valveStatus.textContent = '';
  latestFace = null;
  rememberedArms.clear();
  rememberedGrip = null;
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
  // BOTH arms are drawn (ghosted from memory while obscured or lost).
  const rememberedPoses = [...rememberedArms.values()];
  runFrameStage('arms', () => arms.update(rememberedPoses, videoAspect()));
  runFrameStage('face', () => faceVisualization.update(latestFace, videoAspect()));
  // The instrument pipes from the image: last frame's stations, sampled
  // from the video — the trumpet then aligns with the real instrument.
  runFrameStage('pipes', () => {
    pipeFit = pipeTracker.update(
      cameraPreview, trumpetVisualization.pipeStations(), performance.now());
  });
  // The horn line from the image: the LONGEST STRAIGHT LINE connected to
  // the mouth identifies the trumpet being played — last frame's probe
  // (mouth and geometric aim), sampled from the video; the trumpet redraw
  // below rotates its aim onto the detected line.
  runFrameStage('hornline', () => {
    hornLine = hornLineTracker.update(
      cameraPreview, trumpetVisualization.hornLineProbe(), performance.now());
  });
  // The trumpet the player holds: anchored on the tracked mouth and grip,
  // held in place by the remembered anchors while tracking briefly drops,
  // matched to the real instrument by the pipe fit. Press detection is
  // block-level, so the one block state feeds every drawn cap — LAST
  // frame's press, a cosmetic frame of cap lag, so that the valves stage
  // below can sample THIS frame's freshly placed block region and track a
  // moving horn without trailing it.
  runFrameStage('trumpet', () => trumpetVisualization.update(
    latestFace?.mouth ?? null, rememberedGrip, latestFace,
    [valvePressed, valvePressed, valvePressed], videoAspect(), pipeFit,
    hornLine));
  // The valve block press from the image: THIS frame's block region, just
  // placed by the trumpet stage, sampled from the video.
  runFrameStage('valves', () => {
    valvePressed = valveBlockTracker.update(
      cameraPreview, trumpetVisualization.valveBlockRegion(), performance.now());
    const { seen, shiftSpans } = valveBlockTracker.diagnostics;
    valveStatus.textContent = seen
      ? `Valves ${valvePressed ? '●' : '○'} · ${shiftSpans.toFixed(2)}`
      : 'Valve block not in view';
  });
  // Valve-block images for labeling: while recording, crop the block —
  // fingers, buttons, and valve casings, expanded over the tracked RIGHT
  // FINGERS (which alone anchor the crop while the left hand is unseen) —
  // on a throttle, provisionally labeled by the detector.
  runFrameStage('capture', () => {
    if (!valveCapture.recording) return;
    // The block region anchors the crop only while the LEFT arm is tracked
    // this frame: the remembered grip holds the drawn horn (and the region)
    // at a stale spot once the left hand is unseen, and anchoring there
    // would capture the wrong pixels — the valve hand takes over instead.
    const region = captureRegion(
      rememberedPoses, trumpetVisualization.valveBlockRegion());
    valveCapture.update(
      cameraPreview, region,
      captureHand(rememberedPoses, latestFace, region, videoAspect()),
      valvePressed, valveBlockTracker.diagnostics.shiftSpans, performance.now());
    updateCaptureUi();
  });
  // The preview shows the detection area — a box around every tracked
  // point — the valve block (a gold box where the whole block is sampled,
  // filled while pressed), the pipe stations (fainter gold), and, while
  // recording, the capture crop (dashed gold: exactly the saved image).
  runFrameStage('overlay', () => poseOverlay.update(
    rememberedPoses, latestFace,
    trumpetVisualization.valveBlockRegion(), valvePressed,
    trumpetVisualization.pipeStations(), valveCapture.recording));
  runFrameStage('render', () => scene.render());
});
