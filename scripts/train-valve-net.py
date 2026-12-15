#!/usr/bin/env python3
# Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
# SPDX-License-Identifier: AGPL-3.0-or-later

"""Trains the valve classifier (src/tracking/valveClassifier.ts) offline.

The labeled dataset capture (the HUD's "Capture dataset", see
src/ui/valveDatasetRecorder.ts) writes JSON-lines files: every scanned
valve-crop window stamped with the standard fingering of the note sounding
in it. This script trains a small convolutional network to read the three
valve states (pressed or not) from a pipe-aligned patch of such a window,
and exports the weights the app loads (src/public/valve/valve-net.bin).

    pip install numpy opencv-python torch      # CPU torch is enough
    python scripts/train-valve-net.py take1.jsonl take2.jsonl --cv

Each file is one TAKE. With two or more takes, --cv scores the network
leave-one-take-out (train on the other takes, test on the one it never
saw) before training the shipped network on all of them; --holdout N does
one such fold only (no export), and a single file trains and exports with
no held-out score. The label is a PROXY: a standard fingering inferred
from the sounding note, so alternate fingerings, pitch lag and transition
frames are label noise - only `held` records with a note stable for
--stable ms and a pitch clarity of at least --clarity are used. The app
classifies only windows read with a LOCATED lead pipe (a seat measured
along the pipe), so --located-only keeps just the records captured that
way (`pipeLocated`; captures from before the field existed are dropped).

The patch geometry is exactly samplePatch's in valveClassifier.ts, and
the exported file (the format ValveNet.parse reads, batch norms folded
into the convolutions) is checked back against the training framework
before it is written (see export).
"""

import argparse
import base64
import json
import math
import struct
import sys
import time
from pathlib import Path

import cv2
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

WINDOW = 128
MAGIC = b"VNT1"
VALVES = 3
# The app's logit smoothing (CLASSIFIER_BLEND in valveClassifier.ts):
# held-out scores are also reported smoothed that way, as the app does.
APP_BLEND = 0.5
# Consecutive records further apart than this are not consecutive scans.
SMOOTH_GAP_MS = 200.0
# The patch normalizer's floor under the deviation (valveClassifier.ts).
NORMALIZE_EPSILON = 1e-3
SELF_TEST_SEED = 12345


# ---------------------------------------------------------------- data


class Take:
    """One dataset file: the kept windows (luma) and their geometry."""

    def __init__(self, path, stable, clarity, located_only=False):
        self.name = Path(path).name
        luma, pipe, ear, seat, label, stamp = [], [], [], [], [], []
        total = 0
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                record = json.loads(line)
                total += 1
                if record.get("kind") != "held":
                    continue
                if located_only and not record.get("pipeLocated"):
                    continue
                fingering = record.get("fingering")
                if not fingering or len(fingering) != VALVES:
                    continue
                if ((record.get("stableMs") or 0) < stable
                        or (record.get("clarity") or 0) < clarity):
                    continue
                geometry = [record.get(key) for key in (
                    "pipeX", "pipeY", "earSpanPx", "seatOffsetX", "seatOffsetY")]
                if any(v is None or not math.isfinite(v) for v in geometry):
                    continue
                if math.hypot(geometry[0], geometry[1]) < 1e-6 or geometry[2] <= 0:
                    continue
                png = base64.b64decode(record["window"].split(",", 1)[1])
                image = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
                if image is None or image.shape[:2] != (WINDOW, WINDOW):
                    continue
                # The reader's luma: the channel mean.
                luma.append(image.astype(np.float32).mean(axis=2))
                pipe.append(geometry[0:2])
                ear.append(geometry[2])
                seat.append(geometry[3:5])
                label.append([1.0 if v else 0.0 for v in fingering])
                stamp.append(record.get("timeMs") or 0.0)
        self.count = len(label)
        print(f"{self.name}: {self.count} usable of {total} records", flush=True)
        if self.count == 0:
            raise SystemExit(f"{path}: no usable held records")
        self.luma = torch.from_numpy(np.stack(luma))[:, None]
        self.pipe = torch.tensor(pipe, dtype=torch.float32)
        self.ear = torch.tensor(ear, dtype=torch.float32)
        self.seat = torch.tensor(seat, dtype=torch.float32)
        self.label = torch.tensor(label, dtype=torch.float32)
        self.stamp = np.asarray(stamp, dtype=np.float64)


