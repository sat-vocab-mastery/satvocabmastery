import test from 'node:test';
import assert from 'node:assert/strict';
import { VOCAB_LIST } from '../data/vocabList.ts';
import {
  calculateMemoryMetrics,
  describeNextReview,
  getAnswerOutcome,
  getDueAt,
  getNextSentenceIndex,
  getReviewDay,
  getTopConfusion,
  isDue,
  MAX_INTERVAL_DAYS,
  MIN_EASE,
  recordAnswer,
  selectNextWordsQueue,
  type WordProgress,
} from './srsEngine.ts';
import { selectSessionWords } from './practiceSession.ts';
import { sanitizeProgressForCloud } from './cloudSanitize.ts';

const DAY = 86_400_000;
const ID = VOCAB_LIST[0].id;
const monday = new Date(2026, 0, 5, 18, 0).getTime();

/** Answer at each due date; returns the gaps and the final state. */
function reviewOnSchedule(answers: boolean[], start?: WordProgress) {
  let state = start;
  let now = state ? Math.max(getDueAt(state), monday) : monday;
  const gaps: number[] = [];
  for (const correct of answers) {
    state = recordAnswer(state, ID, correct, undefined, now);
    gaps.push(state.intervalDays!);
    now = Math.max(now, getDueAt(state));
  }
  return { state: state!, gaps, now };
}

test('gaps grow with every success: 1, 3, 8 days, then longer up to the cap', () => {
  const { gaps } = reviewOnSchedule(Array(8).fill(true));
  assert.deepEqual(gaps.slice(0, 3), [1, 3, 8]);
  for (let i = 1; i < gaps.length; i++) {
    assert.ok(gaps[i] > gaps[i - 1] || gaps[i] === MAX_INTERVAL_DAYS, gaps.join(', '));
  }
  assert.equal(gaps.at(-1), MAX_INTERVAL_DAYS);
});

test('scheduling depends on performance: a word missed often returns sooner', () => {
  const easy = reviewOnSchedule([true, true, true, true]).gaps;
  const hard = reviewOnSchedule([false, false, false, true, true, true, true]).gaps.slice(3);
  assert.ok(hard[2] < easy[2] && hard[3] < easy[3], `hard ${hard} vs easy ${easy}`);
  const worst = reviewOnSchedule(Array(20).fill(false)).state;
  assert.equal(worst.ease, MIN_EASE);
});

test('repeating a word early is practice, not progress', () => {
  let state = recordAnswer(undefined, ID, true, undefined, monday);
  const due = state.nextReviewAt;
  for (let i = 1; i <= 5; i++) {
    const before = state;
    state = recordAnswer(state, ID, true, undefined, monday + i * 60_000);
    assert.equal(getAnswerOutcome(before, state, true), 'practiced-early');
  }
  assert.equal(state.status, 'reviewing');
  assert.equal(state.consecutiveCorrect, 1);
  assert.equal(state.nextReviewAt, due);
  assert.equal(state.timesCorrect, 6);
});

test('a missed word returns at once, and drilling it the same day counts as the first step', () => {
  const missed = recordAnswer(undefined, ID, false, undefined, monday);
  assert.ok(isDue(missed, monday));
  const drilled = recordAnswer(missed, ID, true, undefined, monday + 60_000);
  assert.equal(drilled.status, 'reviewing');
  assert.equal(drilled.intervalDays, 1);
});

test('forgetting and recovery are tracked', () => {
  const { state: mastered, now } = reviewOnSchedule([true, true, true]);
  assert.equal(mastered.status, 'mastered');

  const forgot = recordAnswer(mastered, ID, false, undefined, now);
  assert.equal(getAnswerOutcome(mastered, forgot, false), 'forgotten');
  assert.equal(forgot.status, 'learning');
  assert.equal(forgot.lapses, 1);
  assert.equal(forgot.recovering, true);

  const sameDay = recordAnswer(forgot, ID, true, undefined, now + 60_000);
  assert.equal(sameDay.recoveries ?? 0, 0, 'right a minute later is not yet recovery');
  const nextDay = recordAnswer(sameDay, ID, true, undefined, sameDay.nextReviewAt!);
  assert.equal(getAnswerOutcome(sameDay, nextDay, true), 'recovered');
  assert.equal(nextDay.recoveries, 1);
  assert.equal(nextDay.recovering, false);

  const neverKnown = recordAnswer(undefined, ID, false, undefined, monday);
  assert.equal(neverKnown.lapses ?? 0, 0, 'missing a new word is not forgetting');
});

