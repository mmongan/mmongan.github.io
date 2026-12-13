// Copyright (C) 2026 Marty Mongan <marty.mongan@gmail.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Standalone check for the training guide: the prompt sequence runs
// in SECTIONS — a chromatic octave (written C4 up to C5 and back)
// visiting all seven valve combinations, then public-domain MELODIES
// inside the same octave whose leaps exercise the transitions a scale
// never makes, the current section's title shown; prompts name in
// WRITTEN pitch with their fingering AND draw on a TREBLE STAFF — the
// note head at the written note's own staff step, spelled in flats
// with the ♭ sign shown exactly for flat notes, middle C riding its
// ledger line below the staff — and the HEARD note echoes on the
// staff as a hollow head at its own step, riding its signed cents
// (sharp floats above its seat, flat sinks below), with the cents
// amount named in the heard line, hidden when silent or out of the
// fixed drawing's reach;
// progress counts ONLY frames the dataset kept while the heard note
// matched the prompt (wrong notes, unkept frames and silence hold the
// bar still); the sequence ends in a done state; stop hides and start
// resets. Stubbed DOM elements — no browser.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const element = className => {
  const classes = new Set();
  return {
    className,
    textContent: '',
    style: { width: '' },
    classList: {
      add: name => classes.add(name),
      remove: name => classes.delete(name),
      toggle: (name, force) => (force ? classes.add(name)
        : classes.delete(name)),
      contains: name => classes.has(name),
    },
    appendChild: () => {},
    set: null,
  };
};
const created = [];
const documentStub = {
  createElement: () => {
    const node = element('');
    created.push(node);
    return node;
  },
};
const root = element('root');

const context = vm.createContext({});
for (const module of ['../src/tracking/pitchDetector.ts',
  '../src/tracking/trumpetFingering.ts', '../src/ui/trainingGuide.ts']) {
  const source = readFileSync(new URL(module, import.meta.url), 'utf8');
  vm.runInContext(stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import[\s\S]*?;\r?$/gm, '').replace(/export /g, ''), context);
}
const get = name => vm.runInContext(name, context);

// THE SEQUENCE runs in sections: first a chromatic octave up and back
// down — 25 prompts, starting and ending on written C4, peaking at
// C5, and visiting all SEVEN valve combinations — then melodies whose
// prompts stay inside the same written octave.
const sections = JSON.parse(
  vm.runInContext('JSON.stringify(guideSections())', context));
assert.equal(sections.length, 3,
  'The guide prompts the chromatic scale and two melodies');
assert.equal(sections[0].title, 'Chromatic scale',
  'The chromatic scale leads the sequence');
const sequence = Array.from(get('guideSequenceWrittenMidi()'));
assert.equal(sequence.length,
  sections.reduce((total, section) => total + section.writtenMidi.length, 0),
  'The flattened sequence is exactly the sections in order');
const chromatic = sequence.slice(0, 25);
assert.ok(chromatic[0] === 60 && chromatic[24] === 60 &&
  Math.max(...chromatic) === 72,
  'The octave runs written C4 to C5 and back');
const combinations = new Set(chromatic.map(midi => JSON.stringify(
  Array.from(vm.runInContext(`fingeringForConcertMidi(${midi - 2})`,
    context)))));
assert.equal(combinations.size, 7,
  'The prompted octave visits all seven valve combinations');
for (const section of sections.slice(1)) {
  assert.ok(section.writtenMidi.every(midi => midi >= 60 && midi <= 72),
    `${section.title} stays inside the prompted octave`);
}
assert.ok(sections[1].writtenMidi.some((midi, i) =>
  i > 0 && midi === sections[1].writtenMidi[i - 1]),
  'Ode to Joy includes repeated-note articulations');
assert.ok(sections[2].writtenMidi.some((midi, i) =>
  i > 0 && Math.abs(midi - sections[2].writtenMidi[i - 1]) > 2),
  'When the Saints includes leaps wider than the chromatic scale ever steps');

// THE STAFF POSITION spells the written note in flats: diatonic steps
// up from middle C and whether a ♭ sign precedes the head.
const position = midi =>
  vm.runInContext(`JSON.stringify(staffPosition(${midi}))`, context);