class Pool:
    """Several takes as one indexable set."""

    def __init__(self, takes):
        self.takes = takes
        self.luma = torch.cat([t.luma for t in takes])
        self.pipe = torch.cat([t.pipe for t in takes])
        self.ear = torch.cat([t.ear for t in takes])
        self.seat = torch.cat([t.seat for t in takes])
        self.label = torch.cat([t.label for t in takes])

    def __len__(self):
        return len(self.label)


def patch_batch(pool, idx, half, side, augment, shift=0.0, extra=(0.0, 0.0)):
    """Aligned, normalized patches for pool[idx]: (n, 1, side, side).

    The patch is `half` ear spans either side of the seat, its x axis along
    the pipe (pointing away from the mouth) and its y axis screen-down
    perpendicular. `augment` jitters rotation (+-10 deg), scale (+-12%),
    seat position (+-`shift` ear spans along and across the pipe),
    contrast, brightness and noise; `extra` is a fixed test-time seat shift
    (along, across) in ear spans.
    """
    n = len(idx)
    e = pool.ear[idx]
    s = pool.seat[idx]
    cx = (WINDOW / 2 + s[:, 0] * e - (WINDOW - 1) / 2) / (WINDOW / 2)
    cy = (WINDOW / 2 + s[:, 1] * e - (WINDOW - 1) / 2) / (WINDOW / 2)
    d = pool.pipe[idx]
    d = d / d.norm(dim=1, keepdim=True).clamp_min(1e-6)
    # The pipe's perpendicular pointing screen-up (the buttons' side).
    t = torch.stack([-d[:, 1], d[:, 0]], 1)
    t = torch.where((t[:, 1] > 0)[:, None], -t, t)
    unit = half * e / (WINDOW / 2)
    along = torch.full((n,), float(extra[0]))
    across = torch.full((n,), float(extra[1]))
    if augment:
        angle = (torch.rand(n) * 2 - 1) * math.radians(10)
        c, sn = torch.cos(angle), torch.sin(angle)
        d, t = (torch.stack([c * d[:, 0] - sn * d[:, 1], sn * d[:, 0] + c * d[:, 1]], 1),
                torch.stack([c * t[:, 0] - sn * t[:, 1], sn * t[:, 0] + c * t[:, 1]], 1))
        unit = unit * (1 + (torch.rand(n) * 2 - 1) * 0.12)
        along = along + (torch.rand(n) * 2 - 1) * shift
        across = across + (torch.rand(n) * 2 - 1) * shift
    move = (along[:, None] * d + across[:, None] * t) * (e / (WINDOW / 2))[:, None]
    theta = torch.zeros(n, 2, 3)
    theta[:, 0, 0] = unit * d[:, 0]
    theta[:, 1, 0] = unit * d[:, 1]
    theta[:, 0, 1] = -unit * t[:, 0]
    theta[:, 1, 1] = -unit * t[:, 1]
    theta[:, 0, 2] = cx + move[:, 0]
    theta[:, 1, 2] = cy + move[:, 1]
    x = pool.luma[idx]
    grid = F.affine_grid(theta, (n, 1, side, side), align_corners=False)
    x = F.grid_sample(x, grid, mode="bilinear", padding_mode="border", align_corners=False)
    if augment:
        x = x * (1 + (torch.rand(n, 1, 1, 1) * 2 - 1) * 0.25)
        x = x + (torch.rand(n, 1, 1, 1) * 2 - 1) * 20
        x = x + torch.randn_like(x) * 2.0
    mean = x.mean(dim=(1, 2, 3), keepdim=True)
    std = x.std(dim=(1, 2, 3), keepdim=True)
    return (x - mean) / (std + NORMALIZE_EPSILON)


# --------------------------------------------------------------- model


def conv_block(i, o):
    return [nn.Conv2d(i, o, 3, padding=1, bias=False), nn.BatchNorm2d(o), nn.ReLU(inplace=True)]


