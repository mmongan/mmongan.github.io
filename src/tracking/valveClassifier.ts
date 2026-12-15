// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE VALVE CLASSIFIER — a small convolutional network that reads WHICH
// VALVES ARE PRESSED from the valve crop's already-located window. The
// rule-based stem bank (valveReader.ts) measures the exposed stems, but
// scored against the pitch-derived labels of recorded playing it called
// the pressed valves no better than chance: the press stroke is a few
// pixels and the fingers curl over the buttons. This reader LEARNS the
// appearance instead. It is TRAINED OFFLINE (scripts/train-valve-net.py)
// on the labeled dataset capture — every window stamped with the
// standard fingering of the note sounding in it — and RUNS ON-DEVICE like
// everything else: a hand-written forward pass over bundled weights, no
// network, no runtime dependency, nothing uploaded.
//
// THE INPUT IS A PIPE-ALIGNED PATCH, not the whole window: a square of
// `half` ear spans either side of the seat, rotated onto the located
// pipe (the patch x axis runs along the pipe away from the mouth, so
// valve 1 is always leftmost; its y axis runs screen-down perpendicular
// to the pipe), resampled bilinearly to `side` pixels and normalized to
// zero mean and unit deviation — whichever way the horn points the
// valves sit in the same place in the patch. Aligned patches were
// markedly better than the unrotated window and than the whole window
// on held-out takes. The geometry is exactly the trainer's
// (`affine_grid` / `grid_sample`, bilinear, border padding).
//
// THE NETWORK IS DATA-DRIVEN: the weights file (see ValveNet.parse) names
// its own layers — 3x3 convolutions with their batch norms folded in,
// 2x2 max pools, dense layers — so retraining may change the
// architecture, the patch side, and the patch reach without code changes.
// Its three outputs are the pressed logits of valves 1, 2, 3 (valve 1
// nearest the mouth).
//
// THE OUTPUT IS SMOOTHED across consecutive reads — an exponential blend
// of the logits, forgotten whenever the read stops (no located pipe, a
// jumped window): a held fingering's per-frame noise averages out while
// a real press still passes through in a few frames. The probabilities
// are the label's PROXY: a standard fingering is inferred from the
// sounding note, so a player using an alternate fingering teaches (and
// scores) the wrong state.
//
// THE PURE CORE (`samplePatch`, `ValveNet`, `ValveClassifier.read`)
// takes a bare luma window — no canvas, no DOM, no worker — so the
// standalone check imports it as a native module. WHERE THE FORWARD PASS
// RUNS is a `PatchRunner`: the app's is a Web Worker
// (valveClassifierWorkerRunner.ts — the only module that touches
// `Worker`), the check's and the fallback's the inline `SyncPatchRunner`.

// The weights file: 'VNT1', the header's byte length (uint32 LE), the
// header — UTF-8 JSON padded with spaces to a multiple of four bytes —
// then the float32 LE weights, layer by layer in header order: a conv
// layer is out*in*9 weights ([out][in][3][3], batch norm folded in) then
// `out` biases, a dense layer is out*in weights ([out][in]) then `out`
// biases.
const MAGIC = 'VNT1';
const PREAMBLE_BYTES = 8;

// How far each new read pulls the smoothed logits: half — a held
// fingering averages its noise over a few frames while a press still
// registers within two or three.
export const CLASSIFIER_BLEND = 0.5;
// The classifier's number of valves.
export const CLASSIFIER_VALVES = 3;
// A runner that has produced nothing for this many reads (a stuck or
// dead worker — about a second of frames) no longer vouches for the
// smoothed reading: it is dropped rather than held forever.
export const CLASSIFIER_STALE_READS = 30;
// The patch normalizer's floor under the deviation (the trainer's).
const NORMALIZE_EPSILON = 1e-3;

interface ConvSpec { type: 'conv'; in: number; out: number }
interface PoolSpec { type: 'pool' }
interface DenseSpec { type: 'dense'; in: number; out: number; relu: boolean }
type LayerSpec = ConvSpec | PoolSpec | DenseSpec;

