import { VocabWord } from '../data/vocabList.ts';

export type WordStatus = 'unseen' | 'learning' | 'reviewing' | 'mastered';

export interface WordProgress {
  wordId: string;
  status: WordStatus;
  timesTested: number;
  timesCorrect: number;
  timesIncorrect: number;
  consecutiveCorrect: number;
  lastTestedAt?: number;
  nextReviewAt?: number;
  lastSentenceIndex?: number;
  lastErrorContext?: {
    questionType: 'sentence-completion' | 'words-in-context';
    questionText: string;
    userAnswer: string;
    correctAnswer: string;
    timestamp: number;
  };
  bookmarked?: boolean;
  /** How easily this student remembers this word (1.3 hard … 3.0 easy, starts at 2.5) */
  ease?: number;
  /** Current gap between reviews, in days (0 while relearning) */
  intervalDays?: number;
  /** Times the student missed a word they had previously got right */
  lapses?: number;
  /** Times a forgotten word was remembered again at a later, spaced review */
  recoveries?: number;
  /** Forgotten and not yet remembered at a spaced review */
  recovering?: boolean;
  /** Retention checks passed since the word was last mastered */
  retentionPasses?: number;
  /** Glossary words picked by mistake for this one → how often */
  confusions?: Record<string, number>;
}

export interface UserStats {
  totalAnswered: number;
  totalCorrect: number;
  totalIncorrect: number;
  currentStreak: number;
  bestStreak: number;
  lastActiveDate: string; // Local YYYY-MM-DD, or '' if no sessions completed yet
  dailyGoal: number;
  todayCount: number;
}

export const MASTERY_CONSECUTIVE_REQUIRED = 3;

export const DEFAULT_EASE = 2.5;
export const MIN_EASE = 1.3;
export const MAX_EASE = 3.0;
const EASE_GAIN = 0.1;
const EASE_LOSS = 0.25;
/** Days until the next review after the 1st, 2nd and 3rd spaced success, for a word of average ease */
export const LEARNING_STEPS_DAYS = [1, 3, 7];
export const MAX_INTERVAL_DAYS = 180;
/** Share of a session set aside for checking mastered words that are due */
export const RETENTION_CHECK_SHARE = 0.2;
const MAX_CONFUSIONS = 6;
/** A study day runs until 4 am, so a late-night session doesn't count as "tomorrow" */
const DAY_ROLLOVER_HOUR = 4;

/** Start of the study day `days` days after `now`, so a "1 day" review is ready any time tomorrow. */
export function getReviewDay(now: number, days: number): number {
  const d = new Date(now);
  if (d.getHours() < DAY_ROLLOVER_HOUR) d.setDate(d.getDate() - 1);
  d.setDate(d.getDate() + days);
  d.setHours(DAY_ROLLOVER_HOUR, 0, 0, 0);
  return d.getTime();
}

/**
 * When a word is next due. Words mastered before retention checks existed have no
 * date, so they are due a week after they were last answered.
 */
export function getDueAt(p: WordProgress): number {
  if (p.status === 'learning') return 0;
  if (typeof p.nextReviewAt === 'number') return p.nextReviewAt;
  if (p.status === 'mastered' && p.lastTestedAt) {
    return getReviewDay(p.lastTestedAt, LEARNING_STEPS_DAYS[2]);
  }
  return 0;
}

export function isDue(p: WordProgress, now: number = Date.now()): boolean {
  return getDueAt(p) <= now;
}

/**
 * Gap before the next review. The first three steps are 1, 3 and 7 days, stretched or
 * shortened by the word's ease; after that each gap is the previous one times the ease.
 */
export function getNextIntervalDays(
  successes: number,
  ease: number,
  previousIntervalDays: number,
): number {
  const previous = Math.max(0, previousIntervalDays);
  const raw =
    successes <= LEARNING_STEPS_DAYS.length
      ? (LEARNING_STEPS_DAYS[Math.max(1, successes) - 1] * ease) / DEFAULT_EASE
      : previous * ease;
  return Math.min(MAX_INTERVAL_DAYS, Math.max(1, previous + 1, Math.round(raw)));
}