class ValveNet(nn.Module):
    """Four conv stages (3x3 convs, batch norm, 2x2 max pools) and a
    two-layer head ending in the three pressed logits."""

    def __init__(self, width, side, dropout):
        super().__init__()
        c = width
        self.features = nn.Sequential(
            *conv_block(1, c), *conv_block(c, c), nn.MaxPool2d(2),
            *conv_block(c, 2 * c), *conv_block(2 * c, 2 * c), nn.MaxPool2d(2),
            *conv_block(2 * c, 4 * c), *conv_block(4 * c, 4 * c), nn.MaxPool2d(2),
            *conv_block(4 * c, 4 * c), nn.MaxPool2d(2))
        self.head = nn.Sequential(
            nn.Flatten(), nn.Dropout(dropout),
            nn.Linear(4 * c * (side // 16) ** 2, 64), nn.ReLU(inplace=True),
            nn.Dropout(dropout), nn.Linear(64, VALVES))

    def forward(self, x):
        return self.head(self.features(x))


def logits_for(model, pool, idx, args, extra=(0.0, 0.0)):
    model.eval()
    out = []
    with torch.no_grad():
        for i in range(0, len(idx), 256):
            chunk = idx[i:i + 256]
            out.append(model(patch_batch(pool, chunk, args.half, args.size, False, extra=extra)))
    return torch.cat(out)


def train(pool, args, test=None):
    """Trains on `pool`; with `test` prints the held-out score as it goes."""
    torch.manual_seed(args.seed)
    np.random.seed(args.seed)
    model = ValveNet(args.width, args.size, args.dropout)
    print(f"params {sum(p.numel() for p in model.parameters())}", flush=True)
    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-3)
    steps = args.epochs * math.ceil(len(pool) / args.batch)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, max_lr=args.lr, total_steps=steps, pct_start=0.2)
    for epoch in range(args.epochs):
        model.train()
        started = time.time()
        order = np.random.permutation(len(pool))
        total = 0.0
        for i in range(0, len(order), args.batch):
            idx = order[i:i + args.batch]
            if len(idx) < 2:
                continue
            x = patch_batch(pool, idx, args.half, args.size, True, shift=args.shift)
            loss = F.binary_cross_entropy_with_logits(model(x), pool.label[idx])
            opt.zero_grad()
            loss.backward()
            opt.step()
            sched.step()
            total += float(loss.detach()) * len(idx)
        line = f"epoch {epoch + 1:2d} loss {total / len(order):.4f} ({time.time() - started:.1f}s)"
        if test is not None and ((epoch + 1) % 4 == 0 or epoch == args.epochs - 1):
            idx = np.arange(test.count, dtype=np.int64)
            per_valve, all3 = accuracy(logits_for(model, test, idx, args), test.label)
            line += f" held-out per-valve {[round(v, 3) for v in per_valve]} all3 {all3:.3f}"
        print(line, flush=True)
    return model


# -------------------------------------------------------------- scoring


def accuracy(logits, label):
    hit = ((logits > 0).float() == label)
    return hit.float().mean(dim=0).tolist(), float(hit.all(dim=1).float().mean())


def smooth(logits, stamps):
    """The app's smoothing: an exponential blend of consecutive logits,
    forgotten across a gap in time."""
    out = logits.clone()
    for i in range(1, len(out)):
        if stamps[i] - stamps[i - 1] <= SMOOTH_GAP_MS:
            out[i] = out[i - 1] + APP_BLEND * (logits[i] - out[i - 1])
    return out


