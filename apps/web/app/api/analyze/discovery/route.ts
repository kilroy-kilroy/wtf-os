import { researchPublicWebsite } from '@repo/utils/research';
import { collectResearch, type ResearchEvidence } from '@repo/utils/research-context';
import { authorizeLab, grantGuest, reportLink, labUser, requirePro, readLabJson, limitLab, labFailure, LabError } from '@/lib/labs/access';
export const maxDuration = 300; // 5 minutes - research chain (240s) + Claude analysis

import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { createServerClient } from '@repo/db/client';
import { runModel, retryWithBackoff } from '@repo/utils';
import { enrichContactWithInstantly, fetchCompanyNews, runV2DiscoveryResearch, BRIGHTDATA_AUTH_FAILED_PREFIX, type V2ResearchResult } from '@repo/utils/research';
import {
  DISCOVERY_LAB_LITE_SYSTEM,
  DISCOVERY_LAB_LITE_USER,
  DISCOVERY_LAB_PRO_SYSTEM,
  DISCOVERY_LAB_PRO_USER,
  parseDiscoveryMetadata,
  type DiscoveryLabPromptParams,
} from '@repo/prompts';
import { onDiscoveryReportGenerated } from '@/lib/loops';
import { addDiscoveryLabSubscriber } from '@/lib/beehiiv';
import { copperSyncLead, PRO_ACV, COPPER_STAGES } from '@/lib/copper';
import { getArchetypeForLoops } from '@/lib/growth-quadrant';
import { alertReportGenerated, alertBrightDataAuthExpired } from '@/lib/slack';
import { emitAssessmentEvent } from '@/lib/timeline/emit-assessment';

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const runLabModel: typeof runModel = (tool,system,user,options) => {
    const remaining = 260_000 - (Date.now() - startTime);
    if (remaining < 5_000) throw new LabError(504, 'Analysis deadline reached. Please retry.');
    return runModel(tool,system,user,{...options,timeoutMs:Math.min(90_000,remaining)});
  };

  try {
    const body = await readLabJson(request, 30_000);
    if (!['lite','pro'].includes(body.version || 'lite')) throw new LabError(400, 'Invalid version.');
    for (const key of ['requestor_name','requestor_email','service_offered','target_company']) {
      if (typeof body[key] !== 'string' || !body[key].trim() || body[key].length > 5000) throw new LabError(400, `Invalid ${key}.`);
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.requestor_email)) throw new LabError(400, 'Invalid email.');
    const actor = body.version === 'pro' ? await requirePro('discovery') : await labUser();
    if (actor?.email) body.requestor_email = actor.email;
    await limitLab(request, 'discovery-analysis', actor?.id);

    // Validate required fields
    if (!body.requestor_name || !body.requestor_email || !body.service_offered || !body.target_company) {
      return NextResponse.json(
        {
          error: 'Missing required fields: requestor_name, requestor_email, service_offered, and target_company are required',
        },
        { status: 400 }
      );
    }

    const {
      requestor_name,
      requestor_email,
      requestor_company,
      requestor_website,
      service_offered,
      target_company,
      target_website,
      target_contact_name,
      target_contact_title,
      target_linkedin,
      target_icp,
      competitors,
      version = 'lite', // 'lite' or 'pro'
      send_email = false, // Whether to email the report to the user
    } = body;

    // Extract domain from website URL for API enrichment
    let domain: string | undefined;
    if (target_website) {
      try {
        const url = new URL(target_website.startsWith('http') ? target_website : `https://${target_website}`);
        domain = url.hostname.replace('www.', '');
      } catch {
        domain = target_website.replace('www.', '').split('/')[0];
      }
    }

    // For Pro v2: run 5-source research chain
    // For Lite: run lightweight enrichment (Instantly contact + Perplexity news)
    let v2Research: V2ResearchResult | null = null;
    let apolloCompany: V2ResearchResult['apollo_company'] = null;
    let apolloContact: V2ResearchResult['apollo_contact'] = null;
    let newsData: Awaited<ReturnType<typeof fetchCompanyNews>> = { recent_news: [], funding_info: null, raw_response: '' };

    let evidence: ResearchEvidence[] = [];
    if (version === 'pro') {
      // V2: Run full 5-source research chain (parallel)
      if (!process.env.BRIGHT_DATA_API) {
        console.error('[Discovery:Pro] BRIGHT_DATA_API env var is NOT set - LinkedIn and SERP sources will be unavailable. Add BRIGHT_DATA_API to your environment variables.');
      }
      console.log('Running v2 research chain for:', { target_company, domain, target_contact_name, target_linkedin, hasBrightDataKey: !!process.env.BRIGHT_DATA_API });
      const collected = await collectResearch(() => runV2DiscoveryResearch({
        requestor_name,
        requestor_company,
        requestor_website,
        service_offered,
        target_company,
        target_website,
        target_contact: target_contact_name || '',
        target_title: target_contact_title,
        target_linkedin,
        target_icp,
        competitors,
      }));
      v2Research = collected.value; evidence = collected.evidence;

      // Use Apollo/Perplexity results from v2 chain
      apolloCompany = v2Research.apollo_company;
      apolloContact = v2Research.apollo_contact;
      if (v2Research.perplexity) {
        newsData = {
          recent_news: v2Research.perplexity.recent_news,
          funding_info: v2Research.perplexity.funding_info,
          raw_response: v2Research.perplexity.raw_response,
        };
      }

      console.log('V2 research results:', {
        hasPerplexity: !!v2Research.perplexity,
        hasCompanyDeepDive: !!v2Research.company_deep_dive,
        hasCompetitorResearch: !!v2Research.competitor_research,
        hasLinkedInProfile: !!v2Research.linkedin_profile,
        hasLinkedInPosts: !!v2Research.linkedin_posts,
        hasSerp: !!v2Research.google_serp,
        hasWebsiteTech: !!v2Research.website_tech,
        hasInstantlyContact: !!v2Research.apollo_contact,
        discoveredLinkedInUrl: v2Research.discovered_linkedin_url,
        errors: v2Research.errors,
      });

      const brightDataAuthError = v2Research.errors.find(e => e.includes(BRIGHTDATA_AUTH_FAILED_PREFIX));
      if (brightDataAuthError) {
        alertBrightDataAuthExpired(brightDataAuthError);
      }
    } else {
      // Lite: lightweight enrichment
      console.log('Fetching enriched data for:', { target_company, domain, target_contact_name });
      const collected = await collectResearch(() => Promise.all([
        domain && target_contact_name
          ? enrichContactWithInstantly(target_contact_name, domain).catch((e) => {
              console.warn('Instantly contact enrichment failed:', e.message);
              return null;
            })
          : Promise.resolve(null),
        fetchCompanyNews(target_company, domain).catch((e) => {
          console.warn('Perplexity news fetch failed:', e.message);
          return { recent_news: [] as any[], funding_info: null, raw_response: '' };
        }),
        target_website ? researchPublicWebsite(target_website) : Promise.resolve(null),
      ]));
      const results = collected.value; evidence = collected.evidence;
      apolloContact = results[0];
      newsData = results[1];

      console.log('Enrichment results:', {
        hasInstantlyContact: !!apolloContact,
        newsCount: newsData.recent_news.length,
        hasFunding: !!newsData.funding_info,
      });
    }

    // Prepare prompt parameters with enriched data
    const promptParams: DiscoveryLabPromptParams = {
      meeting_context: body.meeting_context,
      evidence_context: JSON.stringify({records:evidence.map(e=>({...e,content:e.content.slice(0,3500)})), errors:v2Research?.errors || [], generated_at:new Date().toISOString()}),
      requestor_name,
      requestor_email,
      requestor_company,
      requestor_website,
      service_offered,
      target_company,
      target_website,
      target_contact_name,
      target_contact_title,
      target_linkedin,
      target_icp,
      competitors,
      // Add enriched company data
      enriched_company: apolloCompany
        ? {
            industry: apolloCompany.industry,
            employee_count: apolloCompany.employee_count,
            founded_year: apolloCompany.founded_year,
            headquarters: apolloCompany.headquarters
              ? `${apolloCompany.headquarters.city}, ${apolloCompany.headquarters.state || apolloCompany.headquarters.country}`
              : undefined,
            description: apolloCompany.short_description || apolloCompany.description?.slice(0, 300),
            annual_revenue: apolloCompany.annual_revenue,
            total_funding: apolloCompany.total_funding,
            latest_funding_round: apolloCompany.latest_funding_round_type
              ? `${apolloCompany.latest_funding_round_type}${apolloCompany.latest_funding_round_date ? ` (${apolloCompany.latest_funding_round_date})` : ''}`
              : undefined,
            technologies: apolloCompany.technologies,
          }
        : undefined,
      // Add enriched contact data
      enriched_contact: apolloContact
        ? {
            title: apolloContact.title,
            linkedin_url: apolloContact.linkedin_url,
            seniority: apolloContact.seniority,
            employment_history: apolloContact.employment_history
              ?.slice(0, 3)
              .map((j) => `${j.title} at ${j.organization_name}`)
              .join(' → '),
          }
        : undefined,
      // Add news and funding
      recent_news: newsData.recent_news.length > 0 ? newsData.recent_news : undefined,
      funding_info: newsData.funding_info || undefined,
      // V2 research data (Pro only)
      v2_research: v2Research
        ? {
            perplexity_snapshot: v2Research.perplexity?.company_snapshot,
            industry_momentum: v2Research.perplexity?.industry_momentum,
            momentum_read: v2Research.perplexity?.momentum_read,
            job_postings: v2Research.job_postings || undefined,
            company_deep_dive: v2Research.company_deep_dive
              ? {
                  summary: v2Research.company_deep_dive.summary,
                  positioning: v2Research.company_deep_dive.positioning,
                  services: v2Research.company_deep_dive.services,
                  key_people: v2Research.company_deep_dive.key_people,
                  website_observations: v2Research.company_deep_dive.website_observations,
                  competitors: v2Research.company_deep_dive.competitors,
                }
              : undefined,
            competitor_research: v2Research.competitor_research
              ? {
                  competitors: v2Research.competitor_research.competitors,
                  market_landscape: v2Research.competitor_research.market_landscape,
                }
              : undefined,
            linkedin_profile: v2Research.linkedin_profile
              ? {
                  name: v2Research.linkedin_profile.name,
                  headline: v2Research.linkedin_profile.headline,
                  current_title: v2Research.linkedin_profile.current_title,
                  tenure_months: v2Research.linkedin_profile.tenure_months,
                  previous_roles: v2Research.linkedin_profile.previous_roles,
                  career_arc: v2Research.linkedin_profile.career_arc,
                  education: v2Research.linkedin_profile.education,
                  archetype: v2Research.linkedin_profile.archetype,
                }
              : undefined,
            discovered_linkedin_url: v2Research.discovered_linkedin_url || undefined,
            linkedin_posts: v2Research.linkedin_posts
              ? {
                  posts: v2Research.linkedin_posts.posts.map(p => ({
                    text: p.text,
                    date: p.date,
                    likes: p.likes,
                    comments: p.comments,
                  })),
                  post_count: v2Research.linkedin_posts.post_count,
                  avg_engagement: v2Research.linkedin_posts.avg_engagement,
                  top_topics: v2Research.linkedin_posts.top_topics,
                  tone: v2Research.linkedin_posts.tone,
                  last_post_date: v2Research.linkedin_posts.last_post_date,
                }
              : undefined,
            serp_results: v2Research.google_serp?.results.map(r => ({
              keyword: r.keyword,
              target_rank: r.target_rank,
              status: r.status,
              top_results: r.top_results.map(tr => ({
                position: tr.position,
                title: tr.title,
                domain: tr.domain,
              })),
            })),
            website_tech: v2Research.website_tech
              ? {
                  platform: v2Research.website_tech.platform,
                  built_by: v2Research.website_tech.built_by,
                  email_platform: v2Research.website_tech.email_platform,
                  chat_widget: v2Research.website_tech.chat_widget,
                  analytics: v2Research.website_tech.analytics,
                  other_tools: v2Research.website_tech.other_tools,
                }
              : undefined,
          }
        : undefined,
    };

    let usage: { input: number; output: number };
    let modelUsed: string;
    let markdownResponse: string;

    // Choose prompts based on version
    const systemPrompt = version === 'pro' ? DISCOVERY_LAB_PRO_SYSTEM : DISCOVERY_LAB_LITE_SYSTEM;
    const userPrompt =
      version === 'pro'
        ? DISCOVERY_LAB_PRO_USER(promptParams)
        : DISCOVERY_LAB_LITE_USER(promptParams);

    try {
      const response = await retryWithBackoff(async () => {
        return await runLabModel('discovery-lab-' + version, systemPrompt, userPrompt);
      });

      usage = response.usage;
      modelUsed = response.model ?? (version === 'pro' ? 'claude-opus-5-6' : 'claude-sonnet-5-5');
      markdownResponse = response.content;
    } catch (error) {
      console.error('Error running Claude analysis, trying GPT-6.2 Sol fallback:', error);

      // Try GPT-6.2 Sol as fallback
      try {
        const response = await retryWithBackoff(async () => {
          return await runLabModel('discovery-lab-' + version, systemPrompt, userPrompt, {
            provider: 'openai',
            model: 'gpt-6.2-sol',
          });
        });

        usage = response.usage;
        modelUsed = response.model ?? 'gpt-6.2-sol';
        markdownResponse = response.content;
      } catch (fallbackError) {
        console.error('Error running GPT-6.2 Sol fallback:', fallbackError);

        return NextResponse.json(
          {
            error: 'Failed to generate discovery brief with both Claude and GPT',

          },
          { status: 500 }
        );
      }
    }

    // Parse metadata from response
    const metadata = parseDiscoveryMetadata(markdownResponse, version as 'lite' | 'pro');

    // Log usage for tracking
    const duration = Date.now() - startTime;
    console.log('Discovery Lab analysis completed:', {
      version,
      model: modelUsed,
      duration_ms: duration,
      tokens: usage,
      requestor_email,
      target_company,
    });

    // Store report in database (cast to any since discovery_briefs not in generated types)
    const supabase = createServerClient();

    const userId = actor?.id || null;

    const { data: insertedReport, error: insertError } = await (supabase as any)
      .from('discovery_briefs')
      .insert({
        user_id: userId,
        lead_email: requestor_email,
        lead_name: requestor_name,
        lead_company: requestor_company || null,
        version: version,
        what_you_sell: service_offered,
        target_company: target_company,
        target_contact_name: target_contact_name || null,
        target_contact_title: target_contact_title || null,
        target_company_url: target_website || null,
        markdown_response: markdownResponse,
        metadata: {
          ...metadata,
          analysis_version: "2.0",
          research_evidence: evidence,
          model: modelUsed,
          tokens: usage,
          duration_ms: duration,
          competitors: competitors || null,
          v2_research_debug: v2Research
            ? {
                errors: v2Research.errors,
                has_perplexity: !!v2Research.perplexity,
                has_company_deep_dive: !!v2Research.company_deep_dive,
                has_competitor_research: !!v2Research.competitor_research,
                has_linkedin_profile: !!v2Research.linkedin_profile,
                has_linkedin_posts: !!v2Research.linkedin_posts,
                has_google_serp: !!v2Research.google_serp,
                has_website_tech: !!v2Research.website_tech,
                has_apollo_contact: !!v2Research.apollo_contact,
                discovered_linkedin_url: v2Research.discovered_linkedin_url,
                brightdata_auth_failed: v2Research.errors.some(e => e.includes(BRIGHTDATA_AUTH_FAILED_PREFIX)),
              }
            : null,
        },
      })
      .select('id, created_at')
      .single();

    if (insertError) {
      console.error('Failed to save discovery brief:', insertError);
      throw new LabError(503, 'The report could not be saved. Please retry.');
    }

    const reportId = insertedReport?.id;

    if (reportId) {
      try {
        await emitAssessmentEvent(supabase, {
          id: reportId,
          email: requestor_email,
          name: requestor_name,
          company_name: requestor_company || null,
          website_url: requestor_website || null,
          created_at: insertedReport?.created_at,
        }, 'discovery');
      } catch (err) {
        console.error('[discovery] timeline emit failed:', err);
      }
    }

    // Slack alert
    if (userId) {
      alertReportGenerated(requestor_name, `discovery-${version}`, target_company);
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.timkilroy.com';
    const reportUrl = reportId ? await reportLink('discovery', reportId, `${appUrl}/discovery-lab/report/${reportId}`, !actor) : undefined;

    // Compute archetype if user exists
    let quadrant = { archetype: '', executionScore: 0, positioningScore: 0 };
    try {
      const supabaseForQuadrant = createServerClient();
      const { data: userRecord } = await (supabaseForQuadrant as any)
        .from('users')
        .select('id')
        .eq('email', requestor_email)
        .single();
      if (userRecord?.id) {
        quadrant = await getArchetypeForLoops(supabaseForQuadrant, userRecord.id);
      }
    } catch (err) {
      console.error('Failed to compute archetype for Discovery Loops:', err);
    }

    // Fire Loops event for email delivery and analytics
    // For Pro reports, this triggers the email with report link
    let emailSent = false;
    if (send_email && version === 'pro') {
      const loopsResult = await onDiscoveryReportGenerated(
        requestor_email,
        version as 'lite' | 'pro',
        target_company,
        target_contact_name,
        target_contact_title,
        reportId,
        reportUrl,
        quadrant.archetype,
        quadrant.executionScore,
        quadrant.positioningScore
      );
      emailSent = loopsResult.success;
      if (!loopsResult.success) {
        console.error('Loops event failed:', loopsResult.error);
      }
    } else if (send_email) {
      // Post-response work for lite — waitUntil keeps the function alive on
      // Vercel so the Loops delivery completes after the response is sent.
      waitUntil(
        onDiscoveryReportGenerated(
          requestor_email,
          version as 'lite' | 'pro',
          target_company,
          target_contact_name,
          target_contact_title,
          reportId,
          reportUrl,
          quadrant.archetype,
          quadrant.executionScore,
          quadrant.positioningScore
        ).catch((err) => console.error('Loops event failed:', err))
      );
    }

    if (body.newsletter_opt_in === true) waitUntil(
      addDiscoveryLabSubscriber(
        requestor_email,
        requestor_name,
        requestor_company
      ).catch((err) => console.error('Beehiiv subscriber add failed:', err))
    );

    if (reportId) {
      waitUntil(
        copperSyncLead({
          email: requestor_email,
          name: requestor_name || undefined,
          companyName: requestor_company || undefined,
          productName: version === 'pro' ? 'Discovery Lab Pro' : 'Discovery Lab',
          opportunityValue: version === 'pro' ? PRO_ACV : 0,
          stageId: COPPER_STAGES.LEAD,
          note: `Ran Discovery Lab ${version} — Target: ${target_company}. View: ${appUrl}/discovery-lab/report/${reportId}`,
        }).catch(err => console.error('[Copper] discovery sync failed:', err))
      );
    }

    // Return the result
    return NextResponse.json(
      {
        success: true,
        result: {
          markdown: markdownResponse,
          metadata,
          reportId,
          reportUrl,
        },
        emailSent,
        usage: {
          model: modelUsed,
          tokens: usage,
          duration_ms: duration,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    const failure = labFailure(error); if (failure) return failure;
    console.error('Error generating discovery brief:', error);

    return NextResponse.json(
      {
        error: 'Failed to generate discovery brief',

      },
      { status: 500 }
    );
  }
}
