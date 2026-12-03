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
const MODELS = [
  {
    file: 'pose_landmarker_lite.task',
    url: 'https://storage.googleapis.com/mediapipe-models/' +
      'pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  },
  {
    file: 'blaze_face_short_range.tflite',
    url: 'https://storage.googleapis.com/mediapipe-models/' +
      'face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite',
  },
  {
    file: 'hand_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/' +
      'hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task',
  },
];

if (!existsSync(wasmSource)) {
  console.error('node_modules/@mediapipe/tasks-vision/wasm not found — run `npm install` first.');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
cpSync(wasmSource, `${outDir}/wasm`, { recursive: true });
console.log('Copied MediaPipe wasm runtime to src/public/mediapipe/wasm');

for (const { file, url } of MODELS) {
  const path = `${outDir}/${file}`;
  if (existsSync(path)) {
    console.log(`${file} already present; leaving it in place.`);
    continue;
  }
  console.log(`Downloading ${file} from ${url} …`);
  const response = await fetch(url);
  if (!response.ok) {
    console.error(`Model download failed: HTTP ${response.status}`);
    process.exit(1);
  }
  writeFileSync(path, Buffer.from(await response.arrayBuffer()));
  console.log(`Saved src/public/mediapipe/${file}`);
}