export interface ValveNetHeader {
  version: number;
  // The patch's side in pixels, and its half-reach in ear spans.
  size: number;
  half: number;
  layers: LayerSpec[];
  // Informational: how the weights were made (takes, held-out scores).
  trained?: Record<string, unknown>;
  // A deterministic patch (see selfTestPatch) and the logits the
  // training framework produced for it — the parity check's golden.
  selfTest?: { logits: number[] };
}

interface ConvStep {
  kind: 'conv';
  inC: number; outC: number; h: number; w: number;
  weights: Float32Array; bias: Float32Array; out: Float32Array;
}
interface PoolStep {
  kind: 'pool';
  c: number; h: number; w: number; out: Float32Array;
}
interface DenseStep {
  kind: 'dense';
  inN: number; outN: number; relu: boolean;
  weights: Float32Array; bias: Float32Array; out: Float32Array;
}
type Step = ConvStep | PoolStep | DenseStep;

// A 3x3, stride 1, zero-padded convolution with bias and ReLU over
// zero-bordered planes ((h+2) x (w+2) per channel, the border never
// written — so the next layer reads its padding for free). Output
// channels are computed TWO PER PASS: each sliding input window (three
// new loads a pixel, the other six carried over from the pixel before)
// feeds both, which ran the heavy network's layers in about half the
// time of the one-channel loop.
function convRelu(step: ConvStep, input: Float32Array): void {
  const { inC, outC, h, w, weights, bias, out } = step;
  const stride = w + 2;
  const plane = (h + 2) * stride;
  let o = 0;
  for (; o + 1 < outC; o += 2) {
    const baseA = o * plane + stride + 1;
    const baseB = baseA + plane;
    for (let y = 0; y < h; y += 1) {
      out.fill(bias[o], baseA + y * stride, baseA + y * stride + w);
      out.fill(bias[o + 1], baseB + y * stride, baseB + y * stride + w);
    }
    for (let i = 0; i < inC; i += 1) {
      const ka = (o * inC + i) * 9;
      const kb = ((o + 1) * inC + i) * 9;
      const a0 = weights[ka]; const a1 = weights[ka + 1]; const a2 = weights[ka + 2];
      const a3 = weights[ka + 3]; const a4 = weights[ka + 4]; const a5 = weights[ka + 5];
      const a6 = weights[ka + 6]; const a7 = weights[ka + 7]; const a8 = weights[ka + 8];
      const b0 = weights[kb]; const b1 = weights[kb + 1]; const b2 = weights[kb + 2];
      const b3 = weights[kb + 3]; const b4 = weights[kb + 4]; const b5 = weights[kb + 5];
      const b6 = weights[kb + 6]; const b7 = weights[kb + 7]; const b8 = weights[kb + 8];
      const inBase = i * plane;
      for (let y = 0; y < h; y += 1) {
        const r0 = inBase + y * stride;
        const r1 = r0 + stride;
        const r2 = r1 + stride;
        const rowA = baseA + y * stride;
        const rowB = baseB + y * stride;
        let t0 = input[r0]; let t1 = input[r0 + 1];
        let m0 = input[r1]; let m1 = input[r1 + 1];
        let u0 = input[r2]; let u1 = input[r2 + 1];
        for (let x = 0; x < w; x += 1) {
          const t2 = input[r0 + x + 2];
          const m2 = input[r1 + x + 2];
          const u2 = input[r2 + x + 2];
          out[rowA + x] += a0 * t0 + a1 * t1 + a2 * t2 +
            a3 * m0 + a4 * m1 + a5 * m2 + a6 * u0 + a7 * u1 + a8 * u2;
          out[rowB + x] += b0 * t0 + b1 * t1 + b2 * t2 +
            b3 * m0 + b4 * m1 + b5 * m2 + b6 * u0 + b7 * u1 + b8 * u2;
          t0 = t1; t1 = t2; m0 = m1; m1 = m2; u0 = u1; u1 = u2;
        }
      }
    }
    reluPlane(out, baseA, h, w, stride);
    reluPlane(out, baseB, h, w, stride);
  }
  // An odd last channel: the same window, one kernel.
  for (; o < outC; o += 1) {
    const base = o * plane + stride + 1;
    for (let y = 0; y < h; y += 1) {
      out.fill(bias[o], base + y * stride, base + y * stride + w);
    }
    for (let i = 0; i < inC; i += 1) {
      const k = (o * inC + i) * 9;
      const w0 = weights[k]; const w1 = weights[k + 1]; const w2 = weights[k + 2];
      const w3 = weights[k + 3]; const w4 = weights[k + 4]; const w5 = weights[k + 5];
      const w6 = weights[k + 6]; const w7 = weights[k + 7]; const w8 = weights[k + 8];
      const inBase = i * plane;
      for (let y = 0; y < h; y += 1) {
        const r0 = inBase + y * stride;
        const r1 = r0 + stride;
        const r2 = r1 + stride;
        const row = base + y * stride;
        for (let x = 0; x < w; x += 1) {
          out[row + x] +=
            w0 * input[r0 + x] + w1 * input[r0 + x + 1] + w2 * input[r0 + x + 2] +
            w3 * input[r1 + x] + w4 * input[r1 + x + 1] + w5 * input[r1 + x + 2] +
            w6 * input[r2 + x] + w7 * input[r2 + x + 1] + w8 * input[r2 + x + 2];
        }
      }
    }
    reluPlane(out, base, h, w, stride);
  }
}

