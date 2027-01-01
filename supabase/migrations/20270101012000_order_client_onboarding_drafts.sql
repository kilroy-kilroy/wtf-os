-- Apply before deploying the ordered writer. The snapshot also versions existing
-- rows; old pages do not get to claim a new writer without reading a snapshot.
alter table public.client_onboarding_drafts
  add column writer uuid,
  add column edit_no bigint,
  add column snapshot uuid not null default gen_random_uuid();

-- During the rolling deployment the old endpoint still upserts without a
-- writer. Lock in the same order as the RPC; don't let that endpoint undo a
-- protected save or recreate a submitted draft. A legacy update must also
-- invalidate snapshots already read by the new UI.
create function public.guard_legacy_intake_draft() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.writer is null then
      perform 1 from public.client_enrollments
        where id = new.enrollment_id and onboarding_completed is not true for update;
      if not found then raise exception 'Intake is closed'; end if;
    end if;
  elsif new.snapshot = old.snapshot then
    if old.writer is not null then raise exception 'Ordered draft write required'; end if;
    new.snapshot := gen_random_uuid();
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_legacy_intake_draft() from public, anon, authenticated;
grant execute on function public.guard_legacy_intake_draft() to service_role;

create trigger guard_legacy_intake_draft
  before insert or update on public.client_onboarding_drafts
  for each row execute function public.guard_legacy_intake_draft();

-- Lock the enrollment even for the first save (there may be no draft to
-- lock). Submission updates this row before deleting the draft, so delayed
-- writes either finish first or observe completion. No client clocks.
create function public.save_client_onboarding_draft(
  p_enrollment uuid, p_user uuid, p_data jsonb, p_step text,
  p_writer uuid, p_seq bigint, p_base uuid
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  v_completed boolean;
  v_draft public.client_onboarding_drafts%rowtype;
begin
  if p_writer is null or p_seq is null or p_seq < 1 then return 'invalid'; end if;
  select onboarding_completed into v_completed from public.client_enrollments
    where id = p_enrollment and user_id = p_user for update;
  if not found then return 'missing'; end if;
  if v_completed is true then return 'completed'; end if;

  select * into v_draft from public.client_onboarding_drafts
    where enrollment_id = p_enrollment for update;
  if found then
    if v_draft.writer = p_writer then
      if p_seq < v_draft.edit_no then return 'older'; end if;
      if p_seq = v_draft.edit_no then
        if v_draft.data = p_data and v_draft.current_step = p_step then
          return 'duplicate';
        end if;
        return 'conflict';
      end if;
    elsif p_base is distinct from v_draft.snapshot then
      return 'conflict';
    end if;
  elsif p_base is not null then
    return 'conflict';
  end if;

  insert into public.client_onboarding_drafts (enrollment_id, data, current_step, writer, edit_no)
    values (p_enrollment, p_data, p_step, p_writer, p_seq)
    on conflict (enrollment_id) do update set
      data = excluded.data, current_step = excluded.current_step,
      writer = excluded.writer, edit_no = excluded.edit_no,
      snapshot = excluded.snapshot, updated_at = clock_timestamp();
  return 'stored';
end;
$$;

revoke execute on function public.save_client_onboarding_draft(uuid, uuid, jsonb, text, uuid, bigint, uuid)
  from public, anon, authenticated;
grant execute on function public.save_client_onboarding_draft(uuid, uuid, jsonb, text, uuid, bigint, uuid)
  to service_role;
