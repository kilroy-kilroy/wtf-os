import { describe, expect, it } from 'vitest';
import { validateInstantAnalysis } from './instant-analysis';
const valid = { score: 7, summary: 'Summarized the offer', one_move: 'Ask a question', what_worked: ['Clear opening'], what_to_watch: [] };
describe('Instant Call Lab analysis', () => {
  it('retains valid scores and recommendations', () => expect(validateInstantAnalysis(valid)).toBe(valid));
  it('rejects incomplete or invented scores', () => {
    for (const score of [0, NaN, 4.5, 11, undefined]) expect(() => validateInstantAnalysis({...valid, score} as any)).toThrow();
    expect(() => validateInstantAnalysis({...valid, summary:' '})).toThrow();
  });
});
