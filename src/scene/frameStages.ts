// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Guards per-frame work: a throwing stage is logged once (not sixty times a
// second) and cannot stop the render loop or the stages after it.

const reported = new Set<string>();

export function runFrameStage(name: string, stage: () => void): void {
  try {
    stage();
  } catch (error) {
    if (!reported.has(name)) {
      reported.add(name);
      console.error(`Frame stage "${name}" failed (reported once):`, error);
    }
  }
}
