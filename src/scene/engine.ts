// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// The one shared Babylon engine and scene. Every feature reuses these;
// never create a second engine or scene.

import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
import { renderCanvas } from '../ui/dom';

export const engine = new Engine(renderCanvas, true, { stencil: false }, true);
export const scene = new Scene(engine);

window.addEventListener('resize', () => engine.resize());