export function getLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getYesterdayLocalDateString(date: Date = new Date()): string {
  const yesterday = new Date(date);
  yesterday.setDate(yesterday.getDate() - 1);
  return getLocalDateString(yesterday);
}

export function createFreshUserStats(dailyGoal: number = 20): UserStats {
  return {
    totalAnswered: 0,
    totalCorrect: 0,
    totalIncorrect: 0,
    currentStreak: 0,
    bestStreak: 0,
    lastActiveDate: '',
    dailyGoal,
    todayCount: 0,
  };
}

/**
 * Normalizes daily counters for the student's current local calendar date
 * WITHOUT overwriting lastActiveDate on page load (so completing today's
 * session can still detect yesterday's activity and increment the streak).
 */
export function normalizeStatsForDate(stats: UserStats, now: Date = new Date()): UserStats {
  const today = getLocalDateString(now);
  const yesterday = getYesterdayLocalDateString(now);

  if (!stats.lastActiveDate) {
    return {
      ...stats,
      currentStreak: 0,
      todayCount: 0,
    };
  }

  if (stats.lastActiveDate === today) {
    return { ...stats };
  }

  if (stats.lastActiveDate === yesterday) {
    return {
      ...stats,
      todayCount: 0,
    };
  }

  return {
    ...stats,
    currentStreak: 0,
    todayCount: 0,
  };
}

/**
 * Applies a completed practice session to aggregate stats using the
 * student's local calendar date for daily streak continuity.
 */
export function applySessionToStats(
  stats: UserStats,
  sessionTotal: number,
  sessionCorrect: number,
  now: Date = new Date(),
): UserStats {
  const today = getLocalDateString(now);
  const yesterday = getYesterdayLocalDateString(now);
  const safeTotal = Math.max(0, sessionTotal);
  const safeCorrect = Math.max(0, Math.min(safeTotal, sessionCorrect));
  const safeIncorrect = safeTotal - safeCorrect;

  const baseTodayCount = stats.lastActiveDate === today ? stats.todayCount : 0;
  const newTodayCount = baseTodayCount + safeTotal;

  let newStreak = stats.currentStreak;
  if (stats.lastActiveDate === today) {
    newStreak = stats.currentStreak > 0 ? stats.currentStreak : 1;
  } else if (stats.lastActiveDate === yesterday && stats.currentStreak > 0) {
    newStreak = stats.currentStreak + 1;
  } else {
    newStreak = 1;
  }

  return {
    ...stats,
    totalAnswered: stats.totalAnswered + safeTotal,
    totalCorrect: stats.totalCorrect + safeCorrect,
    totalIncorrect: stats.totalIncorrect + safeIncorrect,
    todayCount: newTodayCount,
    currentStreak: newStreak,
    bestStreak: Math.max(stats.bestStreak, newStreak),
    lastActiveDate: today,
  };
}

export interface AnswerDetails {
  questionType: 'sentence-completion' | 'words-in-context';
  questionText: string;
  userAnswer: string;
  correctAnswer: string;
  /** Glossary word behind the choice the student picked */
  chosenWord?: string;
  /** Which of the word's sentences was shown, so the next review uses another */
  sentenceIndex?: number;
}

function addConfusion(
  confusions: Record<string, number> | undefined,
  chosenWord: string,
): Record<string, number> {
  const key = chosenWord.toLowerCase();
  const next = { ...(confusions || {}), [key]: (confusions?.[key] || 0) + 1 };
  const entries = Object.entries(next);
  if (entries.length <= MAX_CONFUSIONS) return next;
  // Keep the newest mix-up plus the most frequent others
  const others = entries.filter(([k]) => k !== key).sort((x, y) => y[1] - x[1]);
  return Object.fromEntries([[key, next[key]], ...others.slice(0, MAX_CONFUSIONS - 1)]);
}

