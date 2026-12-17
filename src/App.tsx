/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useCallback, useMemo, lazy, Suspense } from 'react';
import { ArrowLeft } from 'lucide-react';
import { SchoolProvider, useSchool } from './context/SchoolContext';
import { Navbar } from './components/Navbar';
import { Shule101Logo } from './components/Shule101Logo';
import { ErrorBoundary } from './components/ErrorBoundary';
import { resendFirebaseVerificationEmail, mapFirebaseAuthError } from './firebase';

const LoginPage = lazy(() =>
  import('./components/LoginPage').then((m) => ({ default: m.LoginPage }))
);
const DashboardView = lazy(() =>
  import('./components/DashboardView').then((m) => ({ default: m.DashboardView }))
);

const PerformanceView = lazy(() =>
  import('./components/PerformanceView').then((m) => ({ default: m.PerformanceView }))
);
const AttendanceView = lazy(() =>
  import('./components/AttendanceView').then((m) => ({ default: m.AttendanceView }))
);
const FeesView = lazy(() =>
  import('./components/FeesView').then((m) => ({ default: m.FeesView }))
);
const MessagingView = lazy(() =>
  import('./components/MessagingView').then((m) => ({ default: m.MessagingView }))
);
const StudentDirectoryView = lazy(() =>
  import('./components/StudentDirectoryView').then((m) => ({ default: m.StudentDirectoryView }))
);
const ParentPortalView = lazy(() =>
  import('./components/ParentPortalView').then((m) => ({ default: m.ParentPortalView }))
);
const AdminView = lazy(() =>
  import('./components/AdminView').then((m) => ({ default: m.AdminView }))
);
const Forbidden403View = lazy(() =>
  import('./components/Forbidden403View').then((m) => ({ default: m.Forbidden403View }))
);
const ReportCardModal = lazy(() =>
  import('./components/ReportCardModal').then((m) => ({ default: m.ReportCardModal }))
);
const PaymentModal = lazy(() =>
  import('./components/PaymentModal').then((m) => ({ default: m.PaymentModal }))
);
const AddStudentModal = lazy(() =>
  import('./components/AddStudentModal').then((m) => ({ default: m.AddStudentModal }))
);
const StudentDetailModal = lazy(() =>
  import('./components/StudentDetailModal').then((m) => ({ default: m.StudentDetailModal }))
);
const TwoFactorAuthModal = lazy(() =>
  import('./components/TwoFactorAuthModal').then((m) => ({ default: m.TwoFactorAuthModal }))
);
const LegalDocumentsModal = lazy(() =>
  import('./components/LegalDocumentsModal').then((m) => ({ default: m.LegalDocumentsModal }))
);

const ViewFallback: React.FC = () => (
  <div className="flex items-center justify-center py-16 text-xs font-semibold text-slate-500">
    Loading module...
  </div>
);

const TAB_LABELS: Record<string, string> = {
  dashboard: 'Dashboard',
  performance: 'Academic Performance',
  attendance: 'Attendance Register',
  fees: 'Student Fees',
  messaging: 'Parent Messaging',
  students: 'Student Directory',
};

