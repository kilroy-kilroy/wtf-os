import { authorizeLab } from '@/lib/labs/access';
import { redirect, notFound } from 'next/navigation';
import { requireAdmin } from '@/lib/contracts/require-admin';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import Link from 'next/link';
import { ConsolePanel, ConsoleHeading, ConsoleMarkdownRenderer } from '@/components/console';
import ReportEngagementFooter from '@/components/ReportEngagementFooter';

interface DiscoveryBrief {
  id: string;
  lead_email: string;
  lead_name: string | null;
  lead_company: string | null;
  version: string;
  what_you_sell: string;
  target_company: string;
  target_contact_name: string | null;
  target_contact_title: string | null;
  target_company_url: string | null;
  markdown_response: string | null;
  metadata: Record<string, unknown> | null;
  created_at: string;
}

export default async function DiscoveryReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ admin?: string; access_token?: string }>;
}) {
  const { id } = await params;
  const { admin, access_token } = await searchParams;

  let report: DiscoveryBrief | null = null;

  // Admin bypass: validate cookie against env var
  if (admin === '1') {
    if (await requireAdmin()) {
      const adminSupabase = getSupabaseServerClient();
      const { data } = await (adminSupabase as any)
        .from('discovery_briefs')
        .select('*')
        .eq('id', id)
        .single();
      if (data) report = data;
    }
  }

  // IDs locate reports; only ownership or an expiring capability grants access.
  if (!report) {
    const supabase = getSupabaseServerClient();
    const { data } = await (supabase as any)
      .from('discovery_briefs')
      .select('*')
      .eq('id', id)
      .single();
    if (data) {
      try { await authorizeLab('discovery', id, (data as any).user_id, access_token); report = data as DiscoveryBrief; } catch { notFound(); }
    }
  }

  if (!report) {
    notFound();
  }

  // Reports are accessible by owner or via direct link (lead magnet flow)

  const isPro = report.version === 'pro';
  const hasReport = Boolean(report.markdown_response?.trim());
  const createdDate = new Date(report.created_at).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });

  return (
    <div className="min-h-screen bg-black py-12 px-4 font-poppins">
      <div className="max-w-4xl mx-auto">
        {/* Action Buttons */}
        <div className="flex gap-4 justify-between mb-6">
          <Link
            href="/discovery-lab"
            className="font-anton text-sm uppercase border border-[#333] text-[#B3B3B3] px-4 py-2 rounded hover:border-[#FFDE59] hover:text-[#FFDE59] transition"
          >
            ← NEW RESEARCH
          </Link>
          {isPro ? (
            <Link
              href="/discovery-lab-pro"
              className="font-anton text-sm uppercase bg-[#FFDE59] text-black px-4 py-2 rounded hover:bg-[#E5C94F] transition"
            >
              DISCOVERY LAB PRO
            </Link>
          ) : (
            <Link
              href="/discovery-lab-pro?utm_source=report"
              className="font-anton text-sm uppercase bg-[#E51B23] text-white px-4 py-2 rounded hover:bg-[#C41820] transition"
            >
              UPGRADE TO PRO
            </Link>
          )}
        </div>

        {/* Report Header */}
        <ConsolePanel className="mb-6">
          <div className="flex flex-col sm:flex-row gap-4 items-start justify-between">
            <div>
              <ConsoleHeading level={1} variant="yellow">
                DISCOVERY LAB {isPro && <span className="text-[#E51B23]">PRO</span>}
              </ConsoleHeading>
              <p className="text-[#666] text-sm mt-1">{createdDate}</p>
            </div>
            <div className="sm:text-right break-words min-w-0">
              <p className="text-[#FFDE59] font-anton text-lg uppercase tracking-wide">
                {report.target_company}
              </p>
              {report.target_contact_name && (
                <p className="text-[#B3B3B3]">
                  {report.target_contact_name}
                  {report.target_contact_title && (
                    <span className="text-[#666]"> - {report.target_contact_title}</span>
                  )}
                </p>
              )}
            </div>
          </div>
        </ConsolePanel>

        {/* Report Content */}
        <ConsolePanel>
          {hasReport && report.markdown_response ? (
            <ConsoleMarkdownRenderer content={report.markdown_response} />
          ) : (
            <div className="text-center py-12">
              <p className="text-white font-semibold">This report has no saved analysis.</p>
              <p className="text-[#B3B3B3] text-sm mt-2">Return to Discovery Lab to generate a new call guide.</p>
              <Link href={isPro ? '/discovery-lab-pro/create' : '/discovery-lab'} className="inline-block mt-5 text-[#FFDE59] underline">
                Start new research
              </Link>
            </div>
          )}
        </ConsolePanel>

        {/* Upgrade CTA for Lite reports */}
        {!isPro && hasReport && (
          <div className="mt-8 bg-[#111] border-2 border-[#E51B23] rounded-lg p-8">
            <div className="text-center mb-6">
              <h2 className="font-anton text-2xl text-[#FFDE59] uppercase tracking-wide mb-2">
                Discovery Lab showed you the basics.
              </h2>
              <h3 className="font-anton text-xl text-white uppercase tracking-wide">
                Discovery Lab Pro shows you how to win.
              </h3>
            </div>

            <div className="grid md:grid-cols-2 gap-4 mb-6 text-sm">
              <div className="space-y-2 text-[#B3B3B3]">
                <div>→ <span className="text-white">Stakeholder Map:</span> Every decision-maker and their priorities</div>
                <div>→ <span className="text-white">Competitive Intel:</span> What they&apos;re using now and why they might switch</div>
                <div>→ <span className="text-white">Objection Predictions:</span> What they&apos;ll push back on and how to handle it</div>
              </div>
              <div className="space-y-2 text-[#B3B3B3]">
                <div>→ <span className="text-white">Custom Talk Tracks:</span> Word-for-word scripts for this specific prospect</div>
                <div>→ <span className="text-white">Trigger Events:</span> The moments that make them ready to buy</div>
                <div>→ <span className="text-white">Deal Strategy:</span> The path from first call to closed-won</div>
              </div>
            </div>

            <div className="text-center">
              <Link
                href="/discovery-lab-pro?utm_source=report"
                className="inline-block bg-[#E51B23] text-white px-8 py-4 font-anton text-lg tracking-wider hover:bg-[#C41820] transition-colors"
              >
                Unlock Pro Intelligence →
              </Link>
            </div>
          </div>
        )}

        {/* Footer */}
        <div className="mt-8 text-center text-[#666] text-sm">
          <p>Report generated by Discovery Lab • timkilroy.com</p>
        </div>

        {/* AI accuracy disclaimer */}
        <div className="mt-6 text-[10px] text-[#666] max-w-3xl mx-auto leading-relaxed">
          <p className="uppercase font-bold mb-1">Disclaimer</p>
          <p>
            This report is generated by Artificial Intelligence (the Discovery Lab research engine) and is intended for
            informational and sales-preparation purposes only. The insights are assembled from public data and automated
            research, which can be incomplete or incorrect. Verify key facts &mdash; such as a person&apos;s role,
            company details, revenue, and any specific claims &mdash; before relying on them in a conversation. KLRY, LLC
            makes no warranties regarding the completeness or accuracy of this analysis.
          </p>
        </div>

        <ReportEngagementFooter
          currentTool="discovery"
          email={null}
          reportId={id}
          reportUrl={`/discovery-lab/report/${id}`}
        />
      </div>
    </div>
  );
}
