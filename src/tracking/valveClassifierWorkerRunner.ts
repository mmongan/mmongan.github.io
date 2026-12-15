// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE VALVE CLASSIFIER'S WORKER RUNNER: runs the network in a module
// worker (valveClassifierWorker.ts) so the pose model's frame budget is
// never spent on it. ONE REQUEST IS IN FLIGHT AT A TIME and LATEST WINS:
// a patch submitted while the worker is busy waits in a single slot (a
// newer one replaces it), so the worker never falls behind the camera
// and a result is at most a couple of frames old. discard() drops
// everything in flight — results of the old scene arrive tagged with a
// serial below the floor and are ignored. This file is the browser's
// only entry to the worker (`new URL(..., import.meta.url)`), which is
// why the pure core and its checks never import it.

import {
  ValveClassifier, type PatchRunner,
} from './valveClassifier';
import type { WorkerReply, WorkerRequest } from './valveClassifierWorker';

// How long the worker may take to parse the weights before the
// classifier is given up on.
const START_TIMEOUT_MS = 10_000;

export class WorkerPatchRunner implements PatchRunner {
  // True while a request is out.
  private busy = false;
  // The newest patch waiting for the worker.
  private waiting: Float32Array | null = null;
  private finished: Float32Array | null = null;
  // The serial of the latest request sent, and the lowest serial whose
  // result is still wanted.
  private serial = 0;
  private floor = 0;

  private constructor(
    private readonly worker: Worker,
    readonly size: number,
    readonly half: number,
  ) {
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const message = event.data;
      if (message.type !== 'logits') return;
      this.busy = false;
      if (message.serial >= this.floor) this.finished = message.logits;
      const next = this.waiting;
      if (next) {
        this.waiting = null;
        this.send(next);
      }
    };
    worker.onerror = event => {
      console.warn('valve classifier worker failed:', event.message);
      this.waiting = null;
      this.finished = null;
      // Never idle again: nothing is sent, nothing arrives.
      this.busy = true;
    };
  }

  // Starts the worker on `weights` (consumed); rejects when the file is
  // malformed, the worker cannot start, or it stays silent.
  static start(weights: ArrayBuffer): Promise<WorkerPatchRunner> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(
        new URL('./valveClassifierWorker.ts', import.meta.url),
        { type: 'module' });
      const fail = (reason: Error): void => {
        clearTimeout(timer);
        worker.terminate();
        reject(reason);
      };
      const timer = setTimeout(
        () => fail(new Error('the worker did not answer')), START_TIMEOUT_MS);
      worker.onerror = event => fail(new Error(event.message || 'worker error'));
      worker.onmessage = (event: MessageEvent<WorkerReply>) => {
        const message = event.data;
        if (message.type === 'ready') {
          clearTimeout(timer);
          resolve(new WorkerPatchRunner(worker, message.size, message.half));
        } else if (message.type === 'failed') {
          fail(new Error(message.reason));
        }
      };
      const request: WorkerRequest = { type: 'load', weights };
      worker.postMessage(request, [weights]);
    });
  }

  private send(patch: Float32Array): void {
    this.busy = true;
    this.serial += 1;
    const request: WorkerRequest = {
      type: 'classify', serial: this.serial, patch,
    };
    this.worker.postMessage(request, [patch.buffer]);
  }

  submit(patch: Float32Array): void {
    const copy = Float32Array.from(patch);
    if (this.busy) this.waiting = copy;
    else this.send(copy);
  }

  take(): Float32Array | null {
    const result = this.finished;
    this.finished = null;
    return result;
  }

  discard(): void {
    this.floor = this.serial + 1;
    this.waiting = null;
    this.finished = null;
  }
}

// Where the bundled weights live (src/public/valve/, written by
// scripts/train-valve-net.py), relative to the page like the pose model.
export const VALVE_NET_PATH = 'valve/valve-net.bin';

// Fetches the bundled weights and starts the classifier on a worker;
// null (with one console warning) when the weights are missing or
// malformed or workers are unavailable — the app then simply has no
// classifier.
export async function loadValveClassifier(
  url: string = VALVE_NET_PATH,
): Promise<ValveClassifier | null> {
  try {
    if (typeof Worker !== 'function') throw new Error('no workers');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const runner = await WorkerPatchRunner.start(await response.arrayBuffer());
    return new ValveClassifier(runner);
  } catch (error) {
    console.warn('valve classifier unavailable:', error);
    return null;
  }
}