const MainContent: React.FC = () => {
  const {
    activeRole,
    activeDivision,
    isDirectorateAdmin,
    accessibleStudents,
    accessibleInvoices,
    currentUser,
    adminSession,
    logout,
    logoutAdminSession,
    refreshEmailVerification,
    currentUserConsent,
    hasAcceptedCurrentLegalPolicies,
    recordLegalConsentAcceptance,
    logSecurityEvent,
  } = useSchool();

  const isTeacherOnly = activeRole === 'staff' && activeDivision === 'teacher' && !isDirectorateAdmin;
  const canEnrollStudents =
    isDirectorateAdmin ||
    (activeRole === 'staff' && (activeDivision === 'finance' || activeDivision === 'principal'));

  const accessibleStudentIdSet = useMemo(
    () => new Set(accessibleStudents.map((s) => s.id)),
    [accessibleStudents]
  );
  const accessibleInvoiceIdSet = useMemo(
    () => new Set(accessibleInvoices.map((inv) => inv.id)),
    [accessibleInvoices]
  );

  const [verifyBannerDismissed, setVerifyBannerDismissed] = useState<boolean>(false);
  const [verifyBusy, setVerifyBusy] = useState<boolean>(false);
  const [verifyNotice, setVerifyNotice] = useState<string | null>(null);
  const [legalSubmitting, setLegalSubmitting] = useState<boolean>(false);
  const [legalError, setLegalError] = useState<string | null>(null);
  const [legalViewerTab, setLegalViewerTab] = useState<'privacy' | 'terms' | null>(null);

  // Navigation tab & Back history state
  const [currentTab, setCurrentTab] = useState<string>('dashboard');
  const [tabHistory, setTabHistory] = useState<string[]>([]);

  useEffect(() => {
    if (!currentUser) {
      setTabHistory([]);
    }
  }, [currentUser]);

  useEffect(() => {
    if (activeRole === 'parent' && currentTab !== 'dashboard' && currentTab !== 'messaging' && currentTab !== 'admin') {
      setCurrentTab('dashboard');
    }
  }, [activeRole, currentTab]);

  // 2FA and Security Interception State
  const [is2FAModalOpen, setIs2FAModalOpen] = useState<boolean>(false);
  const [twoFactorTargetEmail, setTwoFactorTargetEmail] = useState<string>('');
  const [simulatedForbidden, setSimulatedForbidden] = useState<boolean>(false);

  // Modals state
  const [reportCardStudentId, setReportCardStudentId] = useState<string | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState<boolean>(false);
  const [paymentInvoiceId, setPaymentInvoiceId] = useState<string | undefined>(undefined);
  const [isAddStudentOpen, setIsAddStudentOpen] = useState<boolean>(false);
  const [detailStudentId, setDetailStudentId] = useState<string | null>(null);

  // Sync URL hash / pathname on initial load and route changes
  const checkUrlRoute = useCallback(() => {
    try {
      const pathname = window.location.pathname.toLowerCase();
      const hash = window.location.hash.toLowerCase();
      const search = window.location.search;
      const params = new URLSearchParams(search);

      if (
        pathname.includes('/admin') ||
        hash === '#admin' ||
        params.get('tab') === 'admin' ||
        params.get('view') === 'admin' ||
        params.get('section') === 'admin'
      ) {
        setCurrentTab('admin');
      }
    } catch {
      // Ignore URL parse errors in isolated sandboxes
    }
  }, []);

  useEffect(() => {
    checkUrlRoute();

    const handlePopState = () => {
      checkUrlRoute();
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handlePopState);

    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handlePopState);
    };
  }, [checkUrlRoute]);

  // Auto-open 2FA challenge immediately when user accesses Admin Portal via URL
  useEffect(() => {
    if (
      currentTab === 'admin' &&
      !simulatedForbidden &&
      (!adminSession || !currentUser?.isAdmin)
    ) {
      setIs2FAModalOpen(true);
    }
  }, [currentTab, simulatedForbidden, adminSession, currentUser]);

  // Sync browser history state when changing tabs
  const handleNavigateTab = (tab: string) => {
    if (tab !== currentTab && currentTab !== 'admin') {
      setTabHistory((prev) => [...prev.slice(-19), currentTab]);
    }
    setCurrentTab(tab);
    setSimulatedForbidden(false);

    try {
      if (tab === 'admin') {
        window.history.pushState(null, '', '#admin');
      } else if (window.location.pathname.toLowerCase().includes('/admin')) {
        window.history.pushState(null, '', '/');
      } else if (window.location.hash.toLowerCase() === '#admin') {
        window.history.pushState(null, '', '#dashboard');
      }
    } catch {
      // Safe fallback
    }
  };

  const handleGoBack = () => {
    const previousTab = tabHistory.length > 0 ? tabHistory[tabHistory.length - 1] : 'dashboard';
    setTabHistory((prev) => prev.slice(0, -1));
    setCurrentTab(previousTab === 'admin' ? 'dashboard' : previousTab);
    setSimulatedForbidden(false);

    try {
      if (window.location.pathname.toLowerCase().includes('/admin')) {
        window.history.pushState(null, '', '/');
      } else if (window.location.hash.toLowerCase() === '#admin') {
        window.history.pushState(null, '', '#dashboard');
      }
    } catch {
      // Safe fallback
    }
  };

  // If user requests 2FA verification from 403 or Login
  const handleTriggerAdmin2FA = (targetEmail?: string) => {
    if (targetEmail) {
      setTwoFactorTargetEmail(targetEmail);
    }
    setIs2FAModalOpen(true);
  };

  const handle2FASuccess = () => {
    setIs2FAModalOpen(false);
    setSimulatedForbidden(false);
    setCurrentTab('admin');
    try {
      window.history.pushState(null, '', '#admin');
    } catch {
      // Safe
    }
  };

  // If no user is authenticated AND not accessing admin via URL
  if (!currentUser && currentTab !== 'admin' && !simulatedForbidden) {
    return (
      <Suspense fallback={<ViewFallback />}>
        <LoginPage />
      </Suspense>
    );
  }

  // MANDATORY FIRST-TIME LEGAL CONSENT GATE (Privacy Policy & Terms and Conditions)
  // Blocks portal & admin access until first-time users affirmatively agree.
  if (currentUser && !hasAcceptedCurrentLegalPolicies) {
    return (
      <div className="min-h-screen bg-slate-100">
        <Suspense fallback={<ViewFallback />}>
          <LegalDocumentsModal
            mode="gate"
            initialTab="privacy"
            user={currentUser}
            schoolName={currentUser.schoolName}
            isSubmitting={legalSubmitting}
            errorMessage={legalError}
            onAccept={async () => {
              setLegalError(null);
              setLegalSubmitting(true);
              try {
                await recordLegalConsentAcceptance('portal_gate');
              } catch (err) {
                setLegalError(
                  err instanceof Error
                    ? err.message
                    : 'Unable to record consent acceptance. Please try again.'
                );
              } finally {
                setLegalSubmitting(false);
              }
            }}
            onDecline={() => {
              setLegalError(null);
              logoutAdminSession();
              logout();
              setCurrentTab('dashboard');
            }}
          />
        </Suspense>
      </div>
    );
  }

  // Handlers for standard school modals (validated against authorized student/invoice scope)
  const handleOpenReportCard = (studentId: string) => {
    if (!accessibleStudentIdSet.has(studentId)) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/students/${studentId}/report-card`,
        details: `Blocked unauthorized Report Card IDOR request for ${studentId}.`,
        status: 'blocked',
      });
      return;
    }
    setReportCardStudentId(studentId);
  };

  const handleOpenPaymentModal = (invoiceId?: string) => {
    if (isTeacherOnly) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'teacher',
        ipAddress: 'client-session',
        targetResource: `/fees/payment/${invoiceId || 'modal'}`,
        details: 'Blocked Teacher attempt to open Fee Payment modal.',
        status: 'blocked',
      });
      return;
    }
    if (invoiceId && !accessibleInvoiceIdSet.has(invoiceId)) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/fees/payment/${invoiceId}`,
        details: `Blocked unauthorized Fee Payment IDOR request for invoice ${invoiceId}.`,
        status: 'blocked',
      });
      return;
    }
    setPaymentInvoiceId(invoiceId);
    setIsPaymentModalOpen(true);
  };

  const handleOpenStudentDetail = (studentId: string) => {
    if (!accessibleStudentIdSet.has(studentId)) {
      logSecurityEvent({
        eventType: 'AUTH_FAILURE_403',
        severity: 'high',
        actorEmail: currentUser?.email || 'unauthenticated',
        ipAddress: 'client-session',
        targetResource: `/students/${studentId}`,
        details: `Blocked unauthorized Student Detail IDOR request for ${studentId}.`,
        status: 'blocked',
      });
      return;
    }
    setDetailStudentId(studentId);
  };

  // -------------------------------------------------------------
  // ADMIN SECTION ROUTE INTERCEPTION & 403 FORBIDDEN LOGIC
  // -------------------------------------------------------------
  if (currentTab === 'admin' || simulatedForbidden) {
    // 1. If user is in simulated 403 mode or has no active Firebase-verified admin session
    if (simulatedForbidden || !adminSession || !currentUser?.isAdmin) {
      return (
        <Suspense fallback={<ViewFallback />}>
          <Forbidden403View
            attemptedPath="/admin"
            onAuthenticate2FA={() => handleTriggerAdmin2FA(currentUser?.email || '')}
            onReturnHome={() => handleNavigateTab('dashboard')}
          />

          {is2FAModalOpen && (
            <TwoFactorAuthModal
              targetEmail={twoFactorTargetEmail}
              onClose={() => setIs2FAModalOpen(false)}
              onSuccess={handle2FASuccess}
            />
          )}
        </Suspense>
      );
    }

    // 2. User has active, verified 2FA admin clearance
    return (
      <Suspense fallback={<ViewFallback />}>
        <AdminView
          onExitAdmin={() => handleNavigateTab('dashboard')}
          onSimulate403={() => setSimulatedForbidden(true)}
        />

        {is2FAModalOpen && (
          <TwoFactorAuthModal
            targetEmail={twoFactorTargetEmail}
            onClose={() => setIs2FAModalOpen(false)}
            onSuccess={handle2FASuccess}
          />
        )}
      </Suspense>
    );
  }

  // -------------------------------------------------------------
  // STANDARD SCHOOL PORTAL VIEWS (Staff / Teacher / Parent)
  // -------------------------------------------------------------
  return (
    <div className="min-h-screen bg-slate-100/60 text-slate-900 flex flex-col antialiased">
      {/* Top Navigation */}
      <Navbar
        currentTab={currentTab}
        setCurrentTab={handleNavigateTab}
        onOpenAddStudent={() => setIsAddStudentOpen(true)}
      />

      {/* Firebase Email Verification Banner for newly registered Email/Password accounts */}
      {currentUser?.authProvider === 'firebase_email' &&
        currentUser?.emailVerified === false &&
        !verifyBannerDismissed && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2.5 text-xs text-amber-900">
            <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span className="font-bold">Verify your email ({currentUser.email}): </span>
                <span>
                  {verifyNotice ||
                    'Check your inbox for the verification link to unlock full profile syncing and account recovery.'}
                </span>
              </div>
              <div className="flex items-center space-x-2 flex-shrink-0">
                <button
                  type="button"
                  disabled={verifyBusy}
                  onClick={async () => {
                    setVerifyBusy(true);
                    try {
                      await resendFirebaseVerificationEmail();
                      setVerifyNotice('Verification email resent. Check your inbox or spam folder.');
                    } catch (err) {
                      setVerifyNotice(mapFirebaseAuthError(err));
                    } finally {
                      setVerifyBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-md bg-white border border-amber-300 font-semibold text-amber-900 hover:bg-amber-100 transition disabled:opacity-60"
                >
                  Resend Email
                </button>
                <button
                  type="button"
                  disabled={verifyBusy}
                  onClick={async () => {
                    setVerifyBusy(true);
                    try {
                      const ok = await refreshEmailVerification();
                      setVerifyNotice(
                        ok
                          ? 'Email verified! Your account is now fully verified.'
                          : 'Not verified yet — click the link in your email first, then check again.'
                      );
                    } finally {
                      setVerifyBusy(false);
                    }
                  }}
                  className="px-2.5 py-1 rounded-md bg-amber-600 text-white font-semibold hover:bg-amber-700 transition disabled:opacity-60"
                >
                  I&apos;ve Verified
                </button>
                <button
                  type="button"
                  onClick={() => setVerifyBannerDismissed(true)}
                  className="px-2 py-1 text-amber-700 hover:text-amber-950 font-semibold"
                >
                  Dismiss
                </button>
              </div>
            </div>
          </div>
        )}

      {/* Main View Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {((activeRole === 'staff' && currentTab !== 'dashboard') ||
          (activeRole === 'parent' && currentTab === 'messaging')) && (
          <div className="mb-4 flex items-center justify-between">
            <button
              id="app-contextual-back-btn"
              type="button"
              onClick={handleGoBack}
              className="inline-flex items-center space-x-1.5 px-3.5 py-1.5 bg-white hover:bg-slate-50 text-slate-700 hover:text-indigo-700 border border-slate-200 rounded-xl text-xs font-semibold shadow-2xs transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>
                {activeRole === 'parent'
                  ? 'Back to Parent Portal'
                  : `Back to ${
                      TAB_LABELS[tabHistory.length > 0 ? tabHistory[tabHistory.length - 1] : 'dashboard'] ||
                      'Dashboard'
                    }`}
              </span>
            </button>
          </div>
        )}
        <Suspense fallback={<ViewFallback />}>
          {activeRole === 'parent' ? (
            /* Parent Portal Experience */
            currentTab === 'messaging' ? (
              <MessagingView />
            ) : (
              <ParentPortalView
                onOpenReportCard={handleOpenReportCard}
                onOpenPaymentModal={handleOpenPaymentModal}
                onNavigateToMessaging={() => handleNavigateTab('messaging')}
              />
            )
          ) : (
            /* Staff / Faculty Dashboard Views */
            <>
              {currentTab === 'dashboard' && (
                <DashboardView
                  onNavigate={(tab) => handleNavigateTab(tab)}
                  onNavigateToTab={(tab) => handleNavigateTab(tab)}
                  onOpenPaymentModal={handleOpenPaymentModal}
                  onOpenStudentDetail={handleOpenStudentDetail}
                />
              )}

              {currentTab === 'performance' && (
                <PerformanceView onOpenReportCard={handleOpenReportCard} />
              )}

              {currentTab === 'attendance' && <AttendanceView />}

              {currentTab === 'fees' &&
                (isTeacherOnly ? (
                  <Forbidden403View
                    attemptedPath="/fees"
                    onReturnHome={handleGoBack}
                  />
                ) : (
                  <FeesView
                    onOpenPaymentModal={handleOpenPaymentModal}
                    onNavigateToDashboard={handleGoBack}
                  />
                ))}

              {currentTab === 'messaging' && <MessagingView />}

              {currentTab === 'students' && (
                <StudentDirectoryView
                  onOpenAddStudent={() => setIsAddStudentOpen(true)}
                  onOpenStudentDetail={handleOpenStudentDetail}
                  onOpenReportCard={handleOpenReportCard}
                  onNavigateToMessaging={() => handleNavigateTab('messaging')}
                />
              )}
            </>
          )}
        </Suspense>
      </main>

      {/* Footer */}
      <footer className="bg-white border-t border-slate-200 py-3.5 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-2.5">
          <div className="flex items-center space-x-2">
            <Shule101Logo variant="mark" size="sm" />
            <span className="font-bold text-[#261611]">Shule 101</span>
            <span className="text-slate-300">•</span>
            <span className="text-amber-800 italic font-medium">connect . simplify and grow</span>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
            <button
              type="button"
              id="footer-privacy-link"
              onClick={() => setLegalViewerTab('privacy')}
              className="text-xs text-slate-500 hover:text-indigo-600 font-semibold transition"
            >
              Privacy Policy
            </button>
            <span className="text-slate-300">·</span>
            <button
              type="button"
              id="footer-terms-link"
              onClick={() => setLegalViewerTab('terms')}
              className="text-xs text-slate-500 hover:text-indigo-600 font-semibold transition"
            >
              Terms &amp; Conditions
            </button>
            <span className="text-slate-300">·</span>
            <span className="text-slate-400 text-[11px]">Academic Year 2025/2026 · Term 2 Active · National Registry</span>
          </div>
        </div>
      </footer>

      {/* Global Modals */}
      <Suspense fallback={null}>
        {isAddStudentOpen && canEnrollStudents && (
          <AddStudentModal
            onClose={() => setIsAddStudentOpen(false)}
            onSuccess={() => handleNavigateTab('students')}
          />
        )}

        {detailStudentId && accessibleStudentIdSet.has(detailStudentId) && (
          <StudentDetailModal
            studentId={detailStudentId}
            onClose={() => setDetailStudentId(null)}
            onOpenReportCard={handleOpenReportCard}
            onOpenPaymentModal={handleOpenPaymentModal}
          />
        )}

        {reportCardStudentId && accessibleStudentIdSet.has(reportCardStudentId) && (
          <ReportCardModal
            studentId={reportCardStudentId}
            onClose={() => setReportCardStudentId(null)}
          />
        )}

        {isPaymentModalOpen &&
          !isTeacherOnly &&
          (!paymentInvoiceId || accessibleInvoiceIdSet.has(paymentInvoiceId)) && (
            <PaymentModal
              invoiceId={paymentInvoiceId}
              onClose={() => {
                setIsPaymentModalOpen(false);
                setPaymentInvoiceId(undefined);
              }}
            />
          )}

        {is2FAModalOpen && (
          <TwoFactorAuthModal
            targetEmail={twoFactorTargetEmail}
            onClose={() => setIs2FAModalOpen(false)}
            onSuccess={handle2FASuccess}
          />
        )}

        {legalViewerTab && (
          <LegalDocumentsModal
            mode="view"
            initialTab={legalViewerTab}
            user={currentUser}
            schoolName={currentUser?.schoolName}
            existingConsent={currentUserConsent}
            onClose={() => setLegalViewerTab(null)}
          />
        )}
      </Suspense>
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <SchoolProvider>
        <MainContent />
      </SchoolProvider>
    </ErrorBoundary>
  );
}
