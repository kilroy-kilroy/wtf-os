-- Run with psql -X -v ON_ERROR_STOP=1 -f scripts/tests/client-onboarding-drafts.sql
-- against an EMPTY, disposable local PostgreSQL database, not a Supabase project.
begin;
create role anon;
create role authenticated;
create role service_role;
create table public.client_enrollments (
  id uuid primary key,
  user_id uuid not null,
  onboarding_completed boolean not null default false
);
\ir ../../supabase/migrations/20261231165721_client_onboarding_drafts.sql
\ir ../../supabase/migrations/20270101012000_order_client_onboarding_drafts.sql

do $$
declare
  enrollment uuid := gen_random_uuid();
  owner_id uuid := gen_random_uuid();
  tab_a uuid := gen_random_uuid();
  tab_b uuid := gen_random_uuid();
  loaded uuid;
  fn regprocedure := 'public.save_client_onboarding_draft(uuid,uuid,jsonb,text,uuid,bigint,uuid)';
begin
  insert into public.client_enrollments (id, user_id) values (enrollment, owner_id);
  assert not has_function_privilege('anon', fn, 'execute');
  assert not has_function_privilege('authenticated', fn, 'execute');
  assert has_function_privilege('service_role', fn, 'execute');
  assert save_client_onboarding_draft(enrollment, gen_random_uuid(), '{}', 'company', tab_a, 1, null) = 'missing';

  -- The second edit arrives before a delayed keepalive for the first.
  assert save_client_onboarding_draft(enrollment, owner_id, '{"v":2}', 'team', tab_a, 2, null) = 'stored';
  select snapshot into strict loaded from client_onboarding_drafts where enrollment_id = enrollment;
  assert save_client_onboarding_draft(enrollment, owner_id, '{"v":1}', 'company', tab_a, 1, null) = 'older';
  assert save_client_onboarding_draft(enrollment, owner_id, '{"v":2}', 'team', tab_a, 2, null) = 'duplicate';
  assert save_client_onboarding_draft(enrollment, owner_id, '{}', 'team', tab_a, 2, null) = 'conflict';
  assert exists (select 1 from client_onboarding_drafts where enrollment_id = enrollment
    and data = '{"v":2}' and current_step = 'team' and snapshot = loaded);

  -- Only a freshly loaded tab may take over. A late retry cannot take it back.
  assert save_client_onboarding_draft(enrollment, owner_id, '{}', 'team', tab_b, 1, null) = 'conflict';
  assert save_client_onboarding_draft(enrollment, owner_id, '{}', 'team', tab_b, 1, loaded) = 'stored';
  assert save_client_onboarding_draft(enrollment, owner_id, '{}', 'team', tab_a, 3, null) = 'conflict';

  update client_enrollments set onboarding_completed = true where id = enrollment;
  delete from client_onboarding_drafts where enrollment_id = enrollment;
  assert save_client_onboarding_draft(enrollment, owner_id, '{}', 'team', tab_b, 2, loaded) = 'completed';
  assert not exists (select 1 from client_onboarding_drafts where enrollment_id = enrollment);
end;
$$;
rollback;