assert.equal(position(60), '{"steps":0,"flat":false}', 'C4 is step 0');
assert.equal(position(61), '{"steps":1,"flat":true}', 'Db4 flats on D');
assert.equal(position(70), '{"steps":6,"flat":true}', 'Bb4 flats on B');
assert.equal(position(71), '{"steps":6,"flat":false}', 'B4 is step 6');
assert.equal(position(72), '{"steps":7,"flat":false}',
  'C5 is a full seven steps up');

// Build the guide on the stubbed DOM; find its parts by class.
context.rootValue = root;
context.docValue = documentStub;
vm.runInContext('globalThis.guide = new TrainingGuide(rootValue, docValue)',
  context);
const byClass = name => created.find(node => node.className === name);
const noteElement = byClass('guide-note');
const fingeringElement = byClass('guide-fingering');
const progressBar = byClass('guide-progress-bar');
const heardElement = byClass('guide-heard');
assert.ok(noteElement && fingeringElement && progressBar && heardElement,
  'The guide builds its fixed panel once');
// The staff is built once too: five lines at the fixed gap, a treble
// clef, middle C's ledger line one gap below the bottom line, the
// flat sign, and the note head.
const staffElement = byClass('guide-staff');
const headElement = byClass('guide-staff-head');
const stemElement = byClass('guide-staff-stem');
const ledgerElement = byClass('guide-staff-ledger');
const accidentalElement = byClass('guide-staff-accidental');
const heardHeadElement = byClass('guide-staff-heard-head');
const heardLedgerElement = byClass('guide-staff-heard-ledger');
const heardAccidentalElement = byClass('guide-staff-heard-accidental');
const nextHeadElement = byClass('guide-staff-next-head');
const nextStemElement = byClass('guide-staff-next-stem');
const nextLedgerElement = byClass('guide-staff-next-ledger');
const nextAccidentalElement = byClass('guide-staff-next-accidental');
const sectionElement = byClass('guide-section');
const staffLines = created.filter(
  node => node.className === 'guide-staff-line');
assert.ok(staffElement && headElement && stemElement && ledgerElement &&
  accidentalElement, 'The guide builds its staff once');
assert.ok(heardHeadElement && heardLedgerElement && heardAccidentalElement &&
  nextHeadElement && nextStemElement && nextLedgerElement &&
  nextAccidentalElement && sectionElement,
  'The guide builds its heard echo, upcoming note and section title once');
assert.equal(heardLedgerElement.style.top, '78px',
  'The heard note\'s middle-C ledger line sits with the prompt\'s');
assert.equal(staffLines.length, 5, 'The staff carries five fixed lines');
assert.equal(staffLines[0].style.top, '64px',
  'The bottom (E4) line sits at the fixed offset');
assert.equal(staffLines[4].style.top, '8px',
  'The top (F5) line sits four gaps above it');
assert.equal(byClass('guide-staff-clef').textContent, '\u{1D11E}',
  'The staff carries a treble clef');
assert.equal(ledgerElement.style.top, '78px',
  'Middle C\'s ledger line sits one gap below the bottom line');

const run = expression => vm.runInContext(`guide.${expression}`, context);
const update = (reading, kept) => {
  context.readingValue = reading;
  vm.runInContext(`guide.update(readingValue, ${kept})`, context);
};
// The concert frequency sounding when a written note is played.
const concertFrequency = writtenMidi =>
  440 * 2 ** ((writtenMidi - 2 - 69) / 12);
const readingFor = writtenMidi =>
  ({ frequency: concertFrequency(writtenMidi), note: 'x', cents: 0,
    clarity: 0.9 });

// Inactive guides ignore updates.
update(readingFor(60), true);
assert.equal(run('collected'), 0, 'An inactive guide counts nothing');

// start() shows the first prompt in written pitch with its fingering.
run('start()');
assert.ok(root.classList.contains('active'), 'start() shows the panel');
assert.equal(run('targetWrittenMidi'), 60, 'The first prompt is written C4');
assert.equal(noteElement.textContent, 'Play C4',
  'The prompt names the note the player reads');
assert.ok(staffElement.style.display !== 'none',
  'The staff shows with a prompt');
assert.equal(headElement.style.top, '78px',
  'Middle C\'s head sits on its ledger line, two steps below E4');
