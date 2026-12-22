import { indexedTranscript, validateCallAnalysis, groundMarkdownEvidence } from '@/lib/labs/call-analysis';
import { negativePatterns } from '@/lib/labs/coaching-data';
import { requiredLabId, authorizeLab, grantGuest, reportLink, labUser, requirePro, readLabJson, limitLab, labFailure, LabError } from '@/lib/labs/access';
export const maxDuration = 300; // 5 minutes - Pro analysis with 16K tokens + fallback

import { NextRequest, NextResponse } from 'next/server';
import { waitUntil } from '@vercel/functions';
import { createServerClient } from '@repo/db/client';
import {
  getIngestionItem,
  claimIngestionItem,
  updateIngestionItemStatus,
  createCallScore,
  createCallSnippets,
  createFollowUpTemplates,
  updateToolRun,
} from '@repo/db';
import {
  runModel,
  parseModelJSON,
  retryWithBackoff,
} from '@repo/utils';
import {
  CALL_LAB_LITE_SYSTEM,
  CALL_LAB_LITE_USER,
  type CallLabLiteResponse,
  CALLLAB_LITE_MARKDOWN_SYSTEM,
  CALLLAB_LITE_MARKDOWN_USER,
  CALLLAB_PRO_MARKDOWN_SYSTEM,
  CALLLAB_PRO_MARKDOWN_USER,
  parseMarkdownMetadata,
  type MarkdownPromptParams,
  CALL_LAB_PRO_SYSTEM_PROMPT,
  CALL_LAB_PRO_JSON_SCHEMA,
} from '@repo/prompts';
import { onReportGenerated } from '@/lib/loops';
import { addCallLabSubscriber } from '@/lib/beehiiv';
import { getArchetypeForLoops } from '@/lib/growth-quadrant';
import { copperLogReport, PRO_ACV } from '@/lib/copper';

// Helper to send report generated email via Loops and add to Beehiiv
async function sendReportEmail(
  supabase: any,
  userId: string | null | undefined,
  reportId: string,
  reportType: 'lite' | 'pro',
  prospectName?: string,
  companyName?: string
) {
  if (!userId) return;

  try {
    // Look up user's email and name
    const { data: user } = await supabase
      .from('users')
      .select('email, first_name, last_name')
      .eq('id', userId)
      .single();

    if (user?.email) {
      // Compute current archetype for Loops event
      let quadrant = { archetype: '', executionScore: 0, positioningScore: 0 };
      try {
        quadrant = await getArchetypeForLoops(supabase, userId);
      } catch (err) {
        console.error('Failed to compute archetype for Loops:', err);
      }

      // Send Loops event
      await onReportGenerated(
        user.email,
        reportId,
        reportType,
        prospectName,
        companyName,
        quadrant.archetype,
        quadrant.executionScore,
        quadrant.positioningScore
      ).catch(err => {
        console.error('Failed to send Loops report email:', err);
      });

      // Add to Beehiiv newsletter
      const fullName = [user.first_name, user.last_name].filter(Boolean).join(' ');


      // Copper CRM: log report + ensure Call Lab Pro opportunity exists (fire-and-forget)
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://app.timkilroy.com';
      copperLogReport({
        email: user.email,
        productName: 'Call Lab Pro',
        opportunityValue: PRO_ACV,
        note: `Ran Call Lab ${reportType} report${prospectName ? ` — ${prospectName}` : ''}${companyName ? ` @ ${companyName}` : ''}. View: ${appUrl}/call-lab/report/${reportId}?admin=1`,
      }).catch(err => console.error('[Copper] call lab report note failed:', err));
    }
  } catch (err) {
    console.error('Error looking up user for email notifications:', err);
  }
}

