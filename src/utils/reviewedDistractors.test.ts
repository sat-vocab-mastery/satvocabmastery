import test from 'node:test';
import assert from 'node:assert/strict';
import { VOCAB_LIST } from '../data/vocabList.ts';
import { REVIEWED_DISTRACTORS } from '../data/distractors.ts';
import { areListedSynonyms, blankOutWord, generateQuestion, getDistractorWords } from './questionGenerator.ts';
import { getSpeakableBlankedSentence } from './speech.ts';
import { getDistractorEvents } from '../lib/answerTracking.ts';

const byName = new Map(VOCAB_LIST.map((w) => [w.word.toLowerCase(), w]));

test('every word has six reviewed wrong answers: real glossary words, same part of speech, no synonyms', () => {
  assert.equal(Object.keys(REVIEWED_DISTRACTORS).length, VOCAB_LIST.length);
  for (const target of VOCAB_LIST) {
    const names = REVIEWED_DISTRACTORS[target.word.toLowerCase()];
    assert.ok(names, `${target.word} has a reviewed list`);
    assert.equal(new Set(names).size, 6, `${target.word}: six different choices`);
    for (const name of names) {
      const d = byName.get(name);
      assert.ok(d, `${target.word}: "${name}" is not in the glossary`);
      assert.notEqual(d.id, target.id);
      assert.equal(d.pos, target.pos, `${target.word}: "${name}" is a different part of speech`);
      assert.ok(!areListedSynonyms(target, d), `${target.word}: "${name}" is a synonym`);
    }
  }
});

test('questions only ever use reviewed wrong answers', () => {
  for (const target of VOCAB_LIST) {
    for (const type of ['sentence-completion', 'words-in-context'] as const) {
      const q = generateQuestion(target, type);
      for (const o of q.options.filter((x) => !x.isCorrect)) {
        assert.ok(REVIEWED_DISTRACTORS[target.word.toLowerCase()].includes(o.word));
      }
    }
  }
});

test('sentences contain the tested word exactly once and no related form that gives it away', () => {
  for (const w of VOCAB_LIST) {
    const root = w.word.toLowerCase().slice(0, Math.max(5, w.word.length - 3));
    w.sentences.forEach((s, i) => {
      const tokens: string[] = s.toLowerCase().match(/[a-z]+/g) ?? [];
      assert.deepEqual(tokens.filter((t) => t.startsWith(root)), [w.word.toLowerCase()], `${w.word} sentence ${i + 1}`);
    });
  }
});

test('"a" or "an" before the blank never gives the answer away', () => {
  let neutral = 0;
  for (const w of VOCAB_LIST) {
    for (const s of w.sentences) {
      const { blanked } = blankOutWord(s, w.word);
      assert.ok(!/\ban? _{3,}/i.test(blanked), blanked);
      if (/\ba\(n\) _{3,}/i.test(blanked)) neutral++;
    }
  }
  assert.ok(neutral > 150, `${neutral} sentences use a(n)`);
  assert.equal(getSpeakableBlankedSentence('He saw a(n) _______________ sign.'), 'He saw a blank sign.');
});

test('the length of the right answer gives nothing away', () => {
  let longest = 0;
  let runs = 0;
  for (let i = 0; i < 10; i++) {
    for (const w of VOCAB_LIST) {
      const q = generateQuestion(w, 'words-in-context');
      const lengths = q.options.map((o) => o.text.length);
      if (q.options.find((o) => o.isCorrect)!.text.length === Math.max(...lengths)) longest++;
      runs++;
    }
  }
  const share = longest / runs;
  assert.ok(share > 0.17 && share < 0.35, `right answer is longest ${(share * 100).toFixed(1)}% of the time`);
});

test("a student's own mix-up is offered again", () => {
  const target = byName.get('belie')!;
  for (let i = 0; i < 30; i++) {
    const picks = getDistractorWords(target, VOCAB_LIST, { confusions: { expedite: 2, emulate: 1 } });
    assert.ok(picks.some((p) => p.word === 'Expedite'));
    assert.equal(picks.length, 3);
  }
});

test('distractor events: one per wrong choice, marking the one picked; none on a timeout', () => {
  const q = generateQuestion(VOCAB_LIST[0], 'sentence-completion');
  const wrong = q.options.find((o) => !o.isCorrect)!;
  const events = getDistractorEvents(q, wrong.id);
  assert.equal(events.length, 3);
  assert.deepEqual(events.filter((e) => e.picked === 'yes').map((e) => e.distractor), [wrong.word]);
  assert.ok(getDistractorEvents(q, q.correctOptionId).every((e) => e.picked === 'no'));
  assert.deepEqual(getDistractorEvents(q, null), []);
});
