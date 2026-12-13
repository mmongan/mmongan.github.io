// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Shared, typed references to the page's fixed elements. Failing loudly at
// startup beats a null deref mid-session.

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing required element #${id}`);
  return element as T;
}

export const renderCanvas = required<HTMLCanvasElement>('renderCanvas');
export const cameraToggle = required<HTMLButtonElement>('cameraToggle');
export const recordToggle = required<HTMLButtonElement>('recordToggle');
export const datasetToggle = required<HTMLButtonElement>('datasetToggle');
export const trackingStatus = required<HTMLSpanElement>('trackingStatus');
export const pitchReadout = required<HTMLSpanElement>('pitchReadout');
export const cameraSelect = required<HTMLSelectElement>('cameraSelect');
export const micSelect = required<HTMLSelectElement>('micSelect');
export const micMeter = required<HTMLSpanElement>('micMeter');
export const micMeterFill = required<HTMLSpanElement>('micMeterFill');
export const cameraPreview = required<HTMLVideoElement>('cameraPreview');
export const poseOverlayCanvas = required<HTMLCanvasElement>('poseOverlay');
export const valveCropCanvas = required<HTMLCanvasElement>('valveCrop');
export const trainingGuidePanel = required<HTMLDivElement>('trainingGuide');
