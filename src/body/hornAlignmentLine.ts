// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The playing line: a bright two-segment guide drawn from the detected MOUTH
// through the tracked RIGHT PALM to the BELL end of the detected trumpet —
// but only while all three are detected at the same position, meaning the
// palm actually lies on the mouth-to-bell pipe line (the right hand sits on
// the valves, so an aligned palm confirms the player, the hand, and the
// instrument agree). Hidden whenever the horn or the palm is missing, the
// palm is off the line, or it sits outside the mouth-to-rim span. Built from
// scene-convention points, created once and reposed per frame.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ScenePoint } from '../tracking/bodyPose';
import type { HornEstimate } from '../tracking/hornTracker';
import { VIEW_HEIGHT, landmarkToWorld } from './armVisualization';

// How far (scene units) the palm may sit from the pipe line and still count
// as "at the same position" as the horn.
export const ALIGN_TOLERANCE = 0.45;
const LINE_COLOR = '#7dff8a';

export class HornAlignmentLine {
  private line: LinesMesh;
  private points: Vector3[][];
  private mouthWorld = new Vector3();
  private palmWorld = new Vector3();
  private axis = new Vector3();

  constructor(private scene: Scene) {
    this.points = [0, 1].map(() => [new Vector3(), new Vector3()]);
    this.line = CreateLineSystem('hornAlignmentLine', {
      lines: this.points, updatable: true,
    }, this.scene);
    this.line.color = Color3.FromHexString(LINE_COLOR);
    this.line.alpha = 0.85;
    this.line.isPickable = false;
    this.line.setEnabled(false);
  }

  // `palm` is the tracked right palm; `mouth` the live detected mouth (the
  // estimate's sampled mouth stands in when the face briefly drops).
  update(
    horn: HornEstimate | null, mouth: ScenePoint | null,
    palm: ScenePoint | null, aspect: number,
  ): void {
    if (!horn || !palm) {
      this.line.setEnabled(false);
      return;
    }
    this.axis.set(horn.axis.x, horn.axis.y, 0);
    const axisLength = this.axis.length();
    const span = horn.mouthToRim * VIEW_HEIGHT;
    if (axisLength < 1e-6 || span < 0.5) {
      this.line.setEnabled(false);
      return;
    }
    this.axis.scaleInPlace(1 / axisLength);
    // A palm-anchored horn may be away from the lips; its own anchor (the
    // detected mouthpiece end) starts the line then.
    landmarkToWorld(
      horn.anchor === 'mouth' ? (mouth ?? horn.mouth) : horn.mouth,
      aspect, this.mouthWorld);
    this.mouthWorld.z = 0;
    landmarkToWorld(palm, aspect, this.palmWorld);
    this.palmWorld.z = 0;
    // The palm must lie on the pipe line, within the mouth-to-rim span.
    const toPalmX = this.palmWorld.x - this.mouthWorld.x;
    const toPalmY = this.palmWorld.y - this.mouthWorld.y;
    const along = toPalmX * this.axis.x + toPalmY * this.axis.y;
    const across = Math.abs(toPalmX * this.axis.y - toPalmY * this.axis.x);
    if (along < 0 || along > span || across > ALIGN_TOLERANCE) {
      this.line.setEnabled(false);
      return;
    }
    this.points[0]?.[0]?.copyFrom(this.mouthWorld);
    this.points[0]?.[1]?.copyFrom(this.palmWorld);
    this.points[1]?.[0]?.copyFrom(this.palmWorld);
    this.points[1]?.[1]?.set(
      this.mouthWorld.x + this.axis.x * span,
      this.mouthWorld.y + this.axis.y * span,
      0);
    CreateLineSystem(this.line.name, {
      lines: this.points, instance: this.line,
    }, this.scene);
    this.line.setEnabled(true);
  }
}
