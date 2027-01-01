'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CLIENT_ONBOARDING_STEPS, type OnboardingFormData } from '@/types/client';
import type { OnboardingDraft } from '@/lib/client-onboarding/draft';
import { DraftConflict, createDraftSaver, type SaveStatus } from '@/lib/client-onboarding/draft-saver';
import { ORG_CHART_CATEGORY, PNL_CATEGORY } from '@/lib/client-onboarding/documents';
import type { ExistingDoc } from '@/components/client/DocumentUploadSlot';
import ProgressBar from './ProgressBar';
import CompanyBasicsStep from './steps/CompanyBasicsStep';
import LeadershipStep from './steps/LeadershipStep';
import TeamStep from './steps/TeamStep';
import ServicesStep from './steps/ServicesStep';
import ClientsStep from './steps/ClientsStep';
import FinancialsStep from './steps/FinancialsStep';
import SalesProcessStep from './steps/SalesProcessStep';
import OpsCapacityStep from './steps/OpsCapacityStep';
import CompetitorsStep from './steps/CompetitorsStep';
import ReviewStep from './steps/ReviewStep';

interface OnboardingWizardProps {
  enrollmentId: string;
  initialDraft: (OnboardingDraft & { snapshot?: string }) | null;
  initialDocuments: ExistingDoc[];
  autosave: boolean;
}

const SAVE_LABELS: Record<SaveStatus, string> = {
  conflict: 'Saving stopped. This form changed elsewhere or was submitted. Keep this tab open and copy your edits before reopening the form.',
  idle: 'Your answers save automatically as you go.',
  saving: 'Saving…',
  saved: 'All changes saved. You can leave and come back anytime.',
  error: 'Not saved yet. Retrying… Please keep this page open.',
};

export default function OnboardingWizard({ enrollmentId, initialDraft, initialDocuments, autosave }: OnboardingWizardProps) {
  const [currentStep, setCurrentStep] = useState(() =>
    Math.max(0, CLIENT_ONBOARDING_STEPS.findIndex((s) => s.id === initialDraft?.currentStep))
  );
  const [formData, setFormData] = useState<Partial<OnboardingFormData>>(initialDraft?.data ?? {});
  const [documents, setDocuments] = useState<ExistingDoc[]>(initialDocuments);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const router = useRouter();

  // Keep the writer and the loaded snapshot fixed for the life of this form.
  const [writer] = useState(() => crypto.randomUUID());
  const [saver] = useState(() =>
    createDraftSaver<OnboardingDraft>({
      onStatus: setSaveStatus,
      save: async (draft, { keepalive, seq }) => {
        const body = JSON.stringify({ enrollmentId, ...draft, writer, seq, base: initialDraft?.snapshot ?? null });
        const response = await fetch('/api/client/onboarding/draft', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
          // Browsers reject keepalive requests over 64KB.
          keepalive: keepalive && body.length < 60_000,
        });
        if (response.status === 409) throw new DraftConflict();
        if (!response.ok) throw new Error(`Draft save failed (${response.status})`);
      },
    })
  );

  // Save after every edit or step change, but not for the draft we just loaded.
  const lastDraft = useRef({ formData, currentStep });
  useEffect(() => {
    if (!autosave) return;
    if (lastDraft.current.formData === formData && lastDraft.current.currentStep === currentStep) return;
    lastDraft.current = { formData, currentStep };
    saver.update({ data: formData, currentStep: CLIENT_ONBOARDING_STEPS[currentStep].id });
  }, [autosave, saver, formData, currentStep]);

  // Don't lose the last few keystrokes when the tab is closed or backgrounded.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') void saver.flush();
    };
    const onPageHide = () => void saver.flush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      void saver.flush();
    };
  }, [saver]);

  const handleChange = (stepData: any) => {
    const stepId = CLIENT_ONBOARDING_STEPS[currentStep].id;
    setFormData((prev) => ({ ...prev, [stepId]: stepData }));
  };

  // Uploads save on their own. This keeps the list right when a step is reopened.
  const docsFor = (category: string) => documents.filter((d) => d.category === category);
  const updateDocs = (category: string) => (next: ExistingDoc[]) =>
    setDocuments((prev) => [...prev.filter((d) => d.category !== category), ...next]);

  const handleNext = (stepData: any) => {
    const stepId = CLIENT_ONBOARDING_STEPS[currentStep].id;
    setFormData((prev) => ({ ...prev, [stepId]: stepData }));

    if (currentStep < CLIENT_ONBOARDING_STEPS.length - 1) {
      setCurrentStep(currentStep + 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleBack = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  const handleSubmit = async (finalData: OnboardingFormData) => {
    if (saveStatus === 'conflict') {
      alert(SAVE_LABELS.conflict);
      return;
    }
    setIsSubmitting(true);
    saver.stop();
    try {
      const response = await fetch('/api/client/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enrollmentId, ...finalData }),
      });

      if (response.ok) {
        router.push('/client/set-password');
      } else {
        const error = await response.json();
        saver.resume();
        alert(`Error: ${error.message || 'Failed to submit onboarding data'}`);
      }
    } catch (error) {
      saver.resume();
      console.error('Submission error:', error);
      alert('Failed to submit. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderStep = () => {
    const stepId = CLIENT_ONBOARDING_STEPS[currentStep].id;
    const stepData = formData[stepId as keyof OnboardingFormData];

    switch (stepId) {
      case 'company':
        return <CompanyBasicsStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'leadership':
        return <LeadershipStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'team':
        return <TeamStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} documents={docsFor(ORG_CHART_CATEGORY)} onDocumentsChange={updateDocs(ORG_CHART_CATEGORY)} />;
      case 'services':
        return <ServicesStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'clients':
        return <ClientsStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'financials':
        return <FinancialsStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} documents={docsFor(PNL_CATEGORY)} onDocumentsChange={updateDocs(PNL_CATEGORY)} />;
      case 'sales':
        return <SalesProcessStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'ops':
        return <OpsCapacityStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'competitors':
        return <CompetitorsStep initialData={stepData as any} onChange={handleChange} onNext={handleNext} onBack={handleBack} />;
      case 'review':
        return <ReviewStep data={formData as OnboardingFormData} documents={documents} onSubmit={handleSubmit} onBack={handleBack} isSubmitting={isSubmitting} />;
      default:
        return null;
    }
  };

  return (
    <div className="min-h-screen bg-black text-white">
      <div className="max-w-4xl mx-auto py-8 px-4">
        <div className="mb-8 text-center">
          <h1 className="text-4xl md:text-5xl font-anton uppercase mb-2 text-[#E51B23]">
            Intelligence Intake
          </h1>
          <p className="text-[#FFDE59] font-bold mb-1 font-anton tracking-wider">
            {CLIENT_ONBOARDING_STEPS[currentStep].title}
          </p>
          <p className="text-[#666666] text-sm">
            {CLIENT_ONBOARDING_STEPS[currentStep].description}
          </p>
        </div>

        <ProgressBar steps={CLIENT_ONBOARDING_STEPS} currentStep={currentStep} />

        {autosave && (
          <p
            role="status"
            className={`mt-2 text-center text-xs ${saveStatus === 'error' || saveStatus === 'conflict' ? 'text-[#FFDE59]' : 'text-[#666666]'}`}
          >
            {SAVE_LABELS[saveStatus]}
          </p>
        )}

        <div className="mt-8 bg-[#1A1A1A] border border-[#333333] p-8">
          {renderStep()}
        </div>
      </div>
    </div>
  );
}