// ReLU over one channel's interior, starting at its first interior cell.
function reluPlane(
  out: Float32Array, base: number, h: number, w: number, stride: number,
): void {
  for (let y = 0; y < h; y += 1) {
    const row = base + y * stride;
    for (let x = 0; x < w; x += 1) {
      if (out[row + x] < 0) out[row + x] = 0;
    }
  }
}

// 2x2 max pooling, stride 2, over the same padded planes.
function maxPool(step: PoolStep, input: Float32Array): void {
  const { c, h, w, out } = step;
  const inStride = w + 2;
  const inPlane = (h + 2) * inStride;
  const outH = h >> 1;
  const outW = w >> 1;
  const outStride = outW + 2;
  const outPlane = (outH + 2) * outStride;
  for (let ch = 0; ch < c; ch += 1) {
    for (let y = 0; y < outH; y += 1) {
      let a = ch * inPlane + (2 * y + 1) * inStride + 1;
      let o = ch * outPlane + (y + 1) * outStride + 1;
      for (let x = 0; x < outW; x += 1) {
        const top = Math.max(input[a], input[a + 1]);
        const bottom = Math.max(input[a + inStride], input[a + inStride + 1]);
        out[o] = Math.max(top, bottom);
        a += 2;
        o += 1;
      }
    }
  }
}

function dense(step: DenseStep, input: Float32Array): void {
  const { inN, outN, relu, weights, bias, out } = step;
  for (let j = 0; j < outN; j += 1) {
    const base = j * inN;
    let sum = bias[j];
    for (let i = 0; i < inN; i += 1) sum += weights[base + i] * input[i];
    out[j] = relu && sum < 0 ? 0 : sum;
  }
}

// The trained network: the forward pass over the patch.
export class ValveNet {
  readonly size: number;
  readonly half: number;
  readonly header: ValveNetHeader;
  private readonly steps: Step[];
  // The zero-bordered single-channel input plane.
  private readonly input: Float32Array;
  // The last feature maps, flattened channel-major for the first dense
  // layer (the trainer's flatten order).
  private readonly flat: Float32Array;
  private readonly flatChannels: number;
  private readonly flatH: number;
  private readonly flatW: number;
  private readonly firstDense: number;
  private readonly outputs: Float32Array;

  private constructor(
    header: ValveNetHeader, steps: Step[], input: Float32Array,
    flatChannels: number, flatH: number, flatW: number, firstDense: number,
  ) {
    this.header = header;
    this.size = header.size;
    this.half = header.half;
    this.steps = steps;
    this.input = input;
    this.flatChannels = flatChannels;
    this.flatH = flatH;
    this.flatW = flatW;
    this.firstDense = firstDense;
    this.flat = new Float32Array(flatChannels * flatH * flatW);
    const last = steps[steps.length - 1] as DenseStep;
    this.outputs = last.out;
  }