def report(name, model, take, args):
    pool = Pool([take])
    idx = np.arange(take.count, dtype=np.int64)
    logits = logits_for(model, pool, idx, args)
    label = take.label
    per_valve, all3 = accuracy(logits, label)
    smoothed_valve, smoothed_all3 = accuracy(smooth(logits, take.stamp), label)
    majority = [max(float(label[:, v].mean()), 1 - float(label[:, v].mean())) for v in range(VALVES)]
    print(f"HELD-OUT {name}: per-valve {[round(v, 3) for v in per_valve]} all3 {all3:.3f} | "
          f"smoothed per-valve {[round(v, 3) for v in smoothed_valve]} all3 {smoothed_all3:.3f} | "
          f"majority {[round(v, 3) for v in majority]}", flush=True)
    combos = {}
    pred = (logits > 0).int().tolist()
    for p, t in zip(pred, label.int().tolist()):
        key = "".join(map(str, t))
        hit, count = combos.get(key, (0, 0))
        combos[key] = (hit + int(p == t), count + 1)
    print("  per-fingering", {k: round(h / c, 3) for k, (h, c) in sorted(combos.items())}, flush=True)
    for shift in args.eval_shifts:
        cells = []
        for extra in ((shift, 0.0), (-shift, 0.0), (0.0, shift), (0.0, -shift)):
            _, shifted = accuracy(logits_for(model, pool, idx, args, extra), label)
            cells.append(round(shifted, 3))
        print(f"  seat shifted {shift:+.2f} ear spans (+along, -along, +across, -across): all3 {cells}", flush=True)
    return {"take": name, "perValve": [round(v, 3) for v in per_valve], "allThree": round(all3, 3),
            "smoothedAllThree": round(smoothed_all3, 3)}


# -------------------------------------------------------------- export


def fold(model):
    """The layer list and flat float32 weights of the weights file: batch
    norms folded into their convolutions."""
    layers, chunks = [], []
    modules = list(model.features) + list(model.head)
    i = 0
    while i < len(modules):
        m = modules[i]
        if isinstance(m, nn.Conv2d):
            bn = modules[i + 1]
            assert isinstance(bn, nn.BatchNorm2d), "a convolution must be followed by its batch norm"
            scale = bn.weight.detach() / torch.sqrt(bn.running_var + bn.eps)
            weight = m.weight.detach() * scale[:, None, None, None]
            bias = bn.bias.detach() - bn.running_mean * scale
            layers.append({"type": "conv", "in": m.in_channels, "out": m.out_channels})
            chunks += [weight.reshape(-1), bias]
            i += 3  # conv, batch norm, ReLU
        elif isinstance(m, nn.MaxPool2d):
            layers.append({"type": "pool"})
            i += 1
        elif isinstance(m, nn.Linear):
            relu = i + 1 < len(modules) and isinstance(modules[i + 1], nn.ReLU)
            layers.append({"type": "dense", "in": m.in_features, "out": m.out_features, "relu": relu})
            chunks += [m.weight.detach().reshape(-1), m.bias.detach()]
            i += 2 if relu else 1
        else:
            i += 1  # flatten, dropout
    return layers, torch.cat(chunks).numpy().astype("<f4")


def self_test_patch(side):
    """valveClassifier.ts's selfTestPatch, bit for bit."""
    patch = np.zeros(side * side, dtype=np.float32)
    state = SELF_TEST_SEED
    for i in range(patch.size):
        state = (state * 1103515245 + 12345) & 0xFFFFFFFF
        patch[i] = ((state >> 8) & 0xFFFF) / 65536 * 4 - 2
    return patch.reshape(side, side)


def serialize(header, weights):
    body = json.dumps(header, separators=(",", ":")).encode("utf-8")
    body += b" " * (-len(body) % 4)
    return MAGIC + struct.pack("<I", len(body)) + body + weights.tobytes()


def reference_forward(blob, patch):
    """Runs a weights file's contents through torch.nn.functional — an
    independent reader of the format — over one (side, side) patch."""
    (header_bytes,) = struct.unpack_from("<I", blob, 4)
    header = json.loads(blob[8:8 + header_bytes].decode("utf-8"))
    floats = np.frombuffer(blob, dtype="<f4", offset=8 + header_bytes)
    cursor = 0

    def take(count):
        nonlocal cursor
        out = torch.from_numpy(floats[cursor:cursor + count].copy())
        cursor += count
        return out

    x = torch.from_numpy(patch.astype(np.float32))[None, None]
    for layer in header["layers"]:
        if layer["type"] == "conv":
            w = take(layer["out"] * layer["in"] * 9).reshape(layer["out"], layer["in"], 3, 3)
            x = F.relu(F.conv2d(x, w, take(layer["out"]), padding=1))
        elif layer["type"] == "pool":
            x = F.max_pool2d(x, 2)
        else:
            x = x.reshape(1, -1)
            w = take(layer["out"] * layer["in"]).reshape(layer["out"], layer["in"])
            x = F.linear(x, w, take(layer["out"]))
            if layer["relu"]:
                x = F.relu(x)
    assert cursor == floats.size, "weights file has trailing data"
    return x[0].numpy()


