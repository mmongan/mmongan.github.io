// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// THE TRAINING GUIDE: while a dataset capture runs, the screen prompts
// THE NOTES TO PLAY, section by section — first a slow chromatic
// octave up and back down (written C4 to C5 to C4: every one of the
// seven valve combinations, twice over), then MELODIES (public-domain
// phrases inside the same octave), whose leaps exercise the finger
// transitions a stepwise scale never makes — naming each prompt in
// WRITTEN pitch (what a trumpet
// player reads; the pitch detector hears concert, a major second
// lower) AND DRAWING IT ON A TREBLE STAFF: a quarter-note head with
// its stem (up on the right below the middle line, down on the left
// from there up) at the written note's own place on five fixed lines,
// spelled in FLATS (a brass player's names) with the ♭ sign beside
// the head, middle C riding its ledger line below the staff — with
// its standard fingering under it. The guide ADVANCES ON
// EVIDENCE, not time: a prompt completes only after GUIDE_NOTE_FRAMES
// frames were actually KEPT by the dataset capture while the HEARD
// note matched the prompt — so every prompt leaves that many labeled
// rows in the dataset, and playing the wrong note, playing with the
// valves out of the camera's view, or resting just holds the progress
// bar still. The heard note is echoed in written pitch with its
// signed cents (lighting up on a match) AND DRAWN ON THE STAFF: a
// second, hollow echo head at the heard note's own step beside the
// prompt — its flat sign and middle C's ledger line included, and
// RIDING ITS CENTS, sharp floating above its seat and flat sinking
// below like a tuner's needle — shown wherever the fixed drawing
// can place it, so the player can see what the detector thinks; after
// the last prompt the guide says so and any further playing simply
// keeps adding rows. One fixed DOM panel, built once, reposed per
// frame; shown exactly while a capture runs.

import type { PitchReading } from '../tracking/pitchDetector';
import { noteNameForMidi } from '../tracking/pitchDetector';
import {
  WRITTEN_OFFSET_SEMITONES, fingeringForConcertMidi,
} from '../tracking/trumpetFingering';

// Labeled frames a prompt must put into the dataset before the guide
// advances — about a comfortable held note per prompt.
export const GUIDE_NOTE_FRAMES = 45;
// The prompted chromatic octave, written pitch: C4 up to C5 and back.
export const GUIDE_LOW_WRITTEN_MIDI = 60;
export const GUIDE_HIGH_WRITTEN_MIDI = 72;
// The staff drawing, in panel pixels: the gap between adjacent staff
// lines, and the bottom (E4) line's offset from the staff box top —
// room above for the top line and below for middle C's ledger line.
export const STAFF_LINE_GAP = 14;
export const STAFF_BOTTOM_LINE_TOP = 64;
// The note's stem, three line gaps long: up from the head's right
// side below the middle (B4) line, down from its left side from the
// middle line up — so the note reads as a note, not a lone dot.
const STEM_LENGTH = 3 * STAFF_LINE_GAP;
// The heard note draws on the staff too, as a hollow echo head —
// wherever the fixed drawing can place it: B3 (hanging under middle
// C's ledger line) up to G5 (the space above the top line); anything
// farther needs ledger lines the fixed panel does not carry.
export const HEARD_MIN_STEPS = -1;
export const HEARD_MAX_STEPS = 11;

// The prompt sequence, in sections: up the chromatic octave and back
// down (every fingering combination visited twice), then MELODIES —
// public-domain phrases within the same written octave whose leaps
// exercise the valve transitions a stepwise scale never makes. The
// current section's title shows above the prompt.
export interface GuideSection {
  title: string;
  writtenMidi: number[];
}

export function guideSections(): GuideSection[] {
  const chromatic: number[] = [];
  for (let midi = GUIDE_LOW_WRITTEN_MIDI; midi <= GUIDE_HIGH_WRITTEN_MIDI;
    midi += 1) {
    chromatic.push(midi);
  }
  for (let midi = GUIDE_HIGH_WRITTEN_MIDI - 1; midi >= GUIDE_LOW_WRITTEN_MIDI;
    midi -= 1) {
    chromatic.push(midi);
  }
  return [
    { title: 'Chromatic scale', writtenMidi: chromatic },
    // Beethoven's Ode to Joy, first phrase: stepwise with repeated
    // notes — re-articulations under a held fingering.
    {
      title: 'Ode to Joy',
      writtenMidi: [64, 64, 65, 67, 67, 65, 64, 62, 60, 60, 62, 64, 64, 62,
        62],
    },
    // When the Saints Go Marching In, opening: wide leaps — the
    // chromatic scale's missing transitions.
    {
      title: 'When the Saints',
      writtenMidi: [60, 64, 65, 67, 60, 64, 65, 67, 60, 64, 65, 67, 64, 60,
        64, 62],
    },
  ];
}