export async function POST(request: NextRequest) {
  const startTime = Date.now();
  const runLabModel: typeof runModel = (tool,system,user,options) => {
    const remaining = 260_000 - (Date.now() - startTime);
    if (remaining < 5_000) throw new LabError(504, 'Analysis deadline reached. Please retry.');
    return runModel(tool,system,user,{...options,timeoutMs:Math.min(90_000,remaining)});
  };

  try {
    const body = await readLabJson(request);
    if (!["lite", "pro"].includes(body.version || "lite")) throw new LabError(400, "Invalid version.");
    const actor = body.version === "pro" ? await requirePro("call") : await labUser();

    // Validate required fields
    if (!body.ingestion_item_id) {
      return NextResponse.json(
        { error: 'Missing required field: ingestion_item_id' },
        { status: 400 }
      );
    }

    const {
      ingestion_item_id,
      version = 'lite', // 'lite' or 'pro'
      use_markdown = true, // Default to new markdown prompts
      rep_name = 'Sales Rep',
      prospect_name,
      prospect_company,
      call_type,
      known_objections,
      icp_context,
      discovery_brief_id,
    } = body;

    // Initialize Supabase client
    const supabase = createServerClient();

    // Get ingestion item
    const ingestionItem = await getIngestionItem(supabase, ingestion_item_id);

    if (!ingestionItem) {
      return NextResponse.json({ error: 'Ingestion item not found' }, { status: 404 });
    }

    await authorizeLab('ingestion', ingestion_item_id, ingestionItem.user_id);
    if (version === 'pro' && ingestionItem.user_id !== actor?.id) throw new LabError(403, 'Upload this transcript while signed in to use Pro.');
    await limitLab(request, 'call-analysis', actor?.id);
    // Resolve the run by its authorized ingestion, never by a caller-controlled ID.
    const { data: trustedRun } = await (supabase as any).from('tool_runs').select('id,lead_email')
      .eq('ingestion_item_id', ingestion_item_id).limit(1).maybeSingle();
    let discoveryContext = '';
    if (discovery_brief_id) {
      const { data: brief } = await (supabase as any).from('discovery_briefs').select('id,user_id,markdown_response').eq('id', discovery_brief_id).maybeSingle();
      if (!brief || !actor || brief.user_id !== actor.id) throw new LabError(404, 'Discovery brief not found.');
      discoveryContext = brief.markdown_response.slice(0, 8000);
    }
    if (!ingestionItem.raw_content) {
      return NextResponse.json(
        { error: 'No transcript content found' },
        { status: 400 }
      );
    }

    // Atomically claim this item for processing. If another invocation (a
    // double-POST, a client retry on a slow Pro run, or a platform retry) is
    // already handling it, claimIngestionItem returns null and we bail out as
    // an idempotent no-op. This is the guard that prevents the duplicate
    // call_scores / call_lab_reports rows that caused outcome-nudge emails to
    // keep firing on phantom twin records.
    const claimed = await claimIngestionItem(supabase, ingestion_item_id);
    if (!claimed) {
      const { data: existing } = await (supabase as any).from('call_scores').select('id,markdown_response,version').eq('ingestion_item_id', ingestion_item_id).order('created_at',{ascending:false}).limit(1).maybeSingle();
      if (existing) {
        if (!ingestionItem.user_id) await grantGuest('call', existing.id);
        let result;
        try { const json = JSON.parse(existing.markdown_response); result = json.report ? json : {report:json}; }
        catch { result = {markdown:existing.markdown_response,metadata:parseMarkdownMetadata(existing.markdown_response)}; }
        return NextResponse.json({success:true,call_score_id:existing.id,result});
      }
      return NextResponse.json({error:'This analysis is already processing. Please wait before retrying.'},{status:409,headers:{'Retry-After':'10'}});
    }

    // Extract metadata
    const metadata = (ingestionItem.transcript_metadata as any) || {};

    // Prepare prompt parameters
    const promptParams: MarkdownPromptParams = {
      transcript: indexedTranscript(ingestionItem.raw_content),
      analysis_context: JSON.stringify({call_type, intended_outcome:body.intended_outcome, transcript_complete:body.transcript_complete ?? "unknown", known_objections, icp_context, discovery_brief:discoveryContext}),
      rep_name,
      prospect_company: metadata.prospect_company,
      prospect_role: metadata.prospect_role,
      call_stage: metadata.call_stage,
    };

    let usage: { input: number; output: number };
    let modelUsed: string;
    let markdownResponse: string | null = null;
    let analysisResult: CallLabLiteResponse | null = null;

    if (!use_markdown && version !== 'pro' && !actor) throw new LabError(400, 'Use the supported Lite report format.');
    // Choose which prompt system to use
    if (use_markdown) {
      // NEW: Use markdown-based prompts
      try {
        const systemPrompt =
          version === 'pro'
            ? CALLLAB_PRO_MARKDOWN_SYSTEM
            : CALLLAB_LITE_MARKDOWN_SYSTEM;
        const userPrompt =
          version === 'pro'
            ? CALLLAB_PRO_MARKDOWN_USER(promptParams)
            : CALLLAB_LITE_MARKDOWN_USER(promptParams);

        const response = await retryWithBackoff(async () => {
          return await runLabModel('call-lab-' + version, systemPrompt, userPrompt);
        }, 2); // Limit retries: Pro analysis (16K tokens) can take 60-120s per attempt

        usage = response.usage;
        modelUsed = response.model ?? (version === 'pro' ? 'claude-opus-5-6' : 'claude-sonnet-5-5');
        markdownResponse = groundMarkdownEvidence(response.content, ingestionItem.raw_content);
      } catch (error) {
        console.error('Error running Claude analysis, trying GPT-6.2 Sol fallback:', error);

        // Try GPT-6.2 Sol as fallback
        try {
          const systemPrompt =
            version === 'pro'
              ? CALLLAB_PRO_MARKDOWN_SYSTEM
              : CALLLAB_LITE_MARKDOWN_SYSTEM;
          const userPrompt =
            version === 'pro'
              ? CALLLAB_PRO_MARKDOWN_USER(promptParams)
              : CALLLAB_LITE_MARKDOWN_USER(promptParams);

          const response = await retryWithBackoff(async () => {
            return await runLabModel('call-lab-' + version, systemPrompt, userPrompt, {
              provider: 'openai',
              model: 'gpt-6.2-sol',
            });
          }, 2); // Limit retries to stay within 300s maxDuration

          usage = response.usage;
          modelUsed = response.model ?? 'gpt-6.2-sol';
          markdownResponse = groundMarkdownEvidence(response.content, ingestionItem.raw_content);
        } catch (fallbackError) {
          console.error('Error running GPT-6.2 Sol fallback:', fallbackError);

          await updateIngestionItemStatus(
            supabase,
            ingestion_item_id,
            'failed',
            fallbackError instanceof Error ? fallbackError.message : 'Unknown error'
          );

          return NextResponse.json(
            {
              error: 'Failed to analyze call with both Claude and GPT',
              details:
                fallbackError instanceof Error ? fallbackError.message : 'Unknown error',
            },
            { status: 500 }
          );
        }
      }

      // Parse markdown to extract metadata
      const markdownMetadata = parseMarkdownMetadata(markdownResponse!);

      // Store markdown response in database
      try {
        const callScore = await createCallScore(supabase, {
          ingestion_item_id,
          agency_id: ingestionItem.agency_id,
          user_id: ingestionItem.user_id || undefined,
          version: version,
          overall_score: markdownMetadata.score,
          overall_grade: markdownMetadata.effectiveness,
          diagnosis_summary: markdownResponse!.substring(0, 500), // First 500 chars as summary
          markdown_response: markdownResponse!,
        });

        // Update ingestion item status
        await updateIngestionItemStatus(supabase, ingestion_item_id, 'completed');

        // Update tool run
        const duration = Date.now() - startTime;
        await updateToolRun(supabase, trustedRun?.id || '', {
          status: 'completed',
          completed_at: new Date().toISOString(),
          duration_ms: duration,
          result_ids: {
            call_score_id: callScore.id,
          },
          model_used: modelUsed,
          tokens_used: usage,
        });

        // Send report email via Loops — waitUntil keeps the function alive
        // on Vercel so the Loops/Beehiiv/Copper calls complete post-response.
        waitUntil(
          sendReportEmail(
            supabase,
            ingestionItem.user_id,
            callScore.id,
            version === 'pro' ? 'pro' : 'lite',
            metadata.prospect_name,
            metadata.prospect_company
          )
        );

        const reportUrl = await reportLink('call', callScore.id, `${process.env.NEXT_PUBLIC_APP_URL || 'https://app.timkilroy.com'}/call-lab/report/${callScore.id}`, !ingestionItem.user_id);
        if (!ingestionItem.user_id && body.send_email === true && trustedRun?.lead_email) {
          waitUntil(onReportGenerated(trustedRun.lead_email, callScore.id, 'lite', undefined, metadata.prospect_company, undefined, undefined, undefined, reportUrl));
        }
        // Return markdown response
        return NextResponse.json(
          {
            success: true,
            call_score_id: callScore.id,
            reportUrl,
            result: {
              markdown: markdownResponse,
              metadata: markdownMetadata,
            },
          },
          { status: 200 }
        );
      } catch (error) {
        console.error('Error storing markdown results:', error);

        return NextResponse.json(
          {
            error: 'Failed to store analysis results',

          },
          { status: 500 }
        );
      }
    } else {
      // JSON-based prompts mode

      // Handle Pro JSON mode separately
      if (version === 'pro') {
        const proUserPrompt = `Analyze this sales call transcript.

Rep Name: ${rep_name}
${prospect_name ? `Prospect Name: ${prospect_name}` : ''}
${prospect_company || metadata.prospect_company ? `Prospect Company: ${prospect_company || metadata.prospect_company}` : ''}
${metadata.prospect_role ? `Prospect Role: ${metadata.prospect_role}` : ''}
${call_type || metadata.call_stage ? `Call Type: ${call_type || metadata.call_stage}` : ''}

MEETING CONTEXT (not transcript evidence):
${JSON.stringify({ intended_outcome:body.intended_outcome, transcript_complete:body.transcript_complete ?? 'unknown', known_objections, icp_context, discovery_brief:discoveryContext })}
Compare intended questions and unresolved hypotheses to actual evidence. Do not treat the research as facts about what happened on this call.
TRANSCRIPT:
${indexedTranscript(ingestionItem.raw_content)}`;

        try {
          const response = await retryWithBackoff(async () => {
            return await runLabModel(
              'call-lab-pro',
              CALL_LAB_PRO_SYSTEM_PROMPT,
              proUserPrompt
            );
          }, 2); // Limit retries: Pro JSON analysis can take 60-120s per attempt

          usage = response.usage;
          modelUsed = response.model ?? (version === 'pro' ? 'claude-opus-5-6' : 'claude-sonnet-5-5');

          // Parse JSON response - try to extract JSON from response
          let proResult;
          try {
            // Try to parse directly
            proResult = JSON.parse(response.content);
          } catch {
            // Try to extract JSON from markdown code blocks
            const jsonMatch = response.content.match(/```(?:json)?\s*([\s\S]*?)```/);
            if (jsonMatch) {
              proResult = JSON.parse(jsonMatch[1].trim());
            } else {
              // Try to find JSON object in response
              const jsonStart = response.content.indexOf('{');
              const jsonEnd = response.content.lastIndexOf('}');
              if (jsonStart !== -1 && jsonEnd !== -1) {
                proResult = JSON.parse(response.content.slice(jsonStart, jsonEnd + 1));
              } else {
                throw new Error('Could not parse JSON from response');
              }
            }
          }

          // Store Pro results in database
          const report = validateCallAnalysis(proResult.report || proResult, ingestionItem.raw_content);
          proResult = { ...proResult, report };
          const overallScore = report.meta.overallScore;
          const snapTldr = report.snapTake?.tldr || '';

          const callScore = await createCallScore(supabase, {
            ingestion_item_id,
            agency_id: ingestionItem.agency_id,
            user_id: ingestionItem.user_id || undefined,
            version: 'full', // Pro uses 'full' version type in database
            overall_score: overallScore === null ? null : Math.round(overallScore / 10), // Convert 0-100 to 0-10
            overall_grade: overallScore === null ? 'Not observed' : overallScore >= 80 ? 'A' : overallScore >= 60 ? 'B' : overallScore >= 40 ? 'C' : 'D',
            diagnosis_summary: snapTldr,
            markdown_response: JSON.stringify(proResult, null, 2), // Store full JSON
          });

          // Also save to call_lab_reports for dashboard
          const trustVelocity = report.meta.trustVelocity;
          const primaryPattern = report.patterns?.[0]?.patternName || '';
          const nextAction = report.nextSteps?.actions?.[0] || '';

          const { error: dashboardSaveError } = await (supabase as any).from('call_lab_reports').insert({
            user_id: ingestionItem.user_id || null,
            buyer_name: prospect_name || metadata.prospect_name || '',
            company_name: prospect_company || metadata.prospect_company || '',
            overall_score: overallScore, // Store as 0-100
            trust_velocity: trustVelocity,
            agenda_control: null, // Narrative control is not a measured agenda-control score.
            pattern_density: negativePatterns({full_report:report}).length ? 100 : 0,
            primary_pattern: primaryPattern,
            improvement_highlight: nextAction,
            full_report: report,
            created_at: new Date().toISOString(),
            agent: 'pro',
            version: '2.0',
            call_id: callScore.id,
            transcript: ingestionItem.raw_content || '',
            discovery_brief_id: discovery_brief_id || null,
          });

          if (dashboardSaveError) console.error('Dashboard copy could not be saved; canonical call score is retained:', dashboardSaveError.code);

          // Update ingestion item status
          await updateIngestionItemStatus(supabase, ingestion_item_id, 'completed');

          // Update tool run
          const duration = Date.now() - startTime;
          await updateToolRun(supabase, trustedRun?.id || '', {
            status: 'completed',
            completed_at: new Date().toISOString(),
            duration_ms: duration,
            result_ids: {
              call_score_id: callScore.id,
            },
            model_used: modelUsed,
            tokens_used: usage,
          });

          waitUntil(
            sendReportEmail(
              supabase,
              ingestionItem.user_id,
              callScore.id,
              'pro',
              prospect_name || metadata.prospect_name,
              prospect_company || metadata.prospect_company
            )
          );

          // Return Pro JSON result
          return NextResponse.json(
            {
              success: true,
              call_score_id: callScore.id,
              result: proResult,
            },
            { status: 200 }
          );
        } catch (error) {
          console.error('Error running Pro JSON analysis:', error);

          await updateIngestionItemStatus(
            supabase,
            ingestion_item_id,
            'failed',
            error instanceof Error ? error.message : 'Unknown error'
          );

          return NextResponse.json(
            {
              error: 'Failed to analyze call with Pro JSON mode',

            },
            { status: 500 }
          );
        }
      }

      // OLD: Use JSON-based prompts for Lite (backwards compatibility)
      // Create params with required fields for old JSON prompts
      const jsonPromptParams = {
        transcript: ingestionItem.raw_content,
        rep_name: rep_name, // Always a string from default value
        prospect_company: metadata.prospect_company,
        prospect_role: metadata.prospect_role,
        call_stage: metadata.call_stage,
      };

      try {
        const response = await retryWithBackoff(async () => {
          return await runLabModel(
            'call-lab-lite',
            CALL_LAB_LITE_SYSTEM,
            CALL_LAB_LITE_USER(jsonPromptParams)
          );
        });

        usage = response.usage;
        modelUsed = response.model ?? (version === 'pro' ? 'claude-opus-5-6' : 'claude-sonnet-5-5');

        // Parse JSON response
        analysisResult = parseModelJSON<CallLabLiteResponse>(response.content);
      } catch (error) {
        console.error('Error running Claude analysis, trying GPT-6.2 Sol fallback:', error);

        // Try GPT-6.2 Sol as fallback
        try {
          const response = await retryWithBackoff(async () => {
            return await runLabModel(
              'call-lab-lite',
              CALL_LAB_LITE_SYSTEM,
              CALL_LAB_LITE_USER(jsonPromptParams),
              { provider: 'openai', model: 'gpt-6.2-sol' }
            );
          });

          usage = response.usage;
          modelUsed = response.model ?? 'gpt-6.2-sol';

          // Parse JSON response
          analysisResult = parseModelJSON<CallLabLiteResponse>(response.content);
        } catch (fallbackError) {
          console.error('Error running GPT-6.2 Sol fallback:', fallbackError);

          // Update status to failed
          await updateIngestionItemStatus(
            supabase,
            ingestion_item_id,
            'failed',
            fallbackError instanceof Error ? fallbackError.message : 'Unknown error'
          );

          return NextResponse.json(
            {
              error: 'Failed to analyze call with both Claude and GPT',
              details:
                fallbackError instanceof Error ? fallbackError.message : 'Unknown error',
            },
            { status: 500 }
          );
        }
      }

      // Validate response
      if (!analysisResult!.validation?.valid) {
        return NextResponse.json(
          {
            error: 'Transcript validation failed',
            details:
              analysisResult!.validation?.opening_lines || 'Could not read transcript',
          },
          { status: 400 }
        );
      }

      // Store results in database
      try {
        // Create call score
        const callScore = await createCallScore(supabase, {
          ingestion_item_id,
          agency_id: ingestionItem.agency_id,
          user_id: ingestionItem.user_id || undefined,
          version: 'lite',
          overall_score: analysisResult!.overall.score,
          overall_grade: analysisResult!.overall.grade,
          diagnosis_summary: analysisResult!.overall.one_liner,
          lite_scores: analysisResult!.scores,
        });

        // Create snippets (strengths and weaknesses)
        const snippets = [
          ...analysisResult!.strengths.map((s, idx) => ({
            call_score_id: callScore.id,
            ingestion_item_id,
            snippet_type: 'strength',
            transcript_quote: s.quote,
            rep_behavior: s.behavior,
            coaching_note: s.note,
            impact: 'positive',
            display_order: idx,
          })),
          ...analysisResult!.weaknesses.map((w, idx) => ({
            call_score_id: callScore.id,
            ingestion_item_id,
            snippet_type: 'weakness',
            transcript_quote: w.quote,
            rep_behavior: w.behavior,
            coaching_note: w.note,
            impact: 'negative',
            display_order: idx + analysisResult!.strengths.length,
          })),
        ];

        await createCallSnippets(supabase, snippets);

        // Create follow-up templates
        const followUps = analysisResult!.follow_ups.map((f, idx) => ({
          call_score_id: callScore.id,
          template_type: f.type,
          subject_line: f.subject,
          body: f.body,
          display_order: idx,
        }));

        await createFollowUpTemplates(supabase, followUps);

        // Update ingestion item status
        await updateIngestionItemStatus(supabase, ingestion_item_id, 'completed');

        // Update tool run
        const duration = Date.now() - startTime;
        await updateToolRun(supabase, trustedRun?.id || '', {
          status: 'completed',
          completed_at: new Date().toISOString(),
          duration_ms: duration,
          result_ids: {
            call_score_id: callScore.id,
          },
          model_used: modelUsed,
          tokens_used: usage,
        });

        waitUntil(
          sendReportEmail(
            supabase,
            ingestionItem.user_id,
            callScore.id,
            'lite',
            metadata.prospect_name,
            metadata.prospect_company
          )
        );

        // Return results
        return NextResponse.json(
          {
            success: true,
            call_score_id: callScore.id,
            result: {
              overall_score: analysisResult!.overall.score,
              overall_grade: analysisResult!.overall.grade,
              diagnosis_summary: analysisResult!.overall.one_liner,
              scores: analysisResult!.scores,
              strengths: analysisResult!.strengths,
              weaknesses: analysisResult!.weaknesses,
              focus_area: analysisResult!.focus_area,
              follow_ups: analysisResult!.follow_ups,
              tasks: analysisResult!.tasks,
            },
          },
          { status: 200 }
        );
      } catch (error) {
        console.error('Error storing results:', error);

        return NextResponse.json(
          {
            error: 'Failed to store analysis results',

          },
          { status: 500 }
        );
      }
    }
  } catch (error) {
    const failure = labFailure(error); if (failure) return failure;
    console.error('Error analyzing call:', error);

    return NextResponse.json(
      {
        error: 'Failed to analyze call',

      },
      { status: 500 }
    );
  }
}

