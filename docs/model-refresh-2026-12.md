# Report quality and model refresh (2026-12-22)

## Decisions

- Prioritize useful, evidence-grounded output over token price. Use Claude Opus 5.6 (medium adaptive effort, with space for thinking and output) for full/Pro Call Lab, Pro Discovery, CRM Discovery, One Shot, business-development assessment and coaching synthesis. Retain Sonnet 5.5 for time-sensitive short-form checks and interactive paths. The existing Opus 5.5 Case Study Lab, Wah-Wah and Robot Tim paths were not retired; keep their established scoring/interview behavior until compared on their own fixtures.
- Use GPT-6.2 Sol with low reasoning effort for the OpenAI report fallback and CRM summary. Sol rejects none; API output limits use max_completion_tokens, with no custom temperature. The API-only visibility sample uses the recommended GPT-6 Luna with reasoning disabled; it is not a consumer ChatGPT result. Preserve Bright Data's actual ChatGPT result when available. Failed, refused, incomplete or empty provider output isn't a successful measurement.
- Migrate bounded audio from Whisper to gpt-transcribe and read the JSON text result. Replace the discontinued llama-3.1 Sonar ID with sonar-pro. Existing synchronous Sonar compatibility calls still operate through Perplexity's migration shim; the broader Agent API migration changes citation/response handling and should be evaluated separately rather than silently rewriting evidence ingestion.
- Never fabricate a score, hide available analysis, or count missing evidence as a non-mention. Show action priorities early, preserve report bodies even if formatting changes, and distinguish missing checks/summary from actual results. Authority scores require the complete expected provider sample; sampled answers are not market reach.
- No changes to auth, subscriptions, access control, database schema, production data, or retention settings.

## Sources (verified December 22, 2026; recheck for release)
- https://developers.openai.com/api/docs/deprecations (GPT-4o family Jan 14; Whisper Feb 26)
- https://developers.openai.com/api/docs/models/gpt-6.2-sol and https://developers.openai.com/api/docs/models/gpt-6-luna
- https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create
- https://developers.openai.com/api/docs/guides/speech-to-text
- https://platform.claude.com/docs/en/models/opus-5-6/migration-guide (adaptive thinking, effort, fallback parameters)
- https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/overview

## Validation / production gate
- Run web type-check, web and shared utility test suites. Fixtures cover request compatibility, failed/empty/refused/truncated model replies, a three-section CRM summary and forced failure, visibility sample provenance, invalid instant scores, and modern/historical Call Lab report formats.
- For live evaluation in a staging environment with permissioned API credentials, use fictional inputs only: run the existing LAB_MODEL_SMOKE=1 fixture suite, compare one full assessment and discovery to saved baseline/rubric for accuracy, grounded evidence, specific next actions, completeness, latency and actual token cost. Force a primary provider failure and validate the alternate request. Verify recorded audio (short synthetic speech) produces a nonempty correct transcript. Ensure Opus 5.6 is available under existing account retention settings; do not change those settings.
- Manually open a populated and empty Discovery report, an unobserved-score Call Lab report, and GrowthOS with complete, partial and unavailable AI checks on mobile and desktop. Check that full report and limitations remain accessible.
- Do not replace production until preview build, account/model availability and representative output/latency pass. The most capable selected model is a quality-first choice based on current vendor docs, not a measured quality win yet.
