import type { DiscoverySummary } from '../copper-discovery';

export function parseDiscoverySummary(text: string): DiscoverySummary {
  const brief = text.match(/^\s*DISCOVERY BRIEF:\s*([\s\S]*?)^\s*KEY CONTACTS:/mi)?.[1]?.trim();
  const keyContacts = text.match(/^\s*KEY CONTACTS:\s*([\s\S]*?)^\s*CONVERSATION STARTERS:/mi)?.[1]?.trim();
  const conversationStarters = text.match(/^\s*CONVERSATION STARTERS:\s*([\s\S]*)$/mi)?.[1]?.trim();
  if (!brief || !keyContacts || !conversationStarters) {
    throw new Error('Discovery summary is missing one or more required sections');
  }
  if (brief.length > 400 || keyContacts.length > 400 || conversationStarters.length > 500) {
    throw new Error('Discovery summary exceeds CRM field limits');
  }
  return { brief, keyContacts, conversationStarters };
}

/** Keep the full report useful even if both summary models fail; never present a placeholder as personalized analysis. */
export async function buildDiscoverySummary(
  generate: (useFallback: boolean) => Promise<string>,
  companyName: string,
  contactName: string | null,
): Promise<DiscoverySummary> {
  for (const useFallback of [false, true]) {
    try {
      return parseDiscoverySummary(await generate(useFallback));
    } catch (err) {
      console.warn('[DiscoveryAgent] Summary attempt failed:', err instanceof Error ? err.message : 'Unknown');
    }
  }
  return {
    brief: `Summary unavailable for ${companyName}. Read the full research report.`,
    keyContacts: contactName ? `Primary contact: ${contactName}. See full report for analysis.` : 'Summary unavailable. See full report for contact analysis.',
    conversationStarters: 'Personalized summary unavailable. See the full report for talking points.',
  };
}
