import { CLIENT_ONBOARDING_STEPS, type OnboardingFormData } from '@/types/client';

export interface OnboardingDraft {
  data: Partial<OnboardingFormData>;
  currentStep: string;
}

const FIRST_STEP = CLIENT_ONBOARDING_STEPS[0].id;

// Steps whose data is a list, and the key the list lives under.
const LIST_KEYS: Record<string, string> = {
  leadership: 'contacts',
  team: 'members',
  services: 'services',
  clients: 'clients',
  competitors: 'competitors',
};

// Free-text answers that sit beside a step's list.
const TEXT_KEYS: Record<string, string> = {
  team: 'direct_reports',
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reduce untrusted or stale input to a draft the wizard can render: known
 * sections only, lists that are really lists, and a step that still exists.
 */
export function sanitizeDraft(data: unknown, currentStep: unknown): OnboardingDraft {
  const source = isObject(data) ? data : {};
  const clean: Record<string, unknown> = {};

  for (const { id } of CLIENT_ONBOARDING_STEPS) {
    if (id === 'review') continue;
    const section = source[id];
    if (!isObject(section)) continue;
    const listKey = LIST_KEYS[id];
    if (listKey) {
      const list = section[listKey];
      if (!Array.isArray(list)) continue;
      const textKey = TEXT_KEYS[id];
      const text = textKey ? section[textKey] : undefined;
      clean[id] = {
        [listKey]: list.filter(isObject),
        ...(typeof text === 'string' ? { [textKey]: text } : {}),
      };
    } else {
      clean[id] = section;
    }
  }

  // Company name is the one field submit can't do without, so never resume past it.
  const company = clean.company as { company_name?: unknown } | undefined;
  const hasCompany = typeof company?.company_name === 'string' && company.company_name.trim() !== '';
  const knownStep = CLIENT_ONBOARDING_STEPS.some((s) => s.id === currentStep);

  return {
    data: clean as Partial<OnboardingFormData>,
    currentStep: hasCompany && knownStep ? (currentStep as string) : FIRST_STEP,
  };
}