assert.ok(!stemElement.classList.contains('down') &&
  stemElement.style.top === '36px',
  'Below the middle line the stem rises three gaps up from the head');
assert.equal(ledgerElement.style.display, '',
  'Middle C shows its ledger line');
assert.equal(accidentalElement.style.display, 'none',
  'A natural note shows no flat sign');
assert.equal(fingeringElement.textContent, 'open',
  'The prompt carries its standard fingering');
assert.equal(nextHeadElement.style.display, '',
  'The upcoming note is drawn on the staff');
assert.equal(nextHeadElement.style.top, '71px',
  'The upcoming Db4 head sits at its own staff step');
assert.ok(nextAccidentalElement.style.display === '' &&
  nextAccidentalElement.style.top === '71px',
  'The upcoming flat note shows its flat sign at the head');
assert.equal(nextStemElement.style.display, '',
  'The upcoming note has a stem');
assert.equal(nextLedgerElement.style.display, 'none',
  'The upcoming Db4 does not show a ledger line');
assert.equal(byClass('guide-next'), undefined,
  'The guide has no textual next-note label');
assert.equal(sectionElement.textContent, 'Chromatic scale',
  'The current section titles the prompt');
assert.equal(heardElement.textContent, 'hearing —',
  'Silence echoes as nothing heard');
assert.equal(heardHeadElement.style.display, 'none',
  'Silence draws no heard head');

// THE HEARD NOTE DRAWS ON THE STAFF: a hollow echo head at the heard
// written note's own step, riding its signed cents, with its own flat
// sign and middle-C ledger line — hidden when silent or out of the
// fixed drawing's reach. (Unkept frames, so progress never moves.)
update(readingFor(69), false); // heard written A4, step 5
assert.equal(heardHeadElement.style.display, '',
  'A heard note draws its echo head');
assert.equal(heardHeadElement.style.top, '43px',
  'The heard head sits at the heard note\'s own step');
assert.ok(heardAccidentalElement.style.display === 'none' &&
  heardLedgerElement.style.display === 'none',
  'A natural heard note above middle C shows no flat sign or ledger');
update({ ...readingFor(69), cents: 50 }, false);
assert.equal(heardHeadElement.style.top, '39.5px',
  'A sharp reading floats the heard head half a step above its seat');
update({ ...readingFor(69), cents: -50 }, false);
assert.equal(heardHeadElement.style.top, '46.5px',
  'A flat reading sinks the heard head half a step below its seat');
assert.equal(heardElement.textContent, 'hearing A4 -50¢',
  'The heard line names the amount flat');
update(readingFor(61), false); // heard written Db4
assert.ok(heardAccidentalElement.style.display === '' &&
  heardAccidentalElement.style.top === '71px',
  'A flat heard note shows its own flat sign riding the head');
update(readingFor(60), false); // heard written C4
assert.equal(heardLedgerElement.style.display, '',
  'A heard middle C shows its own ledger line');
update(readingFor(84), false); // heard written C6, above the drawing
assert.ok(heardHeadElement.style.display === 'none' &&
  heardAccidentalElement.style.display === 'none' &&
  heardLedgerElement.style.display === 'none',
  'A heard note past the fixed drawing hides the echo');
update(null, false);
assert.equal(heardHeadElement.style.display, 'none',
  'Returning silence hides the echo');

// PROGRESS IS EVIDENCE: only kept frames with the matching note count.
const GOAL = get('GUIDE_NOTE_FRAMES');
update(readingFor(60), false);
assert.equal(run('collected'), 0, 'An unkept frame holds the bar still');
assert.ok(noteElement.classList.contains('match'),
  'The matching heard note still lights the prompt');
update(readingFor(69), true);
assert.equal(run('collected'), 0, 'A wrong note holds the bar still');
assert.ok(!noteElement.classList.contains('match'),
  'A wrong note does not light the prompt');
assert.equal(heardElement.textContent, 'hearing A4 +0¢',
  'The heard note echoes in written pitch with its cents');
for (let i = 0; i < GOAL - 1; i += 1) update(readingFor(60), true);
assert.ok(run('targetWrittenMidi') === 60 && run('collected') === GOAL - 1,
  'The prompt holds until the goal is reached');
assert.ok(parseFloat(progressBar.style.width) > 90,
  'The progress bar nears full');
