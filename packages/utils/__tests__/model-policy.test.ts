import { describe, expect, it } from 'vitest';
import { anthropicThinkingOptions, openAIChatOptions, requireCompletionText, REPORT_MODEL, QUICK_MODEL, OPENAI_REPORT_MODEL, OPENAI_SAMPLE_MODEL } from '../model-policy';

describe('model migration request compatibility', () => {
  it('uses the report tier with adaptive thinking, not removed between_tools', () => {
    expect(anthropicThinkingOptions(REPORT_MODEL)).toEqual({ output_config: { effort: 'medium' } });
    expect(anthropicThinkingOptions(QUICK_MODEL)).toEqual({ thinking: { type: 'between_tools' } });
  });
  it('uses supported reasoning and completion limits rather than legacy sampling fields', () => {
    expect(openAIChatOptions(OPENAI_REPORT_MODEL, 1000)).toEqual({model:'gpt-6.2-sol',max_completion_tokens:4096,reasoning_effort:'low'});
    expect(openAIChatOptions(OPENAI_SAMPLE_MODEL, 1000)).toEqual({model:'gpt-6-luna',max_completion_tokens:1000,reasoning_effort:'none'});
  });
  it('preserves valid output and rejects empty, filtered, refused and truncated output', () => {
    expect(requireCompletionText({choices:[{finish_reason:'stop',message:{content:' Complete report '}}]})).toBe('Complete report');
    for (const data of [{}, {choices:[{message:{content:'  '}}]}, {choices:[{finish_reason:'length',message:{content:'partial'}}]}, {choices:[{finish_reason:'content_filter',message:{content:'partial'}}]}, {choices:[{message:{refusal:'no'}}]}]) {
      expect(() => requireCompletionText(data)).toThrow();
    }
  });
});