  // Parses a weights file; throws on anything malformed.
  static parse(buffer: ArrayBuffer): ValveNet {
    if (buffer.byteLength < PREAMBLE_BYTES) throw new Error('weights too short');
    const view = new DataView(buffer);
    const magic = String.fromCharCode(
      view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
    if (magic !== MAGIC) throw new Error('not a valve-net weights file');
    const headerBytes = view.getUint32(4, true);
    if (headerBytes % 4 !== 0 ||
        PREAMBLE_BYTES + headerBytes > buffer.byteLength) {
      throw new Error('bad weights header length');
    }
    const header = JSON.parse(new TextDecoder().decode(
      new Uint8Array(buffer, PREAMBLE_BYTES, headerBytes))) as ValveNetHeader;
    if (header.version !== 1 || !Number.isInteger(header.size) ||
        header.size < 16 || !(header.half > 0) ||
        !Array.isArray(header.layers) || header.layers.length === 0) {
      throw new Error('unsupported weights header');
    }
    const dataOffset = PREAMBLE_BYTES + headerBytes;
    const floats = new Float32Array(
      buffer, dataOffset, Math.floor((buffer.byteLength - dataOffset) / 4));
    let cursor = 0;
    const take = (count: number): Float32Array => {
      if (cursor + count > floats.length) throw new Error('weights truncated');
      const slice = floats.subarray(cursor, cursor + count);
      cursor += count;
      return slice;
    };
    const steps: Step[] = [];
    const input = new Float32Array((header.size + 2) * (header.size + 2));
    let channels = 1;
    let h = header.size;
    let w = header.size;
    let flatChannels = 0;
    let flatH = 0;
    let flatW = 0;
    let firstDense = -1;
    let denseWidth = 0;
    for (const spec of header.layers) {
      if (spec.type === 'conv') {
        if (firstDense >= 0 || spec.in !== channels || !(spec.out > 0)) {
          throw new Error('bad conv layer');
        }
        const weights = take(spec.out * spec.in * 9);
        const bias = take(spec.out);
        steps.push({
          kind: 'conv', inC: spec.in, outC: spec.out, h, w, weights, bias,
          out: new Float32Array(spec.out * (h + 2) * (w + 2)),
        });
        channels = spec.out;
      } else if (spec.type === 'pool') {
        if (firstDense >= 0 || h % 2 !== 0 || w % 2 !== 0) {
          throw new Error('bad pool layer');
        }
        h >>= 1;
        w >>= 1;
        steps.push({
          kind: 'pool', c: channels, h: h * 2, w: w * 2,
          out: new Float32Array(channels * (h + 2) * (w + 2)),
        });
      } else if (spec.type === 'dense') {
        if (firstDense < 0) {
          firstDense = steps.length;
          flatChannels = channels;
          flatH = h;
          flatW = w;
          denseWidth = channels * h * w;
        }
        if (spec.in !== denseWidth || !(spec.out > 0)) {
          throw new Error('bad dense layer');
        }
        const weights = take(spec.out * spec.in);
        const bias = take(spec.out);
        steps.push({
          kind: 'dense', inN: spec.in, outN: spec.out, relu: spec.relu,
          weights, bias, out: new Float32Array(spec.out),
        });
        denseWidth = spec.out;
      } else {
        throw new Error('unknown layer type');
      }
    }
    if (cursor !== floats.length) throw new Error('weights size mismatch');
    const last = steps[steps.length - 1];
    if (firstDense < 0 || !last || last.kind !== 'dense' ||
        last.outN !== CLASSIFIER_VALVES) {
      throw new Error('the network must end in three outputs');
    }
    return new ValveNet(
      header, steps, input, flatChannels, flatH, flatW, firstDense);
  }

  // The pressed logits (valve 1 first) for one normalized patch of
  // size x size pixels. The returned array is reused by the next call.
  forward(patch: Float32Array): Float32Array {
    const size = this.size;
    const stride = size + 2;
    for (let y = 0; y < size; y += 1) {
      this.input.set(patch.subarray(y * size, (y + 1) * size),
        (y + 1) * stride + 1);
    }
    let activation = this.input;
    for (let s = 0; s < this.steps.length; s += 1) {
      const step = this.steps[s];
      if (s === this.firstDense) activation = this.flatten(activation);
      if (step.kind === 'conv') convRelu(step, activation);
      else if (step.kind === 'pool') maxPool(step, activation);
      else dense(step, activation);
      activation = step.out;
    }
    return this.outputs;
  }

  // The interior of the last feature maps as one flat vector.
  private flatten(maps: Float32Array): Float32Array {
    const stride = this.flatW + 2;
    const plane = (this.flatH + 2) * stride;
    let at = 0;
    for (let c = 0; c < this.flatChannels; c += 1) {
      for (let y = 0; y < this.flatH; y += 1) {
        const row = c * plane + (y + 1) * stride + 1;
        for (let x = 0; x < this.flatW; x += 1) {
          this.flat[at] = maps[row + x];
          at += 1;
        }
      }
    }
    return this.flat;
  }
}

// A deterministic synthetic patch, reproducible bit for bit in Python
// (the exporter embeds the training framework's logits for it): an LCG
// stream scaled into [-2, 2). Used by the parity check — never real
// footage.
export function selfTestPatch(side: number): Float32Array {
  const patch = new Float32Array(side * side);
  let state = 12345;
  for (let i = 0; i < patch.length; i += 1) {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    patch[i] = ((state >>> 8) & 0xffff) / 65536 * 4 - 2;
  }
  return patch;
}

// THE PIPE-ALIGNED PATCH: samples a `side` x `side` square of `half` ear
// spans either side of the seat out of a bare luma window, the patch x
// axis along the pipe (`pipeX`/`pipeY` in the window's pixel axes, x
// right and y down, pointing away from the mouth) and its y axis
// screen-down perpendicular — bilinear, coordinates clamped to the
// window (border padding) — then normalized to zero mean and unit
// deviation. The seat is `seatOffset*earSpanPx` from the window centre
// (the reader's convention). Returns false, leaving `out` unfinished,
// for a degenerate input.
export function samplePatch(
  luma: Float32Array, windowSize: number,
  pipeX: number, pipeY: number, earSpanPx: number,
  seatOffsetX: number, seatOffsetY: number,
  half: number, side: number, out: Float32Array,
): boolean {
  const norm = Math.hypot(pipeX, pipeY);
  if (!(norm > 1e-6) || !(earSpanPx > 0) || !(half > 0) ||
      !Number.isFinite(seatOffsetX) || !Number.isFinite(seatOffsetY) ||
      windowSize < 2 || luma.length !== windowSize * windowSize ||
      side < 2 || out.length !== side * side) {
    return false;
  }
  const dX = pipeX / norm;
  const dY = pipeY / norm;
  // The pipe's perpendicular pointing screen-up (the buttons' side).
  let tX = -dY;
  let tY = dX;
  if (tY > 0) {
    tX = -tX;
    tY = -tY;
  }
  const centreX = windowSize / 2 + seatOffsetX * earSpanPx;
  const centreY = windowSize / 2 + seatOffsetY * earSpanPx;
  const reach = half * earSpanPx;
  const last = windowSize - 1;
  let sum = 0;
  for (let v = 0; v < side; v += 1) {
    const yo = (2 * v + 1) / side - 1;
    for (let u = 0; u < side; u += 1) {
      const xo = (2 * u + 1) / side - 1;
      const px = Math.min(Math.max(
        centreX + reach * (dX * xo - tX * yo), 0), last);
      const py = Math.min(Math.max(
        centreY + reach * (dY * xo - tY * yo), 0), last);
      const x0 = Math.min(Math.floor(px), windowSize - 2);
      const y0 = Math.min(Math.floor(py), windowSize - 2);
      const fx = px - x0;
      const fy = py - y0;
      const i = y0 * windowSize + x0;
      const top = luma[i] + fx * (luma[i + 1] - luma[i]);
      const bottom = luma[i + windowSize] +
        fx * (luma[i + windowSize + 1] - luma[i + windowSize]);
      const value = top + fy * (bottom - top);
      out[v * side + u] = value;
      sum += value;
    }
  }
  const count = out.length;
  const mean = sum / count;
  let squares = 0;
  for (let i = 0; i < count; i += 1) {
    const delta = out[i] - mean;
    squares += delta * delta;
  }
  // The unbiased deviation, like the trainer's.
  const scale = 1 / (Math.sqrt(squares / (count - 1)) + NORMALIZE_EPSILON);
  for (let i = 0; i < count; i += 1) out[i] = (out[i] - mean) * scale;
  return true;
}

function sigmoid(logit: number): number {
  return 1 / (1 + Math.exp(-logit));
}

// WHERE THE FORWARD PASS RUNS. The pose model already holds the main
// thread for a good part of every frame, and the heavy network costs
// several milliseconds more, so the app runs it in a worker
// (valveClassifierWorkerRunner.ts) and reads each result a frame or two
// late; the checks and any browser without workers run it inline
// (SyncPatchRunner). LATEST WINS: submit() hands over the newest patch,
// and a patch still waiting when a newer one arrives is simply dropped.
export interface PatchRunner {
  // The patch geometry the network wants (see samplePatch).
  readonly size: number;
  readonly half: number;
  // Hands over one normalized patch; the runner copies it.
  submit(patch: Float32Array): void;
  // The logits of the classification finished since the last take(),
  // else null. Each result is handed out once.
  take(): Float32Array | null;
  // Drops work in flight and any finished result: the scene those
  // patches came from is gone.
  discard(): void;
}

// The forward pass inline, synchronously.
export class SyncPatchRunner implements PatchRunner {
  readonly size: number;
  readonly half: number;
  private result: Float32Array | null = null;