test('retention checks: passing extends the gap and is counted', () => {
  const { state, now } = reviewOnSchedule([true, true, true]);
  const kept = recordAnswer(state, ID, true, undefined, now);
  assert.equal(getAnswerOutcome(state, kept, true), 'retained');
  assert.equal(kept.retentionPasses, 1);
  assert.ok(kept.intervalDays! > state.intervalDays! * 2);
});

test('"1 day" means tomorrow, whatever the time; after midnight still counts as tonight', () => {
  const lateEvening = new Date(2026, 0, 5, 23, 30).getTime();
  const nextMorning = new Date(2026, 0, 6, 7, 0).getTime();
  const state = recordAnswer(undefined, ID, true, undefined, lateEvening);
  assert.ok(isDue(state, nextMorning));
  assert.ok(!isDue(state, new Date(2026, 0, 6, 0, 30).getTime()));
  assert.equal(getReviewDay(new Date(2026, 0, 6, 1, 0).getTime(), 1), getReviewDay(lateEvening, 1));
  assert.equal(describeNextReview(state, lateEvening), 'tomorrow');
});

test('sentences cycle, so three reviews use three different sentences', () => {
  const seen = [0];
  for (let i = 0; i < 2; i++) seen.push(getNextSentenceIndex(3, seen.at(-1)));
  assert.equal(new Set(seen).size, 3);
  const state = recordAnswer(
    undefined,
    ID,
    true,
    { questionType: 'sentence-completion', questionText: '', userAnswer: '', correctAnswer: '', sentenceIndex: 2 },
    monday,
  );
  assert.equal(state.lastSentenceIndex, 2, 'the sentence shown is remembered');
});

const word = (i: number) => VOCAB_LIST[i];
const mk = (i: number, over: Partial<WordProgress>): [string, WordProgress] => [
  word(i).id,
  {
    wordId: word(i).id,
    status: 'reviewing',
    timesTested: 3,
    timesCorrect: 3,
    timesIncorrect: 0,
    consecutiveCorrect: 1,
    intervalDays: 3,
    nextReviewAt: monday - DAY,
    ...over,
  },
];

test('queue: missed, then due, then retention checks, then new; never words that are not due', () => {
  const progress = Object.fromEntries([
    mk(0, { status: 'learning', timesIncorrect: 1 }),
    mk(1, { status: 'learning', timesIncorrect: 4 }),
    mk(2, {}),
    ...[3, 4, 5, 6].map((i) => mk(i, { status: 'mastered', consecutiveCorrect: 3 })),
    mk(7, { nextReviewAt: monday + 5 * DAY }),
    mk(8, { status: 'mastered', nextReviewAt: monday + 30 * DAY }),
  ]);
  const ids = selectNextWordsQueue(VOCAB_LIST, progress, 10, { now: monday }).map((w) => w.id);
  assert.deepEqual(ids.slice(0, 3), [word(1).id, word(0).id, word(2).id]);
  const checks = ids.filter((id) => progress[id]?.status === 'mastered');
  assert.equal(checks.length, 2, 'one in five questions');
  assert.ok(!ids.includes(word(7).id) && !ids.includes(word(8).id));
  assert.equal(ids.filter((id) => !progress[id]).length, 5);
});

test('queue: retention checks still happen when there is a backlog of missed words', () => {
  const progress = Object.fromEntries([
    ...Array.from({ length: 30 }, (_, i) => mk(i, { status: 'learning', timesIncorrect: 2 })),
    ...[40, 41, 42].map((i) => mk(i, { status: 'mastered', consecutiveCorrect: 3 })),
  ]);
  const queue = selectNextWordsQueue(VOCAB_LIST, progress, 10, { now: monday });
  assert.equal(queue.filter((w) => progress[w.id]?.status === 'mastered').length, 2);
});

