// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE FACE-NORMAL LINE — all that remains of the instrument drawing after
// EVERY piece of instrument detection was removed (the geometric trumpet
// and its valve-press detection, the horn-line detector, the gold
// enclosing cylinder, the valve reader's comb, and finally the tube
// tracker's pixel detection with its lime reference line, gold instrument
// box, finger-region sphere, holding-hand gating, and aim calibration:
// none of it worked reliably): a magenta line out of the delivered mouth
// (the calibrated lips — see MouthCalibration in bodyPose.ts) along the
// PROJECTED face normal (faceNormal in bodyPose.ts — pure face geometry
// from the eyes and nose, no pixel measurement, pitched down a few
// degrees toward the chin and NEVER POINTING UP: clamped to at least that
// pitch below the horizontal). THE LINE FOLLOWS THE LEAD PIPE TO THE
// GRIPPING HAND: no hand ever steers its ANCHOR or its ANGLE — only the
// LEAD-PIPE SCAN moves those: the optional refiner (the LeadPipeScanner
// in tracking, primed by this geometry and handed the gripping palm, so
// the pipe it claims must run from the lips past the hand) slides the
// anchor along the lip column and pivots the angle onto the pipe it
// finds in the image — but the GRIPPING HAND ENDS IT: the drawn line runs out to the gripping
// palm's PROJECTION onto its own direction (aimHand in bodyPose.ts — the
// qualifying hand nearest the mouth — its SIDE remembered, so an obscured
// hand, coasted or memory-ridden, still ends the line where the
// still-tracked arm holds it; reset() forgets the side on camera stop),
// spanning mouthpiece to grip. A small magenta SPHERE (a mouthpiece-rim's
// width on the ear ruler) rides the line's anchor, SEEKING THE
// MOUTHPIECE: the scan's measured contact when the pipe is found, else
// the delivered mouth (the calibrated lips). Without a locatable grip a
// found pipe draws the FULL reach on the ear ruler, and when the scan
// finds nothing the geometric prior stands: the line leaves the lips on
// the pure pitched normal and the planar part's UNNORMALIZED length
// (NORMAL_LINE_EAR_SPANS at full profile, on the ear ruler) reads the
// head's tilt, collapsing toward nothing as the face turns to the camera
// (the built-in downward pitch keeps a small stub even then). Built from
// the FacePose and ArmPoses alone (never raw tracker output); tracked
// points go through landmarkToWorld, the one scene placement of a tracked
// point. Hidden without a face, a usable ear span, or a drawable planar
// direction. One line system, created once and reposed per frame, never
// rebuilt.

import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateLineSystem } from '@babylonjs/core/Meshes/Builders/linesBuilder';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import type { LinesMesh } from '@babylonjs/core/Meshes/linesMesh';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ArmPose, FacePose, ScenePoint, Side } from '../tracking/bodyPose';
import {
  aimHand, faceNormal, lipColumnDown, FACE_LEFT_EAR, FACE_RIGHT_EAR,
} from '../tracking/bodyPose';
import { landmarkToWorld, VIEW_HEIGHT } from './armVisualization';
import type { AimLine } from './armVisualization';

// Refines the geometric aim against the image: given the delivered mouth
// (raw scene convention — the calibrated lips: the prior ray's origin and
// the stable reference the found contact is held against), the gripping
// palm in the same raw scene convention when one is locatable (the pipe
// runs mouth to grip, so the scan requires its line to pass the hand) or
// null, the unit prior direction, the lip column's unit face-down
// direction, and the ear span (the latter three in aspect-corrected scene
// axes), returns the contact it found on the column (raw scene) and the
// direction out of it, or null to keep the geometric prior.
export type AimRefiner = (
  mouth: ScenePoint, grip: ScenePoint | null, dirX: number, dirY: number,
  downX: number, downY: number, earSpan: number,
) => { anchor: ScenePoint; dirX: number; dirY: number } | null;

// Magenta: the face's own pointing, pivoted onto the measured lead pipe
// only when the refiner finds one.
const NORMAL_COLOR = '#ff5ad1';
// Floor for the ear span (and the drawn planar length), in world units: a
// shorter one is degenerate geometry, not a ruler.
const MIN_WORLD_SPAN = 1e-3;
// The line's length at FULL profile, on the ear ruler (an adult ear-to-ear
// span is about 5.5 inches; camera distance cancels); the drawn line is
// this scaled by the normal's planar magnitude, so it reads the tilt —
// except along a FOUND PIPE, which draws this full reach unscaled: the
// line follows the pipe.
const NORMAL_LINE_EAR_SPANS = 2;
// The contact sphere's diameter on the ear ruler: a trumpet mouthpiece rim
// is about an inch across, an ear-to-ear span about 5.5.
const CONTACT_SPHERE_EAR_SPANS = 1 / 5.5;

export class FaceNormalLine {
  private line: LinesMesh;
  private sphere: Mesh;
  private points = [[new Vector3(), new Vector3()]];
  private anchorWorld = new Vector3();
  private palmWorld = new Vector3();
  private rightEarWorld = new Vector3();
  private leftEarWorld = new Vector3();
  // THE GRIPPING SIDE, remembered from the last aim hand seen, so an
  // obscured hand (coasted, memory-ridden — no aim hand) still ends the
  // line at that arm's landmark-placed palm.
  private side: Side | null = null;