def export(model, args, trained, out):
    layers, weights = fold(model)
    model.eval()
    patch = self_test_patch(args.size)
    with torch.no_grad():
        golden = model(torch.from_numpy(patch)[None, None])[0].tolist()
    header = {"version": 1, "size": args.size, "half": args.half, "layers": layers,
              "trained": trained, "selfTest": {"logits": [round(v, 6) for v in golden]}}
    blob = serialize(header, weights)
    # The file must reproduce the training framework's logits, on the
    # self-test patch and on real-looking random ones.
    rng = np.random.default_rng(0)
    worst = float(np.abs(reference_forward(blob, patch) - np.array(golden)).max())
    for _ in range(8):
        sample = rng.normal(size=(args.size, args.size)).astype(np.float32)
        with torch.no_grad():
            expected = model(torch.from_numpy(sample)[None, None])[0].numpy()
        worst = max(worst, float(np.abs(reference_forward(blob, sample) - expected).max()))
    print(f"export check: folded weights vs training framework, worst logit difference {worst:.2e}")
    if worst > 1e-3:
        raise SystemExit("the exported weights do not reproduce the trained network")
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(blob)
    print(f"wrote {out} ({len(blob)} bytes)")


# ---------------------------------------------------------------- main


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("datasets", nargs="+", help="valve-dataset JSON-lines files, one per take")
    parser.add_argument("--out", default="src/public/valve/valve-net.bin", help="weights file to write")
    parser.add_argument("--cv", action="store_true", help="leave-one-take-out scores before the final training")
    parser.add_argument("--holdout", type=int, default=None, help="train on all takes but this index, score it, export nothing")
    parser.add_argument("--no-export", action="store_true")
    parser.add_argument("--size", type=int, default=48, help="patch side in pixels (a multiple of 16)")
    parser.add_argument("--half", type=float, default=0.75, help="patch half-reach in ear spans")
    parser.add_argument("--width", type=int, default=16)
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--batch", type=int, default=64)
    parser.add_argument("--lr", type=float, default=2e-3)
    parser.add_argument("--dropout", type=float, default=0.3)
    parser.add_argument("--shift", type=float, default=0.25, help="seat jitter (ear spans) while training")
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--stable", type=float, default=400, help="minimum ms a note has been sounding")
    parser.add_argument("--clarity", type=float, default=0.85, help="minimum pitch clarity")
    parser.add_argument("--located-only", action="store_true", help="use only records captured with a located lead pipe")
    parser.add_argument("--eval-shifts", type=float, nargs="*", default=[], help="also score held-out takes with the seat moved by these ear spans")
    parser.add_argument("--threads", type=int, default=0)
    args = parser.parse_args()
    if args.size % 16 != 0:
        raise SystemExit("--size must be a multiple of 16")
    if args.threads:
        torch.set_num_threads(args.threads)

    takes = [Take(path, args.stable, args.clarity, args.located_only) for path in args.datasets]
    folds = []
    if args.holdout is not None:
        if not 0 <= args.holdout < len(takes) or len(takes) < 2:
            raise SystemExit("--holdout needs two or more takes and an index among them")
        folds = [args.holdout]
    elif args.cv:
        if len(takes) < 2:
            raise SystemExit("--cv needs at least two takes")
        folds = list(range(len(takes)))
    held_out = []
    for held in folds:
        print(f"=== fold: hold out {takes[held].name}", flush=True)
        rest = [t for i, t in enumerate(takes) if i != held]
        model = train(Pool(rest), args, test=takes[held])
        held_out.append(report(takes[held].name, model, takes[held], args))
    if args.holdout is not None or args.no_export:
        return
    print("=== final: all takes", flush=True)
    model = train(Pool(takes), args)
    trained = {"takes": len(takes), "frames": sum(t.count for t in takes), "epochs": args.epochs,
               "seed": args.seed, "shift": args.shift, "stableMs": args.stable, "clarity": args.clarity,
               "locatedOnly": args.located_only}
    if held_out:
        trained["heldOut"] = held_out
    export(model, args, trained, args.out)


if __name__ == "__main__":
    sys.exit(main())