/**
 * Update a word after an answer.
 *
 * Wrong: back to "learning", progress toward mastery resets, the word gets harder
 * (lower ease, so shorter gaps from now on) and returns next session. If it had been
 * answered correctly before, that counts as forgetting it.
 *
 * Correct and due: moves one step forward and the gap grows. The third spaced success
 * is mastery; later successes are retention checks with ever longer gaps.
 *
 * Correct but early: counted as practice only. Nothing advances, because repeating a
 * word minutes later doesn't show it will be remembered.
 */
export function recordAnswer(
  current: WordProgress | undefined,
  wordId: string,
  isCorrect: boolean,
  details?: AnswerDetails,
  now: number = Date.now(),
): WordProgress {
  const existing: WordProgress = current || {
    wordId,
    status: 'unseen',
    timesTested: 0,
    timesCorrect: 0,
    timesIncorrect: 0,
    consecutiveCorrect: 0,
  };
  const ease = existing.ease ?? DEFAULT_EASE;
  const answered: WordProgress = {
    ...existing,
    timesTested: existing.timesTested + 1,
    lastTestedAt: now,
    ...(details?.sentenceIndex !== undefined ? { lastSentenceIndex: details.sentenceIndex } : {}),
  };

  if (!isCorrect) {
    const forgot = existing.consecutiveCorrect > 0;
    return {
      ...answered,
      status: 'learning',
      timesIncorrect: existing.timesIncorrect + 1,
      consecutiveCorrect: 0,
      ease: Math.max(MIN_EASE, roundEase(ease - EASE_LOSS)),
      intervalDays: 0,
      nextReviewAt: now,
      retentionPasses: 0,
      ...(forgot ? { lapses: (existing.lapses || 0) + 1, recovering: true } : {}),
      ...(details?.chosenWord
        ? { confusions: addConfusion(existing.confusions, details.chosenWord) }
        : {}),
      lastErrorContext: details
        ? {
            questionType: details.questionType,
            questionText: details.questionText,
            userAnswer: details.userAnswer,
            correctAnswer: details.correctAnswer,
            timestamp: now,
          }
        : existing.lastErrorContext,
    };
  }

  const timesCorrect = existing.timesCorrect + 1;
  if (existing.consecutiveCorrect > 0 && !isDue(existing, now)) {
    return { ...answered, timesCorrect };
  }

  const wasMastered = existing.status === 'mastered';
  const successes = existing.consecutiveCorrect + 1;
  const newEase = Math.min(MAX_EASE, roundEase(ease + EASE_GAIN));
  const previousInterval = existing.intervalDays ?? (wasMastered ? LEARNING_STEPS_DAYS[2] : 0);
  const intervalDays = getNextIntervalDays(successes, newEase, previousInterval);
  // The 2nd success in a row comes at least a day after the 1st: the word was truly remembered
  const recovered = Boolean(existing.recovering) && successes >= 2;

  return {
    ...answered,
    status: successes >= MASTERY_CONSECUTIVE_REQUIRED ? 'mastered' : 'reviewing',
    timesCorrect,
    consecutiveCorrect: successes,
    ease: newEase,
    intervalDays,
    nextReviewAt: getReviewDay(now, intervalDays),
    ...(wasMastered ? { retentionPasses: (existing.retentionPasses || 0) + 1 } : {}),
    ...(recovered ? { recoveries: (existing.recoveries || 0) + 1, recovering: false } : {}),
  };
}

function roundEase(value: number): number {
  return Math.round(value * 100) / 100;
}

export type AnswerOutcome =
  | 'mastered'
  | 'retained'
  | 'recovered'
  | 'advanced'
  | 'practiced-early'
  | 'forgotten'
  | 'missed';

