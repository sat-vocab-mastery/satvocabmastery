/**
 * Question-quality and memory events (consent-gated like all analytics).
 *
 * `distractor_result` is sent once per wrong choice shown, with picked = "yes"/"no",
 * so a choice's pick rate is simply its share of "yes". Near 0%: too obvious.
 * Picked more than the right answer: the question is probably ambiguous.
 */
import { loadFirebaseSdk } from './firebase.ts';
import { trackStudyEvent, type AnalyticsEventParams } from './analytics.ts';
import type { QuestionItem } from '../utils/questionGenerator.ts';
import type { AnswerOutcome, WordProgress } from '../utils/srsEngine.ts';

export function getDistractorEvents(
  question: QuestionItem,
  chosenOptionId: string | null,
): AnalyticsEventParams[] {
  // Running out of time says nothing about the choices
  if (!chosenOptionId) return [];
  return question.options
    .filter((o) => !o.isCorrect)
    .map((o) => ({
      target_word: question.word.word.toLowerCase(),
      distractor: o.word,
      picked: o.id === chosenOptionId ? 'yes' : 'no',
      question_type: question.type,
      sentence_number: question.sentenceIndex + 1,
    }));
}

export function trackAnswer(
  question: QuestionItem,
  chosenOptionId: string | null,
  outcome: AnswerOutcome,
  before: WordProgress | undefined,
): void {
  void loadFirebaseSdk().then((sdk) => {
    if (!sdk?.app) return;
    for (const params of getDistractorEvents(question, chosenOptionId)) {
      void trackStudyEvent(sdk.app, 'distractor_result', params);
    }
    void trackStudyEvent(sdk.app, 'review_result', {
      target_word: question.word.word.toLowerCase(),
      outcome,
      gap_days: before?.intervalDays ?? 0,
    });
  });
}
