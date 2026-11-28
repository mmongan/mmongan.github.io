// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// A stylized trumpet rendered ONLY from the REAL trumpet detected in the
// camera image — there is deliberately no hand- or arm-posed fallback, so
// the drawn horn never drifts off chasing body landmarks that a playing grip
// obscures. Without a HornEstimate the rig is hidden.
//
// With one, everything is image-derived: the mouthpiece rim sits exactly on
// the detected mouth, the axis runs mouth-to-bell (facing left or right as
// detected), the mouth-to-rim span sets the scale, and the valve block — the
// FINGER AND VALVE POSITIONS — lands at the real horn's proportions along
// that line (valve 1 toward the mouthpiece, valve 3 toward the bell), with
// the bell flare taking the detected circle's radius and the body wearing
// the detected finish. Valve travel runs along the pipe's view-plane
// perpendicular (kept pointing up-ish), so the rig renders sensibly in all
// orientations; with no finger tracking in the app, the pearl buttons rest
// at full travel. Meshes are created once, reposed per frame.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { ScenePoint } from '../tracking/bodyPose';
import type { HornEstimate } from '../tracking/hornTracker';
import { VIEW_HEIGHT, landmarkToWorld } from './armVisualization';

const VALVE_COUNT = 3;
const CASING_HEIGHT = 0.5;
const CASING_DIAMETER = 0.2;
const STEM_DIAMETER = 0.05;
const BUTTON_DIAMETER = 0.24;
const BUTTON_HEIGHT = 0.07;
// The resting finger button stands this far above its casing.
const TRAVEL = 0.26;
const PEARL = Color3.FromHexString('#f3efe6');

// Body proportions in valve-spacing units (the distance between adjacent
// valves — ~2.2 cm on a real trumpet — so these multiples approximate real
// horn geometry, and the measured mouth-to-rim span divides into them).
const PIPE_BACK_UNITS = 9;      // valve block to mouthpiece shank
const PIPE_FRONT_UNITS = 7;     // valve block to bell throat
const FLARE_UNITS = 3.2;        // bell flare length
const BELL_DIAMETER_UNITS = 5;  // flare throat-to-rim shape ratio
const PIPE_DIAMETER_UNITS = 0.55;
const MOUTHPIECE_LENGTH_UNITS = 1.6;
const MOUTHPIECE_DIAMETER_UNITS = 0.9;
const HORN_FRONT_UNITS = PIPE_FRONT_UNITS + FLARE_UNITS;
const HORN_BACK_UNITS = PIPE_BACK_UNITS + MOUTHPIECE_LENGTH_UNITS;
const HORN_TOTAL_UNITS = HORN_FRONT_UNITS + HORN_BACK_UNITS;

// The body wears the detected finish: lacquered brass, or silver plate when
// the image analysis saw a silver horn.
const BODY_FINISHES = {
  brass: {
    diffuse: Color3.FromHexString('#caa13c'),
    emissive: Color3.FromHexString('#2f250b'),
    specular: Color3.FromHexString('#b08f3e'),
  },
  silver: {
    diffuse: Color3.FromHexString('#c7ccd4'),
    emissive: Color3.FromHexString('#23262b'),
    specular: Color3.FromHexString('#d8dde3'),
  },
} as const;

interface ValvePiston {
  casing: Mesh;
  stem: Mesh;
  button: Mesh;
}

export class TrumpetValves {
  private root: TransformNode;
  private pistons: ValvePiston[];
  private body: Mesh[];
  private bodyMaterial: StandardMaterial;
  private anchor = new Vector3();
  private forward = new Vector3();
  private blockCenter = new Vector3();
  private mouthWorld = new Vector3();
  private valveUp = new Vector3();
  private bodyRotation = new Quaternion();
  private valveRotation = new Quaternion();

  constructor(private scene: Scene) {
    this.root = new TransformNode('trumpetValves', this.scene);
    this.root.setEnabled(false);
    const nickel = new StandardMaterial('trumpetValveCasingMaterial', this.scene);
    nickel.diffuseColor = Color3.FromHexString('#b9c0c8');
    nickel.emissiveColor = Color3.FromHexString('#2a2e33');
    nickel.specularColor = Color3.FromHexString('#888f96');
    const pearl = new StandardMaterial('trumpetValveButtonMaterial', this.scene);
    pearl.diffuseColor = PEARL;
    pearl.emissiveColor = PEARL.scale(0.15);
    pearl.specularColor = Color3.Black();
    this.pistons = Array.from({ length: VALVE_COUNT }, (_, index) => {
      const casing = CreateCylinder(`trumpetValveCasing-${index + 1}`, {
        height: CASING_HEIGHT, diameter: CASING_DIAMETER, tessellation: 16,
      }, this.scene);
      casing.material = nickel;
      const stem = CreateCylinder(`trumpetValveStem-${index + 1}`, {
        height: TRAVEL, diameter: STEM_DIAMETER, tessellation: 8,
      }, this.scene);
      stem.material = nickel;
      const button = CreateCylinder(`trumpetValveButton-${index + 1}`, {
        height: BUTTON_HEIGHT, diameter: BUTTON_DIAMETER, tessellation: 16,
      }, this.scene);
      button.material = pearl;
      for (const mesh of [casing, stem, button]) {
        mesh.parent = this.root;
        mesh.isPickable = false;
        mesh.rotationQuaternion = new Quaternion();
      }
      return { casing, stem, button };
    });
    this.bodyMaterial = new StandardMaterial('trumpetBodyMaterial', this.scene);
    this.applyFinish('brass');
    // Unit-sized surfaces of revolution, scaled and aimed per frame: the
    // main pipe, the bell flare (narrow throat to wide rim), and the
    // mouthpiece (wide rim facing the player). Local +y points to the bell.
    const pipe = CreateCylinder('trumpetPipe', {
      height: 1, diameter: 1, tessellation: 16,
    }, this.scene);
    const flare = CreateCylinder('trumpetBellFlare', {
      height: 1, diameterTop: 1,
      diameterBottom: PIPE_DIAMETER_UNITS / BELL_DIAMETER_UNITS, tessellation: 24,
    }, this.scene);
    const mouthpiece = CreateCylinder('trumpetMouthpiece', {
      height: 1, diameterTop: 0.55, diameterBottom: 1, tessellation: 12,
    }, this.scene);
    this.body = [pipe, flare, mouthpiece];
    for (const mesh of this.body) {
      mesh.material = this.bodyMaterial;
      mesh.parent = this.root;
      mesh.isPickable = false;
      mesh.rotationQuaternion = new Quaternion();
    }
  }

