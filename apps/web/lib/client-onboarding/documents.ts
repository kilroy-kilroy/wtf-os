import type { OnboardingFormData } from '@/types/client';

/** client_documents categories for files and typed answers from the intake form. */
export const ONBOARDING_DOC_PREFIX = 'onboarding:';
export const PNL_CATEGORY = `${ONBOARDING_DOC_PREFIX}pnl`;
export const ORG_CHART_CATEGORY = `${ONBOARDING_DOC_PREFIX}org-chart`;

/**
 * The P&L and org chart can be uploaded or typed. Uploads already land in
 * client_documents, so typed answers go there too and show up in the same list.
 */
export function buildTextDocuments(
  enrollmentId: string,
  userId: string,
  data: Partial<OnboardingFormData>
) {
  return [
    { title: 'P&L (typed in intake form)', category: PNL_CATEGORY, text: data.financials?.pnl_summary },
    { title: 'Team and responsibilities (typed in intake form)', category: ORG_CHART_CATEGORY, text: data.team?.direct_reports },
  ]
    .filter(({ text }) => typeof text === 'string' && text.trim() !== '')
    .map(({ title, category, text }) => ({
      enrollment_id: enrollmentId,
      uploaded_by: userId,
      document_type: 'text',
      title,
      category,
      content_body: text!.trim(),
    }));
}
