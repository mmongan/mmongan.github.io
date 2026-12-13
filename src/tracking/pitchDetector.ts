// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// PITCH DETECTION from the microphone — ON-DEVICE like everything else:
// audio is analyzed in the browser and never sent anywhere. The purpose
// is musical ground truth: a sounding note names the standard fingering
// behind it, so recorded takes (a slow chromatic scale covers every
// valve combination) can label the valve crop's captured windows with
// no hand annotation — and meanwhile the HUD shows the sounding note.
// THE PURE CORE detectPitch() is YIN on a time-domain window: the
// difference function over half the window, cumulative-mean normalized,
// the FIRST dip under the threshold descended to its local minimum and
// refined by parabolic interpolation — a trumpet is monophonic with
// strong harmonics, exactly YIN's home ground. An RMS gate reads
// silence as null rather than hunting pitch in room noise; a dip whose
// HALF period also dips means the true pitch lies above the search
// range, read as null rather than claimed an octave low. The class owns
// the microphone lifecycle: start() asks for the mic WITHOUT speech
// processing (echo cancellation, noise suppression and auto gain mangle
// musical harmonics), feeds an AnalyserNode, and exposes the raw
// MediaStream so the video recorder can record the same sound;
// sample() reads the analyser at most once per PITCH_SAMPLE_INTERVAL_MS
// (holding the last reading between), and stop() releases the mic
// tracks and closes the audio context. Microphone denial must never
// stop tracking: the caller catches start()'s rejection and carries on.

import {
  findPreferredInput, listInputs as listMediaInputs, type MediaInput,
} from './mediaInputs';

// The analysis window (analyser fftSize): at 48 kHz, 2048 samples span
// 43 ms and resolve periods down to PITCH_MIN_HZ with half the window
// as YIN's integration span.
export const PITCH_WINDOW_SAMPLES = 2048;
// The searched pitch range: concert pitch from below a trumpet's pedal
// register to above its practical top.
export const PITCH_MIN_HZ = 70;
export const PITCH_MAX_HZ = 1200;
// YIN's absolute threshold on the normalized difference: the first dip
// under it is the period (clarity is 1 minus the dip's depth).
export const YIN_THRESHOLD = 0.15;
// Quieter windows than this RMS read as silence, not as pitch. Kept
// low: with auto gain off, a webcam mic's raw level can run quiet
// even against a loud instrument.
export const MIN_LEVEL_RMS = 0.003;
// The analyser is read at most this often; between reads the last
// reading holds — a render loop outpaces any meaningful pitch change.
export const PITCH_SAMPLE_INTERVAL_MS = 50;

// Note names in flats: this is a brass player's app.
export const NOTE_NAMES = [
  'C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B',
];

// The HUD's volume meter bottoms out here: raw RMS would barely move a
// linear bar (a loud note reads a tenth of full scale), so the fill
// runs on decibels, METER_FLOOR_DB up to 0 dBFS — the floor chosen so
// the silence gate (MIN_LEVEL_RMS, about -50 dB) sits visibly above
// empty: a mic picking up anything at all shows a sliver.
export const METER_FLOOR_DB = -60;

// Maps a window RMS (0..1 of full scale) onto the meter's fill
// fraction: 0 at or below the floor (and for silence), 1 at full scale.
export function levelMeterFraction(rms: number): number {
  if (!(rms > 0)) return 0;
  const db = 20 * Math.log10(rms);
  return Math.max(0, Math.min(1, 1 - db / METER_FLOOR_DB));
}

export interface PitchEstimate {
  // Fundamental frequency in Hz (concert pitch).
  frequency: number;
  // 1 minus the normalized-difference dip: toward 1 is a confident
  // periodic sound, toward the threshold's floor a marginal one.
  clarity: number;
}

export interface PitchReading extends PitchEstimate {
  // The nearest equal-tempered note at A4 = 440, e.g. 'Bb3'.
  note: string;
  // Signed cents off that note, in [-50, 50].
  cents: number;
}