  constructor(private readonly net: ValveNet) {
    this.size = net.size;
    this.half = net.half;
  }

  submit(patch: Float32Array): void {
    this.result = Float32Array.from(this.net.forward(patch));
  }

  take(): Float32Array | null {
    const result = this.result;
    this.result = null;
    return result;
  }

  discard(): void {
    this.result = null;
  }
}

// The classifier the reader hosts: the patch, the runner, and the
// smoothing across reads.
export class ValveClassifier {
  private readonly patch: Float32Array;
  private smoothed: Float32Array | null = null;
  // Reads since the runner last produced a result.
  private waited = 0;

  constructor(readonly runner: PatchRunner) {
    this.patch = new Float32Array(runner.size * runner.size);
  }

  // Forgets the smoothed logits and any classification still in flight
  // (the read stopped: no located pipe, a jumped window, camera stop).
  reset(): void {
    this.smoothed = null;
    this.waited = 0;
    this.runner.discard();
  }

  // The smoothed probability that each valve (valve 1 first) is
  // PRESSED — as of the newest classification that has finished, which
  // with a worker runner is a frame or two behind this window — or null
  // before the first result, once the runner has gone silent for
  // CLASSIFIER_STALE_READS reads, and for a degenerate window (which
  // also forgets the smoothing).
  read(
    luma: Float32Array, windowSize: number, pipeX: number, pipeY: number,
    earSpanPx: number, seatOffsetX: number, seatOffsetY: number,
  ): number[] | null {
    const { size, half } = this.runner;
    if (!samplePatch(luma, windowSize, pipeX, pipeY, earSpanPx,
      seatOffsetX, seatOffsetY, half, size, this.patch)) {
      this.reset();
      return null;
    }
    this.runner.submit(this.patch);
    const logits = this.runner.take();
    if (logits) {
      this.waited = 0;
      if (!this.smoothed) {
        this.smoothed = Float32Array.from(logits);
      } else {
        for (let v = 0; v < CLASSIFIER_VALVES; v += 1) {
          this.smoothed[v] += CLASSIFIER_BLEND * (logits[v] - this.smoothed[v]);
        }
      }
    } else {
      this.waited += 1;
      if (this.waited > CLASSIFIER_STALE_READS) this.smoothed = null;
    }
    return this.smoothed ? Array.from(this.smoothed, sigmoid) : null;
  }
}