/** What an answer meant for the student's memory of the word (for feedback and analytics). */
export function getAnswerOutcome(
  before: WordProgress | undefined,
  after: WordProgress,
  isCorrect: boolean,
): AnswerOutcome {
  if (!isCorrect) return (after.lapses || 0) > (before?.lapses || 0) ? 'forgotten' : 'missed';
  if (before && after.consecutiveCorrect === before.consecutiveCorrect) return 'practiced-early';
  if (before?.status === 'mastered') return 'retained';
  if (after.status === 'mastered') return 'mastered';
  return (after.recoveries || 0) > (before?.recoveries || 0) ? 'recovered' : 'advanced';
}

/** "today", "tomorrow", "in 6 days", "in 3 months" */
export function describeNextReview(p: WordProgress, now: number = Date.now()): string {
  const due = getDueAt(p);
  if (due <= now) return 'today';
  const today = getReviewDay(now, 0);
  const days = Math.max(1, Math.round((due - today) / 86_400_000));
  if (days === 1) return 'tomorrow';
  if (days < 60) return `in ${days} days`;
  return `in ${Math.round(days / 30)} months`;
}

/** The wrong answer this student picks most often for a word, if they've picked it at least twice. */
export function getTopConfusion(p: WordProgress | undefined): string | null {
  const top = Object.entries(p?.confusions || {}).sort((a, b) => b[1] - a[1])[0];
  return top && top[1] >= 2 ? top[0] : null;
}

export interface MemoryMetrics {
  dueReviews: number;
  dueRetentionChecks: number;
  dueWithinWeek: number;
  lapses: number;
  recoveries: number;
  /** Words forgotten and not yet recovered */
  recovering: number;
}

/** Forgetting, recovery and upcoming reviews across all words, for the dashboard. */
export function calculateMemoryMetrics(
  progressMap: Record<string, WordProgress>,
  now: number = Date.now(),
): MemoryMetrics {
  const m: MemoryMetrics = {
    dueReviews: 0,
    dueRetentionChecks: 0,
    dueWithinWeek: 0,
    lapses: 0,
    recoveries: 0,
    recovering: 0,
  };
  const weekEnd = getReviewDay(now, 7);
  for (const p of Object.values(progressMap)) {
    if (!p) continue;
    m.lapses += p.lapses || 0;
    m.recoveries += p.recoveries || 0;
    if (p.recovering) m.recovering += 1;
    if (p.status === 'unseen') continue;
    if (isDue(p, now)) {
      if (p.status === 'mastered') m.dueRetentionChecks += 1;
      else m.dueReviews += 1;
    } else if (getDueAt(p) <= weekEnd) {
      m.dueWithinWeek += 1;
    }
  }
  return m;
}

/**
 * Choose the next sentence for a word. Starts at random, then cycles, so three
 * reviews in a row always use three different sentences.
 */
export function getNextSentenceIndex(availableSentencesCount: number, lastIndex?: number): number {
  if (availableSentencesCount <= 1) return 0;
  if (lastIndex === undefined || lastIndex === null) {
    return Math.floor(Math.random() * availableSentencesCount);
  }
  return (lastIndex + 1) % availableSentencesCount;
}

/**
 * Pick the words for a session, in this order:
 * 1. Missed words (most-missed first)
 * 2. Words whose review is due (most overdue first, relative to their gap)
 * 3. Mastered words due for a retention check: about one question in five is kept for them
 * 4. New words
 * 5. Only if there is nothing else: more retention checks, then words not due yet
 * Mastered words that aren't due stay out unless `includeMastered` is set.
 */
