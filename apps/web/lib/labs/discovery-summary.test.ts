import { describe, expect, it, vi } from 'vitest';
import { buildDiscoverySummary, parseDiscoverySummary } from './discovery-summary';

const full = 'DISCOVERY BRIEF:\nExample Studio sells design retainers. Proposal revisions are the priority.\n\nKEY CONTACTS:\nJo is the operations lead. Confirm who approves scope.\n\nCONVERSATION STARTERS:\n- Where do revisions begin?\n- Who approves scope before price?\n- What would reduce revision work?';
describe('Discovery summary', () => {
  it('preserves all three real sections', () => {
    const result = parseDiscoverySummary(full);
    expect(result.brief).toContain('design retainers');
    expect(result.keyContacts).toContain('Jo');
    expect(result.conversationStarters).toContain('approves scope');
  });
  it('falls back when the primary errors or misses a section', async () => {
    const gen = vi.fn().mockRejectedValueOnce(new Error('model unavailable')).mockResolvedValueOnce(full);
    expect((await buildDiscoverySummary(gen, 'Example', 'Jo')).brief).toContain('Proposal revisions');
    expect(gen.mock.calls).toEqual([[false], [true]]);
    const malformed = vi.fn().mockResolvedValueOnce('DISCOVERY BRIEF:\nPartial').mockResolvedValueOnce(full);
    expect((await buildDiscoverySummary(malformed, 'Example', 'Jo')).keyContacts).toContain('Jo');
  });
  it('does not pretend to have analysis if both providers fail', async () => {
    expect((await buildDiscoverySummary(async () => '', 'Example', 'Jo')).conversationStarters).toContain('unavailable');
  });
});
