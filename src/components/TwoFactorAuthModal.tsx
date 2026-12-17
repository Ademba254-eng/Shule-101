import React, { useState, useEffect, useCallback, useMemo } from 'react';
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
  User,
  Eye,
  EyeOff,
  Send,
  Smartphone,
  Copy,
  Check,
  QrCode,
} from 'lucide-react';
import { useSchool } from '../context/SchoolContext';
import {
  ROOT_ADMIN_EMAIL,
  TOTP_ISSUER_NAME,
  auth,
  checkIsFirebaseAdmin,
  signInWithFirebaseEmail,
  signInWithFirebaseGoogle,
  verifyEmailWithGooglePopup,
  reauthenticateFirebaseAdminWithPassword,
  resendFirebaseVerificationEmail,
  refreshFirebaseEmailVerification,
  getAdminSecurityConfigStatus,
  getAdminPortalCredentialsStatus,
  saveAdminPortalCredentials,
  resolveAdminEmailByUsername,
  sendAdminPasswordReset,
  generateTotpSecretBase32,
  formatTotpSecretGrouped,
  buildTotpOtpAuthUri,
  getAdminTotpStatus,
  enrollAdminTotpSecret,
  getSuperAdminSuccessionConfig,
  claimSuperAdminSuccession,
  signOutFirebase,
  mapFirebaseAuthError,
} from '../firebase';
import {
  AdminLevel,
  AdminPortalCredentialsStatus,
  FirebaseRecoveryConfigStatus,
  FirebaseTotpStatus,
} from '../types';
import { generateQrMatrix, buildQrSvgPath } from '../utils/qrCodeSvg';

interface TwoFactorAuthModalProps {
  isOpen?: boolean;
  onClose: () => void;
  onSuccess: () => void;
  initialEmail?: string;
  targetEmail?: string;
}

type ModalStep =
  | 'signin'
  | 'verify_email'
  | 'setup_credentials'
  | 'forgot_password'
  | 'totp_enroll'
  | 'totp_verify';