// THE PURE CORE: one YIN pass over a time-domain window. Null for
// silence, noise, out-of-range pitch, or a degenerate window.
export function detectPitch(
  samples: Float32Array, sampleRate: number,
): PitchEstimate | null {
  const window = Math.floor(samples.length / 2);
  if (!(sampleRate > 0) || window < 2) return null;
  let energy = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] ?? 0;
    energy += value * value;
  }
  if (Math.sqrt(energy / samples.length) < MIN_LEVEL_RMS) return null;
  const tauMin = Math.max(2, Math.floor(sampleRate / PITCH_MAX_HZ));
  const tauMax = Math.min(window - 1, Math.ceil(sampleRate / PITCH_MIN_HZ));
  if (tauMin >= tauMax) return null;
  // The difference function, then its cumulative-mean normalization:
  // d'(tau) = d(tau) * tau / sum(d(1..tau)) — flat near 1 for noise,
  // dipping toward 0 at the period of a periodic sound.
  const difference = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau += 1) {
    let sum = 0;
    for (let i = 0; i < window; i += 1) {
      const delta = (samples[i] ?? 0) - (samples[i + tau] ?? 0);
      sum += delta * delta;
    }
    difference[tau] = sum;
  }
  const normalized = new Float32Array(tauMax + 1);
  normalized[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau += 1) {
    running += difference[tau] ?? 0;
    normalized[tau] = running > 0 ? ((difference[tau] ?? 0) * tau) / running : 1;
  }
  // The first dip under the threshold, descended to its local minimum.
  let tau = -1;
  for (let candidate = tauMin; candidate <= tauMax; candidate += 1) {
    if ((normalized[candidate] ?? 1) < YIN_THRESHOLD) {
      tau = candidate;
      while (tau + 1 <= tauMax &&
          (normalized[tau + 1] ?? 1) < (normalized[tau] ?? 1)) {
        tau += 1;
      }
      break;
    }
  }
  if (tau < 0) return null;
  // A dip at HALF this period too means the sound's true period is the
  // half — a pitch above the search range: null beats claiming the
  // octave below it.
  const half = Math.round(tau / 2);
  if (half >= 2 && half < tauMin && (normalized[half] ?? 1) < YIN_THRESHOLD) {
    return null;
  }
  // Parabolic interpolation refines the period to sub-sample.
  const at = normalized[tau] ?? 1;
  const before = normalized[tau - 1] ?? at;
  const after = normalized[tau + 1] ?? at;
  const curvature = 2 * (before - 2 * at + after);
  const shift = Math.abs(curvature) > 1e-12
    ? Math.max(-0.5, Math.min(0.5, (before - after) / curvature)) : 0;
  return { frequency: sampleRate / (tau + shift), clarity: 1 - at };
}

// Names a MIDI note (rounded to the nearest semitone) in flats, e.g.
// 60 is 'C4'; null off the MIDI range. The training guide names its
// prompts with this too.
export function noteNameForMidi(midi: number): string | null {
  const nearest = Math.round(midi);
  if (!Number.isFinite(nearest) || nearest < 0 || nearest > 127) return null;
  const name = NOTE_NAMES[((nearest % 12) + 12) % 12] ?? 'C';
  return `${name}${Math.floor(nearest / 12) - 1}`;
}

// Names a frequency's nearest equal-tempered note (A4 = 440) with the
// signed cents off it; null for a degenerate frequency.
export function noteFromFrequency(
  frequency: number,
): { note: string; cents: number } | null {
  if (!(frequency > 0)) return null;
  const midi = 69 + 12 * Math.log2(frequency / 440);
  const nearest = Math.round(midi);
  const note = noteNameForMidi(nearest);
  if (note === null) return null;
  return { note, cents: (midi - nearest) * 100 };
}

export class PitchDetector {
  private media: MediaDevices | null;
  private contextFactory: () => AudioContext;
  private micStream: MediaStream | null = null;
  private context: AudioContext | null = null;
  // The source node is RETAINED on purpose: a MediaStreamAudioSourceNode
  // held only by its connection to an analyser has been garbage-collected
  // by real browsers, silencing the graph with no error anywhere.
  private source: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private buffer = new Float32Array(PITCH_WINDOW_SAMPLES);
  private lastSampleMs = -Infinity;
  private held: PitchReading | null = null;
  private lastLevel = 0;

  constructor(
    media: MediaDevices | null =
    typeof navigator === 'undefined' ? null : navigator.mediaDevices ?? null,
    contextFactory: () => AudioContext = () => new AudioContext(),
  ) {
    this.media = media;
    this.contextFactory = contextFactory;
  }

  get active(): boolean {
    return this.context !== null;
  }

  // The raw microphone stream, for the video recorder to record the
  // same sound; null while the mic is off.
  get stream(): MediaStream | null {
    return this.micStream;
  }

  // The opened input device's human name ('' while the mic is off):
  // WHICH mic the browser picked — the first thing to check when the
  // volume meter sits empty on a machine with several inputs.
  get inputLabel(): string {
    return this.micStream?.getAudioTracks()[0]?.label ?? '';
  }

