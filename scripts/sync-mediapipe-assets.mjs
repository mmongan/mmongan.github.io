// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Populates src/public/mediapipe (gitignored binaries) so the app serves the
// MediaPipe wasm runtime and the hand model itself, with no third-party CDN
// at runtime: copies the wasm bundle out of node_modules and downloads the
// hand_landmarker model once. Run after `npm install`; safe to re-run.

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const wasmSource = fileURLToPath(
  new URL('../node_modules/@mediapipe/tasks-vision/wasm', import.meta.url));
const outDir = fileURLToPath(new URL('../src/public/mediapipe', import.meta.url));
const modelPath = `${outDir}/hand_landmarker.task`;
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/' +
  'hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task';

if (!existsSync(wasmSource)) {
  console.error('node_modules/@mediapipe/tasks-vision/wasm not found — run `npm install` first.');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
cpSync(wasmSource, `${outDir}/wasm`, { recursive: true });
console.log('Copied MediaPipe wasm runtime to src/public/mediapipe/wasm');

if (existsSync(modelPath)) {
  console.log('hand_landmarker.task already present; leaving it in place.');
} else {
  console.log(`Downloading hand landmark model from ${MODEL_URL} …`);
  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    console.error(`Model download failed: HTTP ${response.status}`);
    process.exit(1);
  }
  writeFileSync(modelPath, Buffer.from(await response.arrayBuffer()));
  console.log('Saved src/public/mediapipe/hand_landmarker.task');
}
