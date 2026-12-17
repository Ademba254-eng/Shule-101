import assert from 'assert';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import http from 'http';

import { DIRTY_DOZEN_PAYLOADS, SEVEN_REQUIRED_SCENARIOS } from '../firestore.rules.test';
import type { Env as WorkerEnv, D1Database, D1PreparedStatement } from '../cloudflare/worker';
import {
  TOTP_ISSUER_NAME,
  generateTotpSecretBase32,
  normalizeTotpSecretBase32,
  formatTotpSecretGrouped,
  buildTotpOtpAuthUri,
  computeTotpForCounter,
  verifyTotpCode,
} from '../src/utils/totp';
import { generateQrMatrix, buildQrSvgPath } from '../src/utils/qrCodeSvg';

// ============================================================================
// 1. REAL EPHEMERAL RSA-2048 + X.509 CERT + JWK GENERATOR FOR RS256 TOKENS
// ============================================================================
interface EphemeralCertBundle {
  kid: string;
  privateKeyPem: string;
  x509CertPem: string;
  jwk: JsonWebKey & { kid: string; use: string; alg: string };
}

function generateEphemeralFirebaseCert(): EphemeralCertBundle {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shule101-sec-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const certPath = path.join(tmpDir, 'cert.pem');
  try {
    execSync(
      `openssl req -x509 -newkey rsa:2048 -nodes -keyout "${keyPath}" -out "${certPath}" -days 1 -subj "/CN=securetoken.system.gserviceaccount.com" 2>/dev/null`
    );
    const privateKeyPem = fs.readFileSync(keyPath, 'utf-8');
    const x509CertPem = fs.readFileSync(certPath, 'utf-8');
    const pubKeyObj = crypto.createPublicKey(x509CertPem);
    const jwkRaw = pubKeyObj.export({ format: 'jwk' }) as JsonWebKey;
    return {
      kid: 'shule-test-kid-1',
      privateKeyPem,
      x509CertPem,
      jwk: {
        ...jwkRaw,
        kid: 'shule-test-kid-1',
        use: 'sig',
        alg: 'RS256',
      },
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function signFirebaseIdToken(
  bundle: EphemeralCertBundle,
  projectId: string,
  claims: {
    uid: string;
    email: string;
    email_verified: boolean;
    authTimeSec?: number;
    expOffsetSec?: number;
  }
): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: bundle.kid, typ: 'JWT' };
  const payload = {
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    auth_time: claims.authTimeSec ?? nowSec - 10,
    user_id: claims.uid,
    sub: claims.uid,
    iat: nowSec - 10,
    exp: nowSec + (claims.expOffsetSec ?? 3600),
    email: claims.email,
    email_verified: claims.email_verified,
  };
  const headerB64 = toBase64Url(JSON.stringify(header));
  const payloadB64 = toBase64Url(JSON.stringify(payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${headerB64}.${payloadB64}`);
  signer.end();
  const signature = signer.sign(bundle.privateKeyPem);
  return `${headerB64}.${payloadB64}.${toBase64Url(signature)}`;
}

// ============================================================================
// 2. IN-MEMORY FIRESTORE + SECURITY RULES MODEL FOR ALL 7 SCENARIOS & 26 PAYLOADS
// ============================================================================
interface SimUserContext {
  uid: string | null;
  email?: string;
  emailVerified: boolean;
  authTimeMs?: number;
}

interface SimFirestoreStore {
  admins: Record<string, any>;
  admin_revocations: Record<string, { uid: string; revokedAtMs: number }>;
  user_directory: Record<string, any>;
  admin_security: Record<string, any>;
  school_memberships: Record<string, any>;
  parent_student_links: Record<string, any>;
  students: Record<string, any>;
  attendance: Record<string, any>;
  academic_records: Record<string, any>;
  fee_invoices: Record<string, any>;
  admin_audit_logs: Record<string, any>;
  schools: Record<string, any>;
  admin_usernames: Record<string, any>;
  user_private_portal_credentials: Record<string, any>;
}

const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function createInitialFirestoreStore(): SimFirestoreStore {
  const nowMs = Date.now();
  return {
    admins: {
      kFi7bEcoEzPsp2c9hwMTBIG58V42: {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        displayName: 'Dickson Ademba',
        title: 'Root Super Administrator',
        adminLevel: 'super_admin',
        departmentScope: 'all',
        grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        grantedByEmail: 'adembadickson@gmail.com',
      },
      'sys-admin-uid-006': {
        uid: 'sys-admin-uid-006',
        email: 'sysadmin@shule101.edu',
        displayName: 'System Admin',
        title: 'System Administrator',
        adminLevel: 'system_admin',
        departmentScope: 'all',
        grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        grantedByEmail: 'adembadickson@gmail.com',
      },
      'sys-admin-uid': {
        uid: 'sys-admin-uid',
        email: 'sysadmin@shule101.edu',
        displayName: 'System Admin',
        title: 'System Administrator',
        adminLevel: 'system_admin',
        departmentScope: 'all',
        grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        grantedByEmail: 'adembadickson@gmail.com',
      },
      'dept-admin-uid': {
        uid: 'dept-admin-uid',
        email: 'deptadmin@shule101.edu',
        displayName: 'Department Admin',
        title: 'Operations Dept Admin',
        adminLevel: 'department_admin',
        departmentScope: 'operations',
        grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        grantedByEmail: 'adembadickson@gmail.com',
      },
      'dept-acad-uid': {
        uid: 'dept-acad-uid',
        email: 'academics.dir@shule101.edu',
        displayName: 'Academics Dept Admin',
        title: 'Academics Dept Admin',
        adminLevel: 'department_admin',
        departmentScope: 'academics',
        grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        grantedByEmail: 'adembadickson@gmail.com',
      },
      'unverified-admin-uid-003': {
        uid: 'unverified-admin-uid-003',
        email: 'adembadickson@gmail.com',
        displayName: 'Unverified Spoof',
        title: 'Super Admin',
        adminLevel: 'super_admin',
        departmentScope: 'all',
      },
      'revoked-admin-uid-004': {
        uid: 'revoked-admin-uid-004',
        email: 'former.admin@shule101.edu',
        displayName: 'Former Admin',
        title: 'System Admin',
        adminLevel: 'system_admin',
        departmentScope: 'all',
      },
    },
    admin_revocations: {
      'revoked-admin-uid-004': {
        uid: 'revoked-admin-uid-004',
        revokedAtMs: nowMs + 60_000, // newer than test token auth_time
      },
    },
    user_directory: {
      kFi7bEcoEzPsp2c9hwMTBIG58V42: {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        displayName: 'Dickson Ademba',
        role: 'admin',
        staffDivision: 'admin',
        emailVerified: true,
        accountStatus: 'active',
      },
      'revoked-admin-uid-004': {
        uid: 'revoked-admin-uid-004',
        email: 'former.admin@shule101.edu',
        role: 'staff',
        staffDivision: 'teacher',
        schoolId: 'sch-01',
        schoolName: 'Shule 101 Academy',
        accountStatus: 'revoked',
      },
      'departed-admin-uid': {
        uid: 'departed-admin-uid',
        email: 'departed@shule101.edu',
        role: 'staff',
        staffDivision: 'teacher',
        schoolId: 'sch-01',
        schoolName: 'Shule 101 Academy',
        accountStatus: 'revoked',
      },
    },
    admin_security: {
      succession_config: {
        primarySuperAdminUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        primarySuperAdminEmail: 'adembadickson@gmail.com',
        successionEnabled: false,
      },
      recovery_config: {
        recoveryKeyHash: 'a'.repeat(64),
        recoveryKeySalt: 'b'.repeat(32),
        kdfIterations: 120000,
        keyHint: '••••-TEST',
      },
    },
    school_memberships: {
      'principal-sch01-uid-005': {
        uid: 'principal-sch01-uid-005',
        email: 'principal.sch01@shule101.edu',
        schoolId: 'sch-01',
        role: 'principal',
        staffDivision: 'principal',
        status: 'active',
      },
      'principal-sch01-uid': {
        uid: 'principal-sch01-uid',
        email: 'principal@shule101.edu',
        schoolId: 'sch-01',
        role: 'principal',
        staffDivision: 'principal',
        status: 'active',
      },
      'finance-sch01-uid': {
        uid: 'finance-sch01-uid',
        email: 'finance@shule101.edu',
        schoolId: 'sch-01',
        role: 'finance',
        staffDivision: 'finance',
        status: 'active',
      },
      'teacher-mwangi-uid': {
        uid: 'teacher-mwangi-uid',
        email: 'teacher.mwangi@shule101.edu',
        schoolId: 'sch-01',
        role: 'teacher',
        staffDivision: 'teacher',
        assignedClass: 'Grade 10-A',
        status: 'active',
      },
      'parent-davis-uid': {
        uid: 'parent-davis-uid',
        email: 'sarah.davis@guardian.com',
        schoolId: 'sch-01',
        role: 'parent',
        status: 'active',
      },
    },
    parent_student_links: {
      'parent-davis-uid_std-1': {
        linkId: 'parent-davis-uid_std-1',
        parentUid: 'parent-davis-uid',
        studentId: 'std-1',
        schoolId: 'sch-01',
        status: 'active',
      },
    },
    schools: {
      'sch-01': { id: 'sch-01', name: 'Shule 101 Academy' },
      'sch-02': { id: 'sch-02', name: 'Greenhill Secondary' },
    },
    students: {
      'std-1': { id: 'std-1', schoolId: 'sch-01', classSection: 'Grade 10-A', name: 'Liam Davis' },
      'std-2': { id: 'std-2', schoolId: 'sch-01', classSection: 'Grade 9-A', name: 'Other Pupil' },
      'std-sch02-1': { id: 'std-sch02-1', schoolId: 'sch-02', classSection: 'Grade 10-A', name: 'Greenhill Pupil' },
    },
    attendance: {
      'att-1': { id: 'att-1', schoolId: 'sch-01', studentId: 'std-1', classSection: 'Grade 10-A' },
    },
    academic_records: {
      'rec-grade10a-std1': { id: 'rec-grade10a-std1', schoolId: 'sch-01', studentId: 'std-1', classSection: 'Grade 10-A' },
      'rec-grade9a-std2': { id: 'rec-grade9a-std2', schoolId: 'sch-01', studentId: 'std-2', classSection: 'Grade 9-A' },
    },
    fee_invoices: {
      'inv-1': { id: 'inv-1', schoolId: 'sch-01', studentId: 'std-1', amount: 45000 },
      'inv-2': { id: 'inv-2', schoolId: 'sch-01', studentId: 'std-2', amount: 42000 },
      'inv-sch02-1': { id: 'inv-sch02-1', schoolId: 'sch-02', studentId: 'std-sch02-1', amount: 50000 },
    },
    admin_audit_logs: {
      'log-1': { logId: 'log-1', eventType: 'ROOT_SUPER_ADMIN_PROVISIONED', actorUid: 'root-super-uid-001' },
    },
    admin_usernames: {},
    user_private_portal_credentials: {},
  };
}

// Mirrors exact predicates in firestore.rules
function evalFirestoreRule(
  store: SimFirestoreStore,
  user: SimUserContext,
  operation: 'get' | 'list' | 'create' | 'update' | 'delete',
  docPath: string,
  payload: Record<string, any> = {}
): 'ALLOW' | 'PERMISSION_DENIED' {
  const deny = (): 'PERMISSION_DENIED' => 'PERMISSION_DENIED';
  const allow = (): 'ALLOW' => 'ALLOW';

  if (!user.uid) return deny();
  const uid = user.uid;
  const emailLower = (user.email || '').trim().toLowerCase();
  const authTimeMs = user.authTimeMs ?? Date.now();
  const isVerified = user.emailVerified === true;

  const rev = store.admin_revocations[uid];
  const dir = store.user_directory[uid];
  const isNotRevoked =
    (!rev || authTimeMs >= rev.revokedAtMs) && (!dir || dir.accountStatus !== 'revoked');

  const succ = store.admin_security.succession_config;
  const isDesignatedInitialRoot =
    isVerified &&
    isNotRevoked &&
    uid === 'kFi7bEcoEzPsp2c9hwMTBIG58V42' &&
    emailLower === 'adembadickson@gmail.com' &&
    (!succ ||
      (!succ.claimedViaSuccession &&
        (!succ.primarySuperAdminUid ||
          typeof succ.primarySuperAdminUid !== 'string' ||
          String(succ.primarySuperAdminEmail || '').toLowerCase() === 'adembadickson@gmail.com')));
  const isPrimaryRootOwner =
    isVerified &&
    isNotRevoked &&
    Boolean(emailLower) &&
    (isDesignatedInitialRoot ||
      (Boolean(succ) &&
        succ.primarySuperAdminUid === uid &&
        String(succ.primarySuperAdminEmail || '').toLowerCase() === emailLower));

  const adminRec = isVerified ? store.admins[uid] : undefined;
  const hasAdminDoc = Boolean(adminRec);
  const isSuperAdmin =
    isVerified &&
    isNotRevoked &&
    (isPrimaryRootOwner ||
      (hasAdminDoc &&
        adminRec.adminLevel === 'super_admin' &&
        (!succ || succ.primarySuperAdminUid === uid)));
  const isSystemAdmin =
    !isPrimaryRootOwner &&
    hasAdminDoc &&
    isNotRevoked &&
    (!adminRec.adminLevel || adminRec.adminLevel === 'system_admin');
  const isDeptAdmin =
    !isPrimaryRootOwner &&
    hasAdminDoc &&
    isNotRevoked &&
    adminRec.adminLevel === 'department_admin';
  const isSuperOrSystem = isSuperAdmin || isSystemAdmin;
  const isAnyAdmin = isSuperAdmin || isSystemAdmin || isDeptAdmin;
  const hasDeptScope = (scope: string) =>
    isSuperOrSystem ||
    (isDeptAdmin && (adminRec.departmentScope === 'all' || adminRec.departmentScope === scope));

  const mem = store.school_memberships[uid];
  const isActiveMember = isVerified && isNotRevoked && Boolean(mem) && mem.status === 'active';
  const hasSchoolAccess = (schId: string) =>
    VALID_ID_RE.test(schId) &&
    isActiveMember &&
    (mem.schoolId === schId || (Array.isArray(mem.authorizedSchoolIds) && mem.authorizedSchoolIds.includes(schId)));
  const isPrincipal = (schId: string) =>
    hasSchoolAccess(schId) && (mem.role === 'principal' || mem.staffDivision === 'principal');
  const isFinance = (schId: string) =>
    hasSchoolAccess(schId) && (mem.role === 'finance' || mem.staffDivision === 'finance');
  const isTeacherForClass = (schId: string, cls: string) =>
    hasSchoolAccess(schId) &&
    typeof cls === 'string' &&
    cls.length >= 1 &&
    (mem.role === 'teacher' || mem.staffDivision === 'teacher') &&
    mem.assignedClass === cls;
  const hasActiveParentLink = (studentId: string, schId: string) => {
    const lnk = store.parent_student_links[`${uid}_${studentId}`];
    return (
      isVerified &&
      isNotRevoked &&
      Boolean(lnk) &&
      lnk.parentUid === uid &&
      lnk.studentId === studentId &&
      lnk.schoolId === schId &&
      lnk.status === 'active'
    );
  };

  const parts = docPath.split('/');
  const col = parts[0];
  const docId = parts[1];

  if (col === 'users' && parts.length === 4 && parts[2] === 'public' && parts[3] === 'profile') {
    if (operation === 'list' || operation === 'delete') return deny();
    if (operation === 'create') {
      if (payload.isAdmin !== undefined || payload.createdAt !== undefined) return deny();
      if (typeof payload.displayName === 'string' && payload.displayName.length > 120) return deny();
      if (typeof payload.schoolId === 'string' && !VALID_ID_RE.test(payload.schoolId)) return deny();
      if (payload.uid !== docId) return deny();
      if (!isSuperOrSystem && uid !== docId) return deny();
      if (
        !isSuperOrSystem &&
        !(
          payload.role === 'parent' ||
          (payload.role === 'staff' && (!payload.staffDivision || payload.staffDivision === 'teacher'))
        )
      ) {
        return deny();
      }
      return allow();
    }
    if (operation === 'update') {
      if (!isSuperOrSystem && (!isVerified || !isNotRevoked || uid !== docId)) return deny();
      if (!isSuperOrSystem && ('staffDivision' in payload || 'schoolId' in payload || 'role' in payload)) {
        return deny();
      }
      return allow();
    }
    return uid === docId || isSuperOrSystem ? allow() : deny();
  }

  if (col === 'users' && parts.length === 4 && parts[2] === 'private' && parts[3] === 'info') {
    if (operation === 'get') return uid === docId || isSuperOrSystem ? allow() : deny();
    return deny();
  }

  if (col === 'users' && parts.length === 4 && parts[2] === 'private' && parts[3] === 'portal_credentials') {
    if (operation === 'list' || operation === 'delete') return deny();
    if (operation === 'get') return uid === docId && isAnyAdmin ? allow() : deny();
    if (operation === 'create' || operation === 'update') {
      const validCreds =
        VALID_ID_RE.test(docId) &&
        uid === docId &&
        isAnyAdmin &&
        payload.uid === docId &&
        typeof payload.username === 'string' &&
        /^[a-z0-9._-]{3,40}$/.test(payload.username) &&
        typeof payload.usernameHash === 'string' &&
        /^[a-f0-9]{64}$/.test(payload.usernameHash) &&
        String(payload.email || '').toLowerCase() === emailLower;
      return validCreds ? allow() : deny();
    }
    return deny();
  }

  if (col === 'users' && parts.length === 4 && parts[2] === 'private' && parts[3] === 'totp') {
    if (operation === 'list' || operation === 'delete') return deny();
    if (operation === 'get') return uid === docId && isAnyAdmin ? allow() : deny();
    if (operation === 'create' || operation === 'update') {
      const validTotp =
        VALID_ID_RE.test(docId) &&
        uid === docId &&
        isAnyAdmin &&
        payload.uid === docId &&
        typeof payload.secretBase32 === 'string' &&
        /^[A-Z2-7]{16,64}$/.test(payload.secretBase32) &&
        typeof payload.enabled === 'boolean' &&
        typeof payload.failedAttempts === 'number' &&
        payload.failedAttempts >= 0 &&
        payload.failedAttempts <= 25;
      return validTotp ? allow() : deny();
    }
    return deny();
  }

  if (col === 'admin_usernames') {
    if (operation === 'list') return deny();
    const isValidHash = typeof docId === 'string' && /^[a-f0-9]{64}$/.test(docId);
    if (!isValidHash) return deny();
    if (operation === 'get') return allow();
    if (operation === 'create') {
      return isAnyAdmin &&
        payload.usernameHash === docId &&
        payload.uid === uid &&
        String(payload.email || '').toLowerCase() === emailLower
        ? allow()
        : deny();
    }
    if (operation === 'update') {
      const existing = store.admin_usernames[docId];
      return isAnyAdmin &&
        existing &&
        existing.uid === uid &&
        payload.usernameHash === docId &&
        payload.uid === uid &&
        String(payload.email || '').toLowerCase() === emailLower
        ? allow()
        : deny();
    }
    if (operation === 'delete') {
      const existing = store.admin_usernames[docId];
      return isAnyAdmin && existing && existing.uid === uid ? allow() : deny();
    }
    return deny();
  }

  if (col === 'admins') {
    if (operation === 'list') return isAnyAdmin ? allow() : deny();
    if (operation === 'get') return VALID_ID_RE.test(docId) && (isAnyAdmin || (isVerified && uid === docId)) ? allow() : deny();
    if (operation === 'create') {
      const validBase =
        VALID_ID_RE.test(docId) &&
        isSuperAdmin &&
        payload.grantedByUid === uid &&
        String(payload.grantedByEmail || '').toLowerCase() === emailLower;
      if (!validBase) return deny();

      if (
        docId !== uid &&
        (payload.adminLevel === 'system_admin' || payload.adminLevel === 'department_admin')
      ) {
        return allow();
      }

      if (
        isPrimaryRootOwner &&
        docId === uid &&
        uid === 'kFi7bEcoEzPsp2c9hwMTBIG58V42' &&
        String(payload.email || '').toLowerCase() === emailLower &&
        emailLower === 'adembadickson@gmail.com' &&
        payload.adminLevel === 'super_admin' &&
        (!('departmentScope' in payload) || payload.departmentScope === 'all') &&
        Boolean(succ || payload.__withSuccessionConfig)
      ) {
        return allow();
      }

      return deny();
    }
    if (operation === 'update') {
      return VALID_ID_RE.test(docId) &&
        isSuperAdmin &&
        docId !== uid &&
        (payload.adminLevel === 'system_admin' || payload.adminLevel === 'department_admin')
        ? allow()
        : deny();
    }
    if (operation === 'delete') return VALID_ID_RE.test(docId) && isSuperAdmin && docId !== uid ? allow() : deny();
  }

  if (col === 'admin_security') {
    if (operation === 'list' || operation === 'delete') return deny();
    if (docId === 'recovery_config') return isSuperAdmin ? allow() : deny();
    if (docId === 'succession_config') {
      if (operation === 'create') {
        return isSuperAdmin &&
          payload.updatedByUid === uid &&
          payload.primarySuperAdminUid === uid &&
          String(payload.primarySuperAdminEmail || '').toLowerCase() === emailLower &&
          (!('claimedViaSuccession' in payload) || payload.claimedViaSuccession === false)
          ? allow()
          : deny();
      }
      return isSuperAdmin ? allow() : deny();
    }
    return deny();
  }

  if (col === 'admin_audit_logs') {
    if (operation === 'update' || operation === 'delete') return deny();
    if (operation === 'get' || operation === 'list') return hasDeptScope('it_security') ? allow() : deny();
    if (operation === 'create') {
      return isAnyAdmin &&
        payload.actorUid === uid &&
        String(payload.actorEmail || '').toLowerCase() === emailLower
        ? allow()
        : deny();
    }
  }

  if (col === 'user_directory') {
    if (operation === 'delete') return deny();
    if (operation === 'list') return isSuperOrSystem ? allow() : deny();
    if (operation === 'get') return uid === docId || isAnyAdmin ? allow() : deny();
    if (operation === 'create' || operation === 'update') {
      const validDirPayload =
        VALID_ID_RE.test(docId) &&
        payload.uid === docId &&
        typeof payload.email === 'string' &&
        typeof payload.displayName === 'string' &&
        (payload.role === 'staff' || payload.role === 'parent' || payload.role === 'admin') &&
        (payload.role === 'admin' ||
          (typeof payload.schoolId === 'string' &&
            VALID_ID_RE.test(payload.schoolId) &&
            typeof payload.schoolName === 'string' &&
            payload.schoolName.length >= 1));
      if (!validDirPayload) return deny();
      if (isSuperAdmin) return allow();
      if (
        operation === 'create' &&
        uid === docId &&
        (payload.role === 'parent' ||
          (payload.role === 'staff' && (!payload.staffDivision || payload.staffDivision === 'teacher')))
      ) {
        return allow();
      }
      return deny();
    }
  }

  if (col === 'schools') {
    if (operation === 'delete') return deny();
    if (operation === 'get') return isAnyAdmin || hasSchoolAccess(docId) ? allow() : deny();
    if (operation === 'create' || operation === 'update') {
      return VALID_ID_RE.test(docId) && (isSuperOrSystem || hasDeptScope('operations')) ? allow() : deny();
    }
  }

  if (col === 'school_memberships') {
    if (operation === 'create') {
      if (isSuperOrSystem) return allow();
      const targetSch = String(payload.schoolId || '');
      if (isPrincipal(targetSch) && docId !== uid && payload.role !== 'principal') return allow();
      return deny();
    }
  }

  if (col === 'students') {
    const row = store.students[docId];
    if (operation === 'get' && row) {
      return isSuperOrSystem ||
        hasDeptScope('academics') ||
        hasDeptScope('operations') ||
        hasDeptScope('finance') ||
        isPrincipal(row.schoolId) ||
        isFinance(row.schoolId) ||
        isTeacherForClass(row.schoolId, row.classSection) ||
        hasActiveParentLink(docId, row.schoolId)
        ? allow()
        : deny();
    }
  }

  if (col === 'attendance') {
    const row = store.attendance[docId];
    if (operation === 'get' && row) {
      return isSuperOrSystem ||
        hasDeptScope('academics') ||
        hasDeptScope('operations') ||
        isPrincipal(row.schoolId) ||
        isTeacherForClass(row.schoolId, row.classSection) ||
        hasActiveParentLink(row.studentId, row.schoolId)
        ? allow()
        : deny();
    }
    if (operation === 'create' || operation === 'update') {
      const sch = String(payload.schoolId || row?.schoolId || '');
      const cls = String(payload.classSection || row?.classSection || '');
      return isSuperOrSystem || isTeacherForClass(sch, cls) ? allow() : deny();
    }
  }

  if (col === 'academic_records') {
    const row = store.academic_records[docId];
    if (operation === 'update' && row) {
      return isSuperOrSystem || isPrincipal(row.schoolId) || isTeacherForClass(row.schoolId, row.classSection)
        ? allow()
        : deny();
    }
  }

  if (col === 'fee_invoices') {
    const row = store.fee_invoices[docId];
    if (operation === 'get' && row) {
      return isSuperOrSystem ||
        hasDeptScope('finance') ||
        isPrincipal(row.schoolId) ||
        isFinance(row.schoolId) ||
        hasActiveParentLink(row.studentId, row.schoolId)
        ? allow()
        : deny();
    }
  }

  return deny();
}

// ============================================================================
// 3. FIRESTORE REST ADAPTER + MOCKED D1 DATABASE FOR SERVER & CLOUDFLARE WORKER
// ============================================================================
function toFirestoreRestFields(obj: Record<string, any>): Record<string, any> {
  const fields: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string') fields[k] = { stringValue: v };
    else if (typeof v === 'boolean') fields[k] = { booleanValue: v };
    else if (typeof v === 'number') fields[k] = { integerValue: String(v) };
    else if (Array.isArray(v)) {
      fields[k] = { arrayValue: { values: v.map((item) => ({ stringValue: String(item) })) } };
    }
  }
  return fields;
}

function decodeJwtClaimsUnverified(token: string): SimUserContext {
  try {
    const [, p] = token.split('.');
    const parsed = JSON.parse(Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf-8'));
    return {
      uid: parsed.sub || null,
      email: parsed.email,
      emailVerified: Boolean(parsed.email_verified),
      authTimeMs: (parsed.auth_time || parsed.iat || 0) * 1000,
    };
  } catch {
    return { uid: null, emailVerified: false };
  }
}

function createInMemoryWorkerD1(): D1Database {
  const students = [
    {
      id: 'std-1',
      school_id: 'sch-01',
      first_name: 'Liam',
      last_name: 'Davis',
      roll_number: 'ADM-101',
      grade: 'Grade 10',
      section: 'A',
      status: 'active',
    },
    {
      id: 'std-2',
      school_id: 'sch-01',
      first_name: 'Noah',
      last_name: 'Kiprop',
      roll_number: 'ADM-102',
      grade: 'Grade 9',
      section: 'A',
      status: 'active',
    },
    {
      id: 'std-sch02-1',
      school_id: 'sch-02',
      first_name: 'Jane',
      last_name: 'Wanjiku',
      roll_number: 'GH-201',
      grade: 'Grade 10',
      section: 'A',
      status: 'active',
    },
  ];
  const attendance = [
    { id: 'att-1', school_id: 'sch-01', student_id: 'std-1', date: '2026-12-09', status: 'present' },
    { id: 'att-2', school_id: 'sch-01', student_id: 'std-2', date: '2026-12-09', status: 'present' },
    { id: 'att-3', school_id: 'sch-02', student_id: 'std-sch02-1', date: '2026-12-09', status: 'absent' },
  ];
  const academics = [
    { id: 'acad-1', school_id: 'sch-01', student_id: 'std-1', gpa: 3.8, term: 'Term 3' },
    { id: 'acad-2', school_id: 'sch-01', student_id: 'std-2', gpa: 3.5, term: 'Term 3' },
    { id: 'acad-3', school_id: 'sch-02', student_id: 'std-sch02-1', gpa: 3.9, term: 'Term 3' },
  ];
  const feeInvoices = [
    { id: 'inv-1', school_id: 'sch-01', student_id: 'std-1', total_amount: 45000, paid_amount: 45000, balance: 0, status: 'paid' },
    { id: 'inv-2', school_id: 'sch-01', student_id: 'std-2', total_amount: 42000, paid_amount: 20000, balance: 22000, status: 'partial' },
    { id: 'inv-sch02-1', school_id: 'sch-02', student_id: 'std-sch02-1', total_amount: 50000, paid_amount: 10000, balance: 40000, status: 'partial' },
  ];
  const auditLogs: any[] = [];

  const runSql = (sql: string, params: any[]) => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (/INSERT INTO security_audit_logs/i.test(s)) {
      auditLogs.push({ id: params[0], school_id: params[1], event_type: params[2], severity: params[3] });
      return [];
    }
    if (/SELECT school_id.*FROM user_access_grants/i.test(s)) {
      return [];
    }
    if (/SELECT student_id, school_id FROM parent_student_links/i.test(s)) {
      return [];
    }
    if (/SELECT \* FROM students WHERE id = \?/i.test(s)) {
      return students.filter((r) => r.id === params[0]);
    }
    if (/SELECT \* FROM students WHERE school_id IN/i.test(s) && /AND grade = \? AND section = \?/i.test(s)) {
      const sec = params[params.length - 1];
      const grade = params[params.length - 2];
      const schs = params.slice(0, params.length - 2);
      return students.filter((r) => schs.includes(r.school_id) && r.grade === grade && r.section === sec);
    }
    if (/SELECT \* FROM students WHERE school_id IN/i.test(s)) {
      return students.filter((r) => params.includes(r.school_id));
    }
    if (/SELECT \* FROM students WHERE id IN/i.test(s)) {
      return students.filter((r) => params.includes(r.id));
    }
    if (/SELECT \* FROM students WHERE school_id = \?/i.test(s)) {
      return students.filter((r) => r.school_id === params[0]);
    }
    if (/SELECT \* FROM students/i.test(s)) {
      return students;
    }
    if (/SELECT id, school_id, grade, section FROM students WHERE id = \?/i.test(s)) {
      return students.filter((r) => r.id === params[0]);
    }
    if (/INSERT INTO attendance/i.test(s)) {
      return [];
    }
    if (/SELECT a\.\* FROM attendance a INNER JOIN students s/i.test(s)) {
      const sec = params[params.length - 1];
      const grade = params[params.length - 2];
      const schs = params.slice(0, params.length - 2);
      return attendance.filter((a) => {
        const st = students.find((x) => x.id === a.student_id);
        return st && schs.includes(a.school_id) && st.grade === grade && st.section === sec;
      });
    }
    if (/SELECT \* FROM attendance WHERE school_id IN/i.test(s)) {
      return attendance.filter((r) => params.includes(r.school_id));
    }
    if (/SELECT \* FROM attendance WHERE school_id = \?/i.test(s)) {
      return attendance.filter((r) => r.school_id === params[0]);
    }
    if (/SELECT \* FROM attendance WHERE student_id IN/i.test(s)) {
      return attendance.filter((r) => params.includes(r.student_id));
    }
    if (/SELECT \* FROM fee_invoices WHERE school_id IN/i.test(s)) {
      return feeInvoices.filter((r) => params.includes(r.school_id));
    }
    if (/SELECT \* FROM fee_invoices WHERE school_id = \?/i.test(s)) {
      return feeInvoices.filter((r) => r.school_id === params[0]);
    }
    if (/SELECT \* FROM fee_invoices WHERE student_id IN/i.test(s)) {
      return feeInvoices.filter((r) => params.includes(r.student_id));
    }
    if (/SELECT \* FROM fee_invoices/i.test(s)) {
      return feeInvoices;
    }
    if (/SELECT \* FROM academic_records WHERE school_id IN/i.test(s)) {
      return academics.filter((r) => params.includes(r.school_id));
    }
    if (/SELECT \* FROM academic_records WHERE school_id = \?/i.test(s)) {
      return academics.filter((r) => r.school_id === params[0]);
    }
    if (/SELECT \* FROM security_audit_logs WHERE school_id IN/i.test(s)) {
      return auditLogs.filter((r) => params.includes(r.school_id));
    }
    if (/SELECT \* FROM security_audit_logs/i.test(s)) {
      return auditLogs;
    }
    return [];
  };

  const makeStmt = (sql: string, bound: any[] = []): D1PreparedStatement => ({
    bind: (...values: any[]) => makeStmt(sql, values),
    first: async <T = unknown>() => (runSql(sql, bound)[0] as T) || null,
    run: async <T = unknown>() => ({ success: true, meta: { changes: 1 }, results: runSql(sql, bound) as T[] }),
    all: async <T = unknown>() => ({ success: true, meta: {}, results: runSql(sql, bound) as T[] }),
  });

  return {
    prepare: (q: string) => makeStmt(q),
    dump: async () => new ArrayBuffer(0),
    batch: async () => [],
    exec: async () => ({ count: 1, duration: 1 }),
  };
}

// ============================================================================
// 4. MAIN VERIFICATION RUNNER
// ============================================================================
async function main() {
  process.env.SHULE_SKIP_AUTO_LISTEN = '1';
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:1';
  const { createApp } = await import('../server');
  const {
    ROOT_ADMIN_EMAIL,
    ROOT_ADMIN_UID,
    loadFirebaseAdminRuntimeConfig,
    isAdminSdkIamError,
    provisionRootSuperAdmin,
  } = await import('../server/firebaseAdmin');
  const { default: worker } = await import('../cloudflare/worker');

  const results: Array<{ name: string; passed: boolean; detail: string }> = [];
  const check = (name: string, fn: () => void) => {
    try {
      fn();
      results.push({ name, passed: true, detail: 'OK' });
    } catch (e: any) {
      results.push({ name, passed: false, detail: e?.message || String(e) });
      throw e;
    }
  };
  const checkAsync = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      results.push({ name, passed: true, detail: 'OK' });
    } catch (e: any) {
      results.push({ name, passed: false, detail: e?.message || String(e) });
      throw e;
    }
  };

  // --------------------------------------------------------------------------
  // A. Static Invariant Verification of /firestore.rules
  // --------------------------------------------------------------------------
  const rulesText = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
  check('firestore.rules anchors Root Owner on succession_config.primarySuperAdminUid + verified email + revocation check', () => {
    assert(rulesText.includes('function isPrimaryRootOwner()'), 'Missing isPrimaryRootOwner');
    assert(rulesText.includes('primarySuperAdminUid == request.auth.uid'), 'Root owner must check primarySuperAdminUid == request.auth.uid');
    assert(rulesText.includes('primarySuperAdminEmail.lower() == request.auth.token.email.lower()'), 'Missing case-insensitive verified email match');
    assert(rulesText.includes('isVerifiedEmail()') && rulesText.includes('isNotRevokedUser()'), 'Missing verification/revocation check');
  });
  check('firestore.rules forbids self-modification & super_admin creation on /admins/{userId}', () => {
    const adminsBlock = rulesText.slice(rulesText.indexOf('match /admins/{userId}'), rulesText.indexOf('match /admin_revocations/{userId}'));
    assert(adminsBlock.includes('userId != request.auth.uid'), 'Missing self-modification guard on /admins');
    assert(adminsBlock.includes("incoming().adminLevel == 'system_admin' || incoming().adminLevel == 'department_admin'"), 'Missing super_admin restriction on /admins writes');
  });
  check('firestore.rules enforces immutable admin_audit_logs & preserves user_directory / users records', () => {
    const auditBlock = rulesText.slice(rulesText.indexOf('match /admin_audit_logs/{logId}'), rulesText.indexOf('match /user_directory/{userId}'));
    assert(auditBlock.includes('allow update, delete: if false;'), 'Audit logs must forbid update and delete');
    const dirBlock = rulesText.slice(rulesText.indexOf('match /user_directory/{userId}'), rulesText.indexOf('match /users/{userId}'));
    assert(dirBlock.includes('allow delete: if false;'), 'user_directory must forbid delete');
  });

  // --------------------------------------------------------------------------
  // B. Verify All 26 Adversarial Dirty Dozen Payloads
  // --------------------------------------------------------------------------
  const store = createInitialFirestoreStore();
  for (const tc of DIRTY_DOZEN_PAYLOADS) {
    check(`DirtyDozen #${tc.id}: ${tc.name}`, () => {
      const outcome = evalFirestoreRule(
        store,
        {
          uid: tc.actorUid,
          email: tc.actorEmail,
          emailVerified: tc.emailVerified !== false,
        },
        tc.operation,
        tc.path,
        tc.payload || {}
      );
      assert.strictEqual(outcome, tc.expected);
    });
  }

  // --------------------------------------------------------------------------
  // C. Setup Real Express Server + Cloudflare Worker + Ephemeral Firebase Certs
  // --------------------------------------------------------------------------
  const certBundle = generateEphemeralFirebaseCert();
  const cfg = loadFirebaseAdminRuntimeConfig();
  const projectId = cfg.projectId;
  const originalFetch = globalThis.fetch;

  const rootToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
    email: 'AdembaDickson@gmail.com', // mixed-case email normalization test
    email_verified: true,
  });
  const spoofedRootEmailToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'spoofed-uid-not-root',
    email: 'adembadickson@gmail.com',
    email_verified: true,
  });
  const ordinaryToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'ordinary-user-uid-002',
    email: 'ordinary.user@shule101.edu',
    email_verified: true,
  });
  const unverifiedAdminToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'unverified-admin-uid-003',
    email: 'adembadickson@gmail.com',
    email_verified: false,
  });
  const revokedAdminToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'revoked-admin-uid-004',
    email: 'former.admin@shule101.edu',
    email_verified: true,
    authTimeSec: Math.floor(Date.now() / 1000) - 300,
  });
  const principalToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'principal-sch01-uid-005',
    email: 'principal.sch01@shule101.edu',
    email_verified: true,
  });
  const financeToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'finance-sch01-uid',
    email: 'finance@shule101.edu',
    email_verified: true,
  });
  const teacherToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'teacher-mwangi-uid',
    email: 'teacher.mwangi@shule101.edu',
    email_verified: true,
  });
  const parentToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'parent-davis-uid',
    email: 'sarah.davis@guardian.com',
    email_verified: true,
  });
  const sysAdminToken = signFirebaseIdToken(certBundle, projectId, {
    uid: 'sys-admin-uid-006',
    email: 'sysadmin@shule101.edu',
    email_verified: true,
  });

  // Intercept Google Public Certs, JWKs & Firestore REST calls while allowing localhost Express traffic
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('http://127.0.0.1:')) {
      return originalFetch(input, init);
    }
    if (urlStr.startsWith('https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify({ [certBundle.kid]: certBundle.x509CertPem }), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=3600' },
      });
    }
    if (urlStr.startsWith('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')) {
      return new Response(JSON.stringify({ keys: [certBundle.jwk] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (urlStr.startsWith('https://firestore.googleapis.com/v1/')) {
      const headers = new Headers(init?.headers || {});
      const authHdr = headers.get('Authorization') || '';
      const bearer = authHdr.replace(/^Bearer\s+/i, '').trim();
      const claims = decodeJwtClaimsUnverified(bearer);

      const docsMarker = '/documents/';
      const runQueryMarker = '/documents:runQuery';
      if (urlStr.includes(runQueryMarker)) {
        const rows = Object.values(store.parent_student_links)
          .filter((l: any) => l.parentUid === claims.uid)
          .map((l: any) => ({ document: { fields: toFirestoreRestFields(l) } }));
        return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      const idx = urlStr.indexOf(docsMarker);
      const docPath = decodeURIComponent(urlStr.slice(idx + docsMarker.length));
      const [col, docId] = docPath.split('/');

      if (!claims.uid || !claims.emailVerified) {
        return new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), { status: 403 });
      }

      if (col === 'admin_revocations') {
        if (docId !== claims.uid) {
          return new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), { status: 403 });
        }
        const rev = store.admin_revocations[docId];
        if (!rev) return new Response(JSON.stringify({ error: { code: 404, status: 'NOT_FOUND' } }), { status: 404 });
        return new Response(
          JSON.stringify({
            fields: {
              uid: { stringValue: rev.uid },
              revokedAt: { timestampValue: new Date(rev.revokedAtMs).toISOString() },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }

      if (col === 'user_directory') {
        const entry = store.user_directory[docId];
        if (!entry) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        return new Response(JSON.stringify({ fields: toFirestoreRestFields(entry) }), { status: 200 });
      }

      if (col === 'admin_security' && docId === 'succession_config') {
        const succ = store.admin_security.succession_config;
        const isAllowed =
          succ && (succ.primarySuperAdminUid === claims.uid || store.admins[claims.uid]?.adminLevel === 'super_admin');
        if (!isAllowed) {
          return new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), { status: 403 });
        }
        return new Response(JSON.stringify({ fields: toFirestoreRestFields(succ) }), { status: 200 });
      }

      if (col === 'admins') {
        const adm = store.admins[docId];
        if (!adm) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        return new Response(JSON.stringify({ fields: toFirestoreRestFields(adm) }), { status: 200 });
      }

      if (col === 'school_memberships') {
        const mem = store.school_memberships[docId];
        if (!mem) return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
        return new Response(JSON.stringify({ fields: toFirestoreRestFields(mem) }), { status: 200 });
      }

      return new Response(JSON.stringify({ error: { code: 404 } }), { status: 404 });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const app = await createApp({ skipFrontend: true });
  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const workerEnv: WorkerEnv = {
    DB: createInMemoryWorkerD1(),
    FIREBASE_PROJECT_ID: projectId,
    FIRESTORE_DATABASE_ID: cfg.firestoreDatabaseId,
    ALLOWED_ORIGIN: '*',
  };

  const callExpress = async (method: string, routePath: string, token?: string, body?: any) => {
    const res = await originalFetch(`${baseUrl}${routePath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };

  const callWorker = async (method: string, routePath: string, token?: string, body?: any) => {
    const req = new Request(`https://worker.shule101.test${routePath}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await worker.fetch(req, workerEnv);
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };

  try {
    // ------------------------------------------------------------------------
    // SCENARIO 1: Root Super Admin (kFi7bEcoEzPsp2c9hwMTBIG58V42 / adembadickson@gmail.com)
    //             completely independent of any school
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 1: ${SEVEN_REQUIRED_SCENARIOS[0].title}`, async () => {
      const userCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'AdembaDickson@gmail.com',
        emailVerified: true,
      };
      // Assert no school_memberships or sch-01 coupling exists for root admin
      assert.strictEqual(store.school_memberships.kFi7bEcoEzPsp2c9hwMTBIG58V42, undefined);
      assert.strictEqual(store.user_directory.kFi7bEcoEzPsp2c9hwMTBIG58V42.schoolId, undefined);

      assert.strictEqual(evalFirestoreRule(store, userCtx, 'list', 'admins'), 'ALLOW');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'get', 'admin_security/succession_config'), 'ALLOW');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'get', 'admin_security/recovery_config'), 'ALLOW');
      assert.strictEqual(
        evalFirestoreRule(store, userCtx, 'create', 'user_directory/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
          displayName: 'Dickson Ademba',
          role: 'admin',
          staffDivision: 'admin',
          emailVerified: true,
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, userCtx, 'create', 'admin_audit_logs/log_root_1', {
          actorUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          actorEmail: 'adembadickson@gmail.com',
        }),
        'ALLOW'
      );

      const expCfg = await callExpress('GET', '/api/cloudflare/config', rootToken);
      assert.strictEqual(expCfg.status, 200);
      assert.strictEqual(expCfg.json.success, true);

      const wrkCtx = await callWorker('GET', '/api/portal/context', rootToken);
      assert.strictEqual(wrkCtx.status, 200);
      assert.strictEqual(wrkCtx.json.context.adminLevel, 'super_admin');
      assert.strictEqual(wrkCtx.json.context.portalRole, 'directorate');
      assert.strictEqual(wrkCtx.json.context.schoolId, undefined);

      // Spoofed UID with root email must still be refused by /api/admin/bootstrap-root
      const spoofBootRes = await callExpress('POST', '/api/admin/bootstrap-root', spoofedRootEmailToken);
      assert.strictEqual(spoofBootRes.status, 403);
    });

    // ------------------------------------------------------------------------
    // SCENARIO 2: Verified ordinary user without /admins doc
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 2: ${SEVEN_REQUIRED_SCENARIOS[1].title}`, async () => {
      const userCtx: SimUserContext = {
        uid: 'ordinary-user-uid-002',
        email: 'ordinary.user@shule101.edu',
        emailVerified: true,
      };
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'list', 'admins'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'get', 'admin_security/succession_config'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'list', 'admin_audit_logs'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'get', 'students/std-1'), 'PERMISSION_DENIED');

      const bootRes = await callExpress('POST', '/api/admin/bootstrap-root', ordinaryToken);
      assert.strictEqual(bootRes.status, 403);

      const cfgRes = await callExpress('GET', '/api/cloudflare/config', ordinaryToken);
      assert.strictEqual(cfgRes.status, 403);

      const wrkRes = await callWorker('GET', '/api/portal/students', ordinaryToken);
      assert.strictEqual(wrkRes.status, 403);
    });

    // ------------------------------------------------------------------------
    // SCENARIO 3: Unverified administrator account
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 3: ${SEVEN_REQUIRED_SCENARIOS[2].title}`, async () => {
      const userCtx: SimUserContext = {
        uid: 'unverified-admin-uid-003',
        email: 'adembadickson@gmail.com',
        emailVerified: false,
      };
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'list', 'admins'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'get', 'admin_security/recovery_config'), 'PERMISSION_DENIED');

      const expRes = await callExpress('GET', '/api/cloudflare/config', unverifiedAdminToken);
      assert.strictEqual(expRes.status, 401);

      const wrkRes = await callWorker('GET', '/api/portal/context', unverifiedAdminToken);
      assert.strictEqual(wrkRes.status, 401);
    });

    // ------------------------------------------------------------------------
    // SCENARIO 4: Revoked administrator (pre-existing token blocked immediately)
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 4: ${SEVEN_REQUIRED_SCENARIOS[3].title}`, async () => {
      const userCtx: SimUserContext = {
        uid: 'revoked-admin-uid-004',
        email: 'former.admin@shule101.edu',
        emailVerified: true,
        authTimeMs: Date.now() - 300_000,
      };
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'list', 'admins'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, userCtx, 'list', 'admin_audit_logs'), 'PERMISSION_DENIED');

      const expRes = await callExpress('GET', '/api/cloudflare/config', revokedAdminToken);
      assert.ok(expRes.status === 401 || expRes.status === 403, `Expected 401/403, got ${expRes.status}`);

      const wrkRes = await callWorker('GET', '/api/portal/students', revokedAdminToken);
      assert.ok(wrkRes.status === 401 || wrkRes.status === 403, `Expected 401/403, got ${wrkRes.status}`);

      // Historical data preserved
      assert.strictEqual(
        evalFirestoreRule(
          store,
          { uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42', email: 'adembadickson@gmail.com', emailVerified: true },
          'delete',
          'user_directory/revoked-admin-uid-004'
        ),
        'PERMISSION_DENIED'
      );
    });

    // ------------------------------------------------------------------------
    // SCENARIO 5: Active school admin / staff / parent isolation
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 5: ${SEVEN_REQUIRED_SCENARIOS[4].title}`, async () => {
      // Principal sch-01: views same-school students/academics, CANNOT mark attendance, CANNOT view sch-02 or /admins
      const prinCtx: SimUserContext = {
        uid: 'principal-sch01-uid-005',
        email: 'principal.sch01@shule101.edu',
        emailVerified: true,
      };
      assert.strictEqual(evalFirestoreRule(store, prinCtx, 'get', 'students/std-1'), 'ALLOW');
      assert.strictEqual(evalFirestoreRule(store, prinCtx, 'get', 'students/std-sch02-1'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, prinCtx, 'list', 'admins'), 'PERMISSION_DENIED');
      assert.strictEqual(
        evalFirestoreRule(store, prinCtx, 'create', 'attendance/att-new', {
          schoolId: 'sch-01',
          classSection: 'Grade 10-A',
        }),
        'PERMISSION_DENIED'
      );

      const pStudents = await callWorker('GET', '/api/portal/students', principalToken);
      assert.strictEqual(pStudents.status, 200);
      assert.ok(pStudents.json.students.every((s: any) => s.school_id === 'sch-01'));

      const pCross = await callWorker('GET', '/api/portal/students?schoolId=sch-02', principalToken);
      assert.strictEqual(pCross.status, 403);

      const pMarkAtt = await callWorker('POST', '/api/portal/attendance', principalToken, {
        studentId: 'std-1',
        status: 'absent',
      });
      assert.strictEqual(pMarkAtt.status, 403);

      // Finance sch-01: allowed own-school fees, blocked from sch-02
      const fOwn = await callWorker('GET', '/api/portal/fees', financeToken);
      assert.strictEqual(fOwn.status, 200);
      assert.ok(fOwn.json.invoices.every((inv: any) => inv.school_id === 'sch-01'));
      const fCross = await callWorker('GET', '/api/portal/fees?schoolId=sch-02', financeToken);
      assert.strictEqual(fCross.status, 403);

      // Teacher Grade 10-A: blocked from fees, allowed Grade 10-A attendance, blocked from Grade 9-A
      const tFees = await callWorker('GET', '/api/portal/fees', teacherToken);
      assert.strictEqual(tFees.status, 403);
      const tAttOwn = await callWorker('POST', '/api/portal/attendance', teacherToken, {
        studentId: 'std-1',
        date: '2026-12-09',
        status: 'present',
      });
      assert.strictEqual(tAttOwn.status, 200);
      const tAttCrossClass = await callWorker('POST', '/api/portal/attendance', teacherToken, {
        studentId: 'std-2',
        date: '2026-12-09',
        status: 'present',
      });
      assert.strictEqual(tAttCrossClass.status, 403);

      // Parent: allowed linked std-1, blocked from unlinked std-2
      const parOwn = await callWorker('GET', '/api/portal/students/std-1', parentToken);
      assert.strictEqual(parOwn.status, 200);
      const parIdor = await callWorker('GET', '/api/portal/students/std-2', parentToken);
      assert.strictEqual(parIdor.status, 403);
    });

    // ------------------------------------------------------------------------
    // SCENARIO 6: Admin attempting unauthorized promotion / self-modification
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 6: ${SEVEN_REQUIRED_SCENARIOS[5].title}`, async () => {
      const rootCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        emailVerified: true,
      };
      const sysCtx: SimUserContext = {
        uid: 'sys-admin-uid-006',
        email: 'sysadmin@shule101.edu',
        emailVerified: true,
      };

      // Self-modification blocked
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'update', 'admins/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          adminLevel: 'system_admin',
        }),
        'PERMISSION_DENIED'
      );
      // Granting super_admin via /admins blocked
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'admins/target-uid-9', {
          adminLevel: 'super_admin',
          grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          grantedByEmail: 'adembadickson@gmail.com',
        }),
        'PERMISSION_DENIED'
      );
      // System admin cannot promote others
      assert.strictEqual(
        evalFirestoreRule(store, sysCtx, 'create', 'admins/target-uid-9', {
          adminLevel: 'system_admin',
          grantedByUid: 'sys-admin-uid-006',
          grantedByEmail: 'sysadmin@shule101.edu',
        }),
        'PERMISSION_DENIED'
      );
      // Audit log tampering forbidden even for Super Admin
      assert.strictEqual(evalFirestoreRule(store, rootCtx, 'delete', 'admin_audit_logs/log-1'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, rootCtx, 'update', 'admin_audit_logs/log-1', { status: 'warning' }), 'PERMISSION_DENIED');

      // Backend /api/admin/admins/grant blocks system_admin & blocks super_admin target
      const sysGrantRes = await callExpress('POST', '/api/admin/admins/grant', sysAdminToken, {
        email: 'new@shule101.edu',
        adminLevel: 'system_admin',
      });
      assert.strictEqual(sysGrantRes.status, 403);

      const superEscalationRes = await callExpress('POST', '/api/admin/admins/grant', rootToken, {
        email: 'new@shule101.edu',
        adminLevel: 'super_admin',
      });
      assert.strictEqual(superEscalationRes.status, 403);
    });

    // ------------------------------------------------------------------------
    // SCENARIO 7: Root Super Admin registering another verified administrator & school
    // ------------------------------------------------------------------------
    await checkAsync(`Scenario 7: ${SEVEN_REQUIRED_SCENARIOS[6].title}`, async () => {
      const rootCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        emailVerified: true,
      };
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'admins/new-dept-admin-uid', {
          uid: 'new-dept-admin-uid',
          email: 'bursar.director@shule101.edu',
          displayName: 'Bursar Director',
          title: 'Department Administrator (finance)',
          adminLevel: 'department_admin',
          departmentScope: 'finance',
          grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          grantedByEmail: 'adembadickson@gmail.com',
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'schools/sch-03', {
          id: 'sch-03',
          name: 'Highland National School',
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'school_memberships/principal-sch03-uid', {
          uid: 'principal-sch03-uid',
          email: 'principal@highland.ac.ke',
          schoolId: 'sch-03',
          role: 'principal',
          status: 'active',
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'admin_audit_logs/adm_grant_007', {
          logId: 'adm_grant_007',
          eventType: 'ADMIN_GRANTED',
          severity: 'high',
          actorUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          actorEmail: 'adembadickson@gmail.com',
          targetResource: '/admins/new-dept-admin-uid',
          details: 'Granted department_admin clearance',
          status: 'success',
        }),
        'ALLOW'
      );
    });

    // ------------------------------------------------------------------------
    // D. Firebase Admin SDK Module Invariants & IAM Detection
    // ------------------------------------------------------------------------
    await checkAsync('server/firebaseAdmin enforces ROOT_ADMIN_EMAIL & ROOT_ADMIN_UID & IAM error classification', async () => {
      assert.strictEqual(ROOT_ADMIN_EMAIL, 'adembadickson@gmail.com');
      assert.strictEqual(ROOT_ADMIN_UID, 'kFi7bEcoEzPsp2c9hwMTBIG58V42');
      assert.strictEqual(isAdminSdkIamError({ code: '7', message: 'PERMISSION_DENIED' }), true);
      assert.strictEqual(isAdminSdkIamError({ code: 'auth/insufficient-permission' }), true);
      assert.strictEqual(isAdminSdkIamError(new Error('Normal error')), false);

      let rejectedNonRoot = false;
      try {
        await provisionRootSuperAdmin({
          callerUid: 'non-root-uid',
          callerEmail: 'someone.else@shule101.edu',
          source: 'api_bootstrap',
        });
      } catch (err: any) {
        rejectedNonRoot = String(err?.message || '').includes('403 Forbidden');
      }
      assert.strictEqual(rejectedNonRoot, true);
    });

    // ------------------------------------------------------------------------
    // E. Client-Side Google-Authenticated Initial Root Provisioning Rules
    // ------------------------------------------------------------------------
    await checkAsync('Client-side Google-authenticated Root Super Admin initial bootstrap rules enforce zero-trust invariants', async () => {
      const freshStore = createInitialFirestoreStore();
      delete freshStore.admins['kFi7bEcoEzPsp2c9hwMTBIG58V42'];
      delete freshStore.admin_security.succession_config;
      delete freshStore.user_directory['kFi7bEcoEzPsp2c9hwMTBIG58V42'];

      const verifiedRootCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        emailVerified: true,
      };
      const unverifiedRootCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        emailVerified: false,
      };
      const spoofedUidCtx: SimUserContext = {
        uid: 'spoofed-uid-xyz',
        email: 'adembadickson@gmail.com',
        emailVerified: true,
      };

      // Verified Google-authenticated root owner CAN atomically bootstrap initial docs
      assert.strictEqual(
        evalFirestoreRule(freshStore, verifiedRootCtx, 'create', 'admin_security/succession_config', {
          primarySuperAdminUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          primarySuperAdminEmail: 'adembadickson@gmail.com',
          successionEnabled: false,
          claimedViaSuccession: false,
          updatedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(freshStore, verifiedRootCtx, 'create', 'admins/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
          displayName: 'Dickson Ademba',
          title: 'Root Super Administrator',
          adminLevel: 'super_admin',
          departmentScope: 'all',
          grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          grantedByEmail: 'adembadickson@gmail.com',
          __withSuccessionConfig: true,
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(freshStore, verifiedRootCtx, 'create', 'user_directory/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
          displayName: 'Dickson Ademba',
          role: 'admin',
          staffDivision: 'admin',
          emailVerified: true,
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(freshStore, verifiedRootCtx, 'create', 'admin_audit_logs/root_google_1', {
          logId: 'root_google_1',
          eventType: 'ROOT_SUPER_ADMIN_PROVISIONED',
          severity: 'critical',
          actorUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          actorEmail: 'adembadickson@gmail.com',
          targetResource: '/admins/kFi7bEcoEzPsp2c9hwMTBIG58V42',
          details: 'Initial root bootstrap via verified Google session',
          status: 'success',
        }),
        'ALLOW'
      );

      // Unverified email or mismatched UID CANNOT bootstrap initial root
      assert.strictEqual(
        evalFirestoreRule(freshStore, unverifiedRootCtx, 'create', 'admins/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
          adminLevel: 'super_admin',
          grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          grantedByEmail: 'adembadickson@gmail.com',
          __withSuccessionConfig: true,
        }),
        'PERMISSION_DENIED'
      );
      assert.strictEqual(
        evalFirestoreRule(freshStore, spoofedUidCtx, 'create', 'admins/spoofed-uid-xyz', {
          uid: 'spoofed-uid-xyz',
          email: 'adembadickson@gmail.com',
          adminLevel: 'super_admin',
          grantedByUid: 'spoofed-uid-xyz',
          grantedByEmail: 'adembadickson@gmail.com',
          __withSuccessionConfig: true,
        }),
        'PERMISSION_DENIED'
      );

      // Once succession transfers leadership to another UID, original root UID cannot re-bootstrap or read recovery_config
      freshStore.admin_security.succession_config = {
        primarySuperAdminUid: 'successor-uid-999',
        primarySuperAdminEmail: 'successor@shule101.edu',
        successionEnabled: false,
        claimedViaSuccession: true,
      };
      assert.strictEqual(
        evalFirestoreRule(freshStore, verifiedRootCtx, 'create', 'admins/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
          adminLevel: 'super_admin',
          grantedByUid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          grantedByEmail: 'adembadickson@gmail.com',
          __withSuccessionConfig: true,
        }),
        'PERMISSION_DENIED'
      );
      assert.strictEqual(
        evalFirestoreRule(freshStore, verifiedRootCtx, 'get', 'admin_security/recovery_config'),
        'PERMISSION_DENIED'
      );

      // Regression: Legacy /user_directory/{uid} without accountStatus + pre-UID-anchored succession_config
      // must NOT block verified Google Root Super Admin from reading admin_security/recovery_config
      const legacyStore = createInitialFirestoreStore();
      legacyStore.user_directory['kFi7bEcoEzPsp2c9hwMTBIG58V42'] = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        displayName: 'Dickson Ademba',
        role: 'staff',
        staffDivision: 'principal',
        schoolId: 'sch-01',
        schoolName: 'Shule 101 Academy',
        emailVerified: true,
        // intentionally omitting accountStatus to reproduce legacy doc bug
      };
      legacyStore.admin_security.succession_config = {
        primarySuperAdminUid: 'root-super-uid-001',
        primarySuperAdminEmail: 'adembadickson@gmail.com',
        successionEnabled: false,
        claimedViaSuccession: false,
      };
      assert.strictEqual(
        evalFirestoreRule(legacyStore, verifiedRootCtx, 'get', 'admin_security/recovery_config'),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(legacyStore, verifiedRootCtx, 'update', 'user_directory/kFi7bEcoEzPsp2c9hwMTBIG58V42', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
          displayName: 'Dickson Ademba',
          role: 'admin',
          staffDivision: 'admin',
          emailVerified: true,
          accountStatus: 'active',
        }),
        'ALLOW'
      );
    });

    // ------------------------------------------------------------------------
    // F. Admin Username/Password Credential Rules & RFC 6238 TOTP 2FA Security
    // ------------------------------------------------------------------------
    await checkAsync('Admin username mapping rules & owner-only portal_credentials rules enforce strict isolation', async () => {
      const rootCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        emailVerified: true,
      };
      const sysCtx: SimUserContext = {
        uid: 'sys-admin-uid-006',
        email: 'sysadmin@shule101.edu',
        emailVerified: true,
      };
      const ordCtx: SimUserContext = {
        uid: 'ordinary-user-uid-002',
        email: 'ordinary.user@shule101.edu',
        emailVerified: true,
      };
      const usernameHash = crypto.createHash('sha256').update('dickson.ademba').digest('hex');

      // Enumeration / list denied; invalid non-64-hex doc IDs denied
      assert.strictEqual(evalFirestoreRule(store, rootCtx, 'list', 'admin_usernames'), 'PERMISSION_DENIED');
      assert.strictEqual(evalFirestoreRule(store, rootCtx, 'get', 'admin_usernames/not-a-sha256-hash'), 'PERMISSION_DENIED');

      // Ordinary non-admin cannot register a username mapping or portal credentials
      assert.strictEqual(
        evalFirestoreRule(store, ordCtx, 'create', `admin_usernames/${usernameHash}`, {
          usernameHash,
          uid: 'ordinary-user-uid-002',
          email: 'ordinary.user@shule101.edu',
        }),
        'PERMISSION_DENIED'
      );
      assert.strictEqual(
        evalFirestoreRule(store, ordCtx, 'create', 'users/ordinary-user-uid-002/private/portal_credentials', {
          uid: 'ordinary-user-uid-002',
          username: 'ordinary.user',
          usernameHash,
          email: 'ordinary.user@shule101.edu',
        }),
        'PERMISSION_DENIED'
      );

      // Verified Root Admin can create their own username mapping & owner-only portal_credentials
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', `admin_usernames/${usernameHash}`, {
          usernameHash,
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          email: 'adembadickson@gmail.com',
        }),
        'ALLOW'
      );
      store.admin_usernames[usernameHash] = {
        usernameHash,
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
      };
      assert.strictEqual(evalFirestoreRule(store, ordCtx, 'get', `admin_usernames/${usernameHash}`), 'ALLOW');

      // Other admins cannot overwrite/delete someone else's username mapping or read someone else's portal_credentials
      assert.strictEqual(
        evalFirestoreRule(store, sysCtx, 'update', `admin_usernames/${usernameHash}`, {
          usernameHash,
          uid: 'sys-admin-uid-006',
          email: 'sysadmin@shule101.edu',
        }),
        'PERMISSION_DENIED'
      );
      assert.strictEqual(evalFirestoreRule(store, sysCtx, 'delete', `admin_usernames/${usernameHash}`), 'PERMISSION_DENIED');
      assert.strictEqual(
        evalFirestoreRule(store, sysCtx, 'get', 'users/kFi7bEcoEzPsp2c9hwMTBIG58V42/private/portal_credentials'),
        'PERMISSION_DENIED'
      );
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'users/kFi7bEcoEzPsp2c9hwMTBIG58V42/private/portal_credentials', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          username: 'dickson.ademba',
          usernameHash,
          email: 'adembadickson@gmail.com',
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'get', 'users/kFi7bEcoEzPsp2c9hwMTBIG58V42/private/portal_credentials'),
        'ALLOW'
      );
    });

    await checkAsync('RFC 6238 TOTP crypto, local QR SVG generation, private/totp isolation, & decommissioned OTP routes', async () => {
      // 1. RFC 6238 SHA-1 known test vector: ASCII "12345678901234567890" -> Base32 "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"
      const rfcVectorSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
      const rfcVectorCode = await computeTotpForCounter(rfcVectorSecret, 1); // T = 59s -> counter 1 -> 94287082 mod 10^6
      assert.strictEqual(rfcVectorCode, '287082');

      // 2. Random Base32 generation, normalization, grouped display, and clock-skew verification window
      const generatedSecret = generateTotpSecretBase32(20);
      assert.match(generatedSecret, /^[A-Z2-7]{32}$/);
      const grouped = formatTotpSecretGrouped(generatedSecret);
      assert.strictEqual(normalizeTotpSecretBase32(grouped.toLowerCase()), generatedSecret);

      const baseTimeMs = 1_765_958_400_000; // exact 30s boundary
      const baseCounter = Math.floor(baseTimeMs / 1000 / 30);
      const currentCode = await computeTotpForCounter(generatedSecret, baseCounter);
      assert.match(currentCode, /^\d{6}$/);
      assert.strictEqual(await verifyTotpCode(generatedSecret, currentCode, 1, baseTimeMs), true);
      assert.strictEqual(await verifyTotpCode(generatedSecret, currentCode, 1, baseTimeMs + 30_000), true);
      assert.strictEqual(await verifyTotpCode(generatedSecret, currentCode, 1, baseTimeMs + 90_000), false);
      const wrongCode = currentCode === '000000' ? '111111' : '000000';
      assert.strictEqual(await verifyTotpCode(generatedSecret, wrongCode, 1, baseTimeMs), false);
      assert.strictEqual(await verifyTotpCode(generatedSecret, '12345', 1, baseTimeMs), false);

      // 3. otpauth:// URI formatting & ISO/IEC 18004 local SVG QR matrix rendering
      const otpAuthUri = buildTotpOtpAuthUri({
        issuer: TOTP_ISSUER_NAME,
        accountEmail: 'adembadickson@gmail.com',
        secretBase32: generatedSecret,
      });
      assert.ok(otpAuthUri.startsWith('otpauth://totp/'));
      assert.ok(otpAuthUri.includes(`secret=${generatedSecret}`));
      assert.ok(otpAuthUri.includes('issuer=Shule%20101%20Admin'));
      assert.ok(otpAuthUri.includes('algorithm=SHA1&digits=6&period=30'));

      const qrMatrix = generateQrMatrix(otpAuthUri);
      assert.ok(qrMatrix.version >= 1 && qrMatrix.version <= 10);
      assert.strictEqual(qrMatrix.size, 17 + 4 * qrMatrix.version);
      assert.strictEqual(qrMatrix.modules.length, qrMatrix.size);
      const qrPath = buildQrSvgPath(qrMatrix);
      assert.ok(qrPath.length > 100 && qrPath.startsWith('M'));

      // 4. Owner-only Firestore rule isolation for /users/{uid}/private/totp
      const rootCtx: SimUserContext = {
        uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
        email: 'adembadickson@gmail.com',
        emailVerified: true,
      };
      const sysCtx: SimUserContext = {
        uid: 'sys-admin-uid-006',
        email: 'sysadmin@shule101.edu',
        emailVerified: true,
      };
      const ordCtx: SimUserContext = {
        uid: 'ordinary-user-uid-002',
        email: 'ordinary.user@shule101.edu',
        emailVerified: true,
      };
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'create', 'users/kFi7bEcoEzPsp2c9hwMTBIG58V42/private/totp', {
          uid: 'kFi7bEcoEzPsp2c9hwMTBIG58V42',
          secretBase32: generatedSecret,
          enabled: true,
          failedAttempts: 0,
        }),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, rootCtx, 'get', 'users/kFi7bEcoEzPsp2c9hwMTBIG58V42/private/totp'),
        'ALLOW'
      );
      assert.strictEqual(
        evalFirestoreRule(store, sysCtx, 'get', 'users/kFi7bEcoEzPsp2c9hwMTBIG58V42/private/totp'),
        'PERMISSION_DENIED'
      );
      assert.strictEqual(
        evalFirestoreRule(store, ordCtx, 'create', 'users/ordinary-user-uid-002/private/totp', {
          uid: 'ordinary-user-uid-002',
          secretBase32: generatedSecret,
          enabled: true,
          failedAttempts: 0,
        }),
        'PERMISSION_DENIED'
      );

      // 5. Removed legacy Email OTP endpoints must stay disabled (404) on both Express and Cloudflare Worker
      assert.strictEqual((await callExpress('POST', '/api/admin/otp/send', rootToken)).status, 404);
      assert.strictEqual((await callExpress('POST', '/api/admin/otp/verify', rootToken, { code: '123456' })).status, 404);
      assert.strictEqual((await callWorker('POST', '/api/admin/otp/send', rootToken)).status, 404);
      assert.strictEqual((await callWorker('POST', '/api/admin/otp/verify', rootToken, { code: '123456' })).status, 404);
    });
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\nSecurity Verification Passed: ${results.length}/${results.length} checks succeeded.`);
  console.log(
    `Verified Scenarios: 1..7 + All ${DIRTY_DOZEN_PAYLOADS.length} DirtyDozen payloads + Express + Worker + RFC 6238 TOTP + Google Root Bootstrap + Admin SDK invariants.`
  );
}

main().catch((err) => {
  console.error('\nSECURITY VERIFICATION FAILED:', err);
  process.exit(1);
});
