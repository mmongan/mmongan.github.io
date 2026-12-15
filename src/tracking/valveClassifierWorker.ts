// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE VALVE CLASSIFIER'S WORKER: the forward pass of the trained network
// (valveClassifier.ts) off the main thread. On-device like everything
// else — the weights arrive from the page's own bundled file and the
// patches from the page's own camera frames; nothing here touches the
// network. The runner on the other side (valveClassifierWorkerRunner.ts)
// keeps one request in flight and hands over the newest patch only.

import { ValveNet } from './valveClassifier';

export type WorkerRequest =
  | { type: 'load'; weights: ArrayBuffer }
  | { type: 'classify'; serial: number; patch: Float32Array };

export type WorkerReply =
  | { type: 'ready'; size: number; half: number }
  | { type: 'failed'; reason: string }
  | { type: 'logits'; serial: number; logits: Float32Array };

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage(message: WorkerReply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
let net: ValveNet | null = null;

scope.onmessage = event => {
  const message = event.data;
  if (message.type === 'load') {
    try {
      net = ValveNet.parse(message.weights);
      scope.postMessage({ type: 'ready', size: net.size, half: net.half });
    } catch (error) {
      scope.postMessage({
        type: 'failed',
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }
  if (!net) return;
  const logits = Float32Array.from(net.forward(message.patch));
  scope.postMessage(
    { type: 'logits', serial: message.serial, logits }, [logits.buffer]);
};