  constructor(scene: Scene) {
    this.line = CreateLineSystem('face-normal-line', {
      lines: this.points, updatable: true,
    }, scene);
    this.line.color = Color3.FromHexString(NORMAL_COLOR);
    this.line.isPickable = false;
    this.line.setEnabled(false);
    // THE CONTACT SPHERE: marks the resolved mouthpiece-lips contact; one
    // unit mesh created once, scaled to the ear ruler per frame.
    this.sphere = CreateSphere('mouthpiece-contact', { diameter: 1 }, scene);
    const material = new StandardMaterial('mouthpiece-contact-material', scene);
    material.emissiveColor = Color3.FromHexString(NORMAL_COLOR);
    material.disableLighting = true;
    this.sphere.material = material;
    this.sphere.isPickable = false;
    this.sphere.setEnabled(false);
  }

  private hide(): void {
    this.line.setEnabled(false);
    this.sphere.setEnabled(false);
  }

  // Forgets the remembered gripping side (camera stop: the horn is down).
  reset(): void {
    this.side = null;
  }

  // Reposes the line from this frame's face and arm poses. `aspect` is
  // the video's width/height; `refineAim`, when given, may slide the
  // anchor along the lip column and pivot the drawn angle onto the lead
  // pipe it finds in the image; the gripping hand among `arms` ends the
  // line. Returns the drawn INSTRUMENT LINE (world anchor and unit planar
  // direction) for the arm visualization to extend onto — null whenever
  // the line is hidden.
  update(
    face: FacePose | null, arms: readonly ArmPose[], aspect: number,
    refineAim?: AimRefiner,
  ): AimLine | null {
    const rightEar = face?.keypoints[FACE_RIGHT_EAR];
    const leftEar = face?.keypoints[FACE_LEFT_EAR];
    if (!face || !rightEar || !leftEar) {
      this.hide();
      return null;
    }
    const earSpan = Vector3.Distance(
      landmarkToWorld(rightEar, aspect, this.rightEarWorld),
      landmarkToWorld(leftEar, aspect, this.leftEarWorld));
    // The projected normal's planar part (in aspect-corrected scene axes —
    // exactly the world render axes) scales the full-profile reach: the
    // drawn length reads the head's tilt, whichever source set the angle.
    const normal = earSpan > MIN_WORLD_SPAN ? faceNormal(face, aspect) : null;
    const planar = normal ? Math.hypot(normal.x, normal.y) : 0;
    const length = planar * NORMAL_LINE_EAR_SPANS * earSpan;
    if (!normal || !(length > MIN_WORLD_SPAN)) {
      this.hide();
      return null;
    }
    // THE GEOMETRIC PRIOR: out of the delivered mouth (the calibrated
    // lips) along the pure pitched normal. NO HAND OR ARM EVER STEERS THE
    // LINE — the arm line is never sought; only the lead-pipe scan below,
    // following the pipe itself, may move the anchor or the angle.
    let aimAnchor = face.mouth;
    let dirX = normal.x / planar;
    let dirY = normal.y / planar;
    // THE GRIPPING HAND (the aim hand when one is seen, its SIDE
    // remembered so an obscured hand — coasted, memory-ridden — still
    // counts): it never steers the line, but the scan requires the pipe
    // to pass its palm, and it ENDS the drawn line below.
    const hand = aimHand(face, arms, aspect);
    if (hand) this.side = hand.side;
    const grip = hand ?? (this.side === null ? null :
      arms.find(arm => arm.side === this.side) ?? null);
    // THE LEAD-PIPE SCAN: the refiner SEEKS THE MOUTHPIECE — sliding the
    // anchor along the lip column and pivoting the angle onto the pipe it
    // finds in the image, a pipe that must run from the lips past the
    // gripping palm when one is locatable — or leaves the geometric prior
    // standing. The ear ruler goes over on the scene scale (world is
    // scene × VIEW_HEIGHT).
    let refined = false;
    const column = lipColumnDown(face, aspect);
    if (refineAim && column) {
      const found = refineAim(face.mouth, grip?.palm ?? null, dirX, dirY,
        column.x, column.y, earSpan / VIEW_HEIGHT);
      if (found) {
        dirX = found.dirX;
        dirY = found.dirY;
        aimAnchor = found.anchor;
        refined = true;
      }
    }
    const anchor = landmarkToWorld(aimAnchor, aspect, this.anchorWorld);
    // THE CONTACT SPHERE rides the final anchor — where the mouthpiece
    // presses on the face: the scan's measured contact when the pipe is
    // found, else the delivered mouth (the calibrated lips) — a
    // mouthpiece-rim's width on the ear ruler.
    this.sphere.position.copyFrom(anchor);
    this.sphere.scaling.setAll(CONTACT_SPHERE_EAR_SPANS * earSpan);
    this.sphere.setEnabled(true);
    // THE LINE FOLLOWS THE PIPE TO THE GRIPPING HAND: the hand never
    // steers the anchor or the angle — it only ENDS the line, at the
    // gripping palm's projection onto the drawn direction. Without a
    // locatable grip ahead of the anchor, a found pipe draws the full
    // reach on the ear ruler and the bare prior reads the head's tilt.
    let drawnLength = refined ? NORMAL_LINE_EAR_SPANS * earSpan : length;
    if (grip) {
      const palm = landmarkToWorld(grip.palm, aspect, this.palmWorld);
      const along = (palm.x - anchor.x) * dirX + (palm.y - anchor.y) * dirY;
      if (along > MIN_WORLD_SPAN) drawnLength = along;
    }
    const points = this.points[0];
    if (points) {
      points[0]?.copyFrom(anchor);
      points[1]?.set(anchor.x + dirX * drawnLength,
        anchor.y + dirY * drawnLength, anchor.z);
    }
    CreateLineSystem('face-normal-line', {
      lines: this.points, instance: this.line,
    });
    this.line.setEnabled(true);
    return { x: anchor.x, y: anchor.y, dirX, dirY };
  }
}
