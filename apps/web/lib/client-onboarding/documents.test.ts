import { describe, expect, it } from 'vitest';
import { buildTextDocuments, ORG_CHART_CATEGORY, PNL_CATEGORY } from './documents';

describe('buildTextDocuments', () => {
  it('makes one text document per typed answer', () => {
    const docs = buildTextDocuments('enr', 'usr', {
      financials: { revenue: 5, pnl_summary: ' Revenue 170k ' },
      team: { members: [], direct_reports: 'Sam: dev' },
    });
    expect(docs.map((d) => [d.category, d.content_body])).toEqual([
      [PNL_CATEGORY, 'Revenue 170k'],
      [ORG_CHART_CATEGORY, 'Sam: dev'],
    ]);
    expect(docs[0]).toMatchObject({ enrollment_id: 'enr', uploaded_by: 'usr', document_type: 'text' });
  });

  it('makes nothing for blank or missing answers', () => {
    expect(buildTextDocuments('enr', 'usr', {})).toEqual([]);
    expect(
      buildTextDocuments('enr', 'usr', { financials: { pnl_summary: '  ' }, team: { members: [] } })
    ).toEqual([]);
  });
});
