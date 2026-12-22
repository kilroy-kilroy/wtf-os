export const AI_VISIBILITY_PROVIDERS = ['claude', 'chatgpt', 'perplexity'] as const;

type ProviderCheck = { available?: boolean; agencyMentioned?: boolean };
type Awareness = Partial<Record<typeof AI_VISIBILITY_PROVIDERS[number], ProviderCheck>>;

/**
 * A failed/unavailable check is missing evidence, not a negative result.
 * Use observed provider samples rather than an aggregate that may be stale.
 */
export function getAIVisibilitySample(awareness: Awareness | null | undefined) {
  const checked = AI_VISIBILITY_PROVIDERS.filter(provider => {
    const check = awareness?.[provider];
    return check?.available === true && typeof check.agencyMentioned === 'boolean';
  });
  const mentioned = checked.filter(provider => awareness?.[provider]?.agencyMentioned === true);
  return {
    checked: checked.length,
    mentioned: mentioned.length,
    percent: checked.length ? Math.round(100 * mentioned.length / checked.length) : null,
  };
}

export function aiVisibilityProviderLabel(provider: typeof AI_VISIBILITY_PROVIDERS[number], source?: string) {
  if (provider === 'chatgpt') {
    if (source === 'openai-api') return 'OpenAI API sample';
    if (source === 'mixed') return 'ChatGPT + OpenAI API samples';
    return 'ChatGPT sample';
  }
  return provider === 'claude' ? 'Claude sample' : 'Perplexity sample';
}
