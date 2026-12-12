import fs from 'fs';
import path from 'path';
import { getApps, getApp, initializeApp, App } from 'firebase-admin/app';
import { getAuth, Auth, UserRecord } from 'firebase-admin/auth';
import { getFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';

export const ROOT_ADMIN_EMAIL = 'adembadickson@gmail.com';
export const ROOT_ADMIN_UID = 'kFi7bEcoEzPsp2c9hwMTBIG58V42';
const VALID_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export interface AdminRuntimeConfig {
  projectId: string;
  firestoreDatabaseId: string;
}

export function loadFirebaseAdminRuntimeConfig(): AdminRuntimeConfig {
  const fallback = {
    projectId: process.env.FIREBASE_PROJECT_ID || 'utilitarian-buckeye-tg33w',
    firestoreDatabaseId:
      process.env.FIRESTORE_DATABASE_ID || 'ai-studio-schoolmanagement-1c8a302b-a547-48e3-b287-841011073173',
  };

  const candidates = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'firebase-applet-config.json'),
  ];

  for (const cfgPath of candidates) {
    try {
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
          projectId?: string;
          firestoreDatabaseId?: string;
        };
        return {
          projectId: process.env.FIREBASE_PROJECT_ID || parsed.projectId || fallback.projectId,
          firestoreDatabaseId:
            process.env.FIRESTORE_DATABASE_ID || parsed.firestoreDatabaseId || fallback.firestoreDatabaseId,
        };
      }
    } catch {
      // Try next candidate
    }
  }
  return fallback;
}

export function getFirebaseAdminClients(): {
  app: App;
  adminAuth: Auth;
  adminDb: Firestore;
  config: AdminRuntimeConfig;
} {
  const config = loadFirebaseAdminRuntimeConfig();
  const app = getApps().length ? getApp() : initializeApp({ projectId: config.projectId });
  const adminDb =
    config.firestoreDatabaseId && config.firestoreDatabaseId !== '(default)'
      ? getFirestore(app, config.firestoreDatabaseId)
      : getFirestore(app);
  const adminAuth = getAuth(app);
  return { app, adminAuth, adminDb, config };
}

export function isAdminSdkIamError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
  const msg = err instanceof Error ? err.message : String(err || '');
  return (
    code === '7' ||
    code === 'permission-denied' ||
    code === 'auth/insufficient-permission' ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('7 PERMISSION_DENIED') ||
    msg.includes('insufficient-permission') ||
    msg.includes('Could not load the default credentials')
  );
}

