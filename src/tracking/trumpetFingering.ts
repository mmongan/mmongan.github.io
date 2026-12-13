// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE TRUMPET FINGERING TABLE: which valves a sounding note implies —
// the musical ground truth behind the labeled valve-window capture (a
// note names its STANDARD fingering; alternates exist, so labeled
// takes must be played with standard fingerings). The table is
// COMPUTED, not listed: each valve combination lowers the open horn by
// a fixed number of semitones (2 lowers 1, 1 lowers 2, 1+2 lowers 3,
// 2+3 lowers 4, 1+3 lowers 5, 1+2+3 lowers 6), so a written note's
// fingering is the distance down from the nearest OPEN PARTIAL at or
// above it. The partial list is the played series in WRITTEN pitch —
// C4, G4, C5, E5, G5, C6 — deliberately WITHOUT the flat seventh
// partial players avoid, so A5 reads 1+2 off C6, not off the unused
// Bb5 partial. Pitch detection reports CONCERT pitch; a Bb trumpet
// sounds a major second below written, so written = concert + 2.
// Notes below written F#3 (the open horn's deepest full fingering)
// and above written C6 return null: pedals and the altissimo carry no
// standard table.

// A Bb trumpet sounds this many semitones BELOW written pitch.
export const WRITTEN_OFFSET_SEMITONES = 2;

// The open horn's played partials, written MIDI: C4 G4 C5 E5 G5 C6 —
// the flat seventh partial (written Bb5) is skipped, as players do.
export const OPEN_PARTIALS_WRITTEN_MIDI = [60, 67, 72, 76, 79, 84];

// Valve combinations by semitones below an open partial: index 0 is
// open, 6 is all three (1 is valve 2 alone, 2 is valve 1 alone...).
const COMBINATIONS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0], [0, 1, 0], [1, 0, 0], [1, 1, 0],
  [0, 1, 1], [1, 0, 1], [1, 1, 1],
];

// The standard fingering for a CONCERT-pitch MIDI note (fractional
// accepted, rounded to the nearest semitone): [valve1, valve2, valve3]
// each 0 up or 1 pressed; null outside the standard range.
export function fingeringForConcertMidi(
  midi: number,
): [number, number, number] | null {
  if (!Number.isFinite(midi)) return null;
  const written = Math.round(midi) + WRITTEN_OFFSET_SEMITONES;
  for (const partial of OPEN_PARTIALS_WRITTEN_MIDI) {
    const below = partial - written;
    if (below < 0) continue;
    if (below > 6) break;
    const combination = COMBINATIONS[below];
    return combination ? [...combination] : null;
  }
  return null;
}

// The standard fingering behind a sounding frequency (concert pitch,
// A4 = 440); null for a degenerate frequency or a note off the table.
export function fingeringForFrequency(
  frequency: number,
): [number, number, number] | null {
  if (!(frequency > 0)) return null;
  return fingeringForConcertMidi(69 + 12 * Math.log2(frequency / 440));
}