test('words mastered under the old system get checked, starting a week after their last answer', () => {
  const [, legacy] = mk(0, { status: 'mastered', nextReviewAt: undefined, intervalDays: undefined, lastTestedAt: monday, consecutiveCorrect: 3 });
  assert.ok(!isDue(legacy, monday + 2 * DAY));
  assert.ok(isDue(legacy, monday + 8 * DAY));
  const kept = recordAnswer(legacy, ID, true, undefined, monday + 8 * DAY);
  assert.equal(kept.status, 'mastered');
  assert.ok(kept.intervalDays! > 14);
});

test('a fully mastered tier still gives a session from that tier', () => {
  const progress = Object.fromEntries(
    VOCAB_LIST.map((w, i) => mk(i, { status: 'mastered', nextReviewAt: Date.now() + 20 * DAY })),
  );
  const words = selectSessionWords(VOCAB_LIST, progress, 'adaptive', 'hard', 10);
  assert.equal(words.length, 10);
  assert.ok(words.every((w) => w.tier === 'hard'));
});

test('mix-ups are remembered, capped, and reported after two', () => {
  const pick = (p: WordProgress | undefined, chosenWord: string) =>
    recordAnswer(p, ID, false, { questionType: 'sentence-completion', questionText: '', userAnswer: chosenWord, correctAnswer: 'abate', chosenWord }, monday);
  let state = pick(undefined, 'Endure');
  assert.equal(getTopConfusion(state), null);
  state = pick(state, 'endure');
  assert.equal(getTopConfusion(state), 'endure');
  for (const w of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) state = pick(state, w);
  assert.equal(Object.keys(state.confusions!).length, 6);
  assert.equal(state.confusions!.endure, 2);
  assert.equal(state.confusions!.g, 1, 'the newest is kept');
});

test('all memory fields survive the trip to the cloud', () => {
  const { state } = reviewOnSchedule([true, true, false, true, true, true, true]);
  const full = { ...state, confusions: { endure: 2 } };
  assert.deepEqual(JSON.parse(JSON.stringify(sanitizeProgressForCloud({ [ID]: full })[ID])), JSON.parse(JSON.stringify(full)));
  const bad = sanitizeProgressForCloud({ [ID]: { ...full, ease: 99, intervalDays: -4, confusions: { 'x.y': 1, ok: 3 } } })[ID];
  assert.equal(bad.ease, 3);
  assert.equal(bad.intervalDays, 0);
  assert.deepEqual(bad.confusions, { ok: 3 });
});

test('memory metrics add up', () => {
  const m = calculateMemoryMetrics(
    Object.fromEntries([
      mk(0, { lapses: 2, recoveries: 1, recovering: true }),
      mk(1, { status: 'mastered' }),
      mk(2, { nextReviewAt: monday + 3 * DAY }),
      mk(3, { nextReviewAt: monday + 60 * DAY }),
    ]),
    monday,
  );
  assert.deepEqual(m, { dueReviews: 1, dueRetentionChecks: 1, dueWithinWeek: 1, lapses: 2, recoveries: 1, recovering: 1 });
});

test('simulated students over 120 days: words get mastered, checked, and new ones keep coming', () => {
  for (const { base, minSeen, minMastered } of [
    { base: 0.45, minSeen: 100, minMastered: 90 },
    { base: 0.8, minSeen: 350, minMastered: 330 },
  ]) {
    let seed = 11;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const progress: Record<string, WordProgress> = {};
    let checks = 0;
    for (let day = 0; day < 120; day++) {
      for (const session of [0, 1]) {
        const now = monday + day * DAY + session;
        for (const w of selectNextWordsQueue(VOCAB_LIST, progress, 10, { now })) {
          const before = progress[w.id];
          if (before?.status === 'mastered') checks++;
          const chance = Math.min(0.97, base + 0.1 * Math.min(3, before?.consecutiveCorrect ?? 0));
          progress[w.id] = recordAnswer(before, w.id, random() < chance, undefined, now);
        }
      }
    }
    const all = Object.values(progress);
    const mastered = all.filter((p) => p.status === 'mastered').length;
    const m = calculateMemoryMetrics(progress, monday + 120 * DAY);
    assert.ok(all.length >= minSeen, `${base}: ${all.length} words introduced`);
    assert.ok(mastered >= minMastered, `${base}: ${mastered} mastered`);
    assert.ok(checks > 200, `${base}: ${checks} retention checks`);
    assert.ok(m.recoveries > 0 && m.recoveries <= m.lapses, 'recoveries never exceed lapses');
  }
});