// All the sections' prompts, flattened in order.
export function guideSequenceWrittenMidi(): number[] {
  return guideSections().flatMap(section => section.writtenMidi);
}

// The written note's place on the treble staff, spelled in FLATS (the
// app's note names): `steps` counts diatonic staff steps (line to
// space) up from middle C — C4 is 0, D4 is 1, C5 is 7; the bottom
// staff line, E4, is 2 — and `flat` says a ♭ sign precedes the head.
export function staffPosition(
  writtenMidi: number,
): { steps: number; flat: boolean } {
  const octave = Math.floor(writtenMidi / 12) - 1;
  const pitchClass = writtenMidi - 12 * (octave + 1);
  const FLAT_STEPS = [0, 1, 1, 2, 2, 3, 4, 4, 5, 5, 6, 6];
  const FLAT_SIGNS = [false, true, false, true, false, false, true, false,
    true, false, true, false];
  return {
    steps: (octave - 4) * 7 + (FLAT_STEPS[pitchClass] ?? 0),
    flat: FLAT_SIGNS[pitchClass] ?? false,
  };
}

// A written note's fingering as the player says it: 'open' or the
// pressed valves joined, e.g. '1+2'.
function fingeringLabel(writtenMidi: number): string {
  const fingering =
    fingeringForConcertMidi(writtenMidi - WRITTEN_OFFSET_SEMITONES);
  if (!fingering) return '';
  const pressed = fingering
    .map((valve, index) => (valve ? String(index + 1) : ''))
    .filter(name => name !== '');
  return pressed.length === 0 ? 'open' : pressed.join('+');
}

export class TrainingGuide {
  private root: HTMLElement;
  private noteElement: HTMLElement;
  private staffElement: HTMLElement;
  private headElement: HTMLElement;
  private stemElement: HTMLElement;
  private ledgerElement: HTMLElement;
  private accidentalElement: HTMLElement;
  private heardHeadElement: HTMLElement;
  private heardLedgerElement: HTMLElement;
  private heardAccidentalElement: HTMLElement;
  private nextHeadElement: HTMLElement;
  private nextStemElement: HTMLElement;
  private nextLedgerElement: HTMLElement;
  private nextAccidentalElement: HTMLElement;
  private fingeringElement: HTMLElement;
  private progressBar: HTMLElement;
  private heardElement: HTMLElement;
  private sectionElement: HTMLElement;
  private sections = guideSections();
  private sequence = this.sections.flatMap(section => section.writtenMidi);
  private index = 0;
  private count = 0;
  private active = false;

