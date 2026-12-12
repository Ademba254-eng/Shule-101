import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  Lock,
  Mail,
  Key,
  X,
  CheckCircle2,
  RefreshCw,
  ArrowRight,
  ShieldAlert,
  ArrowLeft,
  BadgeCheck,
  Smartphone,
  Copy,
  Check,
} from 'lucide-react';
import { useSchool } from '../context/SchoolContext';
import {
  auth,
  checkIsFirebaseAdmin,
  signInWithFirebaseEmail,
  signInWithFirebaseGoogle,
  resendFirebaseVerificationEmail,
  refreshFirebaseEmailVerification,
  getAdminSecurityConfigStatus,
  getAdminTotpStatus,
  generateTotpSecretBase32,
  buildTotpOtpAuthUri,
  enrollAdminTotpSecret,
  getSuperAdminSuccessionConfig,
  claimSuperAdminSuccession,
  mapFirebaseAuthError,
} from '../firebase';
import { AdminLevel, FirebaseRecoveryConfigStatus, FirebaseTotpStatus } from '../types';

interface TwoFactorAuthModalProps {
  isOpen?: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialEmail?: string;
  targetEmail?: string;
}

export const TwoFactorAuthModal: React.FC<TwoFactorAuthModalProps> = ({
  isOpen = true,
  onClose,
  onSuccess,
  initialEmail,
  targetEmail,
}) => {
  const { verifyAdmin2FA, currentSchool, logSecurityEvent } = useSchool();
  const effectiveEmail = targetEmail || initialEmail || '';

  const [step, setStep] = useState<'signin' | 'verify_email' | 'challenge'>('signin');
  const [adminEmail, setAdminEmail] = useState<string>(effectiveEmail);
  const [signInPassword, setSignInPassword] = useState<string>('');
  const [verifiedAdminTitle, setVerifiedAdminTitle] = useState<string>('Directorate Administrator');
  const [verifiedAdminName, setVerifiedAdminName] = useState<string>('');
  const [verifiedAdminLevel, setVerifiedAdminLevel] = useState<AdminLevel | null>(null);
  const [isDesignatedSuccessor, setIsDesignatedSuccessor] = useState<boolean>(false);
  const [showSuccessionClaim, setShowSuccessionClaim] = useState<boolean>(false);
  const [claimKeyInput, setClaimKeyInput] = useState<string>('');
  const [claimingBusy, setClaimingBusy] = useState<boolean>(false);
  const [hasPasswordProvider, setHasPasswordProvider] = useState<boolean>(false);
  const [hasGoogleProvider, setHasGoogleProvider] = useState<boolean>(false);

  const [method, setMethod] = useState<'totp' | 'firebase_reauth' | 'recovery_key'>('totp');
  const [challengeSecret, setChallengeSecret] = useState<string>('');
  const [totpStatus, setTotpStatus] = useState<FirebaseTotpStatus>({ enrolled: false });
  const [totpSetupSecret, setTotpSetupSecret] = useState<string>(() => generateTotpSecretBase32());
  const [copiedSetupKey, setCopiedSetupKey] = useState<boolean>(false);
  const [copiedOtpUri, setCopiedOtpUri] = useState<boolean>(false);
  const [recoveryConfigStatus, setRecoveryConfigStatus] = useState<FirebaseRecoveryConfigStatus>({
    configured: false,
  });

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const evaluateActiveFirebaseAdmin = useCallback(async () => {
    const fbUser = auth.currentUser;
    if (!fbUser) {
      setStep('signin');
      return;
    }

    setAdminEmail(fbUser.email || effectiveEmail || '');
    const providers = fbUser.providerData?.map((p) => p.providerId) || [];
    setHasPasswordProvider(providers.includes('password'));
    setHasGoogleProvider(providers.includes('google.com'));

    if (!fbUser.emailVerified) {
      setStep('verify_email');
      return;
    }

    try {
      const check = await checkIsFirebaseAdmin(fbUser);
      if (!check.isAdmin) {
        setStep('signin');
        setVerifiedAdminLevel(null);
        setIsDesignatedSuccessor(false);
        setErrorMessage(
          check.revokedSessionBlocked
            ? 'Your administrator credentials or active session were revoked by the Super Administrator. Sign in fresh only if re-authorized.'
            : check.provisioningError
            ? check.provisioningError
            : `403 Forbidden: Account ${fbUser.email || fbUser.uid} has not been added to the Admin Registry (/admins). Only administrators added and approved by the Super Administrator can access the Admin Portal.`
        );
        logSecurityEvent({
          eventType: 'AUTH_FAILURE_403',
          severity: 'high',
          actorEmail: fbUser.email || 'unknown@firebase',
          ipAddress: 'client-session',
          targetResource: '/admin',
          details: check.revokedSessionBlocked
            ? `Revoked admin session blocked for UID ${fbUser.uid}.`
            : `Admin entry refused: UID ${fbUser.uid} is not registered in /admins.`,
          status: 'blocked',
        });
        return;
      }

      const level = check.adminLevel || 'department_admin';
      setVerifiedAdminLevel(level);
      setMethod('totp');
      setVerifiedAdminTitle(
        check.adminRecord?.title ||
          (level === 'super_admin'
            ? 'Super Administrator'
            : level === 'system_admin'
            ? 'System Administrator'
            : 'Department Administrator')
      );
      setVerifiedAdminName(
        check.adminRecord?.displayName || fbUser.displayName || fbUser.email || 'Administrator'
      );
      setStep('challenge');
      setErrorMessage(null);

      try {
        const fetchedTotp = await getAdminTotpStatus();
        setTotpStatus(fetchedTotp);
      } catch {
        setTotpStatus({ enrolled: false });
      }

      if (level === 'super_admin') {
        try {
          const status = await getAdminSecurityConfigStatus();
          setRecoveryConfigStatus(status);
        } catch {
          setRecoveryConfigStatus({ configured: false });
        }
        setIsDesignatedSuccessor(false);
      } else {
        setRecoveryConfigStatus({ configured: false });
        if (level === 'system_admin') {
          try {
            const succ = await getSuperAdminSuccessionConfig();
            setIsDesignatedSuccessor(
              Boolean(succ?.successionEnabled && succ.designatedSuccessorUid === fbUser.uid)
            );
          } catch {
            setIsDesignatedSuccessor(false);
          }
        } else {
          setIsDesignatedSuccessor(false);
        }
      }
    } catch (err) {
      setStep('signin');
      setErrorMessage(mapFirebaseAuthError(err));
    }
  }, [effectiveEmail, logSecurityEvent]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setChallengeSecret('');
    setShowSuccessionClaim(false);
    setClaimKeyInput('');
    setTotpSetupSecret(generateTotpSecretBase32());
    void evaluateActiveFirebaseAdmin();
  }, [isOpen, evaluateActiveFirebaseAdmin]);

  if (!isOpen) return null;

  const formattedSetupSecret = totpSetupSecret.replace(/(.{4})/g, '$1 ').trim();
  const otpAuthUri = buildTotpOtpAuthUri(adminEmail || 'admin@shule101.edu', totpSetupSecret);

  const handleFirebaseEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);

    const cleanEmail = adminEmail.trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMessage('Enter your verified Firebase administrator email address.');
      return;
    }
    if (!signInPassword) {
      setErrorMessage('Enter your Firebase account password.');
      return;
    }

    setIsLoading(true);
    try {
      await signInWithFirebaseEmail(cleanEmail, signInPassword, {
        role: 'staff',
        staffDivision: 'teacher',
        schoolId: currentSchool?.id || 'sch-01',
        schoolName: currentSchool?.name || 'Shule 101 Academy',
      });
      setSignInPassword('');
      await evaluateActiveFirebaseAdmin();
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleAdminSignIn = async () => {
    setErrorMessage(null);
    setNoticeMessage(null);
    setIsLoading(true);
    try {
      await signInWithFirebaseGoogle({
        role: 'staff',
        staffDivision: 'teacher',
        schoolId: currentSchool?.id || 'sch-01',
        schoolName: currentSchool?.name || 'Shule 101 Academy',
      });
      await evaluateActiveFirebaseAdmin();
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendVerification = async () => {
    setErrorMessage(null);
    setIsLoading(true);
    try {
      await resendFirebaseVerificationEmail();
      setNoticeMessage('Verification email sent. Click the link in your inbox, then select "Check Verification Status".');
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleRecheckVerification = async () => {
    setErrorMessage(null);
    setIsLoading(true);
    try {
      const ok = await refreshFirebaseEmailVerification();
      if (ok) {
        await evaluateActiveFirebaseAdmin();
      } else {
        setErrorMessage('Your email is still marked unverified. Open the verification link in your email first.');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmitChallenge = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);

    if (method === 'totp') {
      const cleanCode = challengeSecret.trim().replace(/[\s-]+/g, '');
      if (!/^\d{6}$/.test(cleanCode)) {
        setErrorMessage('Enter the 6-digit verification code from your Authenticator App.');
        return;
      }

      setIsLoading(true);
      try {
        if (!totpStatus.enrolled) {
          const enrolledRes = await enrollAdminTotpSecret(totpSetupSecret, cleanCode);
          if (!enrolledRes.enrolled) {
            setErrorMessage(enrolledRes.reason || 'Could not enroll Authenticator App 2FA.');
            return;
          }
          setTotpStatus({ enrolled: true, enrolledAtIso: new Date().toISOString() });
        }

        const result = await verifyAdmin2FA(
          adminEmail,
          cleanCode,
          'totp',
          verifiedAdminName
        );
        if (result.success) {
          setChallengeSecret('');
          onSuccess();
          onClose();
        } else {
          const latestStatus = await getAdminTotpStatus();
          setTotpStatus(latestStatus);
          setErrorMessage(result.error || '2FA code verification refused (403 Forbidden).');
        }
      } catch (err) {
        setErrorMessage(mapFirebaseAuthError(err));
      } finally {
        setIsLoading(false);
      }
      return;
    }

    let chosenMethod: 'firebase_password' | 'firebase_google' | 'recovery_key' = 'firebase_password';
    if (method === 'recovery_key') {
      if (!challengeSecret.trim()) {
        setErrorMessage('Enter the Institutional Recovery Key stored offline by the Directorate.');
        return;
      }
      chosenMethod = 'recovery_key';
    } else if (hasPasswordProvider && challengeSecret) {
      chosenMethod = 'firebase_password';
    } else if (hasGoogleProvider && !hasPasswordProvider) {
      chosenMethod = 'firebase_google';
    } else if (hasPasswordProvider && !challengeSecret) {
      setErrorMessage('Re-enter your Firebase account password to confirm your admin session.');
      return;
    }

    setIsLoading(true);
    try {
      const result = await verifyAdmin2FA(
        adminEmail,
        challengeSecret,
        chosenMethod,
        verifiedAdminName
      );
      if (result.success) {
        setChallengeSecret('');
        onSuccess();
        onClose();
      } else {
        setErrorMessage(result.error || 'Verification refused (403 Forbidden).');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleGoogleReauthButton = async () => {
    setErrorMessage(null);
    setNoticeMessage(null);
    setIsLoading(true);
    try {
      const result = await verifyAdmin2FA(
        adminEmail,
        '',
        'firebase_google',
        verifiedAdminName
      );
      if (result.success) {
        onSuccess();
        onClose();
      } else {
        setErrorMessage(result.error || 'Google re-authentication refused (403 Forbidden).');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleClaimSuccession = async () => {
    setErrorMessage(null);
    setNoticeMessage(null);
    if (!claimKeyInput.trim()) {
      setErrorMessage('Enter the offline Board Succession Key to claim emergency Super Admin ownership.');
      return;
    }
    setClaimingBusy(true);
    try {
      const res = await claimSuperAdminSuccession(claimKeyInput);
      if (res.claimed) {
        setClaimKeyInput('');
        setShowSuccessionClaim(false);
        setNoticeMessage('Emergency Super Admin succession activated. Confirm your 2FA below to enter.');
        await evaluateActiveFirebaseAdmin();
      } else {
        setErrorMessage(res.reason || 'Emergency succession claim refused.');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setClaimingBusy(false);
    }
  };

  return (
    <div
      id="two-factor-auth-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4 animate-in fade-in"
    >
      <div className="bg-white w-full max-w-lg rounded-2xl shadow-2xl border border-slate-200 overflow-hidden relative max-h-[92vh] flex flex-col">
        {/* Header */}
        <div className="bg-gradient-to-r from-slate-900 to-indigo-950 text-white px-6 py-4 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={step === 'signin' ? onClose : () => { setStep('signin'); setErrorMessage(null); }}
              className="inline-flex items-center space-x-1 px-2 py-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 transition text-xs font-semibold"
              title={step === 'signin' ? 'Back to Portal' : 'Back to Admin Sign In'}
            >
              <ArrowLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Back</span>
            </button>
            <div className="w-10 h-10 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center text-indigo-300">
              <ShieldCheck className="w-5 h-5 text-indigo-300" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight">Admin Portal • 2FA Security Gate</h2>
              <p className="text-xs text-indigo-200/80">
                URL-Only Access • Approved Admins + Two-Factor Verification
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-5 overflow-y-auto">
          {errorMessage && (
            <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl flex items-start space-x-2.5 text-rose-800 text-xs">
              <ShieldAlert className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
              <div>
                <span className="font-bold">Access Refused: </span>
                <span>{errorMessage}</span>
              </div>
            </div>
          )}

          {noticeMessage && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start space-x-2.5 text-emerald-800 text-xs">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
              <span>{noticeMessage}</span>
            </div>
          )}

          {step === 'signin' && (
            <div className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                <strong>Step 1 of 2:</strong> Sign in with an email-verified Firebase Administrator account previously added by the Super Administrator. Once verified, complete Step 2 (2FA) to unlock the Admin Portal.
              </p>

              <form onSubmit={handleFirebaseEmailSignIn} className="space-y-3.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                    Administrator Firebase Email
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="email"
                      required
                      value={adminEmail}
                      onChange={(e) => setAdminEmail(e.target.value)}
                      placeholder="administrator@institution.org"
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                    Account Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-3" />
                    <input
                      type="password"
                      required
                      value={signInPassword}
                      onChange={(e) => setSignInPassword(e.target.value)}
                      placeholder="Enter your Firebase password"
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full flex items-center justify-center space-x-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 disabled:opacity-50"
                >
                  {isLoading ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Verifying Admin Registry...</span>
                    </>
                  ) : (
                    <>
                      <span>Continue to Step 2 (2FA)</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  )}
                </button>
              </form>

              <div className="relative flex py-1 items-center">
                <div className="flex-grow border-t border-slate-200" />
                <span className="flex-shrink mx-3 text-[11px] font-semibold uppercase text-slate-400">
                  Or
                </span>
                <div className="flex-grow border-t border-slate-200" />
              </div>

              <button
                type="button"
                disabled={isLoading}
                onClick={handleGoogleAdminSignIn}
                className="w-full py-2.5 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold shadow-2xs transition flex items-center justify-center space-x-2 disabled:opacity-50"
              >
                <BadgeCheck className="w-4 h-4 text-indigo-600" />
                <span>Continue with Verified Google Admin Account</span>
              </button>

              <div className="pt-1 flex justify-start">
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
              </div>
            </div>
          )}

          {step === 'verify_email' && (
            <div className="space-y-4">
              <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-2">
                <p className="font-bold">Email Verification Required for Admin Clearance</p>
                <p>
                  Your signed-in account (<strong>{adminEmail}</strong>) must have a verified email address before Firestore rules permit administrative access.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setStep('signin');
                    setErrorMessage(null);
                  }}
                  className="inline-flex items-center space-x-1 px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back</span>
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={handleResendVerification}
                    className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  >
                    Resend Verification Email
                  </button>
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={handleRecheckVerification}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    Check Verification Status
                  </button>
                </div>
              </div>
            </div>
          )}

          {step === 'challenge' && (
            <form onSubmit={handleSubmitChallenge} className="space-y-4">
              <div className="flex items-center justify-between bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="text-slate-500 text-[11px]">Step 1 Verified • Approved Admin</span>
                    {verifiedAdminLevel && (
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                          verifiedAdminLevel === 'super_admin'
                            ? 'bg-amber-100 text-amber-800 border border-amber-300'
                            : verifiedAdminLevel === 'system_admin'
                            ? 'bg-indigo-100 text-indigo-800 border border-indigo-300'
                            : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        }`}
                      >
                        {verifiedAdminLevel.replace('_', ' ')}
                      </span>
                    )}
                  </div>
                  <strong className="text-slate-900 font-bold block mt-0.5">{adminEmail}</strong>
                  <span className="block text-[11px] text-indigo-700 font-medium">{verifiedAdminTitle}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStep('signin');
                    setErrorMessage(null);
                  }}
                  className="text-indigo-600 hover:text-indigo-800 font-semibold text-[11px] underline"
                >
                  Switch Account
                </button>
              </div>

              {/* Step 2 Factor Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                  Step 2 of 2 • Complete Second-Factor Authentication
                </label>
                <div
                  className={`grid gap-2 ${
                    verifiedAdminLevel === 'super_admin' ? 'grid-cols-3' : 'grid-cols-2'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setMethod('totp');
                      setChallengeSecret('');
                      setErrorMessage(null);
                    }}
                    className={`p-2.5 rounded-xl border text-center transition flex flex-col items-center justify-center space-y-1 ${
                      method === 'totp'
                        ? 'border-indigo-600 bg-indigo-50/70 text-indigo-900 ring-2 ring-indigo-500/20 font-bold'
                        : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs'
                    }`}
                  >
                    <Smartphone className="w-4 h-4 text-indigo-600" />
                    <span className="text-[11px] leading-tight">
                      Authenticator App {totpStatus.enrolled ? '(2FA)' : '(Setup)'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setMethod('firebase_reauth');
                      setChallengeSecret('');
                      setErrorMessage(null);
                    }}
                    className={`p-2.5 rounded-xl border text-center transition flex flex-col items-center justify-center space-y-1 ${
                      method === 'firebase_reauth'
                        ? 'border-indigo-600 bg-indigo-50/70 text-indigo-900 ring-2 ring-indigo-500/20 font-bold'
                        : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs'
                    }`}
                  >
                    <Lock className="w-4 h-4 text-indigo-600" />
                    <span className="text-[11px] leading-tight">Firebase Re-Auth</span>
                  </button>

                  {verifiedAdminLevel === 'super_admin' && (
                    <button
                      type="button"
                      onClick={() => {
                        setMethod('recovery_key');
                        setChallengeSecret('');
                        setErrorMessage(null);
                      }}
                      className={`p-2.5 rounded-xl border text-center transition flex flex-col items-center justify-center space-y-1 ${
                        method === 'recovery_key'
                          ? 'border-indigo-600 bg-indigo-50/70 text-indigo-900 ring-2 ring-indigo-500/20 font-bold'
                          : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs'
                      }`}
                    >
                      <Key className="w-4 h-4 text-indigo-600" />
                      <span className="text-[11px] leading-tight">Recovery Key</span>
                    </button>
                  )}
                </div>
              </div>

              {method === 'totp' && (
                <div className="space-y-3">
                  {!totpStatus.enrolled ? (
                    <div className="bg-indigo-50 border border-indigo-200 p-3.5 rounded-xl text-xs text-indigo-950 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-bold">Set Up Authenticator App (Google / Microsoft / Authy)</span>
                        <button
                          type="button"
                          onClick={() => {
                            setTotpSetupSecret(generateTotpSecretBase32());
                            setCopiedSetupKey(false);
                            setCopiedOtpUri(false);
                          }}
                          className="text-[11px] font-semibold text-indigo-700 hover:underline"
                        >
                          New Secret
                        </button>
                      </div>
                      <p className="text-[11px] text-indigo-900 leading-relaxed">
                        Add a new <strong>Time-based (TOTP)</strong> account in your authenticator app using this setup key (never sent to external servers), then enter the generated 6-digit code below:
                      </p>

                      <div className="bg-white border border-indigo-200 rounded-lg p-2.5 flex items-center justify-between gap-2">
                        <code className="font-mono text-xs font-bold tracking-wider text-slate-900 select-all break-all">
                          {formattedSetupSecret}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(totpSetupSecret);
                            setCopiedSetupKey(true);
                            setTimeout(() => setCopiedSetupKey(false), 2000);
                          }}
                          className="flex items-center space-x-1 px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex-shrink-0"
                        >
                          {copiedSetupKey ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedSetupKey ? 'Copied' : 'Copy Key'}</span>
                        </button>
                      </div>

                      <div className="flex items-center justify-between text-[11px] text-indigo-800">
                        <span>Or copy full <code className="font-mono">otpauth://</code> URI</span>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(otpAuthUri);
                            setCopiedOtpUri(true);
                            setTimeout(() => setCopiedOtpUri(false), 2000);
                          }}
                          className="font-semibold underline hover:text-indigo-950"
                        >
                          {copiedOtpUri ? 'URI Copied' : 'Copy otpauth URI'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-xl text-xs text-emerald-900 space-y-1">
                      <p className="font-bold">Authenticator App (TOTP) 2FA Active</p>
                      <p className="text-[11px] text-emerald-800">
                        Open your authenticator app and enter the current 6-digit code for <strong>Shule101 ({adminEmail})</strong>.
                      </p>
                      {totpStatus.lockedUntilIso && new Date(totpStatus.lockedUntilIso).getTime() > Date.now() && (
                        <p className="text-[11px] text-rose-700 font-bold">
                          2FA temporarily locked until {new Date(totpStatus.lockedUntilIso).toLocaleTimeString()} due to repeated failed attempts.
                        </p>
                      )}
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                      6-Digit Authenticator Code
                    </label>
                    <input
                      id="admin-totp-code-input"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      autoFocus
                      maxLength={7}
                      value={challengeSecret}
                      onChange={(e) => setChallengeSecret(e.target.value.replace(/[^0-9\s-]/g, ''))}
                      placeholder="000 000"
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-300 rounded-xl text-lg font-mono font-bold tracking-[0.35em] text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white text-center"
                    />
                  </div>
                </div>
              )}

              {method === 'firebase_reauth' && (
                <div className="space-y-3">
                  {hasPasswordProvider && (
                    <div>
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                        Re-enter Firebase Password
                      </label>
                      <input
                        type="password"
                        required
                        autoFocus
                        value={challengeSecret}
                        onChange={(e) => setChallengeSecret(e.target.value)}
                        placeholder="Confirm your Firebase account password"
                        className="w-full px-4 py-2.5 bg-slate-50 border border-slate-300 rounded-xl text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
                      />
                    </div>
                  )}

                  {hasGoogleProvider && (
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 space-y-2.5 text-xs">
                      <p className="text-slate-700">
                        Verify active possession of <strong>{adminEmail}</strong> via Google Sign-In confirmation.
                      </p>
                      <button
                        type="button"
                        disabled={isLoading}
                        onClick={handleGoogleReauthButton}
                        className="w-full py-2.5 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center justify-center space-x-2 disabled:opacity-50"
                      >
                        <BadgeCheck className="w-4 h-4" />
                        <span>Confirm via Google Account Popup</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {method === 'recovery_key' && verifiedAdminLevel === 'super_admin' && (
                <div className="space-y-3">
                  <div className="bg-amber-50 border border-amber-200 p-3.5 rounded-xl text-xs text-amber-900 space-y-1">
                    <p className="font-bold">
                      PBKDF2-SHA256 Institutional Recovery Key Verification
                    </p>
                    {recoveryConfigStatus.configured ? (
                      <p className="text-[11px] text-amber-800">
                        Active key ending in <strong className="font-mono">{recoveryConfigStatus.keyHint}</strong> ({recoveryConfigStatus.kdfAlgorithm || 'PBKDF2-SHA256'} • rotated by {recoveryConfigStatus.rotatedByEmail}).
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-800">
                        No Institutional Recovery Key has been rotated yet. Verify via Authenticator App or Firebase Re-Authentication first, then generate a salted PBKDF2 Recovery Key inside Directorate Admin.
                      </p>
                    )}
                    {recoveryConfigStatus.lockedUntilIso && new Date(recoveryConfigStatus.lockedUntilIso).getTime() > Date.now() && (
                      <p className="text-[11px] text-rose-700 font-bold">
                        Brute-force protection active until {new Date(recoveryConfigStatus.lockedUntilIso).toLocaleTimeString()}.
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                      Offline Institutional Recovery Key
                    </label>
                    <input
                      type="password"
                      required
                      autoFocus
                      value={challengeSecret}
                      onChange={(e) => setChallengeSecret(e.target.value)}
                      placeholder="SHULE-XXXX-XXXX-XXXX-XXXX"
                      className="w-full px-4 py-3 bg-slate-50 border border-slate-300 rounded-xl text-sm font-mono font-bold tracking-wider text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white text-center"
                    />
                  </div>
                </div>
              )}

              {isDesignatedSuccessor && verifiedAdminLevel === 'system_admin' && (
                <div className="border border-amber-200 bg-amber-50/70 rounded-xl p-3 text-xs space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-amber-900">
                      Designated Super Admin Emergency Successor
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSuccessionClaim((prev) => !prev)}
                      className="text-indigo-700 hover:text-indigo-900 font-bold underline text-[11px]"
                    >
                      {showSuccessionClaim ? 'Hide Recovery Claim' : 'Activate Emergency Succession'}
                    </button>
                  </div>
                  {showSuccessionClaim && (
                    <div className="space-y-2 pt-1">
                      <p className="text-[11px] text-amber-800">
                        If the primary Super Administrator is unavailable or incapacitated, enter the Board Succession Key to assume Super Admin authority.
                      </p>
                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={claimKeyInput}
                          onChange={(e) => setClaimKeyInput(e.target.value)}
                          placeholder="SUCC-XXXX-XXXX-XXXX-XXXX"
                          className="flex-1 px-3 py-2 bg-white border border-amber-300 rounded-lg font-mono text-xs"
                        />
                        <button
                          type="button"
                          disabled={claimingBusy}
                          onClick={() => void handleClaimSuccession()}
                          className="px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] disabled:opacity-50"
                        >
                          {claimingBusy ? 'Claiming...' : 'Claim Ownership'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setStep('signin');
                    setErrorMessage(null);
                  }}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 flex items-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5 mr-1" />
                  <span>Back</span>
                </button>
                {(method === 'totp' || method === 'recovery_key' || hasPasswordProvider) && (
                  <button
                    type="submit"
                    disabled={isLoading}
                    className="flex items-center space-x-2 px-6 py-2.5 bg-gradient-to-r from-indigo-600 to-indigo-700 hover:from-indigo-500 hover:to-indigo-600 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/30 transition disabled:opacity-50"
                  >
                    {isLoading ? (
                      <>
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Verifying 2FA...</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-4 h-4" />
                        <span>
                          {method === 'totp' && !totpStatus.enrolled
                            ? 'Activate 2FA & Enter Portal'
                            : 'Verify & Enter Admin Portal'}
                        </span>
                      </>
                    )}
                  </button>
                )}
              </div>
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="bg-slate-50 px-6 py-3 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500 flex-shrink-0">
          <span className="flex items-center space-x-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
            <span>Firestore /admins &amp; RFC 6238 TOTP 2FA</span>
          </span>
          <span>Session validity: 2 Hours</span>
        </div>
      </div>
    </div>
  );
};

