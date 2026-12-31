import { describe, expect, it } from 'vitest';
import { sanitizeDraft } from './draft';

const company = { company_name: 'Acme' };

describe('sanitizeDraft', () => {
  it('round-trips a real draft, including half-finished rows', () => {
    const data = { company, team: { members: [{ name: '', role: 'Other' }] }, financials: { revenue: 5 } };
    expect(sanitizeDraft(data, 'financials')).toEqual({ data, currentStep: 'financials' });
  });

  it('keeps the typed P&L and team list', () => {
    const data = {
      company,
      team: { members: [], direct_reports: 'Sam: dev' },
      financials: { pnl_summary: 'Revenue 170k' },
    };
    expect(sanitizeDraft(data, 'review').data).toEqual(data);
    expect(sanitizeDraft({ company, team: { members: [], direct_reports: 4 } }, 'team').data.team).toEqual({ members: [] });
  });

  it('starts at the beginning for junk input', () => {
    for (const junk of [null, undefined, 'x', [], 4]) {
      expect(sanitizeDraft(junk, junk)).toEqual({ data: {}, currentStep: 'company' });
    }
  });

  it('drops unknown sections and malformed lists', () => {
    const { data } = sanitizeDraft(
      { company, evil: { a: 1 }, review: {}, team: { members: 'nope' }, clients: { clients: [null, { client_name: 'B' }] } },
      'team'
    );
    expect(data).toEqual({ company, clients: { clients: [{ client_name: 'B' }] } });
  });

  it('does not resume past company basics without a company name, or on an unknown step', () => {
    expect(sanitizeDraft({ company: { company_name: ' ' } }, 'review').currentStep).toBe('company');
    expect(sanitizeDraft({ company }, 'retired-step').currentStep).toBe('company');
  });
});
