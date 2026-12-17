import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  linkWithCredential,
  linkWithPopup,
  updatePassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  signOut,
  reload,
  onAuthStateChanged,
  User as FirebaseUser,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  collection,
  getDoc,
  getDocs,
  getDocFromServer,
  query,
  orderBy,
  limit,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  serverTimestamp,
  writeBatch,
  onSnapshot,
  Timestamp,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  AdminLevel,
  AdminPortalCredentialsStatus,
  DepartmentAdminScope,
  FirebaseAdminAuditEntry,
  FirebaseAdminRecord,
  FirebaseRecoveryConfigStatus,
  FirebaseSuccessionConfig,
  FirebaseTotpStatus,
  FirebaseUserDirectoryEntry,
  LegalAcceptanceChannel,
  LegalConsentRecord,
  StaffDivision,
  UserAccount,
} from './types';
import { LEGAL_CONSENT_DOC_ID, LEGAL_POLICY_VERSION } from './data/legalPolicies';
import {
  TOTP_ISSUER_NAME,
  generateTotpSecretBase32,
  normalizeTotpSecretBase32,
  formatTotpSecretGrouped,
  decodeBase32ToBytes,
  buildTotpOtpAuthUri,
  computeTotpForCounter,
  verifyTotpCode,
} from './utils/totp';

export {
  TOTP_ISSUER_NAME,
  generateTotpSecretBase32,
  normalizeTotpSecretBase32,
  formatTotpSecretGrouped,
  decodeBase32ToBytes,
  buildTotpOtpAuthUri,
  computeTotpForCounter,
  verifyTotpCode,
};

export const ROOT_ADMIN_EMAIL = 'adembadickson@gmail.com';
export const ROOT_ADMIN_UID = 'kFi7bEcoEzPsp2c9hwMTBIG58V42';
const PBKDF2_ITERATIONS = 120000;
const MAX_RECOVERY_ATTEMPTS = 5;
const LOCKOUT_DURATION_MS = 15 * 60 * 1000;

// Initialize Firebase App, Firestore (with provisioned databaseId), and Auth
const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

// Startup connectivity test against provisioned Firestore database
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

// Blueprint volumetric & regex constraints synchronized with firebase-blueprint.json
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]+$/;

