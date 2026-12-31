'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase-browser';
import OnboardingWizard from '@/components/client/onboarding/OnboardingWizard';
import type { OnboardingDraft } from '@/lib/client-onboarding/draft';
import type { ExistingDoc } from '@/components/client/DocumentUploadSlot';

export default function ClientOnboardingPage() {
  const [enrollmentId, setEnrollmentId] = useState<string | null>(null);
  const [draft, setDraft] = useState<OnboardingDraft | null>(null);
  const [autosave, setAutosave] = useState(false);
  const [documents, setDocuments] = useState<ExistingDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const router = useRouter();
  const supabase = createClient();

  useEffect(() => {
    async function checkEnrollment() {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        router.push('/client/login');
        return;
      }

      const { data: enrollment } = await supabase
        .from('client_enrollments')
        .select('id, onboarding_completed, program_id, client_programs:program_id ( has_demandos_intake )')
        .eq('user_id', user.id)
        .eq('status', 'active')
        .single();

      if (!enrollment) {
        router.push('/client/login');
        return;
      }

      const program = Array.isArray(enrollment.client_programs)
        ? enrollment.client_programs[0]
        : enrollment.client_programs;
      if (program?.has_demandos_intake) {
        router.push('/client/demandos-intake');
        return;
      }

      if (enrollment.onboarding_completed) {
        router.push('/client/dashboard');
        return;
      }

      // Never fall back to a blank form here: autosave would overwrite the real draft.
      try {
        const res = await fetch(`/api/client/onboarding/draft?enrollmentId=${enrollment.id}`);
        if (!res.ok) throw new Error(`Draft load failed (${res.status})`);
        const saved = await res.json();
        setDraft(saved.draft);
        setAutosave(saved.autosave);
        setDocuments(saved.documents ?? []);
      } catch (error) {
        console.error(error);
        setLoadFailed(true);
        return;
      }

      setEnrollmentId(enrollment.id);
      setLoading(false);
    }

    checkEnrollment();
  }, [router, supabase]);

  if (loadFailed) {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center gap-4 px-4 text-center">
        <p>We couldn&apos;t load your saved answers. They haven&apos;t been changed.</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="px-6 py-2 text-sm font-bold text-white bg-[#E51B23] hover:bg-[#FFDE59] hover:text-black transition-all font-anton tracking-wider uppercase"
        >
          Try Again
        </button>
      </div>
    );
  }

  if (loading || !enrollmentId) {
    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <div className="animate-spin w-8 h-8 border-2 border-[#E51B23] border-t-transparent rounded-full" />
      </div>
    );
  }

  return <OnboardingWizard enrollmentId={enrollmentId} initialDraft={draft} initialDocuments={documents} autosave={autosave} />;
}
