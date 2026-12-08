import React, { useRef, useState } from 'react';
import {
  ShieldCheck,
  FileText,
  Scale,
  CheckCircle2,
  Download,
  X,
  LogOut,
  Lock,
  ArrowRight,
  ArrowLeft,
  AlertCircle,
  ExternalLink,
} from 'lucide-react';
import {
  LEGAL_EFFECTIVE_DATE,
  LEGAL_POLICY_VERSION,
  PRIVACY_POLICY_SECTIONS,
  TERMS_AND_CONDITIONS_SECTIONS,
} from '../data/legalPolicies';
import { LegalConsentRecord, UserAccount } from '../types';
import { Shule101Logo } from './Shule101Logo';

interface LegalDocumentsModalProps {
  mode: 'gate' | 'view';
  initialTab?: 'privacy' | 'terms';
  user?: UserAccount | null;
  schoolName?: string;
  existingConsent?: LegalConsentRecord | null;
  isSubmitting?: boolean;
  errorMessage?: string | null;
  onAccept?: () => Promise<void> | void;
  onDecline?: () => void;
  onClose?: () => void;
}

export const LegalDocumentsModal: React.FC<LegalDocumentsModalProps> = ({
  mode,
  initialTab = 'privacy',
  user,
  schoolName,
  existingConsent,
  isSubmitting = false,
  errorMessage = null,
  onAccept,
  onDecline,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'privacy' | 'terms'>(initialTab);
  const [showFullDocument, setShowFullDocument] = useState<boolean>(mode === 'view');
  const [checkedTerms, setCheckedTerms] = useState<boolean>(false);
  const [checkedPrivacy, setCheckedPrivacy] = useState<boolean>(false);
  const [checkedDataScope, setCheckedDataScope] = useState<boolean>(false);
  const overlayRef = useRef<HTMLDivElement | null>(null);

  const checkedCount = [checkedTerms, checkedPrivacy, checkedDataScope].filter(Boolean).length;
  const allChecked = checkedCount === 3;

  const activeSections =
    activeTab === 'privacy' ? PRIVACY_POLICY_SECTIONS : TERMS_AND_CONDITIONS_SECTIONS;

  const roleLabel =
    user?.role === 'parent'
      ? 'Parent / Legal Guardian'
      : user?.role === 'admin'
      ? 'Directorate Administrator'
      : 'Teacher / School Staff';

  const scrollOverlayToTop = () => {
    overlayRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const openDocumentView = (tab: 'privacy' | 'terms') => {
    setActiveTab(tab);
    setShowFullDocument(true);
    scrollOverlayToTop();
  };

  const closeDocumentViewToChecklist = () => {
    setShowFullDocument(false);
    scrollOverlayToTop();
  };

  const handleDownloadCopy = () => {
    const receiptSection = existingConsent
      ? [
          '------------------------------------------------------------',
          'RECORDED CONSENT RECEIPT',
          `Receipt ID: ${existingConsent.receiptId}`,
          `User Name: ${existingConsent.displayName}`,
          `Email: ${existingConsent.email}`,
          `Role: ${existingConsent.role}`,
          `School: ${existingConsent.schoolName} (${existingConsent.schoolId})`,
          `Accepted At (UTC): ${existingConsent.acceptedAtIso}`,
          `Policy Version: ${existingConsent.termsVersion}`,
          `Channel: ${existingConsent.acceptanceChannel}`,
          '------------------------------------------------------------',
          '',
        ].join('\n')
      : '';

    const formatSections = (heading: string, sections: typeof PRIVACY_POLICY_SECTIONS) =>
      [
        `=== ${heading} ===`,
        `Effective Date: ${LEGAL_EFFECTIVE_DATE} | Version: ${LEGAL_POLICY_VERSION}`,
        '',
        ...sections.flatMap((sec) => [
          sec.title,
          ...sec.paragraphs,
          ...(sec.bullets ? sec.bullets.map((b) => `  - ${b}`) : []),
          '',
        ]),
      ].join('\n');

    const fullText = [
      'SHULE 101 SCHOOL INFORMATION SYSTEM',
      'PRIVACY POLICY & TERMS AND CONDITIONS OF SERVICE',
      '',
      receiptSection,
      formatSections('PRIVACY POLICY', PRIVACY_POLICY_SECTIONS),
      formatSections('TERMS AND CONDITIONS OF SERVICE', TERMS_AND_CONDITIONS_SECTIONS),
    ].join('\n');

    const blob = new Blob([fullText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `shule-101-legal-agreement-${LEGAL_POLICY_VERSION}.txt`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleGateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!allChecked || !onAccept || isSubmitting) return;
    await onAccept();
  };

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-slate-950/65 backdrop-blur-xs p-3 pb-8 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="legal-modal-title"
    >
      <div className="min-h-full flex items-start sm:items-center justify-center">
        <div
          className={`bg-white w-full ${
            showFullDocument ? 'max-w-4xl' : 'max-w-2xl'
          } rounded-2xl border border-slate-200 shadow-2xl overflow-hidden flex flex-col my-auto`}
        >
          {/* Header */}
          <div className="px-4 sm:px-6 py-4 sm:py-5 border-b border-slate-200 flex items-start justify-between gap-3 bg-slate-50/70">
            <div className="flex items-start space-x-3 min-w-0">
              <div className="p-2 rounded-xl bg-white border border-slate-200 shrink-0">
                <Shule101Logo variant="mark" size="md" />
              </div>
              <div className="min-w-0">
                <p className="text-xs font-semibold text-indigo-700">
                  {mode === 'gate'
                    ? 'First-Time User Agreement Required'
                    : 'Shule 101 Legal & Compliance Center'}
                </p>
                <h2
                  id="legal-modal-title"
                  className="text-base sm:text-xl font-bold text-slate-900 tracking-tight"
                >
                  Privacy Policy &amp; Terms and Conditions
                </h2>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-1">
                  <span>Version {LEGAL_POLICY_VERSION}</span>
                  <span aria-hidden="true">·</span>
                  <span>Effective {LEGAL_EFFECTIVE_DATE}</span>
                  {(schoolName || user?.schoolName) && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-medium text-slate-700">
                        {schoolName || user?.schoolName}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleDownloadCopy}
                className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 flex items-center space-x-1.5 transition whitespace-nowrap"
                title="Download full Privacy Policy & Terms copy"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                <span className="hidden sm:inline">Download Copy</span>
              </button>

              {mode === 'view' && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="Close legal policy modal"
                  className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-500 hover:text-slate-800 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* Account & Recorded Consent Summary Strip */}
          {mode === 'gate' && user && (
            <div className="px-4 sm:px-6 py-3 bg-amber-50/70 border-b border-amber-200/80 flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 text-xs text-amber-950">
              <div className="flex items-start sm:items-center space-x-2 min-w-0">
                <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5 sm:mt-0" />
                <span className="break-words">
                  Signing in as <strong>{user.name}</strong> ({user.email}) · Role:{' '}
                  <strong>{roleLabel}</strong>
                </span>
              </div>
              <span className="text-[11px] font-medium text-amber-800 shrink-0">
                Required once before portal access
              </span>
            </div>
          )}

          {mode === 'view' && existingConsent && (
            <div className="px-4 sm:px-6 py-3 bg-emerald-50/70 border-b border-emerald-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-emerald-950">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>
                  Agreed by <strong>{existingConsent.email}</strong> on{' '}
                  <span className="font-mono tabular-nums">
                    {new Date(existingConsent.acceptedAtIso).toLocaleString()}
                  </span>
                </span>
              </div>
              <span className="font-mono text-[11px] text-emerald-800 tabular-nums">
                Receipt ID: {existingConsent.receiptId}
              </span>
            </div>
          )}

          {showFullDocument ? (
            <>
              {/* Document Segmented Tabs + Back Link (when opened from Gate) */}
              <div className="px-4 sm:px-6 pt-3.5 pb-3 border-b border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="grid grid-cols-2 sm:inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/80 w-full sm:w-auto">
                  <button
                    id="legal-tab-privacy"
                    type="button"
                    onClick={() => setActiveTab('privacy')}
                    className={`px-3 sm:px-4 py-2 rounded-md text-xs font-semibold transition flex items-center justify-center space-x-1.5 ${
                      activeTab === 'privacy'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span className="truncate">Privacy Policy</span>
                  </button>
                  <button
                    id="legal-tab-terms"
                    type="button"
                    onClick={() => setActiveTab('terms')}
                    className={`px-3 sm:px-4 py-2 rounded-md text-xs font-semibold transition flex items-center justify-center space-x-1.5 ${
                      activeTab === 'terms'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Scale className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                    <span className="truncate">Terms &amp; Conditions</span>
                  </button>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-3">
                  <span className="text-xs text-slate-500 flex items-center space-x-1.5">
                    <FileText className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    <span>
                      {activeTab === 'privacy'
                        ? '7 Sections · Data Protection'
                        : '9 Sections · Service Rules'}
                    </span>
                  </span>

                  {mode === 'gate' && (
                    <button
                      type="button"
                      onClick={closeDocumentViewToChecklist}
                      className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-xs font-semibold flex items-center space-x-1.5 transition shrink-0"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Agreement</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable Legal Document Body (desktop bounded scroll, mobile outer full-screen scroll) */}
              <div className="px-4 sm:px-6 py-5 space-y-6 bg-white sm:max-h-[58vh] sm:overflow-y-auto">
                {activeSections.map((section) => (
                  <section
                    key={section.id}
                    className="pb-5 border-b border-slate-100 last:border-b-0 last:pb-0"
                  >
                    <h3 className="text-sm font-bold text-slate-900 mb-2">{section.title}</h3>
                    <div className="space-y-2.5 text-[13px] text-slate-700 leading-relaxed">
                      {section.paragraphs.map((p, idx) => (
                        <p key={idx}>{p}</p>
                      ))}
                    </div>
                    {section.bullets && section.bullets.length > 0 && (
                      <ul className="mt-3 space-y-2 pl-4 list-disc text-[13px] text-slate-700 leading-relaxed">
                        {section.bullets.map((item, idx) => (
                          <li key={idx}>{item}</li>
                        ))}
                      </ul>
                    )}
                  </section>
                ))}

                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
                  <strong className="text-slate-800">Privacy &amp; Compliance Contact:</strong> For data
                  access, correction, erasure requests, or legal notices, contact your participating School
                  administration or Shule 101 Privacy Compliance Desk at{' '}
                  <span className="font-semibold text-indigo-700">support@shule101.edu</span>.
                </div>
              </div>

              {/* Footer when viewing full document */}
              <div className="px-4 sm:px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <span className="text-xs text-slate-500">
                  Shule 101 · Privacy &amp; Terms Compliance Record
                </span>

                {mode === 'gate' ? (
                  <button
                    id="legal-back-to-consent-btn"
                    type="button"
                    onClick={closeDocumentViewToChecklist}
                    className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold flex items-center justify-center space-x-2 transition"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Return to Consent Checkboxes ({checkedCount}/3 checked)</span>
                  </button>
                ) : (
                  onClose && (
                    <button
                      type="button"
                      onClick={onClose}
                      className="w-full sm:w-auto px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition"
                    >
                      Close
                    </button>
                  )
                )}
              </div>
            </>
          ) : (
            <form onSubmit={handleGateSubmit} className="bg-white">
              {/* Document Links Section */}
              <div className="px-4 sm:px-6 pt-4 pb-4 border-b border-slate-200 space-y-3">
                <p className="text-xs sm:text-[13px] text-slate-600 leading-relaxed">
                  Because Shule 101 stores email addresses and educational records for parents,
                  pupils, and teachers, please review the full legal documents below and confirm all
                  three boxes to proceed.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <button
                    id="legal-view-privacy-link"
                    type="button"
                    onClick={() => openDocumentView('privacy')}
                    className="w-full p-3 rounded-xl border border-indigo-200 bg-indigo-50/50 hover:bg-indigo-50 text-left flex items-center justify-between gap-3 transition group"
                  >
                    <div className="flex items-start space-x-2.5 min-w-0">
                      <ShieldCheck className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-indigo-950 group-hover:text-indigo-700">
                          View Privacy Policy
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Parent, pupil &amp; teacher data safeguards (7 sections)
                        </div>
                      </div>
                    </div>
                    <ExternalLink className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  </button>

                  <button
                    id="legal-view-terms-link"
                    type="button"
                    onClick={() => openDocumentView('terms')}
                    className="w-full p-3 rounded-xl border border-indigo-200 bg-indigo-50/50 hover:bg-indigo-50 text-left flex items-center justify-between gap-3 transition group"
                  >
                    <div className="flex items-start space-x-2.5 min-w-0">
                      <Scale className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-indigo-950 group-hover:text-indigo-700">
                          View Terms &amp; Conditions
                        </div>
                        <div className="text-[11px] text-slate-600">
                          Service rules, acceptable use &amp; liability (9 sections)
                        </div>
                      </div>
                    </div>
                    <ExternalLink className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                  </button>
                </div>
              </div>

              {/* Three Mandatory Checkboxes + Action Footer */}
              <div className="px-4 sm:px-6 py-4 bg-slate-50 space-y-4">
                {errorMessage && (
                  <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start space-x-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                    <span>{errorMessage}</span>
                  </div>
                )}

                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">
                    Required Confirmations
                  </span>
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                      allChecked
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-slate-200 text-slate-700'
                    }`}
                  >
                    {checkedCount} of 3 checked
                  </span>
                </div>

                <div className="space-y-2.5">
                  <label className="flex items-start space-x-3 cursor-pointer select-none min-h-[44px] p-2.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 transition">
                    <input
                      id="consent-checkbox-terms"
                      type="checkbox"
                      checked={checkedTerms}
                      onChange={(e) => setCheckedTerms(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                    />
                    <span className="text-xs text-slate-700 leading-relaxed">
                      I have read and agree to be legally bound by the{' '}
                      <button
                        type="button"
                        onClick={() => openDocumentView('terms')}
                        className="font-semibold text-indigo-700 underline hover:text-indigo-900"
                      >
                        Shule 101 Terms and Conditions of Service
                      </button>{' '}
                      ({LEGAL_POLICY_VERSION}).
                    </span>
                  </label>

                  <label className="flex items-start space-x-3 cursor-pointer select-none min-h-[44px] p-2.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 transition">
                    <input
                      id="consent-checkbox-privacy"
                      type="checkbox"
                      checked={checkedPrivacy}
                      onChange={(e) => setCheckedPrivacy(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                    />
                    <span className="text-xs text-slate-700 leading-relaxed">
                      I have read and consent to the{' '}
                      <button
                        type="button"
                        onClick={() => openDocumentView('privacy')}
                        className="font-semibold text-indigo-700 underline hover:text-indigo-900"
                      >
                        Shule 101 Privacy Policy
                      </button>
                      , including collection of my email address, account metadata, and a
                      timestamped record of this consent.
                    </span>
                  </label>

                  <label className="flex items-start space-x-3 cursor-pointer select-none min-h-[44px] p-2.5 rounded-xl bg-white border border-slate-200 hover:border-indigo-300 transition">
                    <input
                      id="consent-checkbox-child-data"
                      type="checkbox"
                      checked={checkedDataScope}
                      onChange={(e) => setCheckedDataScope(e.target.checked)}
                      className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 shrink-0"
                    />
                    <span className="text-xs text-slate-700 leading-relaxed">
                      {user?.role === 'parent'
                        ? 'I confirm that I am the authorized parent or legal guardian for the linked pupil(s) and consent to the School and Shule 101 processing pupil academic, attendance, and fee records as described.'
                        : 'I confirm that I am authorized by my participating School to access portal records and will maintain strict confidentiality over all parent, pupil, and teacher personal data.'}
                    </span>
                  </label>
                </div>

                <div className="pt-3 flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-200">
                  <button
                    id="legal-decline-btn"
                    type="button"
                    onClick={onDecline}
                    disabled={isSubmitting}
                    className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700 flex items-center justify-center space-x-1.5 transition disabled:opacity-60"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Decline &amp; Sign Out</span>
                  </button>

                  <button
                    id="legal-accept-btn"
                    type="submit"
                    disabled={!allChecked || isSubmitting}
                    className={`w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl text-xs sm:text-sm font-bold text-white flex items-center justify-center space-x-2 transition shadow-sm ${
                      allChecked
                        ? 'bg-indigo-600 hover:bg-indigo-700'
                        : 'bg-slate-300 text-slate-600 cursor-not-allowed shadow-none'
                    }`}
                  >
                    {isSubmitting ? (
                      <>
                        <div className="w-4 h-4 border-2 border-white/40 border-t-white rounded-full animate-spin" />
                        <span>Recording Legal Consent...</span>
                      </>
                    ) : (
                      <>
                        <span>I Agree &amp; Proceed to Portal</span>
                        <ArrowRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