export function selectNextWordsQueue(
  allWords: VocabWord[],
  progressMap: Record<string, WordProgress>,
  count: number = 10,
  options: {
    tier?: 'all' | 'high' | 'medium' | 'hard';
    onlyIncorrect?: boolean;
    includeMastered?: boolean;
    now?: number;
  } = {},
): VocabWord[] {
  const now = options.now ?? Date.now();
  const pool =
    options.tier && options.tier !== 'all'
      ? allWords.filter((w) => w.tier === options.tier)
      : allWords;

  if (options.onlyIncorrect) {
    return pool
      .filter((w) => {
        const p = progressMap[w.id];
        return p && p.status !== 'mastered' && (p.status === 'learning' || p.timesIncorrect > 0);
      })
      .sort(
        (a, b) =>
          (progressMap[b.id]?.timesIncorrect || 0) - (progressMap[a.id]?.timesIncorrect || 0),
      )
      .slice(0, count);
  }

  type Ranked = { word: VocabWord; rank: number };
  const missed: Ranked[] = [];
  const dueReviews: Ranked[] = [];
  const dueChecks: Ranked[] = [];
  const unseen: Ranked[] = [];
  const notDue: Ranked[] = [];
  const notDueMastered: Ranked[] = [];

  for (const word of pool) {
    const p = progressMap[word.id];
    const jitter = Math.random();
    if (!p || p.status === 'unseen') {
      unseen.push({ word, rank: jitter });
    } else if (p.status === 'learning') {
      missed.push({ word, rank: p.timesIncorrect + jitter * 0.5 });
    } else if (isDue(p, now)) {
      const gapMs = Math.max(1, p.intervalDays || 1) * 86_400_000;
      const overdue = (now - getDueAt(p)) / gapMs;
      (p.status === 'mastered' ? dueChecks : dueReviews).push({
        word,
        rank: overdue + jitter * 0.1,
      });
    } else {
      // Soonest due first
      (p.status === 'mastered' ? notDueMastered : notDue).push({ word, rank: -getDueAt(p) });
    }
  }
  for (const group of [missed, dueReviews, dueChecks, unseen, notDue, notDueMastered]) {
    group.sort((a, b) => b.rank - a.rank);
  }

  const reserved = Math.min(dueChecks.length, Math.floor(count * RETENTION_CHECK_SHARE));
  const urgent = [...missed, ...dueReviews].slice(0, count - reserved);
  return [
    ...urgent,
    ...dueChecks.slice(0, reserved),
    ...unseen,
    ...dueChecks.slice(reserved),
    ...notDue,
    ...(options.includeMastered ? notDueMastered : []),
  ]
    .slice(0, count)
    .map((r) => r.word);
}

/**
 * Calculates overall mastery stats for the dashboard
 */
export function calculateDashboardMetrics(
  allWords: VocabWord[],
  progressMap: Record<string, WordProgress>,
) {
  const total = allWords.length;
  let masteredCount = 0;
  let reviewingCount = 0;
  let learningCount = 0;
  let unseenCount = 0;
  let incorrectSavedCount = 0;

  const tierMetrics = {
    high: { total: 0, mastered: 0, learning: 0 },
    medium: { total: 0, mastered: 0, learning: 0 },
    hard: { total: 0, mastered: 0, learning: 0 },
  };

  for (const word of allWords) {
    const tier = word.tier;
    tierMetrics[tier].total++;

    const p = progressMap[word.id];
    if (!p || p.status === 'unseen') {
      unseenCount++;
    } else if (p.status === 'mastered') {
      masteredCount++;
      tierMetrics[tier].mastered++;
    } else if (p.status === 'reviewing') {
      reviewingCount++;
    } else if (p.status === 'learning') {
      learningCount++;
      tierMetrics[tier].learning++;
    }

    if (p && p.timesIncorrect > 0 && p.status !== 'mastered') {
      incorrectSavedCount++;
    }
  }

  const overallMasteryPercent = total > 0 ? Math.round((masteredCount / total) * 100) : 0;
  const inProgressCount = reviewingCount + learningCount;

  return {
    totalWords: total,
    masteredCount,
    reviewingCount,
    learningCount,
    unseenCount,
    incorrectSavedCount,
    inProgressCount,
    overallMasteryPercent,
    tierMetrics,
  };
}
