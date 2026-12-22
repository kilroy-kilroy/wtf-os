import type { CallLabInstantResponse } from '@repo/prompts';

/** Never present a fabricated middle score or an empty analysis as success. */
export function validateInstantAnalysis(result: CallLabInstantResponse): CallLabInstantResponse {
  if (!result || !Number.isInteger(result.score) || result.score < 1 || result.score > 10 ||
      typeof result.summary !== 'string' || !result.summary.trim() ||
      typeof result.one_move !== 'string' || !result.one_move.trim() ||
      !Array.isArray(result.what_worked) || !Array.isArray(result.what_to_watch)) {
    throw new Error('Pitch analysis was incomplete; please try again.');
  }
  return result;
}
