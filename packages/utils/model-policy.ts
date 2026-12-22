/** Current models, with the report quality tier distinct from interactive work.
 * See docs/model-refresh-2026-12.md for migration and validation rationale.
 */
export const REPORT_MODEL = 'claude-opus-5-6' as const;
export const QUICK_MODEL = 'claude-sonnet-5-5' as const;
export const OPENAI_REPORT_MODEL = 'gpt-6.2-sol' as const;
export const OPENAI_SAMPLE_MODEL = 'gpt-6-luna' as const;
export const TRANSCRIPTION_MODEL = 'gpt-transcribe' as const;

export function openAIChatOptions(model: typeof OPENAI_REPORT_MODEL | typeof OPENAI_SAMPLE_MODEL, maxTokens: number) {
  // Sol rejects reasoning_effort:none; Luna supports it. Neither needs legacy
  // max_tokens or a custom temperature. Reserve headroom for reasoning tokens.
  return {
    model,
    max_completion_tokens: model === OPENAI_REPORT_MODEL ? Math.max(maxTokens, 4096) : maxTokens,
    reasoning_effort: model === OPENAI_REPORT_MODEL ? 'low' as const : 'none' as const,
  };
}

export function anthropicThinkingOptions(model: string) {
  // Opus 5.6 always uses adaptive thinking and rejects between_tools.
  return model === REPORT_MODEL
    ? { output_config: { effort: 'medium' as const } }
    : { thinking: { type: 'between_tools' as const } };
}

/** A non-success, refused, truncated, or empty output is never a usable report. */
export function requireCompletionText(data: unknown): string {
  const parsed = data as { choices?: Array<{finish_reason?: string | null; message?: {content?: string | null; refusal?: string | null} }> } | null;
  const choice = parsed?.choices?.[0];
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw new Error('Model declined this request; report was not saved.');
  if (choice?.finish_reason === 'length') throw new Error('Model output reached its limit; report was not saved.');
  const text = typeof choice?.message?.content === 'string' ? choice.message.content.trim() : '';
  if (!text) throw new Error('No content in AI response');
  return text;
}