export const TwoFactorAuthModal: React.FC<TwoFactorAuthModalProps> = ({
  isOpen = true,
  onClose,
  onSuccess,
  initialEmail,
  targetEmail,
}) => {
  const { verifyAdmin2FA, currentSchool, logSecurityEvent } = useSchool();
  const effectiveEmail = targetEmail || initialEmail || '';

  const [step, setStep] = useState<ModalStep>('signin');
  const [identifier, setIdentifier] = useState<string>(effectiveEmail);
  const [signInPassword, setSignInPassword] = useState<string>('');
  const [showSignInPassword, setShowSignInPassword] = useState<boolean>(false);

  const [adminEmail, setAdminEmail] = useState<string>(effectiveEmail);
  const [verifiedAdminTitle, setVerifiedAdminTitle] = useState<string>('Directorate Administrator');
  const [verifiedAdminName, setVerifiedAdminName] = useState<string>('');
  const [verifiedAdminLevel, setVerifiedAdminLevel] = useState<AdminLevel | null>(null);
  const [credStatus, setCredStatus] = useState<AdminPortalCredentialsStatus>({ configured: false });

  // First-time Username + Password creation state
  const [setupUsername, setSetupUsername] = useState<string>('');
  const [setupPassword, setSetupPassword] = useState<string>('');
  const [setupPasswordConfirm, setSetupPasswordConfirm] = useState<string>('');
  const [showSetupPassword, setShowSetupPassword] = useState<boolean>(false);

  // Forgot Password state
  const [resetIdentifier, setResetIdentifier] = useState<string>('');

  // Google Authenticator (RFC 6238 TOTP) enrollment & verification state
  const [totpStatus, setTotpStatus] = useState<FirebaseTotpStatus>({ enrolled: false });
  const [enrollSecret, setEnrollSecret] = useState<string>('');
  const [enrollConfirmCode, setEnrollConfirmCode] = useState<string>('');
  const [totpCode, setTotpCode] = useState<string>('');
  const [copiedField, setCopiedField] = useState<'account' | 'secret' | null>(null);

  // Secondary emergency recovery / succession fallback
  const [showRecoveryFallback, setShowRecoveryFallback] = useState<boolean>(false);
  const [recoveryKeyInput, setRecoveryKeyInput] = useState<string>('');
  const [recoveryConfigStatus, setRecoveryConfigStatus] = useState<FirebaseRecoveryConfigStatus>({
    configured: false,
  });
  const [isDesignatedSuccessor, setIsDesignatedSuccessor] = useState<boolean>(false);
  const [showSuccessionClaim, setShowSuccessionClaim] = useState<boolean>(false);
  const [claimKeyInput, setClaimKeyInput] = useState<string>('');
  const [claimingBusy, setClaimingBusy] = useState<boolean>(false);

  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [noticeMessage, setNoticeMessage] = useState<string | null>(null);

  const beginTotpEnrollment = useCallback((notice?: string) => {
    setEnrollSecret(generateTotpSecretBase32());
    setEnrollConfirmCode('');
    setCopiedField(null);
    setErrorMessage(null);
    if (notice) setNoticeMessage(notice);
    setStep('totp_enroll');
  }, []);

  const otpAuthUri = useMemo(() => {
    if (!enrollSecret || !adminEmail) return '';
    return buildTotpOtpAuthUri({
      issuer: TOTP_ISSUER_NAME,
      accountEmail: adminEmail,
      secretBase32: enrollSecret,
    });
  }, [adminEmail, enrollSecret]);

  const qrSvgData = useMemo(() => {
    if (!otpAuthUri) return null;
    try {
      const matrix = generateQrMatrix(otpAuthUri);
      return {
        size: matrix.size,
        path: buildQrSvgPath(matrix),
      };
    } catch {
      return null;
    }
  }, [otpAuthUri]);

  const handleCopyText = async (field: 'account' | 'secret', value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      window.setTimeout(() => {
        setCopiedField((prev) => (prev === field ? null : prev));
      }, 2000);
    } catch {
      setErrorMessage('Copy to clipboard was blocked by your browser. Copy the text manually.');
    }
  };

  const hydrateVerifiedAdminContext = useCallback(
    async (options?: { requirePasswordStepIfConfigured?: boolean }) => {
      const fbUser = auth.currentUser;
      if (!fbUser) {
        setStep('signin');
        return;
      }

      const resolvedEmail = (fbUser.email || effectiveEmail || '').trim().toLowerCase();
      setAdminEmail(resolvedEmail);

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
              : `403 Forbidden: Account ${fbUser.email || fbUser.uid} is not registered in the Admin Registry (/admins). Only administrators added and approved by the Super Administrator can access the Admin Portal.`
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

        const [portalCreds, currentTotpStatus] = await Promise.all([
          getAdminPortalCredentialsStatus(),
          getAdminTotpStatus(),
        ]);
        setCredStatus(portalCreds);
        setTotpStatus(currentTotpStatus);

        if (portalCreds.username) {
          setIdentifier(portalCreds.username);
          setSetupUsername(portalCreds.username);
        } else if (resolvedEmail) {
          const suggested = resolvedEmail
            .split('@')[0]
            .toLowerCase()
            .replace(/[^a-z0-9._-]/g, '')
            .slice(0, 24);
          if (suggested.length >= 3) {
            setSetupUsername((prev) => prev || suggested);
          }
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

        setErrorMessage(null);

        if (!portalCreds.configured) {
          setStep('setup_credentials');
          return;
        }

        if (options?.requirePasswordStepIfConfigured) {
          setStep('signin');
          return;
        }

        if (!currentTotpStatus.enrolled) {
          beginTotpEnrollment(
            'First-time setup: Link Google Authenticator below to protect your Admin Portal access.'
          );
          return;
        }

        setTotpCode('');
        setStep('totp_verify');
      } catch (err) {
        setStep('signin');
        setErrorMessage(mapFirebaseAuthError(err));
      }
    },
    [beginTotpEnrollment, effectiveEmail, logSecurityEvent]
  );

  useEffect(() => {
    if (!isOpen) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setSignInPassword('');
    setSetupPassword('');
    setSetupPasswordConfirm('');
    setTotpCode('');
    setEnrollConfirmCode('');
    setShowRecoveryFallback(false);
    setRecoveryKeyInput('');
    setShowSuccessionClaim(false);
    setClaimKeyInput('');
    setResetIdentifier(effectiveEmail || '');

    if (auth.currentUser) {
      void hydrateVerifiedAdminContext({ requirePasswordStepIfConfigured: true });
    } else {
      setStep('signin');
      setIdentifier(effectiveEmail || '');
    }
  }, [isOpen, effectiveEmail, hydrateVerifiedAdminContext]);

  if (!isOpen) return null;

  const handleUsernamePasswordSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);

    const rawId = identifier.trim().toLowerCase();
    if (!rawId) {
      setErrorMessage('Enter your Admin Username or registered Email Address.');
      return;
    }
    if (!signInPassword) {
      setErrorMessage('Enter your Admin Portal password.');
      return;
    }

    setIsLoading(true);
    try {
      const resolvedEmail = await resolveAdminEmailByUsername(rawId);
      if (!resolvedEmail) {
        setErrorMessage(
          rawId.includes('@')
            ? 'Enter a valid registered administrator email address.'
            : 'Username not recognized. Check your spelling or sign in with your verified email first.'
        );
        return;
      }

      const activeUser = auth.currentUser;
      if (
        activeUser &&
        activeUser.email &&
        activeUser.email.trim().toLowerCase() === resolvedEmail
      ) {
        const hasPwd = activeUser.providerData?.some((p) => p.providerId === 'password');
        if (hasPwd) {
          await reauthenticateFirebaseAdminWithPassword(signInPassword);
        } else {
          await signInWithFirebaseEmail(resolvedEmail, signInPassword, {
            role: 'staff',
            staffDivision: 'teacher',
            schoolId: currentSchool?.id || 'sch-01',
            schoolName: currentSchool?.name || 'Shule 101 Academy',
          });
        }
      } else {
        await signInWithFirebaseEmail(resolvedEmail, signInPassword, {
          role: 'staff',
          staffDivision: 'teacher',
          schoolId: currentSchool?.id || 'sch-01',
          schoolName: currentSchool?.name || 'Shule 101 Academy',
        });
      }

      setSignInPassword('');
      await hydrateVerifiedAdminContext({ requirePasswordStepIfConfigured: false });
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
      await hydrateVerifiedAdminContext({ requirePasswordStepIfConfigured: false });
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
      setNoticeMessage('Verification email sent. Verify via your inbox, then click Refresh Status.');
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleRefreshVerification = async () => {
    setErrorMessage(null);
    setIsLoading(true);
    try {
      const verified = await refreshFirebaseEmailVerification();
      if (!verified) {
        setErrorMessage(
          'Email address is still unverified. Click the link in your inbox (check Spam/Promotions) or use "Verify Instantly with Google" below.'
        );
      } else {
        await hydrateVerifiedAdminContext({ requirePasswordStepIfConfigured: false });
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyEmailViaGoogle = async () => {
    setErrorMessage(null);
    setNoticeMessage(null);
    setIsLoading(true);
    try {
      const verified = await verifyEmailWithGooglePopup({
        role: 'staff',
        staffDivision: 'teacher',
        schoolId: currentSchool?.id || 'sch-01',
        schoolName: currentSchool?.name || 'Shule 101 Academy',
      });
      if (verified) {
        await hydrateVerifiedAdminContext({ requirePasswordStepIfConfigured: false });
      } else {
        setErrorMessage('Google sign-in completed, but email verification is still pending.');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSavePortalCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);

    if (setupPassword !== setupPasswordConfirm) {
      setErrorMessage('Passwords do not match. Confirm both password fields carefully.');
      return;
    }

    setIsLoading(true);
    try {
      const updated = await saveAdminPortalCredentials({
        username: setupUsername,
        password: setupPassword,
      });
      setCredStatus(updated);
      setIdentifier(updated.username || setupUsername);
      setSetupPassword('');
      setSetupPasswordConfirm('');

      const currentTotp = await getAdminTotpStatus();
      setTotpStatus(currentTotp);
      if (currentTotp.enrolled) {
        setTotpCode('');
        setNoticeMessage('Username & password saved. Enter your Google Authenticator code to continue.');
        setStep('totp_verify');
      } else {
        beginTotpEnrollment(
          'Username & password saved! Now link Google Authenticator below to complete two-step verification.'
        );
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleSendPasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);
    const target = resetIdentifier.trim();
    if (!target) {
      setErrorMessage('Enter your Admin Username or registered email address.');
      return;
    }

    setIsLoading(true);
    try {
      const res = await sendAdminPasswordReset(target);
      setNoticeMessage(
        `Password reset link sent to ${res.sentToEmail}. Open the link in your email to create a new password, then return here to sign in.`
      );
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleActivateTotpEnrollment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);

    const cleanCode = enrollConfirmCode.trim().replace(/[\s-]+/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setErrorMessage('Enter the 6-digit code shown in Google Authenticator to confirm setup.');
      return;
    }

    setIsLoading(true);
    try {
      const savedStatus = await enrollAdminTotpSecret(enrollSecret, cleanCode);
      setTotpStatus(savedStatus);
      const sessionRes = await verifyAdmin2FA(adminEmail, cleanCode, 'totp', verifiedAdminName);
      if (sessionRes.success) {
        onSuccess();
      } else {
        setErrorMessage(sessionRes.error || 'Google Authenticator was linked, but session check failed. Re-enter the next 6-digit code.');
        setStep('totp_verify');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyTotp = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setNoticeMessage(null);

    const cleanCode = totpCode.trim().replace(/[\s-]+/g, '');
    if (!/^\d{6}$/.test(cleanCode)) {
      setErrorMessage('Enter the current 6-digit code from Google Authenticator.');
      return;
    }

    setIsLoading(true);
    try {
      const result = await verifyAdmin2FA(adminEmail, cleanCode, 'totp', verifiedAdminName);
      if (result.success) {
        onSuccess();
      } else {
        setErrorMessage(result.error || 'Invalid Google Authenticator verification code.');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleVerifyRecoveryKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!recoveryKeyInput.trim()) {
      setErrorMessage('Enter the Institutional Recovery Key.');
      return;
    }

    setIsLoading(true);
    try {
      const result = await verifyAdmin2FA(
        adminEmail,
        recoveryKeyInput.trim(),
        'recovery_key',
        verifiedAdminName
      );
      if (result.success) {
        onSuccess();
      } else {
        setErrorMessage(result.error || 'Invalid Institutional Recovery Key.');
      }
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setIsLoading(false);
    }
  };

  const handleClaimSuccession = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    if (!claimKeyInput.trim()) {
      setErrorMessage('Enter your designated Board Succession Key.');
      return;
    }
    setClaimingBusy(true);
    try {
      const res = await claimSuperAdminSuccession(claimKeyInput.trim());
      if (!res.claimed) {
        setErrorMessage(res.reason || 'Failed to validate Board Succession Key.');
        return;
      }
      setClaimKeyInput('');
      setShowSuccessionClaim(false);
      setNoticeMessage(
        'Emergency Super Administrator leadership activated. Complete Google Authenticator verification below to enter.'
      );
      await hydrateVerifiedAdminContext({ requirePasswordStepIfConfigured: false });
    } catch (err) {
      setErrorMessage(mapFirebaseAuthError(err));
    } finally {
      setClaimingBusy(false);
    }
  };

  const handleSwitchAccount = async () => {
    setErrorMessage(null);
    setNoticeMessage(null);
    await signOutFirebase().catch(() => {});
    setIdentifier('');
    setSignInPassword('');
    setAdminEmail('');
    setCredStatus({ configured: false });
    setTotpStatus({ enrolled: false });
    setEnrollSecret('');
    setVerifiedAdminLevel(null);
    setStep('signin');
  };

  const levelLabel =
    verifiedAdminLevel === 'super_admin'
      ? 'Super Admin (Root Tier 1)'
      : verifiedAdminLevel === 'system_admin'
      ? 'System Admin (Tier 2)'
      : 'Department Admin (Tier 3)';

  const accountCodeName = `${TOTP_ISSUER_NAME} (${adminEmail})`;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/90 backdrop-blur-md p-4">
      <div className="bg-slate-900 border border-slate-700 w-full max-w-md max-h-[92dvh] overflow-y-auto rounded-2xl shadow-2xl text-slate-100 animate-in fade-in zoom-in-95 duration-200">
        {/* Security Header */}
        <div className="bg-slate-950 px-6 py-5 border-b border-slate-800 flex items-center justify-between sticky top-0 z-10">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-400">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white tracking-tight">Directorate Admin Access</h2>
              <p className="text-[11px] text-emerald-400 font-medium uppercase tracking-wider">
                Username + Password + Google Authenticator
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition"
            title="Cancel and return"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {errorMessage && (
            <div className="bg-rose-950/70 border border-rose-700/80 text-rose-200 px-3.5 py-2.5 rounded-xl text-xs flex items-start space-x-2">
              <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{errorMessage}</span>
            </div>
          )}

          {noticeMessage && (
            <div className="bg-emerald-950/70 border border-emerald-700/80 text-emerald-200 px-3.5 py-2.5 rounded-xl text-xs flex items-start space-x-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{noticeMessage}</span>
            </div>
          )}

          {/* STEP 1: ADMIN USERNAME & PASSWORD LOGIN OR FIRST-TIME VERIFIED EMAIL ACCESS */}
          {step === 'signin' && (
            <div className="space-y-4">
              <div className="bg-slate-800/50 border border-slate-700/80 rounded-xl p-3.5 text-xs text-slate-300 space-y-1">
                <p className="font-semibold text-white">Sign In to Directorate Admin Portal</p>
                <p className="text-slate-400 text-[11px] leading-relaxed">
                  Enter your Admin Username &amp; Password to proceed to Google Authenticator verification, or verify your email via Google on first access.
                </p>
              </div>

              <form onSubmit={handleUsernamePasswordSignIn} className="space-y-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Admin Username or Registered Email
                  </label>
                  <div className="relative">
                    <User className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                    <input
                      type="text"
                      value={identifier}
                      onChange={(e) => setIdentifier(e.target.value)}
                      placeholder="e.g. dickson_admin or adembadickson@gmail.com"
                      autoComplete="username"
                      required
                      className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider">
                      Admin Portal Password
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMessage(null);
                        setNoticeMessage(null);
                        setResetIdentifier(identifier || ROOT_ADMIN_EMAIL);
                        setStep('forgot_password');
                      }}
                      className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 transition"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                    <input
                      type={showSignInPassword ? 'text' : 'password'}
                      value={signInPassword}
                      onChange={(e) => setSignInPassword(e.target.value)}
                      placeholder="Enter your Admin Portal password"
                      autoComplete="current-password"
                      required
                      className="w-full pl-9 pr-10 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowSignInPassword((p) => !p)}
                      className="absolute right-3 top-2.5 text-slate-400 hover:text-white p-0.5"
                      title={showSignInPassword ? 'Hide password' : 'Show password'}
                    >
                      {showSignInPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-emerald-900/30 transition flex items-center justify-center space-x-2 text-sm"
                >
                  {isLoading ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Verifying Credentials...</span>
                    </>
                  ) : (
                    <>
                      <span>Continue to Google Authenticator</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>
              </form>

              <div className="relative flex py-1 items-center">
                <div className="flex-grow border-t border-slate-800" />
                <span className="shrink mx-3 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  First-Time Email Verification
                </span>
                <div className="flex-grow border-t border-slate-800" />
              </div>

              <button
                type="button"
                onClick={handleGoogleAdminSignIn}
                disabled={isLoading}
                className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white font-semibold rounded-xl transition flex items-center justify-center space-x-2.5 text-xs"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                  <path
                    fill="#4285F4"
                    d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                  />
                  <path
                    fill="#34A853"
                    d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                  />
                  <path
                    fill="#EA4335"
                    d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                  />
                </svg>
                <span>Access First Time with Verified Email (Google)</span>
              </button>
            </div>
          )}

          {/* STEP 2: VERIFY EMAIL GATE */}
          {step === 'verify_email' && (
            <div className="space-y-4">
              <div className="bg-amber-950/40 border border-amber-700/70 rounded-xl p-4 space-y-2 text-xs text-amber-100">
                <p className="font-bold text-amber-300 flex items-center space-x-1.5">
                  <Mail className="w-4 h-4" />
                  <span>Email Verification Required</span>
                </p>
                <p className="leading-relaxed">
                  Verify <strong>{adminEmail}</strong> before setting up your Admin Username &amp; Password. For Gmail accounts, Google verifies instantly without waiting for an inbox link.
                </p>
              </div>

              <div className="flex flex-col space-y-2">
                <button
                  type="button"
                  onClick={handleVerifyEmailViaGoogle}
                  disabled={isLoading}
                  className="w-full py-2.5 bg-slate-800 hover:bg-slate-700 border border-emerald-500/50 text-white font-bold rounded-xl transition flex items-center justify-center space-x-2 text-sm"
                >
                  <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                    <path
                      fill="#4285F4"
                      d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                    />
                    <path
                      fill="#34A853"
                      d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                    />
                    <path
                      fill="#FBBC05"
                      d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                    />
                    <path
                      fill="#EA4335"
                      d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                    />
                  </svg>
                  <span>Verify Instantly with Google</span>
                </button>
                <button
                  type="button"
                  onClick={handleRefreshVerification}
                  disabled={isLoading}
                  className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-xl transition flex items-center justify-center space-x-2 text-sm"
                >
                  <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
                  <span>I Have Verified My Email — Continue</span>
                </button>
                <button
                  type="button"
                  onClick={handleResendVerification}
                  disabled={isLoading}
                  className="w-full py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-semibold rounded-xl transition text-xs"
                >
                  Resend Verification Email
                </button>
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="w-full py-2 text-slate-400 hover:text-white text-xs flex items-center justify-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Switch Account</span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 3: FIRST-TIME USERNAME + PASSWORD SETUP (AFTER VERIFIED EMAIL ACCESS) */}
          {step === 'setup_credentials' && (
            <form onSubmit={handleSavePortalCredentials} className="space-y-4">
              <div className="bg-slate-950 border border-emerald-800/60 rounded-xl p-3.5 space-y-1.5">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-semibold text-slate-400">Verified Administrator Email</p>
                  <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-950 text-emerald-300 border border-emerald-800">
                    <BadgeCheck className="w-3 h-3" />
                    <span>{levelLabel}</span>
                  </span>
                </div>
                <p className="text-sm font-bold text-white truncate">{adminEmail}</p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  {credStatus.configured
                    ? 'Update your Admin Portal username and password below.'
                    : 'Create your Admin Portal username and password for future sign-ins. Next, you will link Google Authenticator.'}
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                  Create Admin Username
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={setupUsername}
                    onChange={(e) => setSetupUsername(e.target.value.toLowerCase())}
                    placeholder="e.g. dickson_superadmin"
                    autoComplete="username"
                    required
                    className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  3–40 characters: lowercase letters, numbers, dots (.), underscores (_), or hyphens (-).
                </p>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                  Create Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                  <input
                    type={showSetupPassword ? 'text' : 'password'}
                    value={setupPassword}
                    onChange={(e) => setSetupPassword(e.target.value)}
                    placeholder="Minimum 8 characters (letters + numbers)"
                    autoComplete="new-password"
                    required
                    className="w-full pl-9 pr-10 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowSetupPassword((p) => !p)}
                    className="absolute right-3 top-2.5 text-slate-400 hover:text-white p-0.5"
                  >
                    {showSetupPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                  Confirm Password
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                  <input
                    type={showSetupPassword ? 'text' : 'password'}
                    value={setupPasswordConfirm}
                    onChange={(e) => setSetupPasswordConfirm(e.target.value)}
                    placeholder="Re-enter password"
                    autoComplete="new-password"
                    required
                    className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-emerald-900/30 transition flex items-center justify-center space-x-2 text-sm"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Saving Credentials...</span>
                  </>
                ) : (
                  <>
                    <span>Save Username &amp; Password &amp; Continue</span>
                    <ArrowRight className="w-4 h-4" />
                  </>
                )}
              </button>

              {credStatus.configured && (
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    if (totpStatus.enrolled) {
                      setStep('totp_verify');
                    } else {
                      beginTotpEnrollment();
                    }
                  }}
                  className="w-full py-2 text-xs text-slate-400 hover:text-white flex items-center justify-center space-x-1"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Google Authenticator</span>
                </button>
              )}
            </form>
          )}

          {/* STEP 4: FORGOT PASSWORD -> SEND RESET LINK TO EMAIL */}
          {step === 'forgot_password' && (
            <form onSubmit={handleSendPasswordReset} className="space-y-4">
              <div className="bg-slate-800/50 border border-slate-700/80 rounded-xl p-3.5 text-xs text-slate-300 space-y-1.5">
                <p className="font-bold text-white flex items-center space-x-1.5">
                  <Mail className="w-4 h-4 text-emerald-400" />
                  <span>Reset Forgotten Admin Password</span>
                </p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Enter your Admin Username or verified email address and a password reset link will be sent directly to your registered email.
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider">
                    Username or Registered Email
                  </label>
                  <button
                    type="button"
                    onClick={() => setResetIdentifier(ROOT_ADMIN_EMAIL)}
                    className="text-[10px] font-semibold text-emerald-400 hover:text-emerald-300"
                  >
                    Use {ROOT_ADMIN_EMAIL}
                  </button>
                </div>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-500 absolute left-3 top-3" />
                  <input
                    type="text"
                    value={resetIdentifier}
                    onChange={(e) => setResetIdentifier(e.target.value)}
                    placeholder={`e.g. ${ROOT_ADMIN_EMAIL} or username`}
                    required
                    className="w-full pl-9 pr-3 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-sm text-white placeholder-slate-500 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl transition flex items-center justify-center space-x-2 text-sm"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Sending Reset Link...</span>
                  </>
                ) : (
                  <>
                    <Send className="w-4 h-4" />
                    <span>Send Password Reset Link to Email</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setNoticeMessage(null);
                  setStep('signin');
                }}
                className="w-full py-2 text-xs text-slate-400 hover:text-white flex items-center justify-center space-x-1"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Username &amp; Password Sign In</span>
              </button>
            </form>
          )}

          {/* STEP 5A: GOOGLE AUTHENTICATOR FIRST-TIME SETUP / RE-LINK */}
          {step === 'totp_enroll' && (
            <div className="space-y-4">
              {/* Verified Identity Strip */}
              <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center space-x-1.5">
                    <p className="text-[11px] text-slate-400 font-medium">{verifiedAdminTitle}</p>
                    <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 text-[9px] font-bold">
                      <BadgeCheck className="w-3 h-3" />
                      <span>{levelLabel}</span>
                    </span>
                  </div>
                  <p className="text-xs font-bold text-white truncate">{adminEmail}</p>
                </div>
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="text-[11px] font-semibold text-slate-400 hover:text-white px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-700 shrink-0"
                >
                  Switch
                </button>
              </div>

              <div className="bg-slate-800/60 border border-emerald-700/40 rounded-xl p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-emerald-300 flex items-center space-x-1.5">
                    <QrCode className="w-4 h-4" />
                    <span>Link Google Authenticator (Time-Based)</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => beginTotpEnrollment('Generated a fresh setup key. Scan or enter the updated details below.')}
                    className="text-[10px] font-semibold text-slate-300 hover:text-white flex items-center space-x-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>New Key</span>
                  </button>
                </div>

                {/* Local Offline QR Code */}
                {qrSvgData && (
                  <div className="flex flex-col items-center bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2">
                    <div className="bg-white p-2 rounded-lg shadow-inner">
                      <svg
                        viewBox={`-4 -4 ${qrSvgData.size + 8} ${qrSvgData.size + 8}`}
                        className="w-40 h-40 block"
                        shapeRendering="crispEdges"
                        aria-label="Google Authenticator QR Code"
                      >
                        <rect
                          x={-4}
                          y={-4}
                          width={qrSvgData.size + 8}
                          height={qrSvgData.size + 8}
                          fill="#ffffff"
                        />
                        <path d={qrSvgData.path} fill="#000000" />
                      </svg>
                    </div>
                    <p className="text-[11px] text-slate-300 text-center">
                      Open <strong>Google Authenticator</strong> &rarr; tap <strong>+</strong> &rarr;{' '}
                      <strong>Scan a QR code</strong>
                    </p>
                  </div>
                )}

                {/* Manual Setup Details answering Google Authenticator exact prompts */}
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-3 space-y-2.5 text-[11px]">
                  <p className="font-semibold text-slate-200">
                    Or tap <span className="text-emerald-300">&ldquo;Enter a setup key&rdquo;</span> and fill:
                  </p>

                  <div>
                    <div className="flex items-center justify-between text-slate-400 mb-1">
                      <span>Code name / Account name</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyText('account', accountCodeName)}
                        className="inline-flex items-center space-x-1 text-emerald-400 hover:text-emerald-300 font-semibold"
                      >
                        {copiedField === 'account' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedField === 'account' ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <p className="font-mono text-[11px] text-white bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 break-all">
                      {accountCodeName}
                    </p>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-slate-400 mb-1">
                      <span>Your key (Secret)</span>
                      <button
                        type="button"
                        onClick={() => void handleCopyText('secret', enrollSecret)}
                        className="inline-flex items-center space-x-1 text-emerald-400 hover:text-emerald-300 font-semibold"
                      >
                        {copiedField === 'secret' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedField === 'secret' ? 'Copied' : 'Copy Key'}</span>
                      </button>
                    </div>
                    <p className="font-mono text-xs font-bold tracking-wider text-emerald-300 bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 select-all break-all">
                      {formatTotpSecretGrouped(enrollSecret)}
                    </p>
                  </div>

                  <div className="flex items-center justify-between pt-0.5 text-slate-300">
                    <span className="text-slate-400">Type of key</span>
                    <span className="font-bold text-emerald-300">Time based (30s &middot; 6 digits)</span>
                  </div>
                </div>
              </div>

              <form onSubmit={handleActivateTotpEnrollment} className="space-y-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Enter 6-Digit Code from Google Authenticator to Confirm
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={enrollConfirmCode}
                    onChange={(e) => setEnrollConfirmCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    autoComplete="one-time-code"
                    required
                    className="w-full px-3 py-3 bg-slate-950 border border-slate-700 rounded-xl text-center text-2xl font-mono font-bold tracking-[0.35em] text-emerald-400 placeholder-slate-600 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>

                <button
                  type="submit"
                  disabled={isLoading || enrollConfirmCode.length < 6}
                  className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-emerald-900/30 transition flex items-center justify-center space-x-2 text-sm"
                >
                  {isLoading ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Verifying &amp; Activating...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Activate Google Authenticator &amp; Enter Portal</span>
                    </>
                  )}
                </button>

                {totpStatus.enrolled && (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage(null);
                      setNoticeMessage(null);
                      setStep('totp_verify');
                    }}
                    className="w-full py-2 text-xs text-slate-400 hover:text-white flex items-center justify-center space-x-1"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Cancel Re-Link &amp; Use Existing Authenticator</span>
                  </button>
                )}
              </form>
            </div>
          )}

          {/* STEP 5B: MANDATORY 6-DIGIT GOOGLE AUTHENTICATOR VERIFICATION EVERY TIME */}
          {step === 'totp_verify' && (
            <div className="space-y-4">
              {/* Verified Identity Strip */}
              <div className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5">
                <div className="min-w-0">
                  <div className="flex items-center space-x-1.5">
                    <p className="text-[11px] text-slate-400 font-medium">{verifiedAdminTitle}</p>
                    <span className="inline-flex items-center space-x-1 px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-800 text-[9px] font-bold">
                      <BadgeCheck className="w-3 h-3" />
                      <span>{levelLabel}</span>
                    </span>
                  </div>
                  <p className="text-xs font-bold text-white truncate">{adminEmail}</p>
                  {credStatus.username && (
                    <p className="text-[10px] text-slate-400">Username: @{credStatus.username}</p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={handleSwitchAccount}
                  className="text-[11px] font-semibold text-slate-400 hover:text-white px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-700 shrink-0"
                >
                  Switch
                </button>
              </div>

              <div className="bg-slate-800/60 border border-emerald-700/40 rounded-xl p-3.5 space-y-1.5">
                <p className="text-xs font-bold text-emerald-300 flex items-center space-x-1.5">
                  <Smartphone className="w-4 h-4" />
                  <span>Google Authenticator Verification (TOTP)</span>
                </p>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Open <strong>Google Authenticator</strong> and enter the current 6-digit time-based code for{' '}
                  <strong className="text-white">{accountCodeName}</strong>.
                </p>
              </div>

              <form onSubmit={handleVerifyTotp} className="space-y-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-300 uppercase tracking-wider mb-1.5">
                    Enter 6-Digit Authenticator Code
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="000000"
                    autoComplete="one-time-code"
                    required
                    className="w-full px-3 py-3 bg-slate-950 border border-slate-700 rounded-xl text-center text-2xl font-mono font-bold tracking-[0.35em] text-emerald-400 placeholder-slate-600 focus:ring-2 focus:ring-emerald-500 outline-none"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <button
                    type="button"
                    onClick={() =>
                      beginTotpEnrollment(
                        'Scan the new QR code or enter the setup key in Google Authenticator to replace your old device link.'
                      )
                    }
                    className="font-semibold text-emerald-400 hover:text-emerald-300 underline"
                  >
                    Re-link Google Authenticator
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage(null);
                      setNoticeMessage(null);
                      setStep('setup_credentials');
                    }}
                    className="text-slate-400 hover:text-white underline"
                  >
                    Update Username / Password
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={isLoading || totpCode.length < 6}
                  className="w-full py-3 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-bold rounded-xl shadow-lg shadow-emerald-900/30 transition flex items-center justify-center space-x-2 text-sm"
                >
                  {isLoading ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" />
                      <span>Verifying Authenticator Code...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Verify Code &amp; Enter Admin Portal</span>
                    </>
                  )}
                </button>
              </form>

              {/* Secondary Disaster-Recovery / Succession Links */}
              {(verifiedAdminLevel === 'super_admin' || isDesignatedSuccessor) && (
                <div className="pt-2 border-t border-slate-800 space-y-2">
                  {verifiedAdminLevel === 'super_admin' && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowRecoveryFallback((prev) => !prev)}
                        className="text-[11px] text-slate-400 hover:text-slate-200 underline flex items-center space-x-1"
                      >
                        <Key className="w-3 h-3" />
                        <span>
                          {showRecoveryFallback
                            ? 'Hide Offline Recovery Key'
                            : 'Emergency: Use Offline Recovery Key instead'}
                        </span>
                      </button>

                      {showRecoveryFallback && (
                        <form
                          onSubmit={handleVerifyRecoveryKey}
                          className="mt-2.5 p-3 bg-slate-950 border border-slate-800 rounded-xl space-y-2.5"
                        >
                          {!recoveryConfigStatus.configured ? (
                            <p className="text-[11px] text-amber-300">
                              No Institutional Recovery Key has been configured yet. Rotate one in System Security after signing in via Google Authenticator.
                            </p>
                          ) : (
                            <>
                              <p className="text-[11px] text-slate-400">
                                Offline PBKDF2 Key Hint:{' '}
                                <span className="font-mono text-slate-200">
                                  {recoveryConfigStatus.keyHint}
                                </span>
                              </p>
                              <input
                                type="password"
                                value={recoveryKeyInput}
                                onChange={(e) => setRecoveryKeyInput(e.target.value)}
                                placeholder="SHULE-XXXX-XXXX-XXXX-XXXX"
                                className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-white"
                              />
                              <button
                                type="submit"
                                disabled={isLoading}
                                className="w-full py-2 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-lg text-xs"
                              >
                                Unlock with Offline Recovery Key
                              </button>
                            </>
                          )}
                        </form>
                      )}
                    </div>
                  )}

                  {isDesignatedSuccessor && verifiedAdminLevel === 'system_admin' && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowSuccessionClaim((prev) => !prev)}
                        className="text-[11px] text-amber-400 hover:text-amber-300 font-semibold underline"
                      >
                        Emergency: Activate Designated Board Succession Key
                      </button>

                      {showSuccessionClaim && (
                        <form
                          onSubmit={handleClaimSuccession}
                          className="mt-2.5 p-3 bg-amber-950/30 border border-amber-800/70 rounded-xl space-y-2.5"
                        >
                          <p className="text-[11px] text-amber-200 leading-relaxed">
                            Your account is designated as the emergency Super Admin successor. Enter the offline Board Succession Key:
                          </p>
                          <input
                            type="password"
                            value={claimKeyInput}
                            onChange={(e) => setClaimKeyInput(e.target.value)}
                            placeholder="BOARD-XXXX-XXXX-XXXX-XXXX"
                            className="w-full px-3 py-2 bg-slate-950 border border-amber-700 rounded-lg text-xs font-mono text-amber-200"
                          />
                          <button
                            type="submit"
                            disabled={claimingBusy}
                            className="w-full py-2 bg-amber-600 hover:bg-amber-500 text-white font-bold rounded-lg text-xs"
                          >
                            {claimingBusy ? 'Validating Key...' : 'Activate Super Admin Succession'}
                          </button>
                        </form>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
