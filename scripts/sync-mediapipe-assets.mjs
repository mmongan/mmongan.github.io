// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Populates src/public/mediapipe (gitignored binaries) so the app serves the
// MediaPipe wasm runtime and the models itself, with no third-party CDN at
// runtime: copies the wasm bundle out of node_modules and downloads the pose
// and face landmarker models once. Run after `npm install`; safe to re-run
// (it also removes models the app no longer loads).

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const wasmSource = fileURLToPath(
  new URL('../node_modules/@mediapipe/tasks-vision/wasm', import.meta.url));
const outDir = fileURLToPath(new URL('../src/public/mediapipe', import.meta.url));
const MODELS = [
  // The FULL pose model: the arms are the whole tracking story (there is
  // deliberately no hand landmarker), so they get the strongest tracker.
  {
    file: 'pose_landmarker_full.task',
    url: 'https://storage.googleapis.com/mediapipe-models/' +
      'pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
  },
  {
    file: 'face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/' +
      'face_landmarker/face_landmarker/float16/latest/face_landmarker.task',
  },
];
// Models earlier revisions downloaded that the app no longer loads.
const STALE_MODELS = [
  'pose_landmarker_lite.task',
  'hand_landmarker.task',
  'blaze_face_short_range.tflite',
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

for (const file of STALE_MODELS) {
  const path = `${outDir}/${file}`;
  if (!existsSync(path)) continue;
  rmSync(path);
  console.log(`Removed stale ${file} (no longer loaded).`);
}