function clampString(val: unknown, maxLen: number): string {
  const s = typeof val === 'string' ? val.trim() : '';
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

export interface RootProvisionResult {
  uid: string;
  email: string;
  displayName: string;
  adminLevel: 'super_admin';
  departmentScope: 'all';
  alreadyProvisioned: boolean;
  auditLogId: string;
}

/**
 * Trusted server-side provisioning for the initial Root Super Administrator (adembadickson@gmail.com).
 * Resolves and verifies the authoritative Firebase Auth UID (kFi7bEcoEzPsp2c9hwMTBIG58V42),
 * enforces emailVerified === true & !disabled without modifying the Firebase Auth user,
 * operates completely independently of any school or school_memberships record, and atomically writes:
 *   - /admins/{uid}
 *   - /user_directory/{uid} (institutional admin record without schoolId/schoolName)
 *   - /users/{uid}/private/info (merged cleanly to preserve existing fields like phone)
 *   - /admin_security/succession_config (anchoring primarySuperAdminUid)
 *   - /admin_audit_logs/{logId} (immutable provisioning audit entry)
 */
export async function provisionRootSuperAdmin(params?: {
  callerUid?: string;
  callerEmail?: string;
  source?: 'cli' | 'api_bootstrap';
}): Promise<RootProvisionResult> {
  const { adminAuth, adminDb } = getFirebaseAdminClients();

  if (params?.callerEmail && params.callerEmail.trim().toLowerCase() !== ROOT_ADMIN_EMAIL) {
    throw new Error('403 Forbidden: Only the designated Root Super Administrator account may execute root bootstrap.');
  }
  if (params?.callerUid && params.callerUid.trim() !== ROOT_ADMIN_UID) {
    throw new Error('403 Forbidden: Authenticated caller UID does not match the authoritative Root Super Administrator UID.');
  }

  let rootUser: UserRecord;
  try {
    rootUser = await adminAuth.getUser(ROOT_ADMIN_UID);
  } catch (err: any) {
    if (err?.code === 'auth/user-not-found') {
      throw new Error(
        `Root Super Administrator UID ${ROOT_ADMIN_UID} (${ROOT_ADMIN_EMAIL}) was not found in Firebase Authentication.`
      );
    }
    throw err;
  }

  const authEmailLower = (rootUser.email || '').trim().toLowerCase();
  if (rootUser.uid !== ROOT_ADMIN_UID || authEmailLower !== ROOT_ADMIN_EMAIL) {
    throw new Error(
      `403 Forbidden: Firebase Auth account UID/email mismatch (expected ${ROOT_ADMIN_UID} / ${ROOT_ADMIN_EMAIL}).`
    );
  }
  if (!rootUser.emailVerified) {
    throw new Error(
      `403 Forbidden: Firebase Auth account ${ROOT_ADMIN_EMAIL} (UID ${rootUser.uid}) has not verified its email address yet.`
    );
  }
  if (rootUser.disabled) {
    throw new Error(`403 Forbidden: Firebase Auth account ${ROOT_ADMIN_EMAIL} (UID ${rootUser.uid}) is disabled.`);
  }

  const uid = rootUser.uid;
  const email = authEmailLower;
  const displayName = clampString(rootUser.displayName || 'Root Super Administrator', 120);

  const succRef = adminDb.doc('admin_security/succession_config');
  const adminRef = adminDb.doc(`admins/${uid}`);
  const dirRef = adminDb.doc(`user_directory/${uid}`);
  const revRef = adminDb.doc(`admin_revocations/${uid}`);
  const privRef = adminDb.doc(`users/${uid}/private/info`);

  const [succSnap, adminSnap, dirSnap, revSnap, privSnap] = await Promise.all([
    succRef.get(),
    adminRef.get(),
    dirRef.get(),
    revRef.get(),
    privRef.get(),
  ]);

  if (succSnap.exists) {
    const succData = succSnap.data() || {};
    if (
      succData.claimedViaSuccession === true &&
      succData.primarySuperAdminUid &&
      succData.primarySuperAdminUid !== uid
    ) {
      throw new Error(
        `403 Forbidden: Super Admin leadership was transferred via succession to UID ${succData.primarySuperAdminUid}. Cannot re-provision previous root owner.`
      );
    }
  }

  if (revSnap.exists) {
    throw new Error(`403 Forbidden: Account ${uid} has an active revocation marker in /admin_revocations.`);
  }
  if (dirSnap.exists && dirSnap.data()?.accountStatus === 'revoked') {
    throw new Error(`403 Forbidden: Account ${uid} is marked revoked in /user_directory.`);
  }

  const alreadyProvisioned =
    adminSnap.exists &&
    adminSnap.data()?.adminLevel === 'super_admin' &&
    dirSnap.exists &&
    dirSnap.data()?.role === 'admin' &&
    dirSnap.data()?.staffDivision === 'admin' &&
    !dirSnap.data()?.schoolId &&
    !dirSnap.data()?.schoolName &&
    succSnap.exists &&
    succSnap.data()?.primarySuperAdminUid === uid;

  const existingGrantedAt = adminSnap.exists ? adminSnap.data()?.grantedAt : undefined;
  const existingPrivCreatedAt = privSnap.exists ? privSnap.data()?.createdAt : undefined;
  const existingSuccession = succSnap.exists ? succSnap.data() || {} : {};

  const logId = `root_prov_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const batch = adminDb.batch();

  batch.set(adminRef, {
    uid,
    email,
    displayName,
    title: clampString(adminSnap.data()?.title || 'Root Super Administrator', 140),
    adminLevel: 'super_admin',
    departmentScope: 'all',
    grantedByUid: uid,
    grantedByEmail: email,
    grantedAt: existingGrantedAt || FieldValue.serverTimestamp(),
    updatedByUid: uid,
    updatedAt: FieldValue.serverTimestamp(),
  });

  // School-independent institutional administrator directory entry (strips obsolete sch-01 fields)
  batch.set(dirRef, {
    uid,
    email,
    displayName: clampString(dirSnap.data()?.displayName || displayName, 120),
    role: 'admin',
    staffDivision: 'admin',
    emailVerified: true,
    accountStatus: 'active',
    updatedAt: FieldValue.serverTimestamp(),
  });

  // Preserve unrelated private profile fields (such as phone) without writing school/principal records
  batch.set(
    privRef,
    {
      uid,
      email,
      createdAt: existingPrivCreatedAt || FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  batch.set(succRef, {
    ...existingSuccession,
    primarySuperAdminUid: uid,
    primarySuperAdminEmail: email,
    successionEnabled: Boolean(existingSuccession.successionEnabled ?? false),
    claimedViaSuccession: Boolean(existingSuccession.claimedViaSuccession ?? false),
    updatedByUid: uid,
    updatedAt: FieldValue.serverTimestamp(),
  });

  batch.set(adminDb.doc(`admin_audit_logs/${logId}`), {
    logId,
    eventType: alreadyProvisioned ? 'ROOT_SUPER_ADMIN_VERIFIED' : 'ROOT_SUPER_ADMIN_PROVISIONED',
    severity: 'critical',
    actorUid: uid,
    actorEmail: email,
    actorAdminLevel: 'super_admin',
    targetResource: `/admins/${uid}`,
    details: clampString(
      `Root Super Administrator UID ${uid} (${email}) ${alreadyProvisioned ? 'verified' : 'provisioned'} via trusted Firebase Admin SDK (${params?.source || 'server'}) with school-independent institutional clearance.`,
      500
    ),
    status: 'success',
    createdAt: FieldValue.serverTimestamp(),
  });

  await batch.commit();

  return {
    uid,
    email,
    displayName,
    adminLevel: 'super_admin',
    departmentScope: 'all',
    alreadyProvisioned,
    auditLogId: logId,
  };
}

/**
 * Verifies that callerUid is currently the active, unrevoked Super Administrator in Firestore.
 */
async function assertVerifiedSuperAdminCaller(callerUid: string): Promise<{ uid: string; email: string }> {
  const { adminDb } = getFirebaseAdminClients();
  const [succSnap, adminSnap, revSnap, dirSnap] = await Promise.all([
    adminDb.doc('admin_security/succession_config').get(),
    adminDb.doc(`admins/${callerUid}`).get(),
    adminDb.doc(`admin_revocations/${callerUid}`).get(),
    adminDb.doc(`user_directory/${callerUid}`).get(),
  ]);

  if (revSnap.exists || dirSnap.data()?.accountStatus === 'revoked') {
    throw new Error('403 Forbidden: Caller administrator account is revoked.');
  }

  const succData = succSnap.exists ? succSnap.data() : null;
  const adminData = adminSnap.exists ? adminSnap.data() : null;

  const matchesSuccession = succData?.primarySuperAdminUid === callerUid;
  const matchesAdminDoc =
    adminData?.adminLevel === 'super_admin' &&
    (!succData?.primarySuperAdminUid || succData.primarySuperAdminUid === callerUid);

  if (!matchesSuccession && !matchesAdminDoc) {
    throw new Error('403 Forbidden: Only the active Root Super Administrator can manage Directorate administrators.');
  }

  return {
    uid: callerUid,
    email: String(adminData?.email || succData?.primarySuperAdminEmail || '').trim().toLowerCase(),
  };
}

/**
 * Trusted Firebase Admin SDK provisioning for Tier-2 (system_admin) and Tier-3 (department_admin).
 * Verifies target account against Firebase Authentication (emailVerified === true, !disabled),
 * forbids self-modification or creating another super_admin, writes /admins & /user_directory,
 * and logs an immutable audit entry.
 */
export async function grantAdminViaAdminSdk(params: {
  callerUid: string;
  callerEmail: string;
  targetUid?: string;
  targetEmail?: string;
  displayName?: string;
  title?: string;
  adminLevel: 'system_admin' | 'department_admin';
  departmentScope?: 'all' | 'finance' | 'academics' | 'operations' | 'it_security';
}): Promise<{
  uid: string;
  email: string;
  displayName: string;
  adminLevel: 'system_admin' | 'department_admin';
  departmentScope: string;
}> {
  const { adminAuth, adminDb } = getFirebaseAdminClients();
  await assertVerifiedSuperAdminCaller(params.callerUid);

  if (params.adminLevel !== 'system_admin' && params.adminLevel !== 'department_admin') {
    throw new Error('403 Forbidden: Elevated admin provisioning permits system_admin or department_admin only.');
  }

  let targetUser: UserRecord;
  const cleanTargetUid = clampString(params.targetUid || '', 128);
  const cleanTargetEmail = clampString(params.targetEmail || '', 254).toLowerCase();

  if (cleanTargetUid) {
    if (!VALID_ID_REGEX.test(cleanTargetUid)) {
      throw new Error('400 Bad Request: Invalid target UID format.');
    }
    targetUser = await adminAuth.getUser(cleanTargetUid);
  } else if (cleanTargetEmail) {
    targetUser = await adminAuth.getUserByEmail(cleanTargetEmail);
  } else {
    throw new Error('400 Bad Request: Target UID or email is required.');
  }

  if (targetUser.uid === params.callerUid) {
    throw new Error('403 Forbidden: Administrators cannot grant or modify their own privileges.');
  }
  if (!targetUser.emailVerified) {
    throw new Error(
      `403 Forbidden: Target user ${targetUser.email || targetUser.uid} must verify their email address before receiving admin clearance.`
    );
  }
  if (targetUser.disabled) {
    throw new Error('403 Forbidden: Disabled Firebase Auth accounts cannot be granted admin clearance.');
  }
  if (cleanTargetEmail && (targetUser.email || '').trim().toLowerCase() !== cleanTargetEmail) {
    throw new Error('400 Bad Request: Target UID does not match the provided verified email address.');
  }

  const targetUid = targetUser.uid;
  const targetEmail = (targetUser.email || cleanTargetEmail).trim().toLowerCase();
  const targetScope =
    params.adminLevel === 'system_admin'
      ? 'all'
      : params.departmentScope && params.departmentScope !== 'all'
      ? params.departmentScope
      : 'operations';
  const cleanName = clampString(params.displayName || targetUser.displayName || targetEmail.split('@')[0], 120);
  const cleanTitle =
    clampString(params.title || '', 140) ||
    (params.adminLevel === 'department_admin'
      ? `Department Administrator (${targetScope})`
      : 'System Administrator');

  const adminRef = adminDb.doc(`admins/${targetUid}`);
  const dirRef = adminDb.doc(`user_directory/${targetUid}`);
  const revRef = adminDb.doc(`admin_revocations/${targetUid}`);

  const [existingAdminSnap, existingDirSnap, revSnap] = await Promise.all([
    adminRef.get(),
    dirRef.get(),
    revRef.get(),
  ]);

  const batch = adminDb.batch();
  batch.set(adminRef, {
    uid: targetUid,
    email: targetEmail,
    displayName: cleanName,
    title: cleanTitle,
    adminLevel: params.adminLevel,
    departmentScope: targetScope,
    grantedByUid: existingAdminSnap.exists ? existingAdminSnap.data()?.grantedByUid || params.callerUid : params.callerUid,
    grantedByEmail: existingAdminSnap.exists
      ? existingAdminSnap.data()?.grantedByEmail || params.callerEmail.toLowerCase()
      : params.callerEmail.toLowerCase(),
    grantedAt: existingAdminSnap.exists ? existingAdminSnap.data()?.grantedAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
    ...(existingAdminSnap.exists ? { updatedByUid: params.callerUid, updatedAt: FieldValue.serverTimestamp() } : {}),
  });

  if (revSnap.exists) {
    batch.delete(revRef);
  }

  const existingSchoolId = clampString(existingDirSnap.data()?.schoolId || '', 64);
  const existingSchoolName = clampString(existingDirSnap.data()?.schoolName || '', 140);
  const hasRealSchoolAffiliation = Boolean(
    existingSchoolId && existingSchoolId !== 'sch-01' && existingSchoolName
  );

  batch.set(dirRef, {
    uid: targetUid,
    email: targetEmail,
    displayName: cleanName,
    role: 'admin',
    staffDivision: 'admin',
    ...(hasRealSchoolAffiliation ? { schoolId: existingSchoolId, schoolName: existingSchoolName } : {}),
    emailVerified: true,
    accountStatus: 'active',
    updatedAt: FieldValue.serverTimestamp(),
  });

  const logId = `adm_grant_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  batch.set(adminDb.doc(`admin_audit_logs/${logId}`), {
    logId,
    eventType: existingAdminSnap.exists ? 'ADMIN_PRIVILEGE_UPDATED' : 'ADMIN_GRANTED',
    severity: 'high',
    actorUid: params.callerUid,
    actorEmail: params.callerEmail.toLowerCase(),
    actorAdminLevel: 'super_admin',
    targetResource: `/admins/${targetUid}`,
    details: clampString(
      `Super Admin granted ${params.adminLevel} (${targetScope}) clearance to ${cleanName} (${targetEmail}, UID ${targetUid}).`,
      500
    ),
    status: 'success',
    createdAt: FieldValue.serverTimestamp(),
  });

  await batch.commit();

  return {
    uid: targetUid,
    email: targetEmail,
    displayName: cleanName,
    adminLevel: params.adminLevel,
    departmentScope: targetScope,
  };
}

/**
 * Trusted Firebase Admin SDK revocation for Tier-2/Tier-3 administrators.
 * Immediately strips /admins/{uid}, writes /admin_revocations/{uid}, marks /user_directory/{uid} revoked,
 * revokes Firebase Auth refresh tokens, preserves historical logs & institutional data, and appends audit log.
 */
export async function revokeAdminViaAdminSdk(params: {
  callerUid: string;
  callerEmail: string;
  targetUid: string;
  reason: string;
  notes?: string;
}): Promise<{ revokedUid: string; refreshTokensRevoked: boolean }> {
  const { adminAuth, adminDb } = getFirebaseAdminClients();
  await assertVerifiedSuperAdminCaller(params.callerUid);

  const targetUid = clampString(params.targetUid, 128);
  if (!VALID_ID_REGEX.test(targetUid)) {
    throw new Error('400 Bad Request: Invalid target UID.');
  }
  if (targetUid === params.callerUid) {
    throw new Error('403 Forbidden: Administrators cannot revoke their own account.');
  }

  const [succSnap, targetAdminSnap, targetDirSnap] = await Promise.all([
    adminDb.doc('admin_security/succession_config').get(),
    adminDb.doc(`admins/${targetUid}`).get(),
    adminDb.doc(`user_directory/${targetUid}`).get(),
  ]);

  if (succSnap.exists && succSnap.data()?.primarySuperAdminUid === targetUid) {
    throw new Error('403 Forbidden: Active primary Super Administrator cannot be revoked before succession handover.');
  }

  const targetEmail = String(
    targetAdminSnap.data()?.email || targetDirSnap.data()?.email || 'revoked@shule101.edu'
  )
    .trim()
    .toLowerCase();
  const targetName = String(
    targetAdminSnap.data()?.displayName || targetDirSnap.data()?.displayName || targetEmail
  );

  const batch = adminDb.batch();
  batch.delete(adminDb.doc(`admins/${targetUid}`));
  batch.set(adminDb.doc(`admin_revocations/${targetUid}`), {
    uid: targetUid,
    email: targetEmail,
    reason: clampString(params.reason, 200) || 'Administrative revocation',
    revokedByUid: params.callerUid,
    revokedByEmail: params.callerEmail.toLowerCase(),
    revokedAt: FieldValue.serverTimestamp(),
  });

  if (targetDirSnap.exists) {
    batch.update(adminDb.doc(`user_directory/${targetUid}`), {
      role: 'staff',
      staffDivision: 'teacher',
      accountStatus: 'revoked',
      revokedAt: FieldValue.serverTimestamp(),
      revokedByUid: params.callerUid,
      revokedReason: clampString(params.reason, 200) || 'Administrative revocation',
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  const logId = `adm_rev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const noteSuffix = params.notes?.trim() ? ` Note: ${params.notes.trim()}` : '';
  batch.set(adminDb.doc(`admin_audit_logs/${logId}`), {
    logId,
    eventType: 'ADMIN_REVOKED',
    severity: 'critical',
    actorUid: params.callerUid,
    actorEmail: params.callerEmail.toLowerCase(),
    actorAdminLevel: 'super_admin',
    targetResource: `/admins/${targetUid}`,
    details: clampString(
      `Super Admin revoked admin access for ${targetName} (${targetEmail}, UID ${targetUid}). Reason: ${params.reason}.${noteSuffix} Historical data preserved.`,
      500
    ),
    status: 'warning',
    createdAt: FieldValue.serverTimestamp(),
  });

  await batch.commit();

  let refreshTokensRevoked = false;
  try {
    await adminAuth.revokeRefreshTokens(targetUid);
    refreshTokensRevoked = true;
  } catch {
    // User may already be deleted from Auth; Firestore revocation marker still blocks existing ID tokens
  }

  return { revokedUid: targetUid, refreshTokensRevoked };
}