// GET endpoint to retrieve an existing call score
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const callScoreId = requiredLabId(searchParams);

    const supabase = createServerClient();

    const { data: callScore, error: scoreError } = await supabase
      .from('call_scores')
      .select('*')
      .eq('id', callScoreId)
      .single();

    if (scoreError || !callScore) throw new LabError(404, 'Report not found.');
    await authorizeLab('call', callScoreId, (callScore as any).user_id, searchParams.get('access_token'));

    // If markdown response exists, return it
    if ((callScore as any)?.markdown_response) {
      const markdownMetadata = parseMarkdownMetadata(
        (callScore as any).markdown_response
      );

      return NextResponse.json(
        {
          success: true,
          result: {
            id: (callScore as any)?.id,
            markdown: (callScore as any)?.markdown_response,
            metadata: markdownMetadata,
            version: (callScore as any)?.version,
          },
        },
        { status: 200 }
      );
    }

    // Otherwise return JSON format (backwards compatibility)
    const { data: snippets, error: snippetsError } = await supabase
      .from('call_snippets')
      .select('*')
      .eq('call_score_id', callScoreId)
      .order('display_order', { ascending: true });

    if (snippetsError) throw snippetsError;

    const { data: followUps, error: followUpsError } = await supabase
      .from('follow_up_templates')
      .select('*')
      .eq('call_score_id', callScoreId)
      .order('display_order', { ascending: true });

    if (followUpsError) throw followUpsError;

    return NextResponse.json(
      {
        success: true,
        result: {
          id: (callScore as any)?.id,
          overall_score: (callScore as any)?.overall_score,
          overall_grade: (callScore as any)?.overall_grade,
          diagnosis_summary: (callScore as any)?.diagnosis_summary,
          lite_scores: (callScore as any)?.lite_scores,
          version: (callScore as any)?.version,
          snippets: snippets as any,
          follow_ups: followUps as any,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    const failure = labFailure(error); if (failure) return failure;
    console.error('Error fetching call score:', error);

    return NextResponse.json(
      {
        error: 'Failed to fetch call score',

      },
      { status: 500 }
    );
  }
}