function sanitizeId(value: string | undefined, fallback: string, maxLength: number): string {
  const cleaned = (value || '').trim();
  if (cleaned.length >= 1 && cleaned.length <= maxLength && VALID_ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return fallback;
}

function clampString(value: string | undefined, maxLength: number): string {
  return (value || '').trim().slice(0, maxLength);
}

function timestampToIso(ts: unknown): string {
  const maybeTs = ts as { toDate?: () => Date } | undefined;
  if (maybeTs && typeof maybeTs.toDate === 'function') {
    return maybeTs.toDate().toISOString();
  }
  return new Date().toISOString();
}

interface FirebaseProfileDefaults {
  displayName?: string;
  role: 'staff' | 'parent';
  staffDivision?: StaffDivision;
  assignedClass?: string;
  schoolId: string;
  schoolName: string;
  studentId?: string;
  phone?: string;
  admissionNo?: string;
  avatar?: string;
}

function buildPublicProfilePayload(uid: string, defaults: FirebaseProfileDefaults, includeCreatedAt: boolean) {
  const safeRole: 'staff' | 'parent' = defaults.role === 'parent' ? 'parent' : 'staff';
  const payload: Record<string, unknown> = {
    uid: sanitizeId(uid, uid.slice(0, 128), 128),
    displayName: clampString(defaults.displayName, 120) || 'Shule 101 User',
    role: safeRole,
    schoolId: sanitizeId(defaults.schoolId, 'sch-01', 64),
    schoolName: clampString(defaults.schoolName, 140) || 'Shule 101 Academy',
    updatedAt: serverTimestamp(),
  };

  if (includeCreatedAt) {
    payload.createdAt = serverTimestamp();
  }

  // Self-registration strictly enforces least-privilege defaults:
  // staff starts as teacher (never self-escalates to principal/finance/admin),
  // and parents cannot self-bind studentId (requires verified /parent_student_links).
  if (safeRole === 'staff') {
    payload.staffDivision = 'teacher';
  }

  if (defaults.avatar) {
    const av = clampString(defaults.avatar, 500);
    if (av) payload.avatar = av;
  }

  return payload;
}

function buildPrivateInfoPayload(
  uid: string,
  email: string,
  defaults: Partial<FirebaseProfileDefaults>,
  includeCreatedAt: boolean
) {
  const payload: Record<string, unknown> = {
    uid: sanitizeId(uid, uid.slice(0, 128), 128),
    email: clampString(email.toLowerCase(), 254),
    updatedAt: serverTimestamp(),
  };

  if (includeCreatedAt) {
    payload.createdAt = serverTimestamp();
  }

  if (defaults.phone) {
    const phone = clampString(defaults.phone, 32);
    if (phone) payload.phone = phone;
  }

  if (defaults.admissionNo) {
    const adm = clampString(defaults.admissionNo, 40);
    if (adm) payload.admissionNo = adm;
  }

  return payload;
}

function buildUserDirectoryPayload(params: {
  uid: string;
  email: string;
  displayName: string;
  role: 'staff' | 'parent' | 'admin';
  staffDivision?: StaffDivision;
  schoolId?: string;
  schoolName?: string;
  emailVerified: boolean;
  allowElevatedFields?: boolean;
}) {
  const safeRole = params.allowElevatedFields
    ? params.role === 'parent'
      ? 'parent'
      : params.role === 'admin'
      ? 'admin'
      : 'staff'
    : params.role === 'parent'
    ? 'parent'
    : 'staff';
  const payload: Record<string, unknown> = {
    uid: sanitizeId(params.uid, params.uid.slice(0, 128), 128),
    email: clampString(params.email.toLowerCase(), 254) || `${params.uid}@shule101.edu`,
    displayName: clampString(params.displayName, 120) || 'Shule 101 User',
    role: safeRole,
    emailVerified: Boolean(params.emailVerified),
    accountStatus: 'active',
    updatedAt: serverTimestamp(),
  };

  if (safeRole === 'admin') {
    const cleanSchoolId = sanitizeId(params.schoolId, '', 64);
    const cleanSchoolName = clampString(params.schoolName, 140);
    if (cleanSchoolId && cleanSchoolId !== 'sch-01' && cleanSchoolName) {
      payload.schoolId = cleanSchoolId;
      payload.schoolName = cleanSchoolName;
    }
  } else {
    payload.schoolId = sanitizeId(params.schoolId, 'sch-01', 64);
    payload.schoolName = clampString(params.schoolName, 140) || 'Shule 101 Academy';
  }

  if (safeRole === 'staff' || safeRole === 'admin') {
    payload.staffDivision = params.allowElevatedFields
      ? params.staffDivision || (safeRole === 'admin' ? 'admin' : 'teacher')
      : 'teacher';
  }

  return payload;
}

function getSafeUserAgent(): string {
  try {
    const ua = typeof navigator !== 'undefined' ? navigator.userAgent : 'Shule101WebClient';
    return clampString(ua, 300) || 'Shule101WebClient';
  } catch {
    return 'Shule101WebClient';
  }
}

function buildConsentFirestorePayload(params: {
  uid: string;
  email: string;
  role: 'staff' | 'parent' | 'admin';
  schoolId: string;
  acceptanceChannel: LegalAcceptanceChannel;
}) {
  const safeRole =
    params.role === 'parent' ? 'parent' : params.role === 'admin' ? 'admin' : 'staff';
  return {
    uid: sanitizeId(params.uid, params.uid.slice(0, 128), 128),
    email: clampString(params.email.toLowerCase(), 254),
    role: safeRole,
    schoolId: sanitizeId(params.schoolId, 'sch-01', 64),
    termsVersion: LEGAL_POLICY_VERSION,
    privacyVersion: LEGAL_POLICY_VERSION,
    agreedTerms: true,
    agreedPrivacy: true,
    agreedChildDataProcessing: true,
    acceptanceChannel: params.acceptanceChannel,
    userAgent: getSafeUserAgent(),
    acceptedAt: serverTimestamp(),
  };
}

function toUserAccount(
  fbUser: FirebaseUser,
  publicData: Record<string, unknown> | null,
  privateData: Record<string, unknown> | null,
  fallback?: FirebaseProfileDefaults,
  isAdminFlag?: boolean,
  membershipData?: Record<string, unknown> | null,
  linkedStudentIds?: string[],
  accountStatus: 'active' | 'revoked' = 'active',
  adminRecord?: FirebaseAdminRecord | null
): UserAccount {
  const memberRole = membershipData?.role as string | undefined;
  const roleVal: 'staff' | 'parent' | 'admin' = isAdminFlag
    ? 'admin'
    : memberRole === 'parent'
    ? 'parent'
    : memberRole === 'teacher' || memberRole === 'finance' || memberRole === 'principal'
    ? 'staff'
    : publicData?.role === 'parent'
    ? 'parent'
    : fallback?.role || 'staff';

  const divisionVal: StaffDivision | undefined =
    roleVal === 'admin'
      ? 'admin'
      : roleVal === 'staff'
      ? ((membershipData?.staffDivision as StaffDivision | undefined) ||
          (memberRole === 'teacher' || memberRole === 'finance' || memberRole === 'principal'
            ? (memberRole as StaffDivision)
            : undefined) ||
          (publicData?.staffDivision as StaffDivision | undefined) ||
          'teacher')
      : undefined;

  const assignedClassVal =
    roleVal === 'staff' && divisionVal === 'teacher'
      ? ((membershipData?.assignedClass as string | undefined) ||
          (publicData?.assignedClass as string | undefined) ||
          undefined)
      : undefined;

  const schoolIdVal = isAdminFlag
    ? undefined
    : (membershipData?.schoolId as string | undefined) ||
      (publicData?.schoolId as string | undefined) ||
      fallback?.schoolId ||
      'sch-01';
  const authorizedSchoolIds = isAdminFlag
    ? []
    : Array.isArray(membershipData?.authorizedSchoolIds)
    ? (membershipData.authorizedSchoolIds as unknown[]).map((s) => String(s)).filter(Boolean)
    : schoolIdVal
    ? [schoolIdVal]
    : [];
  const schoolNameVal = isAdminFlag
    ? 'Institutional Directorate'
    : (publicData?.schoolName as string | undefined) || fallback?.schoolName || 'Shule 101 Academy';
  const nameVal =
    adminRecord?.displayName ||
    (publicData?.displayName as string | undefined) ||
    fbUser.displayName ||
    fallback?.displayName ||
    (fbUser.email ? fbUser.email.split('@')[0] : 'Shule 101 User');

  const effectiveLinkedIds =
    linkedStudentIds && linkedStudentIds.length > 0
      ? linkedStudentIds
      : roleVal === 'parent' && typeof publicData?.studentId === 'string' && publicData.studentId
      ? [String(publicData.studentId)]
      : [];

  const isGoogle = fbUser.providerData?.some((p) => p.providerId === 'google.com');

  const title = isAdminFlag
    ? adminRecord?.title ||
      (adminRecord?.isRootOwner || fbUser.uid === ROOT_ADMIN_UID
        ? 'Root Super Administrator'
        : 'Directorate Administrator')
    : roleVal === 'parent'
    ? `Parent / Guardian at ${schoolNameVal}`
    : divisionVal === 'principal'
    ? `Principal / Headmaster at ${schoolNameVal}`
    : divisionVal === 'finance'
    ? `Finance Bursar at ${schoolNameVal}`
    : `Class Teacher (${assignedClassVal || 'Unassigned'}) at ${schoolNameVal}`;

  return {
    id: fbUser.uid,
    name: nameVal,
    email: adminRecord?.email || (privateData?.email as string | undefined) || fbUser.email || '',
    role: roleVal,
    staffDivision: divisionVal,
    assignedClass: assignedClassVal,
    studentId: effectiveLinkedIds[0],
    linkedStudentIds: effectiveLinkedIds,
    schoolId: schoolIdVal,
    authorizedSchoolIds,
    schoolName: schoolNameVal,
    accountStatus,
    avatar: (publicData?.avatar as string | undefined) || fbUser.photoURL || fallback?.avatar,
    phone: (privateData?.phone as string | undefined) || fallback?.phone,
    title,
    isAdmin: Boolean(isAdminFlag),
    twoFactorEnabled: Boolean(isAdminFlag),
    lastLogin: new Date().toISOString(),
    emailVerified: fbUser.emailVerified,
    authProvider: isGoogle ? 'firebase_google' : 'firebase_email',
  };
}

function normalizeAdminLevel(raw: unknown): AdminLevel {
  if (raw === 'super_admin' || raw === 'system_admin' || raw === 'department_admin') {
    return raw;
  }
  return 'department_admin';
}

function normalizeDepartmentScope(raw: unknown): DepartmentAdminScope | undefined {
  if (
    raw === 'all' ||
    raw === 'finance' ||
    raw === 'academics' ||
    raw === 'operations' ||
    raw === 'it_security'
  ) {
    return raw;
  }
  return undefined;
}

export async function getCurrentFirebaseIdToken(forceRefresh = false): Promise<string | null> {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

const inFlightRootBootstrap = new Map<string, Promise<{ ok: boolean; error?: string }>>();
const inFlightProfileLoads = new Map<string, Promise<UserAccount | null>>();

function resolveBackendApiUrl(apiPath: string): string {
  const envBase =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_API_BASE_URL
      ? String(import.meta.env.VITE_API_BASE_URL).trim().replace(/\/+$/, '')
      : '';
  return envBase ? `${envBase}${apiPath}` : apiPath;
}

async function bootstrapRootAdminViaGoogleClient(
  fbUser: FirebaseUser
): Promise<{ ok: boolean; error?: string }> {
  const emailLower = (fbUser.email || '').trim().toLowerCase();
  if (
    fbUser.uid !== ROOT_ADMIN_UID ||
    emailLower !== ROOT_ADMIN_EMAIL ||
    !fbUser.emailVerified
  ) {
    return {
      ok: false,
      error:
        '403 Forbidden: Only the verified Root Super Administrator Google account can provision root access.',
    };
  }

  const uid = fbUser.uid;
  const displayName = clampString(fbUser.displayName || 'Root Super Administrator', 120);
  const succRef = doc(db, 'admin_security', 'succession_config');
  const adminRef = doc(db, 'admins', uid);
  const dirRef = doc(db, 'user_directory', uid);
  const revRef = doc(db, 'admin_revocations', uid);
  const privRef = doc(db, 'users', uid, 'private', 'info');

  try {
    const [succSnap, adminSnap, dirSnap, revSnap, privSnap] = await Promise.all([
      getDoc(succRef).catch(() => null),
      getDoc(adminRef).catch(() => null),
      getDoc(dirRef).catch(() => null),
      getDoc(revRef).catch(() => null),
      getDoc(privRef).catch(() => null),
    ]);

    if (revSnap?.exists()) {
      return {
        ok: false,
        error: '403 Forbidden: Account has an active revocation marker.',
      };
    }
    if (dirSnap?.exists() && dirSnap.data()?.accountStatus === 'revoked') {
      return {
        ok: false,
        error: '403 Forbidden: Account status is revoked.',
      };
    }
    const sData = succSnap?.exists() ? succSnap.data() : null;
    if (sData) {
      if (
        sData.claimedViaSuccession === true &&
        sData.primarySuperAdminUid &&
        sData.primarySuperAdminUid !== uid
      ) {
        return {
          ok: false,
          error:
            '403 Forbidden: Super Admin leadership was transferred via succession and cannot be reclaimed.',
        };
      }
      if (
        sData.primarySuperAdminUid &&
        sData.primarySuperAdminUid !== uid &&
        String(sData.primarySuperAdminEmail || '').trim().toLowerCase() !== emailLower
      ) {
        return {
          ok: false,
          error:
            '403 Forbidden: Super Admin ownership has already been transferred to another administrator.',
        };
      }
    }

    const batch = writeBatch(db);
    let hasWrites = false;

    const succNeedsInitOrUidBind =
      !succSnap ||
      !succSnap.exists() ||
      (sData?.claimedViaSuccession !== true &&
        sData?.primarySuperAdminUid !== uid &&
        (!sData?.primarySuperAdminEmail ||
          String(sData.primarySuperAdminEmail).trim().toLowerCase() === emailLower));

    if (succNeedsInitOrUidBind) {
      batch.set(
        succRef,
        {
          primarySuperAdminUid: uid,
          primarySuperAdminEmail: emailLower,
          successionEnabled: Boolean(sData?.successionEnabled),
          claimedViaSuccession: false,
          updatedByUid: uid,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      hasWrites = true;
    }

    if (!adminSnap || !adminSnap.exists()) {
      batch.set(adminRef, {
        uid,
        email: emailLower,
        displayName,
        title: 'Root Super Administrator',
        adminLevel: 'super_admin',
        departmentScope: 'all',
        grantedByUid: uid,
        grantedByEmail: emailLower,
        grantedAt: serverTimestamp(),
        updatedByUid: uid,
        updatedAt: serverTimestamp(),
      });
      hasWrites = true;
    }

    const dirData = dirSnap?.exists() ? dirSnap.data() : null;
    if (
      !dirData ||
      dirData.role !== 'admin' ||
      dirData.staffDivision !== 'admin' ||
      dirData.accountStatus !== 'active' ||
      dirData.schoolId ||
      dirData.schoolName ||
      dirData.emailVerified !== true
    ) {
      batch.set(
        dirRef,
        buildUserDirectoryPayload({
          uid,
          email: emailLower,
          displayName: String(dirData?.displayName || displayName),
          role: 'admin',
          staffDivision: 'admin',
          emailVerified: true,
          allowElevatedFields: true,
        })
      );
      hasWrites = true;
    }

    if (!privSnap || !privSnap.exists()) {
      batch.set(privRef, buildPrivateInfoPayload(uid, emailLower, {}, true));
      hasWrites = true;
    } else if (String(privSnap.data()?.email || '').trim().toLowerCase() !== emailLower) {
      batch.update(privRef, {
        email: emailLower,
        updatedAt: serverTimestamp(),
      });
      hasWrites = true;
    }

    if (hasWrites) {
      const logId = `root_google_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const authProviderLabel = fbUser.providerData?.some((p) => p.providerId === 'google.com')
        ? 'Google-authenticated identity'
        : 'verified Firebase identity';
      batch.set(doc(db, 'admin_audit_logs', logId), {
        logId,
        eventType: 'ROOT_SUPER_ADMIN_PROVISIONED',
        severity: 'critical',
        actorUid: uid,
        actorEmail: emailLower,
        actorAdminLevel: 'super_admin',
        targetResource: `/admins/${uid}`,
        details: clampString(
          `Root Super Administrator UID ${uid} (${emailLower}) provisioned directly using ${authProviderLabel} with school-independent institutional clearance.`,
          500
        ),
        status: 'success',
        createdAt: serverTimestamp(),
      });
      await batch.commit();
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: mapFirebaseAuthError(err),
    };
  }
}

async function tryBootstrapRootAdminViaServer(
  fbUser: FirebaseUser
): Promise<{ ok: boolean; error?: string }> {
  const existing = inFlightRootBootstrap.get(fbUser.uid);
  if (existing) return existing;

  const task = (async () => {
    try {
      const idToken = await fbUser.getIdToken();
      const res = await fetch(resolveBackendApiUrl('/api/admin/bootstrap-root'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      });
      const contentType = res.headers.get('content-type') || '';
      if (!contentType.includes('application/json')) {
        return {
          ok: false,
          error: 'Backend Admin SDK bootstrap endpoint is unavailable on this host.',
        };
      }
      const data = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !data.success) {
        return {
          ok: false,
          error: data.error || `Root admin provisioning failed (HTTP ${res.status}).`,
        };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to reach Admin SDK provisioning service.',
      };
    } finally {
      inFlightRootBootstrap.delete(fbUser.uid);
    }
  })();

  inFlightRootBootstrap.set(fbUser.uid, task);
  return task;
}

export async function checkIsFirebaseAdmin(fbUser: FirebaseUser | null): Promise<{
  isAdmin: boolean;
  isRootOwner: boolean;
  adminLevel: AdminLevel | null;
  departmentScope?: DepartmentAdminScope;
  revokedSessionBlocked?: boolean;
  provisioningError?: string;
  adminRecord: FirebaseAdminRecord | null;
}> {
  if (!fbUser || !fbUser.emailVerified) {
    return { isAdmin: false, isRootOwner: false, adminLevel: null, adminRecord: null };
  }

  const emailLower = (fbUser.email || '').trim().toLowerCase();

  let dirNeedsRootRepair = false;

  // 1. Immediate session & directory revocation check (/admin_revocations/{uid} + /user_directory/{uid})
  try {
    const [revSnap, dirSnap] = await Promise.all([
      getDoc(doc(db, 'admin_revocations', fbUser.uid)),
      getDoc(doc(db, 'user_directory', fbUser.uid)),
    ]);

    if (dirSnap.exists()) {
      const dirData = dirSnap.data();
      if (dirData?.accountStatus === 'revoked') {
        return {
          isAdmin: false,
          isRootOwner: false,
          adminLevel: null,
          revokedSessionBlocked: true,
          adminRecord: null,
        };
      }
      if (
        fbUser.uid === ROOT_ADMIN_UID &&
        emailLower === ROOT_ADMIN_EMAIL &&
        (dirData?.role !== 'admin' ||
          dirData?.staffDivision !== 'admin' ||
          dirData?.accountStatus !== 'active' ||
          dirData?.schoolId ||
          dirData?.schoolName ||
          dirData?.emailVerified !== true)
      ) {
        dirNeedsRootRepair = true;
      }
    } else if (fbUser.uid === ROOT_ADMIN_UID && emailLower === ROOT_ADMIN_EMAIL) {
      dirNeedsRootRepair = true;
    }

    if (revSnap.exists()) {
      const revData = revSnap.data();
      const revTs = revData?.revokedAt as { toMillis?: () => number } | undefined;
      if (revTs && typeof revTs.toMillis === 'function') {
        const tokenRes = await fbUser.getIdTokenResult();
        const authTimeMs = Date.parse(tokenRes.authTime);
        if (!Number.isNaN(authTimeMs) && authTimeMs < revTs.toMillis()) {
          return {
            isAdmin: false,
            isRootOwner: false,
            adminLevel: null,
            revokedSessionBlocked: true,
            adminRecord: null,
          };
        }
      }
    }
  } catch {
    // Non-blocking if revocation marker cannot be queried
  }

  // 2. Check /admins/{uid} & /admin_security/succession_config anchored by Firebase Auth UID
  const readAdminDocs = async () => {
    let adminSnapExists = false;
    let adminData: Record<string, unknown> | null = null;
    try {
      const snap = await getDoc(doc(db, 'admins', fbUser.uid));
      if (snap.exists()) {
        adminSnapExists = true;
        adminData = snap.data();
      }
    } catch {
      // Caller may not yet be provisioned
    }

    let hasSuccessionDoc = false;
    let primarySuperAdminUid = '';
    let primarySuperAdminEmail = '';
    let claimedViaSuccession = false;
    try {
      const succSnap = await getDoc(doc(db, 'admin_security', 'succession_config'));
      if (succSnap.exists()) {
        hasSuccessionDoc = true;
        const d = succSnap.data();
        primarySuperAdminUid = String(d.primarySuperAdminUid || '').trim();
        primarySuperAdminEmail = String(d.primarySuperAdminEmail || '').trim().toLowerCase();
        claimedViaSuccession = d.claimedViaSuccession === true;
      }
    } catch {
      // Expected for non-super-admins / non-designated successors
    }

    return {
      adminSnapExists,
      adminData,
      hasSuccessionDoc,
      primarySuperAdminUid,
      primarySuperAdminEmail,
      claimedViaSuccession,
    };
  };

  let state = await readAdminDocs();
  let provisioningError: string | undefined;

  const canProvisionOrRepairRoot =
    fbUser.uid === ROOT_ADMIN_UID &&
    emailLower === ROOT_ADMIN_EMAIL &&
    (!state.hasSuccessionDoc ||
      state.primarySuperAdminUid === fbUser.uid ||
      (!state.claimedViaSuccession &&
        (!state.primarySuperAdminEmail || state.primarySuperAdminEmail === ROOT_ADMIN_EMAIL)));

  // 3. If the authoritative Root Super Admin (anchored by UID + verified email) lacks /admins/{uid},
  //    succession anchor, or clean user_directory status, provision/repair directly using their verified Google identity.
  if (
    canProvisionOrRepairRoot &&
    (!state.adminSnapExists ||
      !state.hasSuccessionDoc ||
      state.primarySuperAdminUid !== fbUser.uid ||
      dirNeedsRootRepair)
  ) {
    const clientBootRes = await bootstrapRootAdminViaGoogleClient(fbUser);
    if (clientBootRes.ok) {
      state = await readAdminDocs();
    } else {
      const serverBootRes = await tryBootstrapRootAdminViaServer(fbUser);
      if (serverBootRes.ok) {
        state = await readAdminDocs();
      } else {
        provisioningError = clientBootRes.error || serverBootRes.error;
      }
    }
  }

  const isRootOwner = Boolean(
    state.hasSuccessionDoc &&
      state.primarySuperAdminUid === fbUser.uid &&
      (!state.primarySuperAdminEmail || emailLower === state.primarySuperAdminEmail)
  );

  if (state.adminSnapExists && state.adminData) {
    const data = state.adminData;
    const rawLevel = normalizeAdminLevel(data.adminLevel);
    const isEffectiveSuperAdmin =
      isRootOwner ||
      (rawLevel === 'super_admin' &&
        (!state.hasSuccessionDoc || state.primarySuperAdminUid === fbUser.uid));
    const resolvedLevel: AdminLevel = isEffectiveSuperAdmin ? 'super_admin' : rawLevel;
    const departmentScope = isEffectiveSuperAdmin
      ? 'all'
      : normalizeDepartmentScope(data.departmentScope);

    const record: FirebaseAdminRecord = {
      uid: String(data.uid || fbUser.uid),
      email: String(data.email || emailLower),
      displayName: String(data.displayName || fbUser.displayName || 'Directorate Admin'),
      title: String(
        data.title ||
          (resolvedLevel === 'super_admin'
            ? 'Super Administrator'
            : resolvedLevel === 'department_admin'
            ? 'Department Administrator'
            : 'System Administrator')
      ),
      adminLevel: resolvedLevel,
      departmentScope,
      grantedByUid: String(data.grantedByUid || fbUser.uid),
      grantedByEmail: String(data.grantedByEmail || state.primarySuperAdminEmail || emailLower),
      grantedAtIso: timestampToIso(data.grantedAt),
      updatedByUid: data.updatedByUid ? String(data.updatedByUid) : undefined,
      updatedAtIso: data.updatedAt ? timestampToIso(data.updatedAt) : undefined,
      isRootOwner,
    };
    return {
      isAdmin: true,
      isRootOwner,
      adminLevel: resolvedLevel,
      departmentScope,
      adminRecord: record,
    };
  }

  if (isRootOwner) {
    return {
      isAdmin: true,
      isRootOwner: true,
      adminLevel: 'super_admin',
      departmentScope: 'all',
      adminRecord: {
        uid: fbUser.uid,
        email: state.primarySuperAdminEmail || emailLower,
        displayName: fbUser.displayName || 'Root Super Administrator',
        title: 'Root Super Administrator',
        adminLevel: 'super_admin',
        departmentScope: 'all',
        grantedByUid: fbUser.uid,
        grantedByEmail: state.primarySuperAdminEmail || emailLower,
        grantedAtIso: new Date().toISOString(),
        isRootOwner: true,
      },
    };
  }

  return {
    isAdmin: false,
    isRootOwner: false,
    adminLevel: null,
    provisioningError,
    adminRecord: null,
  };
}

/**
 * Real-time listener on /admins/{uid}, /admin_revocations/{uid}, and /user_directory/{uid}.
 * Immediately terminates an active browser AdminSession if a Super Admin revokes clearance.
 */
export function subscribeToFirebaseAdminStatus(
  fbUser: FirebaseUser,
  onStatusUpdate: (status: {
    isActiveAdmin: boolean;
    adminLevel: AdminLevel | null;
    departmentScope?: DepartmentAdminScope;
    reason?: string;
  }) => void
): () => void {
  if (!fbUser.emailVerified) {
    return () => {};
  }

  let disposed = false;

  const evaluateLiveStatus = async () => {
    if (disposed) return;
    try {
      const latest = await checkIsFirebaseAdmin(fbUser);
      if (disposed) return;
      onStatusUpdate({
        isActiveAdmin: latest.isAdmin,
        adminLevel: latest.adminLevel,
        departmentScope: latest.departmentScope,
        reason: latest.isAdmin
          ? undefined
          : latest.revokedSessionBlocked
          ? 'Administrator credentials revoked by Super Administrator.'
          : 'Administrator record removed from /admins.',
      });
    } catch {
      // Avoid transient offline false-positives; backend & Firestore rules still enforce live checks
    }
  };

  const unsubAdmin = onSnapshot(
    doc(db, 'admins', fbUser.uid),
    () => {
      void evaluateLiveStatus();
    },
    () => {
      void evaluateLiveStatus();
    }
  );

  const unsubRevocation = onSnapshot(
    doc(db, 'admin_revocations', fbUser.uid),
    (snap) => {
      if (disposed) return;
      if (snap.exists()) {
        void evaluateLiveStatus();
      }
    },
    () => {}
  );

  const unsubDirectory = onSnapshot(
    doc(db, 'user_directory', fbUser.uid),
    (snap) => {
      if (disposed) return;
      if (snap.exists() && snap.data()?.accountStatus === 'revoked') {
        void evaluateLiveStatus();
      }
    },
    () => {}
  );

  return () => {
    disposed = true;
    unsubAdmin();
    unsubRevocation();
    unsubDirectory();
  };
}

export async function loadFirebaseUserProfile(
  fbUser: FirebaseUser,
  fallbackDefaults?: FirebaseProfileDefaults
): Promise<UserAccount | null> {
  const existingLoad = inFlightProfileLoads.get(fbUser.uid);
  if (existingLoad && !fallbackDefaults) {
    return existingLoad;
  }

  const runLoad = async (): Promise<UserAccount | null> => {
    const publicPath = `users/${fbUser.uid}/public/profile`;
    const privatePath = `users/${fbUser.uid}/private/info`;
    const directoryPath = `user_directory/${fbUser.uid}`;

    let publicData: Record<string, unknown> | null = null;
    let privateData: Record<string, unknown> | null = null;
    let membershipData: Record<string, unknown> | null = null;
    let linkedStudentIds: string[] = [];
    let accountStatus: 'active' | 'revoked' = 'active';

    // Evaluate Directorate admin clearance first (triggers trusted Admin SDK root bootstrap if needed)
    const adminCheck = await checkIsFirebaseAdmin(fbUser);
    if (adminCheck.revokedSessionBlocked) {
      accountStatus = 'revoked';
    }

    try {
      const publicSnap = await getDoc(doc(db, 'users', fbUser.uid, 'public', 'profile'));
      if (publicSnap.exists()) {
        publicData = publicSnap.data();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, publicPath);
    }

    try {
      const privateSnap = await getDoc(doc(db, 'users', fbUser.uid, 'private', 'info'));
      if (privateSnap.exists()) {
        privateData = privateSnap.data();
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, privatePath);
    }

    // Institutional Directorate Admins operate independently of any school:
    // never synthesize a /users/{uid}/public/profile with staffDivision='principal' or schoolId='sch-01'.
    if (adminCheck.isAdmin) {
      if (!privateData) {
        try {
          const privPayload = buildPrivateInfoPayload(
            fbUser.uid,
            fbUser.email || adminCheck.adminRecord?.email || '',
            fallbackDefaults || {},
            true
          );
          await setDoc(doc(db, 'users', fbUser.uid, 'private', 'info'), privPayload);
          privateData = privPayload;
        } catch {
          // Non-blocking if private/info creation is skipped
        }
      }

      try {
        const dirSnap = await getDoc(doc(db, 'user_directory', fbUser.uid));
        if (!dirSnap.exists()) {
          const dirPayload = buildUserDirectoryPayload({
            uid: fbUser.uid,
            email: (privateData?.email as string | undefined) || fbUser.email || adminCheck.adminRecord?.email || '',
            displayName:
              adminCheck.adminRecord?.displayName || fbUser.displayName || 'Root Super Administrator',
            role: 'admin',
            staffDivision: 'admin',
            emailVerified: fbUser.emailVerified,
            allowElevatedFields: true,
          });
          await setDoc(doc(db, 'user_directory', fbUser.uid), dirPayload);
        } else {
          const dirData = dirSnap.data();
          if (dirData?.accountStatus === 'revoked') {
            accountStatus = 'revoked';
          } else if (
            adminCheck.isRootOwner &&
            (dirData?.role !== 'admin' ||
              dirData?.staffDivision !== 'admin' ||
              dirData?.accountStatus !== 'active' ||
              dirData?.schoolId ||
              dirData?.schoolName ||
              (fbUser.emailVerified && dirData?.emailVerified !== true))
          ) {
            const cleanedDirPayload = buildUserDirectoryPayload({
              uid: fbUser.uid,
              email:
                (privateData?.email as string | undefined) ||
                fbUser.email ||
                adminCheck.adminRecord?.email ||
                '',
              displayName:
                String(dirData?.displayName || adminCheck.adminRecord?.displayName || fbUser.displayName || 'Root Super Administrator'),
              role: 'admin',
              staffDivision: 'admin',
              emailVerified: fbUser.emailVerified,
              allowElevatedFields: true,
            });
            await setDoc(doc(db, 'user_directory', fbUser.uid), cleanedDirPayload);
          } else if (fbUser.emailVerified && dirData?.emailVerified !== true) {
            await updateDoc(doc(db, 'user_directory', fbUser.uid), {
              emailVerified: true,
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (dirErr) {
        console.warn('Admin directory sync warning:', dirErr);
      }

      return toUserAccount(
        fbUser,
        publicData,
        privateData,
        fallbackDefaults,
        true,
        null,
        [],
        accountStatus,
        adminCheck.adminRecord
      );
    }

    // Create initial profile docs atomically if school staff/parent user is new in Firestore and defaults exist
    if (!publicData && !privateData) {
      if (!fallbackDefaults) {
        return null;
      }
      const batch = writeBatch(db);
      const safeDefaults: FirebaseProfileDefaults = {
        ...fallbackDefaults,
        staffDivision: fallbackDefaults.role === 'staff' ? 'teacher' : undefined,
      };
      const pubPayload = buildPublicProfilePayload(fbUser.uid, safeDefaults, true);
      const privPayload = buildPrivateInfoPayload(
        fbUser.uid,
        fbUser.email || '',
        safeDefaults,
        true
      );
      batch.set(doc(db, 'users', fbUser.uid, 'public', 'profile'), pubPayload);
      batch.set(doc(db, 'users', fbUser.uid, 'private', 'info'), privPayload);

      const dirSnapPre = await getDoc(doc(db, 'user_directory', fbUser.uid)).catch(() => null);
      if (!dirSnapPre || !dirSnapPre.exists()) {
        const dirPayload = buildUserDirectoryPayload({
          uid: fbUser.uid,
          email: fbUser.email || '',
          displayName: String(pubPayload.displayName),
          role: safeDefaults.role,
          staffDivision: safeDefaults.role === 'staff' ? 'teacher' : undefined,
          schoolId: String(pubPayload.schoolId),
          schoolName: String(pubPayload.schoolName),
          emailVerified: fbUser.emailVerified,
        });
        batch.set(doc(db, 'user_directory', fbUser.uid), dirPayload);
      }

      try {
        await batch.commit();
        publicData = pubPayload;
        privateData = privPayload;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, publicPath);
      }
    } else {
      try {
        const dirSnap = await getDoc(doc(db, 'user_directory', fbUser.uid));
        if (!dirSnap.exists() && publicData) {
          const dirPayload = buildUserDirectoryPayload({
            uid: fbUser.uid,
            email: (privateData?.email as string | undefined) || fbUser.email || '',
            displayName: String(publicData.displayName || fbUser.displayName || 'Shule 101 User'),
            role: publicData.role === 'parent' ? 'parent' : 'staff',
            staffDivision: publicData.role === 'parent' ? undefined : 'teacher',
            schoolId: String(publicData.schoolId || 'sch-01'),
            schoolName: String(publicData.schoolName || 'Shule 101 Academy'),
            emailVerified: fbUser.emailVerified,
          });
          await setDoc(doc(db, 'user_directory', fbUser.uid), dirPayload);
        } else if (dirSnap.exists()) {
          if (dirSnap.data()?.accountStatus === 'revoked') {
            accountStatus = 'revoked';
          }
          if (fbUser.emailVerified && dirSnap.data()?.emailVerified !== true && accountStatus !== 'revoked') {
            await updateDoc(doc(db, 'user_directory', fbUser.uid), {
              emailVerified: true,
              updatedAt: serverTimestamp(),
            });
          }
        }
      } catch (dirErr) {
        console.warn('Directory sync warning:', dirErr);
        if (dirErr instanceof Error && dirErr.message.includes('permission')) {
          handleFirestoreError(dirErr, OperationType.WRITE, directoryPath);
        }
      }
    }

    // Load authoritative school_memberships/{uid} if provisioned by Admin/Principal
    try {
      const memberSnap = await getDoc(doc(db, 'school_memberships', fbUser.uid));
      if (memberSnap.exists()) {
        const mData = memberSnap.data();
        membershipData = mData;
        if (mData?.status === 'revoked') {
          accountStatus = 'revoked';
        }
      }
    } catch {
      // Non-blocking if user does not yet have an authoritative school_memberships grant
    }

    // Load verified parent-to-student ownership links from /parent_student_links
    if (fbUser.emailVerified && accountStatus !== 'revoked') {
      try {
        const linksQuery = query(
          collection(db, 'parent_student_links'),
          where('parentUid', '==', fbUser.uid),
          limit(20)
        );
        const linksSnap = await getDocs(linksQuery);
        linkedStudentIds = linksSnap.docs
          .map((d) => d.data())
          .filter((d) => d.status === 'active' && typeof d.studentId === 'string')
          .map((d) => String(d.studentId));
      } catch {
        // Non-blocking if parent links query is unavailable or empty
      }
    }

    return toUserAccount(
      fbUser,
      publicData,
      privateData,
      fallbackDefaults,
      false,
      membershipData,
      linkedStudentIds,
      accountStatus,
      adminCheck.adminRecord
    );
  };

  const promise = runLoad().finally(() => {
    if (inFlightProfileLoads.get(fbUser.uid) === promise) {
      inFlightProfileLoads.delete(fbUser.uid);
    }
  });
  inFlightProfileLoads.set(fbUser.uid, promise);
  return promise;
}

export async function registerWithFirebaseEmail(params: {
  email: string;
  password: string;
  displayName: string;
  role: 'staff' | 'parent';
  staffDivision?: StaffDivision;
  assignedClass?: string;
  schoolId: string;
  schoolName: string;
  studentId?: string;
  phone?: string;
  admissionNo?: string;
  acceptedLegalTerms?: boolean;
}): Promise<{ account: UserAccount; verificationSent: boolean; consentRecorded: boolean }> {
  const cleanEmail = params.email.trim().toLowerCase();
  const cleanName = clampString(params.displayName, 120) || cleanEmail.split('@')[0];

  const cred = await createUserWithEmailAndPassword(auth, cleanEmail, params.password);

  try {
    await updateProfile(cred.user, { displayName: cleanName });
  } catch (profileErr) {
    console.warn('Could not update Firebase Auth displayName:', profileErr);
  }

  let verificationSent = false;
  try {
    await sendEmailVerification(cred.user);
    verificationSent = true;
  } catch (verifyErr) {
    console.warn('Verification email dispatch warning:', verifyErr);
  }

  const defaults: FirebaseProfileDefaults = {
    displayName: cleanName,
    role: params.role,
    staffDivision: params.staffDivision,
    assignedClass: params.assignedClass,
    schoolId: params.schoolId,
    schoolName: params.schoolName,
    studentId: params.studentId,
    phone: params.phone,
    admissionNo: params.admissionNo,
  };

  const publicPath = `users/${cred.user.uid}/public/profile`;
  const batch = writeBatch(db);
  const pubPayload = buildPublicProfilePayload(cred.user.uid, defaults, true);
  const privPayload = buildPrivateInfoPayload(cred.user.uid, cleanEmail, defaults, true);
  const dirPayload = buildUserDirectoryPayload({
    uid: cred.user.uid,
    email: cleanEmail,
    displayName: cleanName,
    role: params.role,
    staffDivision: params.staffDivision,
    schoolId: params.schoolId,
    schoolName: params.schoolName,
    emailVerified: cred.user.emailVerified,
  });

  batch.set(doc(db, 'users', cred.user.uid, 'public', 'profile'), pubPayload);
  batch.set(doc(db, 'users', cred.user.uid, 'private', 'info'), privPayload);
  batch.set(doc(db, 'user_directory', cred.user.uid), dirPayload);

  let consentRecorded = false;
  if (params.acceptedLegalTerms) {
    const consentPayload = buildConsentFirestorePayload({
      uid: cred.user.uid,
      email: cleanEmail,
      role: params.role,
      schoolId: params.schoolId,
      acceptanceChannel: 'firebase_signup',
    });
    batch.set(
      doc(db, 'users', cred.user.uid, 'consent', LEGAL_CONSENT_DOC_ID),
      consentPayload
    );
    consentRecorded = true;
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, publicPath);
  }

  return {
    account: toUserAccount(cred.user, pubPayload, privPayload, defaults, false),
    verificationSent,
    consentRecorded,
  };
}

export async function getFirebaseLegalConsent(
  uid: string,
  fallbackDisplayName?: string,
  fallbackSchoolName?: string
): Promise<LegalConsentRecord | null> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid) return null;

  const consentPath = `users/${uid}/consent/${LEGAL_CONSENT_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid, 'consent', LEGAL_CONSENT_DOC_ID));
    if (!snap.exists()) return null;
    const data = snap.data();

    const parsedRole =
      data.role === 'parent' ? 'parent' : data.role === 'admin' ? 'admin' : 'staff';
    return {
      receiptId: `CON-${uid.slice(0, 8).toUpperCase()}-${LEGAL_CONSENT_DOC_ID}`,
      uid: String(data.uid || uid),
      email: String(data.email || user.email || ''),
      displayName: fallbackDisplayName || user.displayName || 'Shule 101 User',
      role: parsedRole,
      schoolId: String(data.schoolId || (parsedRole === 'admin' ? 'institutional' : 'sch-01')),
      schoolName:
        fallbackSchoolName ||
        (parsedRole === 'admin' ? 'Institutional Directorate' : 'Shule 101 Academy'),
      termsVersion: String(data.termsVersion || LEGAL_POLICY_VERSION),
      privacyVersion: String(data.privacyVersion || LEGAL_POLICY_VERSION),
      agreedTerms: Boolean(data.agreedTerms),
      agreedPrivacy: Boolean(data.agreedPrivacy),
      agreedChildDataProcessing: Boolean(data.agreedChildDataProcessing),
      acceptanceChannel:
        (data.acceptanceChannel as LegalAcceptanceChannel) || 'portal_gate',
      userAgent: String(data.userAgent || getSafeUserAgent()),
      acceptedAtIso: timestampToIso(data.acceptedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, consentPath);
  }
}

export async function recordFirebaseLegalConsent(params: {
  uid: string;
  email: string;
  role: 'staff' | 'parent' | 'admin';
  schoolId: string;
  acceptanceChannel: LegalAcceptanceChannel;
}): Promise<boolean> {
  const user = auth.currentUser;
  if (!user || user.uid !== params.uid) {
    return false;
  }

  const consentPath = `users/${params.uid}/consent/${LEGAL_CONSENT_DOC_ID}`;
  const ref = doc(db, 'users', params.uid, 'consent', LEGAL_CONSENT_DOC_ID);

  try {
    const existingSnap = await getDoc(ref);
    if (existingSnap.exists()) {
      return true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, consentPath);
  }

  const payload = buildConsentFirestorePayload(params);
  try {
    await setDoc(ref, payload);
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, consentPath);
  }
}

export async function signInWithFirebaseEmail(
  email: string,
  password: string,
  fallbackDefaults: FirebaseProfileDefaults
): Promise<UserAccount> {
  const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  const account = await loadFirebaseUserProfile(cred.user, fallbackDefaults);
  if (!account) {
    throw new Error('Failed to load user profile after sign-in.');
  }
  return account;
}

export async function signInWithFirebaseGoogle(
  fallbackDefaults: FirebaseProfileDefaults
): Promise<UserAccount> {
  const cred = await signInWithPopup(auth, googleProvider);
  const mergedDefaults: FirebaseProfileDefaults = {
    ...fallbackDefaults,
    displayName: cred.user.displayName || fallbackDefaults.displayName,
    avatar: cred.user.photoURL || fallbackDefaults.avatar,
  };
  const account = await loadFirebaseUserProfile(cred.user, mergedDefaults);
  if (!account) {
    throw new Error('Failed to initialize user profile after Google sign-in.');
  }
  return account;
}

export async function reauthenticateFirebaseAdminWithPassword(password: string): Promise<FirebaseUser> {
  const user = auth.currentUser;
  if (!user || !user.email) {
    throw new Error('Sign in with your verified administrator email account first.');
  }
  const credential = EmailAuthProvider.credential(user.email, password);
  const result = await reauthenticateWithCredential(user, credential);
  await reload(result.user);
  return result.user;
}

export async function reauthenticateFirebaseAdminWithGoogle(): Promise<FirebaseUser> {
  const user = auth.currentUser;
  if (!user) {
    const cred = await signInWithPopup(auth, googleProvider);
    return cred.user;
  }
  const result = await reauthenticateWithPopup(user, googleProvider);
  await reload(result.user);
  return result.user;
}

export async function sendFirebasePasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim().toLowerCase());
}

export async function resendFirebaseVerificationEmail(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error('No active signed-in Firebase user.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function refreshFirebaseEmailVerification(): Promise<boolean> {
  if (!auth.currentUser) return false;
  await reload(auth.currentUser);
  if (auth.currentUser.emailVerified) {
    // Force-refresh ID token JWT so Firestore rules immediately see email_verified === true
    await auth.currentUser.getIdToken(true);
    try {
      const dirRef = doc(db, 'user_directory', auth.currentUser.uid);
      const dirSnap = await getDoc(dirRef);
      if (dirSnap.exists() && dirSnap.data()?.emailVerified !== true) {
        await updateDoc(dirRef, {
          emailVerified: true,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-blocking directory verification sync
    }
  }
  return auth.currentUser.emailVerified;
}

export async function verifyEmailWithGooglePopup(
  fallbackDefaults?: FirebaseProfileDefaults
): Promise<boolean> {
  const current = auth.currentUser;
  let verifiedUser: FirebaseUser;

  if (current) {
    const hasGoogle = current.providerData?.some((p) => p.providerId === 'google.com') ?? false;
    if (hasGoogle) {
      await reload(current);
      if (current.emailVerified) {
        await current.getIdToken(true);
        return true;
      }
    }

    try {
      const linked = await linkWithPopup(current, googleProvider);
      await reload(linked.user);
      await linked.user.getIdToken(true);
      verifiedUser = linked.user;
    } catch (err: any) {
      const code = String(err?.code || '');
      if (
        code === 'auth/credential-already-in-use' ||
        code === 'auth/email-already-in-use' ||
        code === 'auth/provider-already-linked'
      ) {
        const signedIn = await signInWithPopup(auth, googleProvider);
        await signedIn.user.getIdToken(true);
        verifiedUser = signedIn.user;
      } else {
        throw err;
      }
    }
  } else {
    const signedIn = await signInWithPopup(auth, googleProvider);
    await signedIn.user.getIdToken(true);
    verifiedUser = signedIn.user;
  }

  if (verifiedUser.emailVerified) {
    await loadFirebaseUserProfile(verifiedUser, fallbackDefaults);
  }
  return Boolean(verifiedUser.emailVerified);
}

// Owner-safe profile sync: restricted exclusively to displayName & avatar (no role/division/school/studentId escalation)
export async function syncFirebaseUserProfileUpdate(
  uid: string,
  updates: Pick<Partial<FirebaseProfileDefaults>, 'displayName' | 'avatar'>
): Promise<void> {
  const user = auth.currentUser;
  if (!user || user.uid !== uid || !user.emailVerified) {
    return;
  }

  const publicPath = `users/${uid}/public/profile`;
  const patch: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (updates.displayName) {
    patch.displayName = clampString(updates.displayName, 120);
  }
  if (updates.avatar) {
    patch.avatar = clampString(updates.avatar, 500);
  }

  try {
    await updateDoc(doc(db, 'users', uid, 'public', 'profile'), patch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, publicPath);
  }
}

export async function provisionFirebaseSchoolMembership(params: {
  targetUid: string;
  email: string;
  schoolId: string;
  authorizedSchoolIds?: string[];
  role: 'parent' | 'teacher' | 'finance' | 'principal';
  assignedClass?: string;
  status?: 'active' | 'revoked';
}): Promise<void> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified) {
    throw new Error('403 Forbidden: Verified signed-in administrator or principal required.');
  }
  const cleanTargetUid = sanitizeId(params.targetUid, '', 128);
  const cleanSchoolId = sanitizeId(params.schoolId, '', 64);
  if (!cleanTargetUid || !cleanSchoolId) {
    throw new Error('Valid targetUid and schoolId are required.');
  }
  const membershipRef = doc(db, 'school_memberships', cleanTargetUid);
  const existingSnap = await getDoc(membershipRef);
  const staffDiv =
    params.role === 'teacher' || params.role === 'finance' || params.role === 'principal'
      ? params.role
      : undefined;

  if (existingSnap.exists()) {
    await updateDoc(membershipRef, {
      email: clampString(params.email.toLowerCase(), 254),
      schoolId: cleanSchoolId,
      ...(params.authorizedSchoolIds?.length
        ? { authorizedSchoolIds: params.authorizedSchoolIds.slice(0, 20) }
        : {}),
      role: params.role,
      ...(staffDiv ? { staffDivision: staffDiv } : {}),
      ...(params.assignedClass ? { assignedClass: clampString(params.assignedClass, 40) } : {}),
      status: params.status === 'revoked' ? 'revoked' : 'active',
      updatedByUid: caller.uid,
      updatedAt: serverTimestamp(),
    });
  } else {
    await setDoc(membershipRef, {
      uid: cleanTargetUid,
      email: clampString(params.email.toLowerCase(), 254),
      schoolId: cleanSchoolId,
      ...(params.authorizedSchoolIds?.length
        ? { authorizedSchoolIds: params.authorizedSchoolIds.slice(0, 20) }
        : {}),
      role: params.role,
      ...(staffDiv ? { staffDivision: staffDiv } : {}),
      ...(params.assignedClass ? { assignedClass: clampString(params.assignedClass, 40) } : {}),
      status: params.status === 'revoked' ? 'revoked' : 'active',
      grantedByUid: caller.uid,
      grantedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
}

export async function provisionFirebaseParentStudentLink(params: {
  parentUid: string;
  parentEmail: string;
  studentId: string;
  schoolId: string;
  relationship: string;
  status?: 'active' | 'revoked';
}): Promise<void> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified) {
    throw new Error('403 Forbidden: Verified principal, finance officer, or administrator required.');
  }
  const pUid = sanitizeId(params.parentUid, '', 128);
  const sId = sanitizeId(params.studentId, '', 64);
  const schId = sanitizeId(params.schoolId, '', 64);
  if (!pUid || !sId || !schId) {
    throw new Error('Valid parentUid, studentId, and schoolId are required.');
  }
  const linkId = `${pUid}_${sId}`;
  const ref = doc(db, 'parent_student_links', linkId);
  const existingSnap = await getDoc(ref);
  if (existingSnap.exists()) {
    await updateDoc(ref, {
      parentEmail: clampString(params.parentEmail.toLowerCase(), 254),
      relationship: clampString(params.relationship, 40) || 'Guardian',
      status: params.status === 'revoked' ? 'revoked' : 'active',
      updatedAt: serverTimestamp(),
    });
  } else {
    await setDoc(ref, {
      linkId,
      parentUid: pUid,
      parentEmail: clampString(params.parentEmail.toLowerCase(), 254),
      studentId: sId,
      schoolId: schId,
      relationship: clampString(params.relationship, 40) || 'Guardian',
      status: params.status === 'revoked' ? 'revoked' : 'active',
      grantedByUid: caller.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }
}

export async function signOutFirebase(): Promise<void> {
  if (auth.currentUser) {
    await signOut(auth);
  }
}

export function subscribeToFirebaseAuth(callback: (user: FirebaseUser | null) => void): () => void {
  return onAuthStateChanged(auth, callback);
}

// -------------------------------------------------------------
// ADMIN REGISTRY, RECOVERY KEY ROTATION & IMMUTABLE AUDIT LOGS
// -------------------------------------------------------------

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function generateRandomHexSalt(byteLen = 16): string {
  const bytes = new Uint8Array(byteLen);
  window.crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function normalizeCipherInput(rawInput: string): string {
  return rawInput.trim().replace(/\s+/g, '').replace(/-/g, '').toUpperCase();
}

async function derivePbkdf2Hex(
  rawInput: string,
  saltHex: string,
  iterations = PBKDF2_ITERATIONS
): Promise<string> {
  const normalized = normalizeCipherInput(rawInput);
  const keyMaterial = await window.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(normalized),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const saltBytes = hexToBytes(saltHex);
  const saltBuffer = saltBytes.buffer.slice(
    saltBytes.byteOffset,
    saltBytes.byteOffset + saltBytes.byteLength
  ) as ArrayBuffer;
  const derivedBits = await window.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: saltBuffer,
      iterations,
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(derivedBits));
}

function generateCryptoRecoveryKey(prefix = 'SHULE'): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(16);
  window.crypto.getRandomValues(bytes);
  const groups: string[] = [];
  for (let i = 0; i < 4; i++) {
    let chunk = '';
    for (let j = 0; j < 4; j++) {
      chunk += alphabet[bytes[i * 4 + j] % alphabet.length];
    }
    groups.push(chunk);
  }
  return `${prefix}-${groups.join('-')}`;
}

async function requireSuperAdminCaller(actionDescription: string) {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    throw new Error(`403 Forbidden: Verified Firebase Super Administrator required to ${actionDescription}.`);
  }
  const check = await checkIsFirebaseAdmin(caller);
  if (!check.isAdmin || check.adminLevel !== 'super_admin') {
    throw new Error(`403 Forbidden: Only the Super Administrator is authorized to ${actionDescription}.`);
  }
  return { caller, check };
}

export async function listFirebaseAdmins(): Promise<FirebaseAdminRecord[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return [];

  let primaryUid = '';
  try {
    const succSnap = await getDoc(doc(db, 'admin_security', 'succession_config'));
    if (succSnap.exists()) {
      primaryUid = String(succSnap.data()?.primarySuperAdminUid || '').trim();
    }
  } catch {
    // Non-super-admins may not read succession_config
  }

  const path = 'admins';
  try {
    const q = query(collection(db, path), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const rowUid = String(data.uid || d.id);
      const email = String(data.email || '');
      const level = normalizeAdminLevel(data.adminLevel);
      const isRoot = primaryUid ? rowUid === primaryUid : level === 'super_admin';
      return {
        uid: rowUid,
        email,
        displayName: String(data.displayName || 'Administrator'),
        title: String(data.title || 'System Administrator'),
        adminLevel: isRoot ? 'super_admin' : level,
        departmentScope: normalizeDepartmentScope(data.departmentScope),
        grantedByUid: String(data.grantedByUid || ''),
        grantedByEmail: String(data.grantedByEmail || ''),
        grantedAtIso: timestampToIso(data.grantedAt),
        updatedByUid: data.updatedByUid ? String(data.updatedByUid) : undefined,
        updatedAtIso: data.updatedAt ? timestampToIso(data.updatedAt) : undefined,
        isRootOwner: isRoot,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listFirebaseUserDirectory(): Promise<FirebaseUserDirectoryEntry[]> {
  const user = auth.currentUser;
  if (!user || !user.emailVerified) return [];

  const path = 'user_directory';
  try {
    const q = query(collection(db, path), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      const roleVal = data.role === 'parent' ? 'parent' : data.role === 'admin' ? 'admin' : 'staff';
      return {
        uid: String(data.uid || d.id),
        email: String(data.email || ''),
        displayName: String(data.displayName || 'User'),
        role: roleVal,
        staffDivision: data.staffDivision as StaffDivision | undefined,
        schoolId: data.schoolId ? String(data.schoolId) : undefined,
        schoolName: data.schoolName
          ? String(data.schoolName)
          : roleVal === 'admin'
          ? 'Institutional Directorate'
          : undefined,
        emailVerified: Boolean(data.emailVerified),
        accountStatus: data.accountStatus === 'revoked' ? 'revoked' : 'active',
        revokedAtIso: data.revokedAt ? timestampToIso(data.revokedAt) : undefined,
        revokedReason: data.revokedReason ? String(data.revokedReason) : undefined,
        updatedAtIso: timestampToIso(data.updatedAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function appendFirebaseAdminAuditLog(params: {
  eventType: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  targetResource: string;
  details: string;
  status: 'success' | 'blocked' | 'warning';
  actorAdminLevel?: AdminLevel;
}): Promise<void> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) return;

  const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `admin_audit_logs/${logId}`;
  try {
    await setDoc(doc(db, 'admin_audit_logs', logId), {
      logId,
      eventType: clampString(params.eventType, 64) || 'SECURITY_EVENT',
      severity: params.severity,
      actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
      actorEmail: clampString(caller.email.toLowerCase(), 254),
      ...(params.actorAdminLevel ? { actorAdminLevel: params.actorAdminLevel } : {}),
      targetResource: clampString(params.targetResource, 200) || '/admin',
      details: clampString(params.details, 500) || 'Administrative action recorded.',
      status: params.status,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listFirebaseAdminAuditLogs(): Promise<FirebaseAdminAuditEntry[]> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified) return [];

  const path = 'admin_audit_logs';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(100));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        logId: String(data.logId || d.id),
        eventType: String(data.eventType || 'AUDIT'),
        severity: (data.severity as FirebaseAdminAuditEntry['severity']) || 'low',
        actorUid: String(data.actorUid || ''),
        actorEmail: String(data.actorEmail || ''),
        actorAdminLevel: data.actorAdminLevel ? normalizeAdminLevel(data.actorAdminLevel) : undefined,
        targetResource: String(data.targetResource || '/admin'),
        details: String(data.details || ''),
        status: (data.status as FirebaseAdminAuditEntry['status']) || 'success',
        createdAtIso: timestampToIso(data.createdAt),
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function grantFirebaseAdmin(params: {
  uid: string;
  email: string;
  displayName: string;
  title: string;
  adminLevel?: 'system_admin' | 'department_admin';
  departmentScope?: DepartmentAdminScope;
}): Promise<void> {
  const { caller } = await requireSuperAdminCaller('register or promote an administrator');

  const cleanUid = params.uid.trim();
  const cleanEmail = clampString(params.email.toLowerCase(), 254);
  const cleanName = clampString(params.displayName, 120);
  const targetLevel: 'system_admin' | 'department_admin' =
    params.adminLevel === 'department_admin' ? 'department_admin' : 'system_admin';
  const targetScope: DepartmentAdminScope =
    targetLevel === 'system_admin'
      ? 'all'
      : params.departmentScope && params.departmentScope !== 'all'
      ? params.departmentScope
      : 'operations';
  const cleanTitle =
    clampString(params.title, 140) ||
    (targetLevel === 'department_admin'
      ? `Department Administrator (${targetScope})`
      : 'System Administrator');

  if (!VALID_ID_REGEX.test(cleanUid) || cleanUid.length > 128) {
    throw new Error('Target Firebase UID must be alphanumeric (with _ or -) and under 128 characters.');
  }
  if (cleanUid === caller.uid) {
    throw new Error('403 Forbidden: Administrators cannot grant or modify their own privileges.');
  }
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('A valid verified email address is required.');
  }
  if (!cleanName) {
    throw new Error('Administrator full name is required.');
  }

  // Prefer trusted server-side Firebase Admin SDK endpoint (verifies emailVerified & !disabled directly against Firebase Auth)
  try {
    const idToken = await caller.getIdToken();
    const apiRes = await fetch(resolveBackendApiUrl('/api/admin/admins/grant'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        uid: cleanUid,
        email: cleanEmail,
        displayName: cleanName,
        title: cleanTitle,
        adminLevel: targetLevel,
        departmentScope: targetScope,
      }),
    });
    const contentType = apiRes.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await apiRes.json()) as { success?: boolean; code?: string; error?: string };
      if (apiRes.ok && data.success) {
        return;
      }
      if (apiRes.status === 400 || apiRes.status === 401 || apiRes.status === 403) {
        throw new Error(data.error || `Forbidden (${apiRes.status})`);
      }
      // 404 / 503 (e.g. ADMIN_SDK_IAM_REQUIRED) falls through to rules-enforced batch write below
    }
  } catch (err) {
    if (err instanceof Error && (err.message.includes('403') || err.message.includes('400') || err.message.includes('401'))) {
      throw err;
    }
  }

  const adminPath = `admins/${cleanUid}`;
  const logId = `adm_grant_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const dirRef = doc(db, 'user_directory', cleanUid);
  const revRef = doc(db, 'admin_revocations', cleanUid);
  let hasDirEntry = false;
  let hasRevMarker = false;
  try {
    const [dirSnap, revSnap] = await Promise.all([getDoc(dirRef), getDoc(revRef)]);
    hasDirEntry = dirSnap.exists();
    hasRevMarker = revSnap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `user_directory/${cleanUid}`);
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'admins', cleanUid), {
    uid: cleanUid,
    email: cleanEmail,
    displayName: cleanName,
    title: cleanTitle,
    adminLevel: targetLevel,
    departmentScope: targetScope,
    grantedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    grantedByEmail: clampString((caller.email || '').toLowerCase(), 254),
    grantedAt: serverTimestamp(),
  });

  if (hasRevMarker) {
    batch.delete(revRef);
  }

  if (hasDirEntry) {
    batch.update(dirRef, {
      role: 'admin',
      staffDivision: 'admin',
      accountStatus: 'active',
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'ADMIN_GRANTED',
    severity: 'high',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString((caller.email || '').toLowerCase(), 254),
    actorAdminLevel: 'super_admin',
    targetResource: `/admins/${cleanUid}`,
    details: clampString(
      `Super Admin granted ${targetLevel} (${targetScope}) clearance to ${cleanName} (${cleanEmail}, Title: ${cleanTitle}).`,
      500
    ),
    status: 'success',
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, adminPath);
  }
}

export async function updateFirebaseAdminRole(params: {
  uid: string;
  email: string;
  displayName: string;
  title: string;
  adminLevel: 'system_admin' | 'department_admin';
  departmentScope: DepartmentAdminScope;
}): Promise<void> {
  const { caller } = await requireSuperAdminCaller('modify administrator privileges');
  const cleanUid = params.uid.trim();
  if (!VALID_ID_REGEX.test(cleanUid)) {
    throw new Error('Invalid target UID.');
  }
  if (cleanUid === caller.uid) {
    throw new Error('403 Forbidden: Administrators cannot modify their own privileges.');
  }

  const targetScope: DepartmentAdminScope =
    params.adminLevel === 'system_admin'
      ? 'all'
      : params.departmentScope && params.departmentScope !== 'all'
      ? params.departmentScope
      : 'operations';

  const batch = writeBatch(db);
  batch.update(doc(db, 'admins', cleanUid), {
    displayName: clampString(params.displayName, 120),
    title: clampString(params.title, 140),
    adminLevel: params.adminLevel,
    departmentScope: targetScope,
    updatedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    updatedAt: serverTimestamp(),
  });

  const logId = `adm_upd_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'ADMIN_PRIVILEGE_UPDATED',
    severity: 'high',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString((caller.email || '').toLowerCase(), 254),
    actorAdminLevel: 'super_admin',
    targetResource: `/admins/${cleanUid}`,
    details: clampString(
      `Super Admin updated ${params.displayName} (${params.email}) to ${params.adminLevel} (scope: ${targetScope}).`,
      500
    ),
    status: 'success',
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `admins/${cleanUid}`);
  }
}

export async function revokeFirebaseAdmin(params: {
  uid: string;
  email: string;
  displayName: string;
  reason: string;
  notes?: string;
}): Promise<void> {
  const { caller } = await requireSuperAdminCaller('revoke or delete an administrator');

  const cleanUid = params.uid.trim();
  if (!VALID_ID_REGEX.test(cleanUid)) {
    throw new Error('Invalid target UID.');
  }
  if (cleanUid === caller.uid) {
    throw new Error('403 Forbidden: You cannot revoke or modify your own active administrator account.');
  }

  // Prefer trusted server-side Firebase Admin SDK endpoint (revokes Firebase Auth refresh tokens immediately too)
  try {
    const idToken = await caller.getIdToken();
    const apiRes = await fetch(resolveBackendApiUrl('/api/admin/admins/revoke'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({
        uid: cleanUid,
        reason: params.reason,
        notes: params.notes,
      }),
    });
    const contentType = apiRes.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = (await apiRes.json()) as { success?: boolean; error?: string };
      if (apiRes.ok && data.success) {
        return;
      }
      if (apiRes.status === 400 || apiRes.status === 401 || apiRes.status === 403) {
        throw new Error(data.error || `Forbidden (${apiRes.status})`);
      }
    }
  } catch (err) {
    if (err instanceof Error && (err.message.includes('403') || err.message.includes('400') || err.message.includes('401'))) {
      throw err;
    }
  }

  const dirRef = doc(db, 'user_directory', cleanUid);
  let hasDirEntry = false;

  try {
    const dirSnap = await getDoc(dirRef);
    hasDirEntry = dirSnap.exists();
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `admins/${cleanUid}`);
  }

  const batch = writeBatch(db);
  batch.delete(doc(db, 'admins', cleanUid));

  // Immediate server-timestamped revocation marker blocks pre-revocation sessions/tokens
  batch.set(doc(db, 'admin_revocations', cleanUid), {
    uid: cleanUid,
    email: clampString(params.email.toLowerCase(), 254),
    reason: clampString(params.reason, 200),
    revokedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    revokedByEmail: clampString((caller.email || '').toLowerCase(), 254),
    revokedAt: serverTimestamp(),
  });

  // Preserve historical directory & institutional attribution while stripping active clearance
  if (hasDirEntry) {
    batch.update(dirRef, {
      role: 'staff',
      staffDivision: 'teacher',
      accountStatus: 'revoked',
      revokedAt: serverTimestamp(),
      revokedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
      revokedReason: clampString(params.reason, 200),
      updatedAt: serverTimestamp(),
    });
  }

  const logId = `adm_rev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const noteSuffix = params.notes?.trim() ? ` Note: ${params.notes.trim()}` : '';

  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'ADMIN_REVOKED',
    severity: 'critical',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString((caller.email || '').toLowerCase(), 254),
    actorAdminLevel: 'super_admin',
    targetResource: `/admins/${cleanUid}`,
    details: clampString(
      `Super Admin revoked admin access for ${params.displayName} (${params.email}). Reason: ${params.reason}.${noteSuffix} Historical logs, consent receipts & institutional records preserved.`,
      500
    ),
    status: 'warning',
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `admins/${cleanUid}`);
  }
}

export async function getAdminSecurityConfigStatus(): Promise<FirebaseRecoveryConfigStatus> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified) {
    return { configured: false };
  }

  try {
    const check = await checkIsFirebaseAdmin(caller);
    if (check.adminLevel !== 'super_admin') {
      return { configured: false };
    }

    const [cfgSnap, lockoutSnap] = await Promise.all([
      getDoc(doc(db, 'admin_security', 'recovery_config')),
      getDoc(doc(db, 'admin_security', 'recovery_lockout')),
    ]);

    const lockoutData = lockoutSnap.exists() ? lockoutSnap.data() : null;
    const lockedUntilTs = lockoutData?.lockedUntil as { toDate?: () => Date } | undefined;
    const lockedUntilIso =
      lockedUntilTs && typeof lockedUntilTs.toDate === 'function'
        ? lockedUntilTs.toDate().toISOString()
        : undefined;

    if (!cfgSnap.exists()) {
      return {
        configured: false,
        failedAttempts: Number(lockoutData?.failedAttempts || 0),
        lockedUntilIso,
      };
    }

    const data = cfgSnap.data();
    return {
      configured: Boolean(data.recoveryKeyHash),
      keyHint: String(data.keyHint || ''),
      kdfAlgorithm: data.recoveryKeySalt ? 'PBKDF2-SHA256' : 'SHA-256 (Legacy — Rotate Recommended)',
      kdfIterations: Number(data.kdfIterations || PBKDF2_ITERATIONS),
      failedAttempts: Number(lockoutData?.failedAttempts || 0),
      lockedUntilIso,
      rotatedByEmail: String(data.rotatedByEmail || ''),
      rotatedAtIso: timestampToIso(data.rotatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'admin_security/recovery_config');
  }
}

export async function rotateAdminRecoveryKey(): Promise<{
  rawKey: string;
  status: FirebaseRecoveryConfigStatus;
}> {
  const { caller } = await requireSuperAdminCaller('generate or rotate the institutional recovery key');

  const rawKey = generateCryptoRecoveryKey('SHULE');
  const saltHex = generateRandomHexSalt(16);
  const hashHex = await derivePbkdf2Hex(rawKey, saltHex, PBKDF2_ITERATIONS);
  const keyHint = `••••-${rawKey.slice(-4)}`;
  const path = 'admin_security/recovery_config';
  const logId = `adm_rec_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const batch = writeBatch(db);
  batch.set(doc(db, 'admin_security', 'recovery_config'), {
    recoveryKeyHash: hashHex,
    recoveryKeySalt: saltHex,
    kdfIterations: PBKDF2_ITERATIONS,
    keyHint,
    rotatedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    rotatedByEmail: clampString((caller.email || '').toLowerCase(), 254),
    rotatedAt: serverTimestamp(),
  });
  batch.set(doc(db, 'admin_security', 'recovery_lockout'), {
    failedAttempts: 0,
    lastAttemptAt: serverTimestamp(),
    lastAttemptByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    lastAttemptByEmail: clampString((caller.email || '').toLowerCase(), 254),
  });
  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'RECOVERY_KEY_ROTATED',
    severity: 'high',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString((caller.email || '').toLowerCase(), 254),
    actorAdminLevel: 'super_admin',
    targetResource: '/admin_security/recovery_config',
    details: `Super Admin rotated Institutional Recovery Key with PBKDF2-SHA256 (${PBKDF2_ITERATIONS} rounds, suffix ${keyHint}).`,
    status: 'success',
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }

  return {
    rawKey,
    status: {
      configured: true,
      keyHint,
      kdfAlgorithm: 'PBKDF2-SHA256',
      kdfIterations: PBKDF2_ITERATIONS,
      failedAttempts: 0,
      rotatedByEmail: (caller.email || '').toLowerCase(),
      rotatedAtIso: new Date().toISOString(),
    },
  };
}

export async function verifyAdminRecoveryKey(candidateKey: string): Promise<{
  valid: boolean;
  lockedUntilIso?: string;
  attemptsRemaining?: number;
  reason?: string;
}> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    return { valid: false, reason: 'Signed-in verified Firebase Super Administrator required.' };
  }

  const check = await checkIsFirebaseAdmin(caller);
  if (check.adminLevel !== 'super_admin') {
    return {
      valid: false,
      reason: 'Institutional Recovery Key verification is restricted exclusively to the Super Administrator.',
    };
  }

  // Server-side sliding-window throttle (defense-in-depth alongside Firestore lockout)
  try {
    const idToken = await caller.getIdToken();
    const limitRes = await fetch('/api/admin/recovery/check-limit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ scope: 'recovery_key' }),
    });
    if (limitRes.status === 429) {
      const limitData = (await limitRes.json()) as { reason?: string; retryAfterSeconds?: number };
      return {
        valid: false,
        reason:
          limitData.reason ||
          `Too many verification attempts. Wait ${limitData.retryAfterSeconds || 60} seconds before retrying.`,
      };
    }
  } catch {
    // Continue to Firestore-enforced lockout if offline or serverless worker doesn't host express route
  }

  const lockoutRef = doc(db, 'admin_security', 'recovery_lockout');
  const lockoutSnap = await getDoc(lockoutRef);
  const lockoutData = lockoutSnap.exists() ? lockoutSnap.data() : null;
  const currentFailures = Number(lockoutData?.failedAttempts || 0);
  const lockedUntilTs = lockoutData?.lockedUntil as { toDate?: () => Date } | undefined;
  const lockedUntilDate = lockedUntilTs && typeof lockedUntilTs.toDate === 'function' ? lockedUntilTs.toDate() : null;

  if (lockedUntilDate && lockedUntilDate.getTime() > Date.now()) {
    return {
      valid: false,
      lockedUntilIso: lockedUntilDate.toISOString(),
      attemptsRemaining: 0,
      reason: `Recovery key verification temporarily locked until ${lockedUntilDate.toLocaleTimeString()} due to repeated failed attempts.`,
    };
  }

  const path = 'admin_security/recovery_config';
  try {
    const snap = await getDoc(doc(db, 'admin_security', 'recovery_config'));
    if (!snap.exists()) {
      return {
        valid: false,
        reason:
          'No Institutional Recovery Key has been initialized yet. Use Firebase Re-Authentication below and rotate a PBKDF2 Recovery Key inside Admin Console.',
      };
    }

    const data = snap.data();
    const storedHash = String(data.recoveryKeyHash || '').toLowerCase();
    const storedSalt = String(data.recoveryKeySalt || '').toLowerCase();
    const iterations = Number(data.kdfIterations || PBKDF2_ITERATIONS);

    if (!storedSalt) {
      return {
        valid: false,
        reason:
          'Legacy unsalted recovery digest detected. Re-authenticate via Firebase Password/Google and rotate a hardened PBKDF2 Recovery Key.',
      };
    }

    const candidateHash = await derivePbkdf2Hex(candidateKey, storedSalt, iterations);
    if (storedHash.length === 64 && timingSafeEqualHex(candidateHash, storedHash)) {
      await setDoc(lockoutRef, {
        failedAttempts: 0,
        lastAttemptAt: serverTimestamp(),
        lastAttemptByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
        lastAttemptByEmail: clampString(caller.email.toLowerCase(), 254),
      });
      return { valid: true };
    }

    const nextFailures = currentFailures + 1;
    const isNowLocked = nextFailures >= MAX_RECOVERY_ATTEMPTS;
    const lockExpiry = new Date(Date.now() + LOCKOUT_DURATION_MS);

    await setDoc(lockoutRef, {
      failedAttempts: nextFailures,
      ...(isNowLocked ? { lockedUntil: Timestamp.fromDate(lockExpiry) } : {}),
      lastAttemptAt: serverTimestamp(),
      lastAttemptByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
      lastAttemptByEmail: clampString(caller.email.toLowerCase(), 254),
    });

    if (isNowLocked) {
      void appendFirebaseAdminAuditLog({
        eventType: 'RECOVERY_BRUTEFORCE_LOCKOUT',
        severity: 'critical',
        actorAdminLevel: 'super_admin',
        targetResource: '/admin_security/recovery_lockout',
        details: `Institutional Recovery Key locked for 15 minutes after ${nextFailures} failed attempts by ${caller.email}.`,
        status: 'blocked',
      }).catch(() => {});

      return {
        valid: false,
        lockedUntilIso: lockExpiry.toISOString(),
        attemptsRemaining: 0,
        reason: `Maximum recovery key attempts exceeded (${MAX_RECOVERY_ATTEMPTS}). Verification locked until ${lockExpiry.toLocaleTimeString()}.`,
      };
    }

    const remaining = Math.max(0, MAX_RECOVERY_ATTEMPTS - nextFailures);
    return {
      valid: false,
      attemptsRemaining: remaining,
      reason: `Recovery key invalid. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining before 15-minute lockout.`,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function getSuperAdminSuccessionConfig(): Promise<FirebaseSuccessionConfig | null> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified) return null;
  try {
    const snap = await getDoc(doc(db, 'admin_security', 'succession_config'));
    if (!snap.exists()) return null;
    const d = snap.data();
    return {
      primarySuperAdminUid: String(d.primarySuperAdminUid || ''),
      primarySuperAdminEmail: String(d.primarySuperAdminEmail || ROOT_ADMIN_EMAIL),
      designatedSuccessorUid: d.designatedSuccessorUid ? String(d.designatedSuccessorUid) : undefined,
      designatedSuccessorEmail: d.designatedSuccessorEmail ? String(d.designatedSuccessorEmail) : undefined,
      designatedSuccessorName: d.designatedSuccessorName ? String(d.designatedSuccessorName) : undefined,
      successionKeyHint: d.successionKeyHint ? String(d.successionKeyHint) : undefined,
      successionEnabled: Boolean(d.successionEnabled),
      claimedViaSuccession: Boolean(d.claimedViaSuccession),
      updatedAtIso: d.updatedAt ? timestampToIso(d.updatedAt) : undefined,
    };
  } catch {
    return null;
  }
}

export async function configureSuperAdminSuccession(params: {
  designatedSuccessorUid: string;
  designatedSuccessorEmail: string;
  designatedSuccessorName: string;
  generateSuccessionKey: boolean;
}): Promise<{ config: FirebaseSuccessionConfig; rawSuccessionKey?: string }> {
  const { caller } = await requireSuperAdminCaller('configure Super Admin succession');
  const cleanSuccessorUid = params.designatedSuccessorUid.trim();
  if (!VALID_ID_REGEX.test(cleanSuccessorUid) || cleanSuccessorUid === caller.uid) {
    throw new Error('Select a valid verified System Administrator other than yourself as the designated successor.');
  }

  let existingSnapData: Record<string, unknown> | null = null;
  try {
    const snap = await getDoc(doc(db, 'admin_security', 'succession_config'));
    if (snap.exists()) existingSnapData = snap.data();
  } catch {
    // ignore first-time initialization
  }

  let rawSuccessionKey: string | undefined;
  let successionKeyHash = existingSnapData?.successionKeyHash ? String(existingSnapData.successionKeyHash) : '';
  let successionKeySalt = existingSnapData?.successionKeySalt ? String(existingSnapData.successionKeySalt) : '';
  let successionKeyHint = existingSnapData?.successionKeyHint ? String(existingSnapData.successionKeyHint) : '';

  if (params.generateSuccessionKey || !successionKeyHash || !successionKeySalt) {
    rawSuccessionKey = generateCryptoRecoveryKey('SUCC');
    successionKeySalt = generateRandomHexSalt(16);
    successionKeyHash = await derivePbkdf2Hex(rawSuccessionKey, successionKeySalt, PBKDF2_ITERATIONS);
    successionKeyHint = `••••-${rawSuccessionKey.slice(-4)}`;
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'admin_security', 'succession_config'), {
    primarySuperAdminUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    primarySuperAdminEmail: clampString((caller.email || '').toLowerCase(), 254),
    designatedSuccessorUid: cleanSuccessorUid,
    designatedSuccessorEmail: clampString(params.designatedSuccessorEmail.toLowerCase(), 254),
    designatedSuccessorName: clampString(params.designatedSuccessorName, 120),
    successionKeyHash,
    successionKeySalt,
    successionKeyHint,
    kdfIterations: PBKDF2_ITERATIONS,
    successionEnabled: true,
    claimedViaSuccession: false,
    updatedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    updatedAt: serverTimestamp(),
  });

  const logId = `adm_succ_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'SUPER_ADMIN_SUCCESSION',
    severity: 'critical',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString((caller.email || '').toLowerCase(), 254),
    actorAdminLevel: 'super_admin',
    targetResource: '/admin_security/succession_config',
    details: clampString(
      `Designated ${params.designatedSuccessorName} (${params.designatedSuccessorEmail}) as Super Admin emergency successor (Key hint: ${successionKeyHint}).`,
      500
    ),
    status: 'success',
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'admin_security/succession_config');
  }

  return {
    rawSuccessionKey,
    config: {
      primarySuperAdminUid: caller.uid,
      primarySuperAdminEmail: (caller.email || '').toLowerCase(),
      designatedSuccessorUid: cleanSuccessorUid,
      designatedSuccessorEmail: params.designatedSuccessorEmail.toLowerCase(),
      designatedSuccessorName: params.designatedSuccessorName,
      successionKeyHint,
      successionEnabled: true,
      claimedViaSuccession: false,
      updatedAtIso: new Date().toISOString(),
    },
  };
}

export async function transferSuperAdminLeadership(params: {
  newSuperAdminUid: string;
  newSuperAdminEmail: string;
  newSuperAdminName: string;
}): Promise<void> {
  const { caller } = await requireSuperAdminCaller('transfer Super Admin leadership');
  const nextUid = params.newSuperAdminUid.trim();
  if (!VALID_ID_REGEX.test(nextUid) || nextUid === caller.uid) {
    throw new Error('Select a valid verified System Administrator to receive Super Admin ownership.');
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'admin_security', 'succession_config'), {
    primarySuperAdminUid: nextUid,
    primarySuperAdminEmail: clampString(params.newSuperAdminEmail.toLowerCase(), 254),
    successionEnabled: false,
    claimedViaSuccession: false,
    updatedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    updatedAt: serverTimestamp(),
  });

  const logId = `adm_handover_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'SUPER_ADMIN_SUCCESSION',
    severity: 'critical',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString((caller.email || '').toLowerCase(), 254),
    actorAdminLevel: 'super_admin',
    targetResource: `/admin_security/succession_config`,
    details: clampString(
      `Super Admin leadership transferred from ${caller.email} to ${params.newSuperAdminName} (${params.newSuperAdminEmail}).`,
      500
    ),
    status: 'warning',
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'admin_security/succession_config');
  }
}

