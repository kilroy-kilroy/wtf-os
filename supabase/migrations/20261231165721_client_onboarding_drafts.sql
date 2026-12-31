-- Autosaved, not-yet-submitted answers for the client onboarding wizard
-- (/client/onboarding). One row per enrollment, deleted when the form is submitted.
--
-- Drafts hold financials, so RLS is on with NO policies: only the service role
-- (the /api/client/onboarding routes, which check ownership) can read or write.

CREATE TABLE IF NOT EXISTS client_onboarding_drafts (
  enrollment_id UUID PRIMARY KEY REFERENCES client_enrollments(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  current_step TEXT NOT NULL DEFAULT 'company',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE client_onboarding_drafts ENABLE ROW LEVEL SECURITY;