  constructor(root: HTMLElement, doc: Document = document) {
    this.root = root;
    const part = (className: string, parent: HTMLElement): HTMLElement => {
      const element = doc.createElement('div');
      element.className = className;
      parent.appendChild(element);
      return element;
    };
    this.sectionElement = part('guide-section', root);
    this.noteElement = part('guide-note', root);
    // THE STAFF: five fixed lines, a treble clef, one ledger line for
    // middle C, a flat sign, and the note head — built once, the head
    // and sign reposed per prompt.
    this.staffElement = part('guide-staff', root);
    part('guide-staff-clef', this.staffElement).textContent = '\u{1D11E}';
    for (let line = 0; line < 5; line += 1) {
      part('guide-staff-line', this.staffElement).style.top =
        `${STAFF_BOTTOM_LINE_TOP - line * STAFF_LINE_GAP}px`;
    }
    this.ledgerElement = part('guide-staff-ledger', this.staffElement);
    // The prompted octave's only below-staff note is middle C, whose
    // ledger line sits one gap below the bottom (E4) line.
    this.ledgerElement.style.top =
      `${STAFF_BOTTOM_LINE_TOP + STAFF_LINE_GAP}px`;
    this.accidentalElement = part('guide-staff-accidental', this.staffElement);
    this.accidentalElement.textContent = '♭';
    this.stemElement = part('guide-staff-stem', this.staffElement);
    this.headElement = part('guide-staff-head', this.staffElement);
    // THE HEARD ECHO on the staff: a hollow head beside the prompt
    // with its own flat sign and middle-C ledger line, reposed to
    // whatever the detector hears.
    this.heardLedgerElement = part('guide-staff-heard-ledger',
      this.staffElement);
    this.heardLedgerElement.style.top =
      `${STAFF_BOTTOM_LINE_TOP + STAFF_LINE_GAP}px`;
    this.heardAccidentalElement = part('guide-staff-heard-accidental',
      this.staffElement);
    this.heardAccidentalElement.textContent = '♭';
    this.heardHeadElement = part('guide-staff-heard-head', this.staffElement);
    // THE NEXT PROMPT is a third, filled note on the staff: it previews
    // the upcoming pitch without a separate "next:" text label.
    this.nextLedgerElement = part('guide-staff-next-ledger',
      this.staffElement);
    this.nextLedgerElement.style.top =
      `${STAFF_BOTTOM_LINE_TOP + STAFF_LINE_GAP}px`;
    this.nextAccidentalElement = part('guide-staff-next-accidental',
      this.staffElement);
    this.nextAccidentalElement.textContent = '♭';
    this.nextStemElement = part('guide-staff-next-stem', this.staffElement);
    this.nextHeadElement = part('guide-staff-next-head', this.staffElement);
    this.fingeringElement = part('guide-fingering', root);
    const progress = part('guide-progress', root);
    this.progressBar = part('guide-progress-bar', progress);
    this.heardElement = part('guide-heard', root);
  }

  get running(): boolean {
    return this.active;
  }

  // The current prompt, written MIDI; null when the sequence is done.
  get targetWrittenMidi(): number | null {
    return this.sequence[this.index] ?? null;
  }

  // Kept, matching frames collected toward the current prompt.
  get collected(): number {
    return this.count;
  }

  get done(): boolean {
    return this.index >= this.sequence.length;
  }

  // Starts over at the first prompt and shows the panel.
  start(): void {
    this.index = 0;
    this.count = 0;
    this.active = true;
    this.root.classList.add('active');
    this.render(null, false);
  }

  // Hides the panel.
  stop(): void {
    this.active = false;
    this.root.classList.remove('active');
  }

  // One frame: progress counts only frames the dataset KEPT while the
  // heard note matches the prompt — evidence in the file, not time.
  update(reading: PitchReading | null, keptFrame: boolean): void {
    if (!this.active) return;
    const target = this.targetWrittenMidi;
    const matched = target !== null && reading !== null &&
      this.heardWrittenMidi(reading) === target;
    if (matched && keptFrame) {
      this.count += 1;
      if (this.count >= GUIDE_NOTE_FRAMES) {
        this.index += 1;
        this.count = 0;
      }
    }
    this.render(reading, matched);
  }

  // The heard note in written pitch (the player's own names).
  private heardWrittenMidi(reading: PitchReading): number {
    return Math.round(69 + 12 * Math.log2(reading.frequency / 440)) +
      WRITTEN_OFFSET_SEMITONES;
  }

  // The section a flattened prompt index falls in.
  private sectionTitle(index: number): string {
    let start = 0;
    for (const section of this.sections) {
      if (index < start + section.writtenMidi.length) return section.title;
      start += section.writtenMidi.length;
    }
    return '';
  }