export async function claimSuperAdminSuccession(successionKey: string): Promise<{
  claimed: boolean;
  reason?: string;
}> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    return { claimed: false, reason: 'Verified Firebase System Administrator sign-in required.' };
  }

  const check = await checkIsFirebaseAdmin(caller);
  if (!check.isAdmin || check.adminLevel !== 'system_admin') {
    return {
      claimed: false,
      reason: 'Only the designated System Administrator successor can execute emergency succession recovery.',
    };
  }

  // Server-side sliding-window throttle (defense-in-depth alongside Firestore lockout)
  try {
    const idToken = await caller.getIdToken();
    const limitRes = await fetch('/api/admin/recovery/check-limit', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ scope: 'succession_key' }),
    });
    if (limitRes.status === 429) {
      const limitData = (await limitRes.json()) as { reason?: string; retryAfterSeconds?: number };
      return {
        claimed: false,
        reason:
          limitData.reason ||
          `Too many succession verification attempts. Wait ${limitData.retryAfterSeconds || 60} seconds before retrying.`,
      };
    }
  } catch {
    // Continue to Firestore-enforced lockout if offline or serverless worker doesn't host express route
  }

  const succRef = doc(db, 'admin_security', 'succession_config');
  const lockoutRef = doc(db, 'admin_security', 'recovery_lockout');

  const lockoutSnap = await getDoc(lockoutRef);
  const lockoutData = lockoutSnap.exists() ? lockoutSnap.data() : null;
  const lockedUntilTs = lockoutData?.lockedUntil as { toDate?: () => Date } | undefined;
  const lockedUntilDate = lockedUntilTs && typeof lockedUntilTs.toDate === 'function' ? lockedUntilTs.toDate() : null;
  if (lockedUntilDate && lockedUntilDate.getTime() > Date.now()) {
    return {
      claimed: false,
      reason: `Succession verification locked until ${lockedUntilDate.toLocaleTimeString()} due to repeated failed attempts.`,
    };
  }

  const succSnap = await getDoc(succRef);
  if (!succSnap.exists()) {
    return { claimed: false, reason: 'No Super Admin succession configuration exists.' };
  }

  const succData = succSnap.data();
  if (!succData.successionEnabled || succData.designatedSuccessorUid !== caller.uid) {
    return { claimed: false, reason: 'Your account is not designated as the active Super Admin successor.' };
  }

  const storedHash = String(succData.successionKeyHash || '').toLowerCase();
  const storedSalt = String(succData.successionKeySalt || '').toLowerCase();
  const iterations = Number(succData.kdfIterations || PBKDF2_ITERATIONS);
  if (!storedHash || !storedSalt) {
    return { claimed: false, reason: 'Board Succession Key has not been configured.' };
  }

  const candidateHash = await derivePbkdf2Hex(successionKey, storedSalt, iterations);
  if (!timingSafeEqualHex(candidateHash, storedHash)) {
    const nextFailures = Number(lockoutData?.failedAttempts || 0) + 1;
    const isNowLocked = nextFailures >= MAX_RECOVERY_ATTEMPTS;
    const lockExpiry = new Date(Date.now() + LOCKOUT_DURATION_MS);
    await setDoc(lockoutRef, {
      failedAttempts: nextFailures,
      ...(isNowLocked ? { lockedUntil: Timestamp.fromDate(lockExpiry) } : {}),
      lastAttemptAt: serverTimestamp(),
      lastAttemptByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
      lastAttemptByEmail: clampString(caller.email.toLowerCase(), 254),
    });
    return {
      claimed: false,
      reason: isNowLocked
        ? `Too many invalid Board Succession Key attempts. Locked until ${lockExpiry.toLocaleTimeString()}.`
        : `Invalid Board Succession Key (${MAX_RECOVERY_ATTEMPTS - nextFailures} attempts remaining).`,
    };
  }

  const batch = writeBatch(db);
  batch.update(succRef, {
    primarySuperAdminUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    primarySuperAdminEmail: clampString(caller.email.toLowerCase(), 254),
    claimedViaSuccession: true,
    updatedByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    updatedAt: serverTimestamp(),
  });
  batch.set(lockoutRef, {
    failedAttempts: 0,
    lastAttemptAt: serverTimestamp(),
    lastAttemptByUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    lastAttemptByEmail: clampString(caller.email.toLowerCase(), 254),
  });

  const logId = `adm_claim_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  batch.set(doc(db, 'admin_audit_logs', logId), {
    logId,
    eventType: 'SUPER_ADMIN_SUCCESSION',
    severity: 'critical',
    actorUid: sanitizeId(caller.uid, caller.uid.slice(0, 128), 128),
    actorEmail: clampString(caller.email.toLowerCase(), 254),
    actorAdminLevel: 'system_admin',
    targetResource: '/admin_security/succession_config',
    details: clampString(
      `Designated successor ${caller.email} activated Super Admin emergency succession using verified Board Succession Key.`,
      500
    ),
    status: 'warning',
    createdAt: serverTimestamp(),
  });

  await batch.commit();
  return { claimed: true };
}

// -------------------------------------------------------------
// ADMIN PORTAL USERNAME + PASSWORD SETUP & GOOGLE AUTHENTICATOR (TOTP)
// -------------------------------------------------------------

const ADMIN_USERNAME_REGEX = /^[a-z0-9._-]{3,40}$/;

export function normalizeAdminUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidAdminUsername(username: string): boolean {
  return ADMIN_USERNAME_REGEX.test(normalizeAdminUsername(username));
}

export async function hashAdminUsername(username: string): Promise<string> {
  const clean = normalizeAdminUsername(username);
  const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(clean));
  return bytesToHex(new Uint8Array(digest));
}

export async function resolveAdminEmailByUsername(usernameOrEmail: string): Promise<string | null> {
  const clean = usernameOrEmail.trim().toLowerCase();
  if (!clean) return null;
  if (clean.includes('@')) {
    return clean;
  }
  if (!isValidAdminUsername(clean)) {
    return null;
  }
  const hashHex = await hashAdminUsername(clean);
  const snap = await getDoc(doc(db, 'admin_usernames', hashHex));
  if (!snap.exists()) return null;
  const email = String(snap.data()?.email || '').trim().toLowerCase();
  return email || null;
}

export async function getAdminPortalCredentialsStatus(): Promise<AdminPortalCredentialsStatus> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    return { configured: false };
  }

  try {
    const check = await checkIsFirebaseAdmin(caller);
    if (!check.isAdmin) {
      return { configured: false };
    }

    const hasPasswordProvider = caller.providerData?.some((p) => p.providerId === 'password') ?? false;
    const snap = await getDoc(doc(db, 'users', caller.uid, 'private', 'portal_credentials'));
    if (!snap.exists()) {
      return {
        configured: false,
        email: caller.email.trim().toLowerCase(),
        hasPasswordProvider,
      };
    }

    const data = snap.data();
    const username = typeof data.username === 'string' ? data.username : undefined;
    return {
      configured: Boolean(username && hasPasswordProvider),
      username,
      email: String(data.email || caller.email).trim().toLowerCase(),
      hasPasswordProvider,
      configuredAtIso: timestampToIso(data.configuredAt),
      updatedAtIso: timestampToIso(data.updatedAt),
    };
  } catch {
    return { configured: false };
  }
}

export async function saveAdminPortalCredentials(params: {
  username: string;
  password: string;
}): Promise<AdminPortalCredentialsStatus> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    throw new Error('Sign in with your verified administrator email account before creating credentials.');
  }

  const check = await checkIsFirebaseAdmin(caller);
  if (!check.isAdmin) {
    throw new Error('403 Forbidden: Only verified Directorate Administrators can configure portal credentials.');
  }

  const cleanUsername = normalizeAdminUsername(params.username);
  if (!isValidAdminUsername(cleanUsername)) {
    throw new Error(
      'Username must be 3–40 characters using lowercase letters, numbers, dots (.), underscores (_), or hyphens (-).'
    );
  }
  if (!params.password || params.password.length < 8 || !/[a-zA-Z]/.test(params.password) || !/\d/.test(params.password)) {
    throw new Error('Password must be at least 8 characters and include both letters and numbers.');
  }

  const cleanEmail = caller.email.trim().toLowerCase();
  const cleanUid = sanitizeId(caller.uid, caller.uid.slice(0, 128), 128);
  const usernameHash = await hashAdminUsername(cleanUsername);

  const mappingRef = doc(db, 'admin_usernames', usernameHash);
  const existingMapSnap = await getDoc(mappingRef);
  if (existingMapSnap.exists() && existingMapSnap.data()?.uid !== cleanUid) {
    throw new Error('This admin username is already in use. Choose another unique username.');
  }

  const credRef = doc(db, 'users', cleanUid, 'private', 'portal_credentials');
  const existingCredSnap = await getDoc(credRef);
  const previousHash =
    existingCredSnap.exists() && typeof existingCredSnap.data()?.usernameHash === 'string'
      ? existingCredSnap.data()!.usernameHash
      : '';

  const hasPasswordProvider = caller.providerData?.some((p) => p.providerId === 'password') ?? false;
  if (!hasPasswordProvider) {
    const emailCred = EmailAuthProvider.credential(cleanEmail, params.password);
    try {
      await linkWithCredential(caller, emailCred);
      await reload(caller);
    } catch (linkErr: any) {
      const code = String(linkErr?.code || '');
      if (code === 'auth/provider-already-linked') {
        await updatePassword(caller, params.password);
      } else if (code === 'auth/requires-recent-login') {
        await reauthenticateWithPopup(caller, googleProvider);
        await linkWithCredential(caller, emailCred);
        await reload(caller);
      } else {
        throw linkErr;
      }
    }
  } else {
    try {
      await updatePassword(caller, params.password);
    } catch (pwdErr: any) {
      const code = String(pwdErr?.code || '');
      if (code === 'auth/requires-recent-login' && caller.providerData?.some((p) => p.providerId === 'google.com')) {
        await reauthenticateWithPopup(caller, googleProvider);
        await updatePassword(caller, params.password);
      } else {
        throw pwdErr;
      }
    }
  }

  const batch = writeBatch(db);
  batch.set(mappingRef, {
    usernameHash,
    uid: cleanUid,
    email: cleanEmail,
    updatedAt: serverTimestamp(),
  });

  if (existingCredSnap.exists()) {
    batch.update(credRef, {
      username: cleanUsername,
      usernameHash,
      email: cleanEmail,
      updatedAt: serverTimestamp(),
    });
  } else {
    batch.set(credRef, {
      uid: cleanUid,
      username: cleanUsername,
      usernameHash,
      email: cleanEmail,
      configuredAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  await batch.commit();

  if (previousHash && previousHash !== usernameHash) {
    try {
      await deleteDoc(doc(db, 'admin_usernames', previousHash));
    } catch {
      // Non-blocking cleanup of superseded username mapping
    }
  }

  void appendFirebaseAdminAuditLog({
    eventType: 'ADMIN_PORTAL_CREDENTIALS_SET',
    severity: 'medium',
    actorAdminLevel: check.adminLevel || undefined,
    targetResource: `/users/${cleanUid}/private/portal_credentials`,
    details: `Administrator ${cleanEmail} configured Admin Portal username (${cleanUsername}) and password sign-in.`,
    status: 'success',
  }).catch(() => {});

  return {
    configured: true,
    username: cleanUsername,
    email: cleanEmail,
    hasPasswordProvider: true,
    updatedAtIso: new Date().toISOString(),
  };
}

export async function sendAdminPasswordReset(usernameOrEmail: string): Promise<{ sentToEmail: string }> {
  const resolvedEmail = await resolveAdminEmailByUsername(usernameOrEmail);
  if (!resolvedEmail || !resolvedEmail.includes('@')) {
    throw new Error(
      'No registered administrator email matched that username or email address. Try entering your verified email address.'
    );
  }
  await sendPasswordResetEmail(auth, resolvedEmail);
  return { sentToEmail: resolvedEmail };
}

const TOTP_MAX_ATTEMPTS = 5;

export async function getAdminTotpStatus(): Promise<FirebaseTotpStatus> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    return { enrolled: false };
  }

  try {
    const check = await checkIsFirebaseAdmin(caller);
    if (!check.isAdmin) {
      return { enrolled: false };
    }

    const snap = await getDoc(doc(db, 'users', caller.uid, 'private', 'totp'));
    if (!snap.exists()) {
      return { enrolled: false };
    }

    const data = snap.data();
    const lockedUntilTs = data.lockedUntil as { toDate?: () => Date } | undefined;
    const lockedUntilIso =
      lockedUntilTs && typeof lockedUntilTs.toDate === 'function'
        ? lockedUntilTs.toDate().toISOString()
        : undefined;

    return {
      enrolled: Boolean(data.enabled && typeof data.secretBase32 === 'string' && data.secretBase32.length >= 16),
      enrolledAtIso: timestampToIso(data.enrolledAt),
      updatedAtIso: timestampToIso(data.updatedAt),
      failedAttempts: Number(data.failedAttempts || 0),
      lockedUntilIso,
    };
  } catch {
    return { enrolled: false };
  }
}

export async function enrollAdminTotpSecret(
  secretBase32: string,
  firstVerificationCode: string
): Promise<FirebaseTotpStatus> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    throw new Error('Sign in with your verified administrator account before activating Google Authenticator.');
  }

  const check = await checkIsFirebaseAdmin(caller);
  if (!check.isAdmin) {
    throw new Error('403 Forbidden: Only verified Directorate Administrators can configure Google Authenticator.');
  }

  const cleanSecret = normalizeTotpSecretBase32(secretBase32);
  if (cleanSecret.length < 16 || cleanSecret.length > 64 || !/^[A-Z2-7]+$/.test(cleanSecret)) {
    throw new Error('Invalid Authenticator setup key format. Regenerate a new Base32 key and try again.');
  }

  const cleanCode = firstVerificationCode.trim().replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    throw new Error('Enter the 6-digit code shown in Google Authenticator to confirm setup.');
  }

  const valid = await verifyTotpCode(cleanSecret, cleanCode);
  if (!valid) {
    throw new Error(
      'That 6-digit code did not match this setup key. Ensure Type of key is set to "Time-based" and your device clock is automatic.'
    );
  }

  const cleanUid = sanitizeId(caller.uid, caller.uid.slice(0, 128), 128);
  const totpRef = doc(db, 'users', cleanUid, 'private', 'totp');
  const existingSnap = await getDoc(totpRef);

  if (existingSnap.exists()) {
    await updateDoc(totpRef, {
      secretBase32: cleanSecret,
      enabled: true,
      failedAttempts: 0,
      lockedUntil: deleteField(),
      updatedAt: serverTimestamp(),
    });
  } else {
    await setDoc(totpRef, {
      uid: cleanUid,
      secretBase32: cleanSecret,
      enabled: true,
      failedAttempts: 0,
      enrolledAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  void appendFirebaseAdminAuditLog({
    eventType: 'ADMIN_2FA_TOTP_ENROLLED',
    severity: 'high',
    actorAdminLevel: check.adminLevel || undefined,
    targetResource: `/users/${cleanUid}/private/totp`,
    details: `Administrator ${caller.email.toLowerCase()} enrolled and verified Google Authenticator (RFC 6238 TOTP).`,
    status: 'success',
  }).catch(() => {});

  return {
    enrolled: true,
    failedAttempts: 0,
    enrolledAtIso: existingSnap.exists()
      ? timestampToIso(existingSnap.data()?.enrolledAt)
      : new Date().toISOString(),
    updatedAtIso: new Date().toISOString(),
  };
}

export async function verifyAdminTotpChallenge(candidateCode: string): Promise<{
  valid: boolean;
  notEnrolled?: boolean;
  attemptsRemaining?: number;
  lockedUntilIso?: string;
  reason?: string;
}> {
  const caller = auth.currentUser;
  if (!caller || !caller.emailVerified || !caller.email) {
    return { valid: false, reason: 'Signed-in verified Firebase Administrator required.' };
  }

  const check = await checkIsFirebaseAdmin(caller);
  if (!check.isAdmin) {
    return { valid: false, reason: '403 Forbidden: Verified Directorate Administrator clearance required.' };
  }

  const cleanUid = sanitizeId(caller.uid, caller.uid.slice(0, 128), 128);
  const totpRef = doc(db, 'users', cleanUid, 'private', 'totp');
  const snap = await getDoc(totpRef);
  if (!snap.exists()) {
    return {
      valid: false,
      notEnrolled: true,
      reason: 'Google Authenticator is not yet set up for this account.',
    };
  }

  const data = snap.data();
  const secretBase32 = typeof data.secretBase32 === 'string' ? data.secretBase32 : '';
  if (!data.enabled || secretBase32.length < 16) {
    return {
      valid: false,
      notEnrolled: true,
      reason: 'Google Authenticator is disabled or incomplete. Complete setup first.',
    };
  }

  const lockedUntilTs = data.lockedUntil as { toDate?: () => Date } | undefined;
  const lockedUntilDate = lockedUntilTs && typeof lockedUntilTs.toDate === 'function' ? lockedUntilTs.toDate() : null;
  if (lockedUntilDate && lockedUntilDate.getTime() > Date.now()) {
    return {
      valid: false,
      lockedUntilIso: lockedUntilDate.toISOString(),
      attemptsRemaining: 0,
      reason: `Authenticator verification locked until ${lockedUntilDate.toLocaleTimeString()} after repeated invalid codes.`,
    };
  }

  const cleanCode = candidateCode.trim().replace(/[\s-]+/g, '');
  if (!/^\d{6}$/.test(cleanCode)) {
    return {
      valid: false,
      reason: 'Enter the 6-digit code from Google Authenticator.',
    };
  }

  const matched = await verifyTotpCode(secretBase32, cleanCode);
  if (matched) {
    if (Number(data.failedAttempts || 0) > 0 || lockedUntilDate) {
      await updateDoc(totpRef, {
        failedAttempts: 0,
        lockedUntil: deleteField(),
        updatedAt: serverTimestamp(),
      });
    }
    return { valid: true };
  }

  const hadExpiredLock = Boolean(lockedUntilDate && lockedUntilDate.getTime() <= Date.now());
  const currentFailures = Number(data.failedAttempts || 0);
  const nextFailures = hadExpiredLock ? 1 : Math.min(25, currentFailures + 1);
  const isNowLocked = nextFailures >= TOTP_MAX_ATTEMPTS;
  const lockExpiry = new Date(Date.now() + LOCKOUT_DURATION_MS);

  await updateDoc(totpRef, {
    failedAttempts: nextFailures,
    ...(isNowLocked
      ? { lockedUntil: Timestamp.fromDate(lockExpiry) }
      : hadExpiredLock
      ? { lockedUntil: deleteField() }
      : {}),
    updatedAt: serverTimestamp(),
  });

  if (isNowLocked) {
    void appendFirebaseAdminAuditLog({
      eventType: 'AUTH_FAILURE_403',
      severity: 'critical',
      actorAdminLevel: check.adminLevel || undefined,
      targetResource: `/users/${cleanUid}/private/totp`,
      details: `Google Authenticator locked for 15 minutes after ${nextFailures} invalid attempts by ${caller.email.toLowerCase()}.`,
      status: 'blocked',
    }).catch(() => {});

    return {
      valid: false,
      attemptsRemaining: 0,
      lockedUntilIso: lockExpiry.toISOString(),
      reason: `Too many invalid authenticator codes (${TOTP_MAX_ATTEMPTS}). Locked until ${lockExpiry.toLocaleTimeString()}.`,
    };
  }

  const remaining = Math.max(0, TOTP_MAX_ATTEMPTS - nextFailures);
  return {
    valid: false,
    attemptsRemaining: remaining,
    reason: `Invalid 6-digit authenticator code. ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`,
  };
}

export function mapFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const msg = error instanceof Error ? error.message : String(error);

  switch (code) {
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled by the administrator.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Incorrect email or password. Use "Forgot password?" to reset your password via email.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Switch to Sign In or reset your password.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/too-many-requests':
      return 'Too many attempts detected from this browser. Wait a few minutes before retrying or requesting another email.';
    case 'auth/requires-recent-login':
      return 'For security, please re-verify your credentials to continue.';
    case 'auth/user-mismatch':
      return 'The selected Google account does not match your currently signed-in administrator account.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before completing authentication.';
    case 'auth/cancelled-popup-request':
      return 'Sign-in popup was interrupted by another request. Close any open popup and try again.';
    case 'auth/popup-blocked':
      return 'Your browser blocked the Google sign-in popup. Allow popups for this site (or open the app in its own browser tab) and try again.';
    case 'auth/unauthorized-domain': {
      const host = typeof window !== 'undefined' ? window.location.hostname : 'this app domain';
      return `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console -> Authentication -> Settings -> Authorized domains.`;
    }
    case 'auth/account-exists-with-different-credential':
    case 'auth/credential-already-in-use':
      return 'This Google account is already registered. Sign out or use "Access First Time with Verified Email (Google)" directly.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not yet enabled in Firebase Console (Authentication -> Sign-in method -> Email/Password). Enable it or use Continue with Google.';
    case 'auth/network-request-failed':
      return 'Network error communicating with Firebase Authentication. Check your internet connection.';
    default:
      if (msg.includes('operation-not-allowed')) {
        return 'Email/Password sign-in is not yet enabled in Firebase Console (Authentication -> Sign-in method -> Email/Password).';
      }
      if (msg.includes('unauthorized-domain')) {
        const host = typeof window !== 'undefined' ? window.location.hostname : 'this app domain';
        return `Domain "${host}" is not authorized in Firebase Authentication. Add it in Firebase Console -> Authentication -> Settings -> Authorized domains.`;
      }
      return msg || 'Authentication failed. Please try again.';
  }
}
