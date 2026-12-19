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
import type { AimLine } from './body/armVisualization';
import { FaceVisualization } from './body/faceVisualization';
import { FaceNormalLine } from './body/faceNormalLine';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { BodyTracker } from './tracking/bodyTracker';
import {
  PREFERRED_INPUT_PATTERN, listInputs,
} from './tracking/mediaInputs';
import {
  PitchDetector, levelMeterFraction,
} from './tracking/pitchDetector';
import { TubeFollower } from './tracking/tubeFollower';
import type { PipeAim } from './tracking/tubeFollower';
import { ValveReader } from './tracking/valveReader';
import { loadValveClassifier } from './tracking/valveClassifierWorkerRunner';
import type { ArmPose, FacePose, Side } from './tracking/bodyPose';
import { PoseOverlay } from './ui/poseOverlay';
import { TrainingGuide } from './ui/trainingGuide';
import { ValveCrop } from './ui/valveCrop';
import { ValveDatasetRecorder } from './ui/valveDatasetRecorder';
import { VideoRecorder } from './ui/videoRecorder';
import {
  cameraPreview, cameraSelect, cameraToggle, datasetToggle, micMeter,
  micMeterFill, micSelect, pitchReadout, poseOverlayCanvas, recordToggle,
  renderCanvas, trainingGuidePanel, trackingStatus, valveCropCanvas,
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
// The render canvas stays transparent. Tracking drawings are kept for
// their geometry but hidden from the camera preview and recordings.
scene.clearColor = new Color4(0, 0, 0, 0);

// The render view is REGISTERED to the video: the preview fills the window
// letterboxed (object-fit: contain), and the camera's orthographic extents
// are set so the view spans exactly VIEW_HEIGHT world units — the range
// landmarkToWorld places tracked points over — across the DISPLAYED video
// height, the width following the window's aspect so the video rect maps
// onto the world rect exactly.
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
// The magenta face-normal line out of the mouth: where the face points.
// No hand ever steers its anchor or angle: only the tube follower (primed
// by that geometry) slides the contact along the lip column and pivots
// the angle onto the tube when it follows one in the image — and the line
// follows the tube out to the gripping hand, which only ends it.
const faceNormalLine = new FaceNormalLine(scene);
// THE TUBE FOLLOWER: the pixel measurement that follows the tubes from
// the mouth to the valve stem block — the facing direction's ground
// truth when it is locked. On-device like everything else.
const tubeFollower = new TubeFollower();
const poseOverlay = new PoseOverlay(poseOverlayCanvas, cameraPreview);
// The valve crop: a landmark-located inset capturing the valve/finger
// states around the fingers on the valves — on-device, like everything
// else.
const valveCrop = new ValveCrop(valveCropCanvas, cameraPreview);
// The valve reader measures inside the crop's captured window for
// dataset capture; detected stem lines are drawn over the inset instead
// of numeric estimates.
const valveReader = new ValveReader();
// The valve classifier — a small network trained offline on the labeled
// dataset capture — runs in a worker and rides the reader, attaching a
// pressed probability to each valve's estimate. The weights are bundled
// with the app and read on-device; without them (or without workers) the
// app simply has no classifier.
void loadValveClassifier().then(classifier => valveReader.setClassifier(classifier));
// Records the composited on-screen view to a LOCAL download — on-device
// like the tracking itself; nothing is uploaded. The pitch detector's
// microphone rides along as the take's sound.
const videoRecorder = new VideoRecorder(
  cameraPreview, renderCanvas, valveCropCanvas);
// On-device pitch detection: the sounding note names the fingering
// behind it (ground truth for labeling captured valve windows) and
// shows in the HUD. The mic starts with the camera; denial leaves
// tracking running without pitch.
const pitchDetector = new PitchDetector();
// The labeled dataset capture: each scanned valve window stamped with
// the sounding note's standard fingering, downloaded as one local
// JSON-LINES file on stop.
const datasetRecorder = new ValveDatasetRecorder();
// The training guide prompts the notes to play while a capture runs —
// a chromatic octave up and down, advancing only on frames the
// dataset actually kept.
const trainingGuide = new TrainingGuide(trainingGuidePanel);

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

// Recording rides the camera: stopping either stops the take (which
// downloads the clip) and the button only arms while tracking runs.
function stopRecording(): void {
  if (videoRecorder.recording) videoRecorder.stop();
  recordToggle.textContent = 'Record video';
  recordToggle.disabled = true;
}

// The dataset capture rides the camera the same way: stopping the
// camera stops (and downloads) a running capture.
function stopDataset(): void {
  if (datasetRecorder.recording) datasetRecorder.stop();
  trainingGuide.stop();
  datasetToggle.textContent = 'Capture dataset';
  datasetToggle.disabled = true;
}

datasetToggle.addEventListener('click', () => {
  if (datasetRecorder.recording) {
    datasetRecorder.stop();
    trainingGuide.stop();
    datasetToggle.textContent = 'Capture dataset';
  } else if (datasetRecorder.start()) {
    trainingGuide.start();
    datasetToggle.textContent = 'Stop capture';
  } else {
    trackingStatus.textContent =
      'Dataset capture is not supported in this browser.';
  }
});

recordToggle.addEventListener('click', () => {
  if (videoRecorder.recording) {
    videoRecorder.stop();
    recordToggle.textContent = 'Record video';
  } else if (videoRecorder.start(pitchDetector.stream)) {
    recordToggle.textContent = 'Stop recording';
  } else {
    trackingStatus.textContent =
      'Recording is not supported in this browser.';
  }
});

function clearTrackingState(): void {
  latestFace = null;
  rememberedArms.clear();
  faceNormalLine.reset();
  tubeFollower.reset();
  valveCrop.clear();
  valveReader.reset();
  // One gated pass redraws the cleared state (hidden visuals, empty boxes).
  trackingDirty = true;
}

cameraToggle.addEventListener('click', () => {
  void (async () => {
    cameraToggle.disabled = true;
    try {
      if (tracker.active) {
        tracker.stop();
        stopRecording();
        stopDataset();
        pitchDetector.stop();
        clearTrackingState();
        document.body.classList.remove('tracking');
        cameraToggle.textContent = 'Start camera';
      } else {
        // The microphone rides the same explicit start — and it goes
        // FIRST: its audio context must be born inside this click's
        // user activation, or the browser leaves it suspended and
        // every read is silently zero. Denial never stops tracking:
        // pitch (and recorded sound) simply stay off.
        let micFailed = false;
        try {
          await pitchDetector.start(micDeviceId);
          void refreshMicChoices();
        } catch {
          micFailed = true;
        }
        await tracker.start(cameraDeviceId);
        void refreshCameraChoices();
        document.body.classList.add('tracking');
        cameraToggle.textContent = 'Stop camera';
        if (micFailed) {
          trackingStatus.textContent = 'Microphone unavailable — tracking ' +
            'runs without pitch; recordings will be silent.';
        }
        recordToggle.disabled = false;
        datasetToggle.disabled = false;
      }
    } catch (error) {
      tracker.stop();
      stopRecording();
      stopDataset();
      pitchDetector.stop();
      clearTrackingState();
      document.body.classList.remove('tracking');
      cameraToggle.textContent = 'Start camera';
      trackingStatus.textContent = describeCameraError(error);
    } finally {
      cameraToggle.disabled = false;
    }
  })();
});

// The rescue hatch for a suspended audio context: any real gesture on
// the page resumes it (a resume outside a gesture is refused by the
// browser, harmlessly).
document.addEventListener('pointerdown', () => {
  pitchDetector.resumeIfSuspended();
});

// The input pickers: which camera and which microphone feed the app —
// ALWAYS SHOWN, so the devices can be chosen BEFORE starting tracking,
// a recording, or a dataset capture. The chosen devices stick across
// restarts; switching while running restarts that input in place,
// inside the change gesture.
let micDeviceId: string | null = null;
let cameraDeviceId: string | null = null;

// Fills one picker: the explicit choice stays selected while its
// device is still present (cleared when it disappeared); without one,
// the device actually opened — or, before any start, the preferred
// C920 — is shown as a DISPLAY-ONLY selection: the returned explicit
// choice stays null, so the preference keeps applying on later starts.
function populateInputPicker(
  select: HTMLSelectElement,
  inputs: { id: string; label: string }[],
  explicitId: string | null,
  defaultLabel: string,
  openedLabel: string,
): string | null {
  select.replaceChildren();
  const fallback = document.createElement('option');
  fallback.value = '';
  fallback.textContent = defaultLabel;
  select.append(fallback);
  for (const input of inputs) {
    if (!input.id) continue;
    const option = document.createElement('option');
    option.value = input.id;
    option.textContent = input.label;
    select.append(option);
  }
  let kept = explicitId;
  select.value = explicitId ?? '';
  if (select.value !== (explicitId ?? '')) {
    kept = null;
    select.value = '';
  }
  if (kept === null) {
    const shown = inputs.find(input => input.id && input.label === openedLabel)
      ?? inputs.find(
        input => input.id && PREFERRED_INPUT_PATTERN.test(input.label));
    if (shown) select.value = shown.id;
  }
  // Hovering the picker names the device actually opened.
  select.title = openedLabel || defaultLabel;
  return kept;
}

async function refreshMicChoices(): Promise<void> {
  const inputs = await pitchDetector.listInputs().catch(() => []);
  micDeviceId = populateInputPicker(
    micSelect, inputs, micDeviceId, 'Default mic', pitchDetector.inputLabel);
}

async function refreshCameraChoices(): Promise<void> {
  const inputs = await listInputs(
    navigator.mediaDevices ?? null, 'videoinput').catch(() => []);
  cameraDeviceId = populateInputPicker(cameraSelect, inputs, cameraDeviceId,
    'Default camera', tracker.inputLabel);
}

micSelect.addEventListener('change', () => {
  micDeviceId = micSelect.value === '' ? null : micSelect.value;
  if (!pitchDetector.active) return;
  void (async () => {
    pitchDetector.stop();
    try {
      await pitchDetector.start(micDeviceId);
      void refreshMicChoices();
    } catch {
      trackingStatus.textContent =
        'That microphone could not be opened — pitch detection is off.';
    }
  })();
});

// Switching cameras mid-run restarts the tracker on the chosen device.
// The tracking state is cleared like a camera stop: the depth bias,
// the skeleton, and the lip seat were all learned in the old camera's
// geometry.
cameraSelect.addEventListener('change', () => {
  cameraDeviceId = cameraSelect.value === '' ? null : cameraSelect.value;
  if (!tracker.active) return;
  void (async () => {
    cameraSelect.disabled = true;
    try {
      tracker.stop();
      clearTrackingState();
      await tracker.start(cameraDeviceId);
      void refreshCameraChoices();
    } catch (error) {
      tracker.stop();
      stopRecording();
      stopDataset();
      pitchDetector.stop();
      clearTrackingState();
      document.body.classList.remove('tracking');
      cameraToggle.textContent = 'Start camera';
      trackingStatus.textContent = describeCameraError(error);
    } finally {
      cameraSelect.disabled = false;
    }
  })();
});

// Populate the pickers up front (labels unlock once permission has
// been granted on an earlier visit) and keep them fresh as devices
// come and go.
void refreshMicChoices();
void refreshCameraChoices();
navigator.mediaDevices?.addEventListener('devicechange', () => {
  void refreshMicChoices();
  void refreshCameraChoices();
});

engine.runRenderLoop(() => {
  // Keep the view registered to the displayed video rect (window resizes
  // and the video's metadata arriving both change the framing).
  frameCameraToVideo();
  // The tracking-dependent stages run only when a new detection arrived;
  // the scene itself still presents every display frame below.
  if (trackingDirty) {
    trackingDirty = false;
    // BOTH arms are drawn (ghosted from memory while obscured or lost).
    const rememberedPoses = [...rememberedArms.values()];
    runFrameStage('face', () => faceVisualization.update(latestFace, videoAspect()));
    // The face-normal line: the face's own pointing out of the lips — no
    // hand ever steers its anchor or angle — only the TUBE FOLLOWER moves
    // it: it follows the tubes from the mouth to the valve stem block in
    // the live frame, and its measured contact and angle pivot the line
    // onto the tube (the gripping hand only ends it). It returns the
    // drawn instrument line, so the arms (drawn after it) can extend onto
    // it, and the followed tube feeds the valve crop's facing direction.
    let aimLine: AimLine | null = null;
    let pipeAim: PipeAim | null = null;
    runFrameStage('face-normal', () => {
      pipeAim = tubeFollower.follow(
        cameraPreview, latestFace, rememberedPoses, videoAspect());
      aimLine = faceNormalLine.update(
        latestFace, rememberedPoses, videoAspect(), pipeAim);
    });
    runFrameStage('arms', () =>
      arms.update(rememberedPoses, videoAspect(), aimLine));
    // The valve crop captures the valve/finger states in a square
    // centred on the valve seat — the fixed reach from the delivered
    // mouth along the facing direction, located by the tracked
    // landmarks alone — so the three valves stay in view at any angle.
    runFrameStage('valve-crop', () => {
      valveCrop.update(latestFace, rememberedPoses, videoAspect(), aimLine,
        valveReader, pipeAim);
    });
    // The labeled dataset capture: the window the reader just scanned
    // (consume-once — a hidden crop re-serves nothing), stamped with
    // the sounding note's fingering. Runs with the scans, not the
    // display rate — and the training guide advances on the frames
    // the dataset actually kept.
    runFrameStage('dataset', () => {
      const reading = pitchDetector.sample();
      const kept = datasetRecorder.capture(valveReader.takeCapturedWindow(),
        reading, valveCrop.valveEstimates, performance.now());
      trainingGuide.update(reading, kept);
    });
    // Keep the hidden detection-box canvas current for tracking diagnostics.
    runFrameStage('overlay', () =>
      poseOverlay.update(rememberedPoses, latestFace));
  }
  // The sounding note, independent of the camera's frame cadence: the
  // detector itself throttles its analyser reads and holds between.
  // With the mic live but nothing pitched sounding, the readout shows
  // the input LEVEL instead — proof of life: a dead input or a
  // suspended context reads a flat 0.0% where a played note cannot.
  runFrameStage('pitch', () => {
    const reading = pitchDetector.sample();
    // The volume meter runs whenever the mic is live, note or no note:
    // it fills with the window RMS on a decibel scale, so quiet playing
    // still moves it and silence sits visibly empty.
    micMeter.classList.toggle('live', pitchDetector.active);
    micMeterFill.style.width =
      `${(levelMeterFraction(pitchDetector.level) * 100).toFixed(0)}%`;
    const trouble = pitchDetector.inputTrouble;
    if (reading) {
      pitchReadout.textContent =
        `♪ ${reading.note} ${reading.cents >= 0 ? '+' : ''}` +
        `${Math.round(reading.cents)}¢`;
    } else if (!pitchDetector.active) {
      pitchReadout.textContent = '';
    } else if (pitchDetector.suspended) {
      pitchReadout.textContent = '♪ mic suspended — click the page';
    } else if (trouble === 'muted') {
      // The system is withholding samples: the device disabled or held
      // by another app, or blocked by Windows' microphone privacy
      // settings — the track reads pure silence with no error.
      pitchReadout.textContent = '♪ mic muted by the system — try another mic';
    } else if (trouble === 'ended') {
      pitchReadout.textContent = '♪ mic input ended — pick another mic';
    } else {
      pitchReadout.textContent =
        `♪ ${(pitchDetector.level * 100).toFixed(1)}%`;
    }
  });
  runFrameStage('render', () => scene.render());
  // The recording composites the PRESENTED view — every display frame, in
  // the same task as the render so the WebGL frame is still readable.
  runFrameStage('record', () => videoRecorder.capture());
});