  private applyFinish(metal: keyof typeof BODY_FINISHES): void {
    const finish = BODY_FINISHES[metal];
    this.bodyMaterial.diffuseColor.copyFrom(finish.diffuse);
    this.bodyMaterial.emissiveColor.copyFrom(finish.emissive);
    this.bodyMaterial.specularColor.copyFrom(finish.specular);
  }

  // Poses the rig from the detected horn; hidden whenever there is none.
  update(aspect: number, horn: HornEstimate | null = null, mouth: ScenePoint | null = null): void {
    const posed = horn !== null && this.poseFromHorn(aspect, horn, mouth);
    this.root.setEnabled(posed);
  }

  private poseFromHorn(aspect: number, horn: HornEstimate, mouth: ScenePoint | null): boolean {
    this.forward.set(horn.axis.x, horn.axis.y, 0);
    const axisLength = this.forward.length();
    const total = horn.mouthToRim * VIEW_HEIGHT;
    if (axisLength < 1e-6 || total < 0.5) return false;
    this.forward.scaleInPlace(1 / axisLength);
    // The live mouth is fresher than the estimate's sampled one — but only
    // for a mouth-anchored estimate: a palm-anchored horn may be held away
    // from the lips, and its anchor is the detected mouthpiece end.
    landmarkToWorld(
      horn.anchor === 'mouth' ? (mouth ?? horn.mouth) : horn.mouth,
      aspect, this.mouthWorld);
    this.mouthWorld.z = 0;
    const unit = total / HORN_TOTAL_UNITS;
    this.blockCenter.copyFrom(this.mouthWorld);
    this.forward.scaleAndAddToRef(HORN_BACK_UNITS * unit, this.blockCenter);
    // Valve travel runs perpendicular to the pipe in the view plane, kept
    // pointing up-ish so the buttons stay on top of the horn at any tilt —
    // the horn detects and renders in all orientations, vertical included.
    this.valveUp.set(-this.forward.y, this.forward.x, 0);
    if (this.valveUp.y < 0) this.valveUp.scaleInPlace(-1);
    Quaternion.FromUnitVectorsToRef(Vector3.UpReadOnly, this.valveUp, this.valveRotation);
    this.placeValvesOnLine(unit);
    this.applyFinish(horn.metal);
    Quaternion.FromUnitVectorsToRef(Vector3.UpReadOnly, this.forward, this.bodyRotation);
    const bellDiameter = Math.max(
      2 * horn.bellRadius * VIEW_HEIGHT, PIPE_DIAMETER_UNITS * unit * 2);
    const front = PIPE_FRONT_UNITS * unit;
    const back = PIPE_BACK_UNITS * unit;
    const [pipe, flare, mouthpiece] = this.body;
    if (!pipe || !flare || !mouthpiece) return false;
    this.placeBodyMesh(pipe, (front - back) / 2, front + back,
      PIPE_DIAMETER_UNITS * unit);
    this.placeBodyMesh(flare, front + (FLARE_UNITS * unit) / 2,
      FLARE_UNITS * unit, bellDiameter);
    this.placeBodyMesh(mouthpiece, -(back + (MOUTHPIECE_LENGTH_UNITS * unit) / 2),
      MOUTHPIECE_LENGTH_UNITS * unit, MOUTHPIECE_DIAMETER_UNITS * unit);
    return true;
  }

  // Casings centred ON the horn line, spaced along the axis, resting buttons
  // a full travel out along the valve-up perpendicular — the finger and
  // valve positions found from the horn alignment.
  private placeValvesOnLine(spacing: number): void {
    this.pistons.forEach((piston, index) => {
      this.anchor.copyFrom(this.blockCenter);
      this.forward.scaleAndAddToRef((index - 1) * spacing, this.anchor);
      piston.casing.position.copyFrom(this.anchor);
      piston.stem.position.copyFrom(this.anchor);
      this.valveUp.scaleAndAddToRef(CASING_HEIGHT / 2 + TRAVEL / 2, piston.stem.position);
      piston.button.position.copyFrom(this.anchor);
      this.valveUp.scaleAndAddToRef(
        CASING_HEIGHT / 2 + TRAVEL + BUTTON_HEIGHT / 2, piston.button.position);
      for (const mesh of [piston.casing, piston.stem, piston.button]) {
        mesh.rotationQuaternion?.copyFrom(this.valveRotation);
      }
    });
  }

  // Positions a body mesh `along` scene units from the valve block along the
  // horn axis, with the given scene-unit length and diameter.
  private placeBodyMesh(mesh: Mesh, along: number, length: number, diameter: number): void {
    mesh.position.copyFrom(this.blockCenter);
    this.forward.scaleAndAddToRef(along, mesh.position);
    mesh.scaling.set(diameter, length, diameter);
    mesh.rotationQuaternion?.copyFrom(this.bodyRotation);
  }
}
