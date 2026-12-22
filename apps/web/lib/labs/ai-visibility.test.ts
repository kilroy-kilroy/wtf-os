import { describe, it, expect } from 'vitest';
import { getAIVisibilitySample, aiVisibilityProviderLabel } from './ai-visibility';

describe('observed AI visibility samples', () => {
  it('reports unavailable checks as unmeasured, not a zero score', () => {
    expect(getAIVisibilitySample(undefined)).toEqual({ checked: 0, mentioned: 0, percent: null });
    expect(getAIVisibilitySample({ claude: { available: false, agencyMentioned: false } })).toEqual({ checked: 0, mentioned: 0, percent: null });
    expect(getAIVisibilitySample({ chatgpt: { available: true } })).toEqual({ checked: 0, mentioned: 0, percent: null });
  });
  it('uses only actual observations in the denominator', () => {
    expect(getAIVisibilitySample({ claude: { available: true, agencyMentioned: true }, chatgpt: { available: false, agencyMentioned: false } })).toEqual({ checked: 1, mentioned: 1, percent: 100 });
    expect(getAIVisibilitySample({ claude: { available: true, agencyMentioned: false } })).toEqual({ checked: 1, mentioned: 0, percent: 0 });
  });
});

it('distinguishes API fallback from ChatGPT observations', () => {
  expect(aiVisibilityProviderLabel('chatgpt', 'openai-api')).toBe('OpenAI API sample');
  expect(aiVisibilityProviderLabel('chatgpt', 'mixed')).toBe('ChatGPT + OpenAI API samples');
  expect(aiVisibilityProviderLabel('chatgpt')).toBe('ChatGPT sample');
});