  // Trouble on the input track itself: 'muted' while the system is
  // withholding samples (the device disabled or held by another app,
  // or blocked by OS privacy settings — the track reads pure silence
  // with no error anywhere), 'ended' when the device went away; null
  // while samples can flow.
  get inputTrouble(): 'muted' | 'ended' | null {
    const track = this.micStream?.getAudioTracks()[0];
    if (!track) return null;
    if (track.readyState === 'ended') return 'ended';
    if (track.muted) return 'muted';
    return null;
  }

  // The audio-input devices available, for the HUD's mic picker (see
  // mediaInputs.ts). Call after start() has succeeded, when permission
  // has unlocked the labels.
  async listInputs(): Promise<MediaInput[]> {
    return listMediaInputs(this.media, 'audioinput');
  }

  // The last analysis window's RMS level, 0..1 of full scale (0 while
  // the mic is off): the HUD's proof of life — a dead mic, a wrong
  // input device, or a suspended context all read a flat 0 while a
  // played note reads clearly above it.
  get level(): number {
    return this.lastLevel;
  }

  // Whether the audio context sits suspended (the browser withheld
  // audio processing): no samples flow, every read is silence.
  get suspended(): boolean {
    return this.context !== null && this.context.state === 'suspended';
  }

  // Resumes a suspended context. Call from a real user gesture — a
  // resume without one is refused by the browser, harmlessly.
  resumeIfSuspended(): void {
    const context = this.context;
    if (context && context.state === 'suspended') {
      void context.resume().catch(() => {});
    }
  }

  // Asks for the microphone (no speech processing: it mangles musical
  // harmonics) and starts analyzing. THE AUDIO CONTEXT IS CREATED
  // FIRST, synchronously with the caller's click: a context born
  // after long awaits (camera permission, model load) falls outside
  // the gesture's user activation and the browser leaves it SUSPENDED
  // — every read silently zero. Rejects on denial — the caller
  // carries on without pitch; tracking never depends on the mic.
  // A deviceId (from listInputs) asks for that exact input; null
  // prefers a PREFERRED_INPUT_PATTERN match (the C920 webcam's own
  // mic — see mediaInputs.ts), the system default when none matches.
  async start(deviceId: string | null = null): Promise<void> {
    if (this.context) return;
    if (!this.media) throw new Error('Microphone access is not available');
    const context = this.contextFactory();
    if (context.state === 'suspended') {
      await context.resume().catch(() => {});
    }
    const chosen =
      deviceId ?? await findPreferredInput(this.media, 'audioinput');
    let stream: MediaStream;
    try {
      stream = await this.media.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          ...(chosen === null ? {} : { deviceId: { exact: chosen } }),
        },
      });
    } catch (error) {
      void Promise.resolve(context.close()).catch(() => {});
      throw error;
    }
    const analyser = context.createAnalyser();
    analyser.fftSize = PITCH_WINDOW_SAMPLES;
    const source = context.createMediaStreamSource(stream);
    source.connect(analyser);
    this.micStream = stream;
    this.context = context;
    this.source = source;
    this.analyser = analyser;
  }

  // Releases the microphone and forgets the held reading.
  stop(): void {
    for (const track of this.micStream?.getTracks() ?? []) track.stop();
    this.source?.disconnect();
    void this.context?.close();
    this.micStream = null;
    this.context = null;
    this.source = null;
    this.analyser = null;
    this.held = null;
    this.lastLevel = 0;
    this.lastSampleMs = -Infinity;
  }

  // The current reading: recomputed at most once per interval, held
  // between, null while the mic is off or nothing pitched is sounding.
  sample(nowMs: number = performance.now()): PitchReading | null {
    const analyser = this.analyser;
    const context = this.context;
    if (!analyser || !context) return null;
    if (nowMs - this.lastSampleMs < PITCH_SAMPLE_INTERVAL_MS) return this.held;
    this.lastSampleMs = nowMs;
    analyser.getFloatTimeDomainData(this.buffer);
    let energy = 0;
    for (let i = 0; i < this.buffer.length; i += 1) {
      const value = this.buffer[i] ?? 0;
      energy += value * value;
    }
    this.lastLevel = Math.sqrt(energy / this.buffer.length);
    const estimate = detectPitch(this.buffer, context.sampleRate);
    const named = estimate ? noteFromFrequency(estimate.frequency) : null;
    this.held = estimate && named ? { ...estimate, ...named } : null;
    return this.held;
  }
}