update(readingFor(60), true);
assert.ok(run('targetWrittenMidi') === 61 && run('collected') === 0,
  'The goal advances to the next prompt');
assert.equal(fingeringElement.textContent, '1+2+3',
  'Written Db4 prompts all three valves');
assert.equal(headElement.style.top, '71px',
  'Db4\'s head rises one staff step above middle C');
assert.equal(accidentalElement.style.display, '',
  'A flat note shows the flat sign');
assert.equal(accidentalElement.style.top, '71px',
  'The flat sign rides the head');
assert.equal(ledgerElement.style.display, 'none',
  'Above middle C the ledger line hides');
assert.equal(nextHeadElement.style.top, '71px',
  'The staff previews D4 after the Db4 prompt');
assert.equal(nextAccidentalElement.style.display, 'none',
  'The natural upcoming note has no flat sign');

// Play the whole remaining sequence through; the guide ends done.
while (!run('done')) {
  const target = run('targetWrittenMidi');
  for (let i = 0; i < GOAL; i += 1) update(readingFor(target), true);
}
assert.equal(run('targetWrittenMidi'), null, 'Done prompts nothing');
assert.equal(noteElement.textContent, 'All notes captured',
  'The guide says when the sequence is complete');
assert.equal(staffElement.style.display, 'none',
  'Done hides the staff: there is no note to draw');
assert.equal(nextHeadElement.style.display, 'none',
  'Done hides the upcoming note');
assert.equal(sectionElement.textContent, '',
  'Done clears the section title');
assert.equal(progressBar.style.width, '100%', 'Done reads full');
update(readingFor(60), true);
assert.ok(run('done'), 'Extra playing after done just keeps adding rows');

// stop() hides; start() begins over.
run('stop()');
assert.ok(!root.classList.contains('active'), 'stop() hides the panel');
run('start()');
assert.ok(run('targetWrittenMidi') === 60 && run('collected') === 0 &&
  !run('done'), 'start() begins the sequence over');

// FROM THE MIDDLE LINE UP THE STEM HANGS DOWN: ten prompts in sits
// written Bb4 on the middle (B4) line — head top 36px, and the
// down-stem starts AT the head instead of three gaps above it.
for (let step = 0; step < 10; step += 1) {
  const target = run('targetWrittenMidi');
  for (let i = 0; i < GOAL; i += 1) update(readingFor(target), true);
}
assert.equal(run('targetWrittenMidi'), 70, 'Ten prompts in is written Bb4');
assert.ok(stemElement.classList.contains('down') &&
  stemElement.style.top === headElement.style.top,
  'From the middle line up the stem hangs down from the head');

// SECTIONS FOLLOW THE SEQUENCE: past the chromatic octave the first
// melody titles the prompt and starts on its own first note.
for (let step = 10; step < 25; step += 1) {
  const target = run('targetWrittenMidi');
  for (let i = 0; i < GOAL; i += 1) update(readingFor(target), true);
}
assert.equal(sectionElement.textContent, sections[1].title,
  'Past the octave the first melody titles the prompt');
assert.equal(run('targetWrittenMidi'), sections[1].writtenMidi[0],
  'The melody prompts its own first note');

console.log('Training-guide checks passed: the prompt sequence runs in ' +
  'sections — the chromatic octave (written C4 up to C5 and back, 25 ' +
  'prompts) visits all seven valve combinations, then the melodies ' +
  'leap inside the same octave, the current section titling the ' +
  'prompt; prompts name in written pitch with their standard ' +
  'fingering, draw on the treble staff — the head at the written ' +
  'note\'s own step with its stem (up below the middle line, down ' +
  'from it up), the flat sign exactly on flat spellings, middle ' +
  'C\'s ledger line below the staff, hidden when done — ' +
  'and draw the upcoming prompt on the staff; the HEARD note echoes ' +
  'there as a ' +
  'hollow head riding its signed cents (sharp above its seat, flat ' +
  'below), hidden when silent or out of the drawing\'s reach, the ' +
  'cents amount named in the heard line; progress counts ONLY frames ' +
  'the dataset kept while the heard note matched — unkept frames, ' +
  'wrong notes and silence hold the bar still; the finished sequence ' +
  'says so and keeps accepting rows; stop() hides the panel and ' +
  'start() begins over.');
