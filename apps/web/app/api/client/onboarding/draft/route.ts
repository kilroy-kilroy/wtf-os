import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase-auth-server';
import { getSupabaseServerClient } from '@/lib/supabase-server';
import { sanitizeDraft } from '@/lib/client-onboarding/draft';
import { ONBOARDING_DOC_PREFIX } from '@/lib/client-onboarding/documents';

const MAX_DRAFT_CHARS = 500_000;

// Postgres / PostgREST codes for "table does not exist". Until the
// client_onboarding_drafts migration is applied, the form works without autosave.
const MISSING_TABLE_CODES = ['42P01', 'PGRST205'];

async function resolveEnrollment(enrollmentId: unknown) {
  if (typeof enrollmentId !== 'string' || !enrollmentId) {
    return { error: 'enrollmentId is required', status: 400 };
  }

  const authClient = await createClient();
  const { data: { user } } = await authClient.auth.getUser();
  if (!user) return { error: 'Unauthorized', status: 401 };

  const admin = getSupabaseServerClient();
  const { data: enrollment, error } = await admin
    .from('client_enrollments')
    .select('id, onboarding_completed')
    .eq('id', enrollmentId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (error) return { error: 'Could not load enrollment', status: 500 };
  if (!enrollment) return { error: 'Enrollment not found', status: 404 };
  return { admin, enrollment, userId: user.id };
}

export async function GET(request: NextRequest) {
  const resolved = await resolveEnrollment(request.nextUrl.searchParams.get('enrollmentId'));
  if ('error' in resolved) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }

  // Files are saved the moment they're uploaded, so load them with or without a draft.
  const { data: documents, error: documentsError } = await resolved.admin
    .from('client_documents')
    .select('id, category, title, file_name, storage_path, mime_type, size_bytes, uploaded_at')
    .eq('enrollment_id', resolved.enrollment.id)
    .eq('document_type', 'file')
    .like('category', `${ONBOARDING_DOC_PREFIX}%`)
    .order('uploaded_at', { ascending: false });
  if (documentsError) console.error('Onboarding documents load error:', documentsError);

  const { data, error } = await resolved.admin
    .from('client_onboarding_drafts')
    .select('data, current_step, snapshot')
    .eq('enrollment_id', resolved.enrollment.id)
    .maybeSingle();

  if (error && MISSING_TABLE_CODES.includes(error.code)) {
    console.error('client_onboarding_drafts is missing; onboarding autosave is off');
    return NextResponse.json({ draft: null, autosave: false, documents: documents ?? [] });
  }
  if (error) {
    console.error('Onboarding draft load error:', error);
    return NextResponse.json({ error: 'Could not load draft' }, { status: 500 });
  }

  return NextResponse.json({
    draft: data ? { ...sanitizeDraft(data.data, data.current_step), snapshot: data.snapshot } : null,
    autosave: true,
    documents: documents ?? [],
  });
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const resolved = await resolveEnrollment(body?.enrollmentId);
  if ('error' in resolved) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  if (resolved.enrollment.onboarding_completed) {
    return NextResponse.json({ error: 'Onboarding already submitted' }, { status: 409 });
  }

  // An old tab has no ordering metadata. Never fall back to a blind write.
  const { writer, seq, base } = body;
  const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
  if (typeof writer !== 'string' || !uuid.test(writer) ||
      !Number.isSafeInteger(seq) || seq < 1 ||
      (base !== null && (typeof base !== 'string' || !uuid.test(base)))) {
    return NextResponse.json({ error: 'Reopen the intake before saving' }, { status: 409 });
  }

  const draft = sanitizeDraft(body.data, body.currentStep);
  if (JSON.stringify(draft.data).length > MAX_DRAFT_CHARS) {
    return NextResponse.json({ error: 'Draft is too large' }, { status: 413 });
  }

  const { data: result, error } = await resolved.admin.rpc('save_client_onboarding_draft', {
    p_enrollment: resolved.enrollment.id,
    p_user: resolved.userId,
    p_data: draft.data,
    p_step: draft.currentStep,
    p_writer: writer,
    p_seq: seq,
    p_base: base,
  });

  if (error) {
    console.error('Onboarding draft save error:', error.code);
    return NextResponse.json({ error: 'Could not save draft' }, { status: 500 });
  }
  if (result === 'stored' || result === 'duplicate' || result === 'older') {
    return NextResponse.json({ success: true });
  }
  return NextResponse.json({ error: 'Draft changed or intake closed' }, { status: 409 });
}