  private render(reading: PitchReading | null, matched: boolean): void {
    const target = this.targetWrittenMidi;
    this.sectionElement.textContent =
      target === null ? '' : this.sectionTitle(this.index);
    if (target === null) {
      this.noteElement.textContent = 'All notes captured';
      this.noteElement.classList.remove('match');
      this.staffElement.style.display = 'none';
      this.fingeringElement.textContent =
        'keep playing for extra rows, or stop the capture';
      this.progressBar.style.width = '100%';
      this.nextHeadElement.style.display = 'none';
      this.nextStemElement.style.display = 'none';
      this.nextLedgerElement.style.display = 'none';
      this.nextAccidentalElement.style.display = 'none';
    } else {
      this.noteElement.textContent = `Play ${noteNameForMidi(target) ?? ''}`;
      this.noteElement.classList.toggle('match', matched);
      // The note on the staff: the head at the written note's own
      // staff step above the bottom (E4) line, the flat sign shown
      // beside it exactly for flat spellings, middle C's ledger line
      // shown exactly at or below the C4 position.
      const { steps, flat } = staffPosition(target);
      const headTop = STAFF_BOTTOM_LINE_TOP -
        (steps - 2) * (STAFF_LINE_GAP / 2);
      this.staffElement.style.display = '';
      this.staffElement.classList.toggle('match', matched);
      this.headElement.style.top = `${headTop}px`;
      // The stem: up below the middle (B4) line, down from it up.
      const stemDown = steps >= 6;
      this.stemElement.classList.toggle('down', stemDown);
      this.stemElement.style.top =
        `${stemDown ? headTop : headTop - STEM_LENGTH}px`;
      this.accidentalElement.style.display = flat ? '' : 'none';
      this.accidentalElement.style.top = `${headTop}px`;
      this.ledgerElement.style.display = steps <= 0 ? '' : 'none';
      // The heard note echoes on the staff: a hollow head at its own
      // step beside the prompt, RIDING ITS CENTS — sharp floats above
      // its seat, flat sinks below, ±50¢ reading half a staff step —
      // hidden when silent or out of the fixed drawing's reach.
      const heard = reading === null ? null
        : { ...staffPosition(this.heardWrittenMidi(reading)),
          cents: reading.cents };
      if (heard !== null && heard.steps >= HEARD_MIN_STEPS &&
        heard.steps <= HEARD_MAX_STEPS) {
        const heardTop = STAFF_BOTTOM_LINE_TOP -
          (heard.steps - 2) * (STAFF_LINE_GAP / 2) -
          (heard.cents / 100) * (STAFF_LINE_GAP / 2);
        this.heardHeadElement.style.display = '';
        this.heardHeadElement.style.top = `${heardTop}px`;
        this.heardAccidentalElement.style.display = heard.flat ? '' : 'none';
        this.heardAccidentalElement.style.top = `${heardTop}px`;
        this.heardLedgerElement.style.display =
          heard.steps <= 0 ? '' : 'none';
      } else {
        this.heardHeadElement.style.display = 'none';
        this.heardAccidentalElement.style.display = 'none';
        this.heardLedgerElement.style.display = 'none';
      }
      const next = this.sequence[this.index + 1];
      if (next !== undefined) {
        const upcoming = staffPosition(next);
        const nextTop = STAFF_BOTTOM_LINE_TOP -
          (upcoming.steps - 2) * (STAFF_LINE_GAP / 2);
        this.nextHeadElement.style.display = '';
        this.nextHeadElement.style.top = `${nextTop}px`;
        this.nextStemElement.style.display = '';
        const nextStemDown = upcoming.steps >= 6;
        this.nextStemElement.classList.toggle('down', nextStemDown);
        this.nextStemElement.style.top =
          `${nextStemDown ? nextTop : nextTop - STEM_LENGTH}px`;
        this.nextAccidentalElement.style.display =
          upcoming.flat ? '' : 'none';
        this.nextAccidentalElement.style.top = `${nextTop}px`;
        this.nextLedgerElement.style.display =
          upcoming.steps <= 0 ? '' : 'none';
      } else {
        this.nextHeadElement.style.display = 'none';
        this.nextStemElement.style.display = 'none';
        this.nextLedgerElement.style.display = 'none';
        this.nextAccidentalElement.style.display = 'none';
      }
      this.fingeringElement.textContent = fingeringLabel(target);
      this.progressBar.style.width =
        `${Math.min(100, (this.count / GUIDE_NOTE_FRAMES) * 100)}%`;
    }
    // The heard echo names the note with its signed cents — the
    // amount sharp (+) or flat (−) of the named note.
    this.heardElement.textContent = reading
      ? `hearing ${noteNameForMidi(this.heardWrittenMidi(reading)) ?? ''}` +
        ` ${Math.round(reading.cents) < 0 ? '' : '+'}` +
        `${Math.round(reading.cents)}¢`
      : 'hearing —';
  }
}
