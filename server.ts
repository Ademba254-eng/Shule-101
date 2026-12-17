import express, { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import {
  provisionRootSuperAdmin,
  grantAdminViaAdminSdk,
  revokeAdminViaAdminSdk,
  getFirebaseAdminClients,
  isAdminSdkIamError,
} from './server/firebaseAdmin';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = fs.existsSync(path.resolve(__dirname, 'cloudflare', 'schema.sql'))
  ? __dirname
  : process.cwd();

const CONFIG_FILE_PATH = path.resolve(PROJECT_ROOT, '.cloudflare-config.json');
const ROOT_ADMIN_EMAIL = 'adembadickson@gmail.com';
const ROOT_ADMIN_UID = 'kFi7bEcoEzPsp2c9hwMTBIG58V42';

type ServerAdminLevel = 'super_admin' | 'system_admin' | 'department_admin';
type ServerPortalRole = 'directorate' | 'principal' | 'finance' | 'teacher' | 'parent';

interface VerifiedAdminContext {
  uid: string;
  email: string;
  adminLevel: ServerAdminLevel;
  departmentScope?: string;
  authTimeMs: number;
}

interface ServerPrincipalContext {
  uid: string;
  email: string;
  isAdmin: boolean;
  adminLevel?: ServerAdminLevel;
  departmentScope?: string;
  portalRole: ServerPortalRole;
  schoolId?: string;
  authorizedSchoolIds: string[];
  assignedClass?: string;
  linkedStudentIds: string[];
  authTimeMs: number;
}

interface CachedFirebaseCerts {
  certs: Record<string, string>;
  expiresAtMs: number;
}

let cachedFirebaseCerts: CachedFirebaseCerts | null = null;
const recoveryAttemptWindows = new Map<string, { timestamps: number[]; lockedUntilMs: number }>();

const MAX_RATE_LIMIT_ENTRIES = 1000;
const VALID_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
const VALID_CLOUDFLARE_ID_REGEX = /^[a-fA-F0-9_-]{8,64}$/;

function isPrivateOrBlockedHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === 'metadata'
  ) {
    return true;
  }

  // IPv4 checks
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }

  // IPv6 loopback / link-local / ULA / IPv4-mapped checks
  if (host.includes(':')) {
    if (
      host === '::' ||
      host === '::1' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.includes('::ffff:')
    ) {
      return true;
    }
  }

  return false;
}

function validateSafeWorkerUrl(rawUrl: string): string {
  const normalized = normalizeWorkerUrl(rawUrl);
  if (!normalized) return '';
  if (normalized.length > 500) {
    throw new Error('Worker URL exceeds maximum allowed length (500 characters).');
  }
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    throw new Error('Invalid Worker URL format.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Worker URL must not contain embedded credentials.');
  }
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && parsed.protocol !== 'https:') {
    throw new Error('Production Cloudflare Worker URL must use HTTPS.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Worker URL must use HTTPS or HTTP.');
  }
  const hostLower = parsed.hostname.toLowerCase();
  const isDevLocalWrangler = !isProd && (hostLower === 'localhost' || hostLower === '127.0.0.1');
  if (!isDevLocalWrangler && isPrivateOrBlockedHost(hostLower)) {
    throw new Error('Worker URL cannot target loopback, private network, or metadata addresses.');
  }
  return parsed.toString().replace(/\/+$/, '');
}

function buildWorkerBearerToken(config: CloudflareConfig, workerUrl: string, firebaseIdToken?: unknown): string {
  if (config.apiToken) return config.apiToken;
  if (process.env.API_SECRET) return process.env.API_SECRET.trim();
  if (workerUrl.startsWith('https://') && typeof firebaseIdToken === 'string' && firebaseIdToken) {
    return firebaseIdToken;
  }
  return '';
}

function stripSqlComments(sql: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (!inDouble && ch === "'" && sql[i - 1] !== '\\') {
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (!inSingle && ch === '"' && sql[i - 1] !== '\\') {
      inDouble = !inDouble;
      out += ch;
      continue;
    }
    if (!inSingle && !inDouble) {
      if (ch === '-' && next === '-') {
        while (i < sql.length && sql[i] !== '\n') i++;
        out += ' ';
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i++;
        i++;
        out += ' ';
        continue;
      }
    }
    out += ch;
  }
  return out.trim();
}

function hasMultipleSqlStatements(sql: string): boolean {
  const withoutTrailingSemi = sql.replace(/;+\s*$/, '');
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < withoutTrailingSemi.length; i++) {
    const ch = withoutTrailingSemi[i];
    if (!inDouble && ch === "'" && withoutTrailingSemi[i - 1] !== '\\') {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && ch === '"' && withoutTrailingSemi[i - 1] !== '\\') {
      inDouble = !inDouble;
      continue;
    }
    if (!inSingle && !inDouble && ch === ';') {
      return true;
    }
  }
  return false;
}

function analyzeSqlQuerySafety(rawSql: string): {
  trimmed: string;
  isDestructive: boolean;
  isMultiStatement: boolean;
  isReadOnly: boolean;
} {
  const trimmed = rawSql.trim();
  const commentFree = stripSqlComments(trimmed);
  const isMultiStatement = hasMultipleSqlStatements(commentFree);
  const isDestructive = /\b(DROP|TRUNCATE|ATTACH|DETACH|VACUUM)\b/i.test(commentFree);
  const startsReadOnly = /^(SELECT|WITH|EXPLAIN|PRAGMA\s+TABLE_INFO)\b/i.test(commentFree);
  const containsWriteKeyword = /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|CREATE|DROP|TRUNCATE|ATTACH|DETACH|VACUUM)\b/i.test(
    commentFree
  );
  const isDisallowedPragma = /\bPRAGMA\b(?!\s+TABLE_INFO\b)/i.test(commentFree);
  const isReadOnly = startsReadOnly && !isMultiStatement && !containsWriteKeyword && !isDisallowedPragma;
  return { trimmed, isDestructive, isMultiStatement, isReadOnly };
}

let cachedFirebaseRuntimeConfig: { projectId: string; firestoreDatabaseId: string } | null = null;

function loadFirebaseRuntimeConfig(): { projectId: string; firestoreDatabaseId: string } {
  if (cachedFirebaseRuntimeConfig) {
    return cachedFirebaseRuntimeConfig;
  }
  const fallback = {
    projectId: process.env.FIREBASE_PROJECT_ID || 'utilitarian-buckeye-tg33w',
    firestoreDatabaseId:
      process.env.FIRESTORE_DATABASE_ID || 'ai-studio-schoolmanagement-1c8a302b-a547-48e3-b287-841011073173',
  };
  try {
    const cfgPath = path.resolve(PROJECT_ROOT, 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      cachedFirebaseRuntimeConfig = {
        projectId: parsed.projectId || fallback.projectId,
        firestoreDatabaseId: parsed.firestoreDatabaseId || fallback.firestoreDatabaseId,
      };
      return cachedFirebaseRuntimeConfig;
    }
  } catch {
    // Use fallback config
  }
  cachedFirebaseRuntimeConfig = fallback;
  return cachedFirebaseRuntimeConfig;
}

function base64UrlToBuffer(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  return Buffer.from(padded, 'base64');
}

async function getGoogleSecureTokenCerts(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && cachedFirebaseCerts && Date.now() < cachedFirebaseCerts.expiresAtMs) {
    return cachedFirebaseCerts.certs;
  }
  const certUrl = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
  const res = await fetch(certUrl);
  if (!res.ok) {
    throw new Error(`Unable to fetch Google public certificates (HTTP ${res.status})`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cc = res.headers.get('cache-control') || '';
  const maxAgeMatch = cc.match(/max-age=(\d+)/i);
  const maxAgeMs = maxAgeMatch ? parseInt(maxAgeMatch[1], 10) * 1000 : 3600_000;
  cachedFirebaseCerts = {
    certs,
    expiresAtMs: Date.now() + Math.max(60_000, maxAgeMs),
  };
  return certs;
}

async function verifyFirebaseIdToken(idToken: string): Promise<{
  uid: string;
  email: string;
  authTimeMs: number;
}> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Bearer token');
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(base64UrlToBuffer(headerB64).toString('utf-8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlToBuffer(payloadB64).toString('utf-8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email?: string;
    email_verified?: boolean;
  };

  const { projectId } = loadFirebaseRuntimeConfig();
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm or missing key ID');
  }

  let certs = await getGoogleSecureTokenCerts(false);
  if (!certs[header.kid]) {
    certs = await getGoogleSecureTokenCerts(true);
  }
  const pemCert = certs[header.kid];
  if (!pemCert) {
    throw new Error('Token signing key not recognized');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const isSignatureValid = verifier.verify(pemCert, base64UrlToBuffer(signatureB64));
  if (!isSignatureValid) {
    throw new Error('Invalid Firebase ID token signature');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Token audience mismatch');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Token issuer mismatch');
  }
  if (
    !payload.sub ||
    typeof payload.sub !== 'string' ||
    !VALID_UID_REGEX.test(payload.sub)
  ) {
    throw new Error('Invalid token subject');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Token issued-at timestamp invalid');
  }
  if (!payload.email_verified || !payload.email) {
    throw new Error('Verified email address required');
  }

  const authTimeSec = typeof payload.auth_time === 'number' ? payload.auth_time : payload.iat;
  return {
    uid: payload.sub,
    email: payload.email.trim().toLowerCase(),
    authTimeMs: authTimeSec * 1000,
  };
}

async function fetchFirestoreDocument(
  docPath: string,
  idToken: string
): Promise<{ exists: boolean; fields?: Record<string, any> }> {
  const { projectId, firestoreDatabaseId } = loadFirebaseRuntimeConfig();
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents/${docPath}`;

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json',
    },
  });

  if (res.status === 404) {
    return { exists: false };
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Firestore check failed (${res.status}): ${errText.slice(0, 140)}`);
  }
  const data = (await res.json()) as { fields?: Record<string, any> };
  return { exists: true, fields: data.fields || {} };
}

async function queryFirestoreParentLinksServer(
  parentUid: string,
  idToken: string
): Promise<Array<{ studentId: string; schoolId: string }>> {
  try {
    const { projectId, firestoreDatabaseId } = loadFirebaseRuntimeConfig();
    const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(firestoreDatabaseId)}/documents:runQuery`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${idToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        structuredQuery: {
          from: [{ collectionId: 'parent_student_links' }],
          where: {
            fieldFilter: {
              field: { fieldPath: 'parentUid' },
              op: 'EQUAL',
              value: { stringValue: parentUid },
            },
          },
          limit: 20,
        },
      }),
    });
    if (!res.ok) return [];
    const rows = (await res.json()) as Array<{ document?: { fields?: Record<string, any> } }>;
    const out: Array<{ studentId: string; schoolId: string }> = [];
    for (const r of rows || []) {
      const f = r.document?.fields;
      if (!f) continue;
      if (f.status?.stringValue === 'active' && f.studentId?.stringValue && f.schoolId?.stringValue) {
        out.push({
          studentId: f.studentId.stringValue,
          schoolId: f.schoolId.stringValue,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

let adminSdkFirestoreSkipUntilMs = 0;

async function resolvePrincipalFromRequest(
  req: Request,
  res: Response
): Promise<{ principal: ServerPrincipalContext; idToken: string } | null> {
  const authHeader = String(req.headers.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    res.status(401).json({
      success: false,
      error: '401 Unauthorized: Missing verified Firebase Bearer token.',
    });
    return null;
  }

  const idToken = match[1].trim();
  let claims: { uid: string; email: string; authTimeMs: number };
  try {
    claims = await verifyFirebaseIdToken(idToken);
  } catch (err: any) {
    res.status(401).json({
      success: false,
      error: `401 Unauthorized: ${err?.message || 'Invalid Firebase ID token'}`,
    });
    return null;
  }

  // Resolve Admin SDK Firestore read if IAM is granted; fall back cleanly to caller's verified Firestore REST token
  let succSnapFields: Record<string, any> | undefined;
  let hasSuccessionDoc = false;
  let adminSdkAvailable = false;

  if (Date.now() >= adminSdkFirestoreSkipUntilMs) {
    try {
      const { adminDb } = getFirebaseAdminClients();
      const succAdminSnap = await Promise.race([
        adminDb.doc('admin_security/succession_config').get(),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Admin SDK Firestore probe timeout')), 2500)
        ),
      ]);
      adminSdkAvailable = true;
      hasSuccessionDoc = succAdminSnap.exists;
      if (succAdminSnap.exists) {
        const d = succAdminSnap.data() || {};
        succSnapFields = {
          primarySuperAdminUid: { stringValue: String(d.primarySuperAdminUid || '') },
          primarySuperAdminEmail: { stringValue: String(d.primarySuperAdminEmail || '') },
        };
      }
    } catch (err) {
      if (!isAdminSdkIamError(err)) {
        adminSdkAvailable = false;
      }
      adminSdkFirestoreSkipUntilMs = Date.now() + 5 * 60_000;
    }
  }

  if (!adminSdkAvailable) {
    try {
      const succDoc = await fetchFirestoreDocument('admin_security/succession_config', idToken);
      hasSuccessionDoc = succDoc.exists;
      succSnapFields = succDoc.fields;
    } catch {
      // Non-super-admins receive 403 on succession_config
    }
  }

  const primarySuperAdminUid = succSnapFields?.primarySuperAdminUid?.stringValue?.trim() || '';
  const primarySuperAdminEmail =
    succSnapFields?.primarySuperAdminEmail?.stringValue?.trim().toLowerCase() || '';

  const isPrimaryOwner = Boolean(
    hasSuccessionDoc &&
      primarySuperAdminUid &&
      claims.uid === primarySuperAdminUid &&
      (!primarySuperAdminEmail || claims.email === primarySuperAdminEmail)
  );

  // Fail-closed immediate session & directory revocation check via /admin_revocations/{uid} & /user_directory/{uid}
  if (adminSdkAvailable) {
    try {
      const { adminDb } = getFirebaseAdminClients();
      const [revAdminSnap, dirAdminSnap] = await Promise.all([
        adminDb.doc(`admin_revocations/${claims.uid}`).get(),
        adminDb.doc(`user_directory/${claims.uid}`).get(),
      ]);
      if (revAdminSnap.exists) {
        const revTs = revAdminSnap.data()?.revokedAt;
        const revokedAtMs =
          revTs && typeof revTs.toMillis === 'function' ? revTs.toMillis() : Number.MAX_SAFE_INTEGER;
        if (claims.authTimeMs < revokedAtMs) {
          res.status(401).json({
            success: false,
            error: '401 Session Revoked: Credentials were revoked after this sign-in.',
          });
          return null;
        }
      }
      if (dirAdminSnap.exists && dirAdminSnap.data()?.accountStatus === 'revoked') {
        res.status(403).json({
          success: false,
          error: '403 Forbidden: Account status is revoked.',
        });
        return null;
      }
    } catch (revErr: any) {
      res.status(503).json({
        success: false,
        error: `503 Service Unavailable: Unable to verify revocation status (${revErr?.message || 'error'}).`,
      });
      return null;
    }
  } else {
    let revDoc: { exists: boolean; fields?: Record<string, any> };
    try {
      revDoc = await fetchFirestoreDocument(`admin_revocations/${claims.uid}`, idToken);
    } catch (revErr: any) {
      res.status(503).json({
        success: false,
        error: `503 Service Unavailable: Unable to verify revocation status (${revErr?.message || 'error'}).`,
      });
      return null;
    }
    const revokedAtIso = revDoc.fields?.revokedAt?.timestampValue;
    if (revDoc.exists && revokedAtIso) {
      const revokedAtMs = Date.parse(revokedAtIso);
      if (!Number.isNaN(revokedAtMs) && claims.authTimeMs < revokedAtMs) {
        res.status(401).json({
          success: false,
          error: '401 Session Revoked: Credentials were revoked after this sign-in.',
        });
        return null;
      }
    }

    try {
      const dirDoc = await fetchFirestoreDocument(`user_directory/${claims.uid}`, idToken);
      if (dirDoc.exists && dirDoc.fields?.accountStatus?.stringValue === 'revoked') {
        res.status(403).json({
          success: false,
          error: '403 Forbidden: Account status is revoked.',
        });
        return null;
      }
    } catch {
      // Directory doc optional for legacy records
    }
  }

  // Check Directorate admin registry by authoritative UID (/admins/{uid})
  let adminDoc: { exists: boolean; fields?: Record<string, any> } = { exists: false };
  if (adminSdkAvailable) {
    try {
      const { adminDb } = getFirebaseAdminClients();
      const snap = await adminDb.doc(`admins/${claims.uid}`).get();
      if (snap.exists) {
        const d = snap.data() || {};
        adminDoc = {
          exists: true,
          fields: {
            adminLevel: { stringValue: String(d.adminLevel || 'department_admin') },
            departmentScope: { stringValue: String(d.departmentScope || 'operations') },
          },
        };
      }
    } catch {
      // Fallback below if needed
    }
  } else {
    try {
      adminDoc = await fetchFirestoreDocument(`admins/${claims.uid}`, idToken);
    } catch {
      // Non-admin accounts receive 403 on /admins/{uid}
    }
  }

  if (isPrimaryOwner || adminDoc.exists) {
    const rawLevel = adminDoc.fields?.adminLevel?.stringValue;
    const isEffectiveSuperAdmin =
      isPrimaryOwner || (rawLevel === 'super_admin' && (!hasSuccessionDoc || primarySuperAdminUid === claims.uid));
    const adminLevel: ServerAdminLevel = isEffectiveSuperAdmin
      ? 'super_admin'
      : rawLevel === 'system_admin' || rawLevel === 'department_admin'
      ? rawLevel
      : 'department_admin';
    const departmentScope = isEffectiveSuperAdmin
      ? 'all'
      : adminDoc.fields?.departmentScope?.stringValue || (adminLevel === 'system_admin' ? 'all' : 'operations');

    return {
      idToken,
      principal: {
        uid: claims.uid,
        email: claims.email,
        isAdmin: true,
        adminLevel,
        departmentScope,
        portalRole: 'directorate',
        authorizedSchoolIds: [],
        linkedStudentIds: [],
        authTimeMs: claims.authTimeMs,
      },
    };
  }

  // Non-admin School Membership resolution: Firestore /school_memberships/{uid} -> D1 user_access_grants
  let portalRole: ServerPortalRole | undefined;
  let schoolId: string | undefined;
  let authorizedSchoolIds: string[] = [];
  let assignedClass: string | undefined;

  try {
    const memberDoc = await fetchFirestoreDocument(`school_memberships/${claims.uid}`, idToken);
    if (memberDoc.exists && memberDoc.fields) {
      if (memberDoc.fields.status?.stringValue === 'revoked') {
        res.status(403).json({
          success: false,
          error: '403 Forbidden: School membership has been revoked.',
        });
        return null;
      }
      const mRole = memberDoc.fields.role?.stringValue || memberDoc.fields.staffDivision?.stringValue;
      if (mRole === 'principal' || mRole === 'finance' || mRole === 'teacher' || mRole === 'parent') {
        portalRole = mRole;
      }
      schoolId = memberDoc.fields.schoolId?.stringValue;
      const arrVals = memberDoc.fields.authorizedSchoolIds?.arrayValue?.values;
      if (Array.isArray(arrVals)) {
        authorizedSchoolIds = arrVals.map((v: any) => v?.stringValue).filter(Boolean);
      }
      if (schoolId && !authorizedSchoolIds.includes(schoolId)) {
        authorizedSchoolIds.unshift(schoolId);
      }
      assignedClass = memberDoc.fields.assignedClass?.stringValue;
    }
  } catch {
    // Membership doc may not exist or be unreadable
  }

  const config = loadCloudflareConfig();
  if (!portalRole && hasDirectD1Credentials(config)) {
    try {
      const grantRes = await executeD1Query(
        config,
        'SELECT school_id, authorized_school_ids_json, role, staff_division, assigned_class, account_status FROM user_access_grants WHERE uid = ? OR LOWER(email) = ? LIMIT 1',
        [claims.uid, claims.email]
      );
      const grantRow = grantRes[0]?.results?.[0];
      if (grantRow) {
        if (grantRow.account_status === 'revoked') {
          res.status(403).json({
            success: false,
            error: '403 Forbidden: User access grant is revoked.',
          });
          return null;
        }
        const gRole = grantRow.role;
        if (gRole === 'principal' || gRole === 'finance' || gRole === 'teacher' || gRole === 'parent') {
          portalRole = gRole;
        }
        schoolId = grantRow.school_id;
        authorizedSchoolIds = safeJsonParse<string[]>(grantRow.authorized_school_ids_json, []);
        if (schoolId && !authorizedSchoolIds.includes(schoolId)) {
          authorizedSchoolIds.unshift(schoolId);
        }
        assignedClass = grantRow.assigned_class;
      }
    } catch {
      // D1 table might not exist before init-schema
    }
  }

  // Resolve active parent_student_links (Firestore + D1)
  const linkedStudentSet = new Set<string>();
  const linkedSchoolSet = new Set<string>(authorizedSchoolIds);

  const fsLinks = await queryFirestoreParentLinksServer(claims.uid, idToken);
  for (const lnk of fsLinks) {
    linkedStudentSet.add(lnk.studentId);
    linkedSchoolSet.add(lnk.schoolId);
  }

  if (hasDirectD1Credentials(config)) {
    try {
      const d1LinkRes = await executeD1Query(
        config,
        "SELECT student_id, school_id FROM parent_student_links WHERE (parent_uid = ? OR LOWER(parent_email) = ?) AND portal_access_status = 'active'",
        [claims.uid, claims.email]
      );
      for (const row of d1LinkRes[0]?.results || []) {
        if (row.student_id) linkedStudentSet.add(row.student_id);
        if (row.school_id) linkedSchoolSet.add(row.school_id);
      }
    } catch {
      // D1 table might not exist before init-schema
    }
  }

  if (!portalRole && linkedStudentSet.size > 0) {
    portalRole = 'parent';
  }

  if (!portalRole) {
    try {
      const pubDoc = await fetchFirestoreDocument(`users/${claims.uid}/public/profile`, idToken);
      if (pubDoc.exists && pubDoc.fields?.role?.stringValue === 'parent') {
        portalRole = 'parent';
        if (pubDoc.fields.schoolId?.stringValue) {
          schoolId = pubDoc.fields.schoolId.stringValue;
          linkedSchoolSet.add(schoolId);
        }
      }
    } catch {
      // Ignore profile read errors
    }
  }

  if (!portalRole) {
    res.status(403).json({
      success: false,
      error: '403 Forbidden: No active school membership or verified parent-student link assigned.',
    });
    return null;
  }

  const finalSchools = Array.from(linkedSchoolSet).filter(Boolean);
  return {
    idToken,
    principal: {
      uid: claims.uid,
      email: claims.email,
      isAdmin: false,
      portalRole,
      schoolId: schoolId || finalSchools[0],
      authorizedSchoolIds: finalSchools,
      assignedClass,
      linkedStudentIds: Array.from(linkedStudentSet),
      authTimeMs: claims.authTimeMs,
    },
  };
}

function requireFirebaseAdmin(allowedLevels: ServerAdminLevel[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const resolved = await resolvePrincipalFromRequest(req, res);
    if (!resolved) return;

    const { principal, idToken } = resolved;
    if (!principal.isAdmin || !principal.adminLevel) {
      logBackendAdminAudit(
        loadCloudflareConfig(),
        principal,
        'AUTH_FAILURE_403',
        'critical',
        req.originalUrl,
        `Non-admin (${principal.portalRole}) attempted Directorate infrastructure access.`,
        'blocked'
      );
      return res.status(403).json({
        success: false,
        error: '403 Forbidden: Active Administrator registration in /admins is required.',
      });
    }

    if (!allowedLevels.includes(principal.adminLevel)) {
      logBackendAdminAudit(
        loadCloudflareConfig(),
        principal,
        'AUTH_FAILURE_403',
        'warning',
        req.originalUrl,
        `Admin tier ${principal.adminLevel} denied clearance for [${allowedLevels.join(' | ')}].`,
        'blocked'
      );
      return res.status(403).json({
        success: false,
        error: `403 Forbidden: Requires clearance level [${allowedLevels.join(' | ')}], got ${principal.adminLevel}.`,
      });
    }

    const verifiedAdmin: VerifiedAdminContext = {
      uid: principal.uid,
      email: principal.email,
      adminLevel: principal.adminLevel,
      departmentScope: principal.departmentScope,
      authTimeMs: principal.authTimeMs,
    };
    res.locals.verifiedAdmin = verifiedAdmin;
    res.locals.portalPrincipal = principal;
    res.locals.firebaseIdToken = idToken;
    return next();
  };
}

function requirePortalPrincipal() {
  return async (req: Request, res: Response, next: NextFunction) => {
    const resolved = await resolvePrincipalFromRequest(req, res);
    if (!resolved) return;
    res.locals.portalPrincipal = resolved.principal;
    res.locals.firebaseIdToken = resolved.idToken;
    return next();
  };
}

function logBackendAdminAudit(
  config: CloudflareConfig,
  actor: VerifiedAdminContext | ServerPrincipalContext | undefined,
  eventType: string,
  severity: 'info' | 'warning' | 'critical',
  targetResource: string,
  details: string,
  status: 'success' | 'blocked' | 'flagged' = 'success',
  schoolId: string | null = null
) {
  const actorEmail = actor?.email || 'unknown-actor';
  const actorLevel = actor?.adminLevel || (actor && 'portalRole' in actor ? actor.portalRole : 'unknown');
  const resolvedSchoolId =
    schoolId || (actor && 'schoolId' in actor ? actor.schoolId || null : null);
  console.info(
    JSON.stringify({
      audit: true,
      timestamp: new Date().toISOString(),
      eventType,
      severity,
      actorUid: actor?.uid,
      actorEmail,
      actorAdminLevel: actorLevel,
      schoolId: resolvedSchoolId,
      targetResource,
      details,
      status,
    })
  );

  if (hasDirectD1Credentials(config)) {
    const id = `srv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    void executeD1Query(
      config,
      `INSERT INTO security_audit_logs (id, school_id, event_type, severity, actor_email, ip_address, target_resource, details, status, timestamp)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP);`,
      [
        id,
        resolvedSchoolId,
        eventType,
        severity,
        `${actorEmail} (${actorLevel})`,
        'express-backend',
        targetResource,
        details.slice(0, 480),
        status,
      ]
    ).catch(() => {
      // Non-blocking audit persistence to D1
    });
  }
}

interface CloudflareConfig {
  accountId: string;
  databaseId: string;
  apiToken: string;
  workerUrl: string;
  databaseName: string;
  autoSync: boolean;
  lastSyncAt: string | null;
}

let cachedCloudflareFileConfig: Partial<CloudflareConfig> | null = null;

// Load server-side persisted config or environment variables
function loadCloudflareConfig(): CloudflareConfig {
  if (cachedCloudflareFileConfig === null) {
    let parsed: Partial<CloudflareConfig> = {};
    if (fs.existsSync(CONFIG_FILE_PATH)) {
      try {
        parsed = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf-8'));
      } catch (e) {
        console.warn('Failed to parse .cloudflare-config.json', e);
      }
    }
    cachedCloudflareFileConfig = parsed;
  }

  const fileConfig = cachedCloudflareFileConfig;
  return {
    accountId: fileConfig.accountId || process.env.CLOUDFLARE_ACCOUNT_ID || '',
    databaseId: fileConfig.databaseId || process.env.CLOUDFLARE_DATABASE_ID || '',
    apiToken: fileConfig.apiToken || process.env.CLOUDFLARE_API_TOKEN || '',
    workerUrl: fileConfig.workerUrl || process.env.CLOUDFLARE_WORKER_URL || '',
    databaseName: fileConfig.databaseName || process.env.CLOUDFLARE_DATABASE_NAME || 'shule101-db',
    autoSync: fileConfig.autoSync ?? (process.env.CLOUDFLARE_AUTO_SYNC === 'true'),
    lastSyncAt: fileConfig.lastSyncAt || null,
  };
}

function saveCloudflareConfig(config: CloudflareConfig) {
  cachedCloudflareFileConfig = { ...config };
  try {
    fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(config, null, 2), {
      encoding: 'utf-8',
      mode: 0o600,
    });
  } catch (e) {
    console.error('Failed to save .cloudflare-config.json', e);
  }
}

function maskString(val: string): string {
  if (!val) return '';
  if (val.length <= 8) return '••••••••';
  return val.slice(0, 4) + '••••••••' + val.slice(-4);
}

function hasDirectD1Credentials(config: CloudflareConfig): boolean {
  return Boolean(config.accountId && config.databaseId && config.apiToken);
}

function normalizeWorkerUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function hasWorkerUrl(config: CloudflareConfig): boolean {
  return Boolean(normalizeWorkerUrl(config.workerUrl));
}

function getConnectionMode(config: CloudflareConfig): 'worker' | 'd1_direct' | 'unconfigured' {
  if (hasDirectD1Credentials(config)) return 'd1_direct';
  if (hasWorkerUrl(config)) return 'worker';
  return 'unconfigured';
}

async function safeFetchJson(res: globalThis.Response, contextLabel: string): Promise<any> {
  const rawText = await res.text();
  try {
    return rawText ? JSON.parse(rawText) : {};
  } catch {
    const preview = rawText.trim().slice(0, 120);
    throw new Error(
      `${contextLabel} returned non-JSON response (HTTP ${res.status}): "${preview}"`
    );
  }
}

function safeJsonParse<T>(raw: any, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapAnnouncementCategory(tag?: string): string {
  const normalized = (tag || 'general').toLowerCase();
  if (['general', 'academic', 'emergency', 'finance', 'event'].includes(normalized)) {
    return normalized;
  }
  return 'general';
}

function mapAnnouncementPriorityToDb(priority?: string): string {
  if (priority === 'important') return 'high';
  if (priority === 'urgent' || priority === 'high' || priority === 'normal') return priority;
  return 'normal';
}

function mapAnnouncementPriorityFromDb(priority?: string): 'normal' | 'important' | 'urgent' {
  if (priority === 'high') return 'important';
  if (priority === 'urgent') return 'urgent';
  return 'normal';
}

// Execute a single SQL query (with optional bound parameters) via Cloudflare D1 REST API
async function executeD1Query(
  config: CloudflareConfig,
  sql: string,
  params: any[] = []
): Promise<Array<{ results: any[]; meta: any; success: boolean }>> {
  if (
    !VALID_CLOUDFLARE_ID_REGEX.test(config.accountId) ||
    !VALID_CLOUDFLARE_ID_REGEX.test(config.databaseId)
  ) {
    throw new Error('Invalid Cloudflare Account ID or Database ID format.');
  }
  const d1Url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    config.accountId
  )}/d1/database/${encodeURIComponent(config.databaseId)}/query`;
  const body: { sql: string; params?: any[] } = { sql };
  if (params.length > 0) {
    body.params = params;
  }

  const cfRes = await fetch(d1Url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  const cfData = await safeFetchJson(cfRes, 'Cloudflare D1 API');
  if (!cfRes.ok || !cfData.success) {
    const errMsg =
      cfData.errors?.map((e: any) => e.message).join(', ') ||
      `Cloudflare D1 HTTP ${cfRes.status}: ${cfRes.statusText}`;
    throw new Error(errMsg);
  }

  return cfData.result || [];
}

// Execute parameterized multi-row upserts safely under Cloudflare D1's 100-variable limit per query
async function executeD1BatchUpsert(
  config: CloudflareConfig,
  tableName: string,
  columns: string[],
  rows: any[][],
  conflictClause: string
): Promise<void> {
  if (rows.length === 0) return;

  const maxVarsPerQuery = 90;
  const rowsPerChunk = Math.max(1, Math.floor(maxVarsPerQuery / columns.length));
  const rowPlaceholder = `(${columns.map(() => '?').join(', ')})`;

  for (let i = 0; i < rows.length; i += rowsPerChunk) {
    const chunk = rows.slice(i, i + rowsPerChunk);
    const valuesSql = chunk.map(() => rowPlaceholder).join(', ');
    const sql = `INSERT INTO ${tableName} (${columns.join(', ')}) VALUES ${valuesSql} ${conflictClause};`;
    const flatParams = chunk.flat();
    await executeD1Query(config, sql, flatParams);
  }
}

let cachedD1SchemaStatements: string[] | null = null;

// Idempotently ensure all 8 Cloudflare D1 tables and indexes exist (CREATE TABLE/INDEX IF NOT EXISTS)
async function ensureD1Schema(config: CloudflareConfig): Promise<void> {
  if (!cachedD1SchemaStatements) {
    const schemaPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'schema.sql');
    if (!fs.existsSync(schemaPath)) {
      throw new Error('Schema file not found on server');
    }
    const schemaSql = fs.readFileSync(schemaPath, 'utf-8');
    const cleaned = schemaSql.replace(/^\s*--.*$/gm, '');
    cachedD1SchemaStatements = cleaned
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  for (const stmt of cachedD1SchemaStatements) {
    await executeD1Query(config, `${stmt};`);
  }
}

export async function createApp(options?: { skipFrontend?: boolean }) {
  const app = express();

  app.use(express.json({ limit: '25mb' }));

  // CORS middleware for separate frontend (e.g. Vercel) -> backend (e.g. Render)
  app.use((req: Request, res: Response, next) => {
    const allowedEnv = (process.env.ALLOWED_ORIGIN || '').trim();
    const requestOrigin = (req.headers.origin || '').replace(/\/+$/, '');
    const isHealthEndpoint = req.path === '/api/health';

    if (isHealthEndpoint && (!allowedEnv || allowedEnv === '*')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (requestOrigin) {
      const normalizedAllowed = new Set<string>();
      const wildcardSuffixes: string[] = [];

      if (allowedEnv && allowedEnv !== '*') {
        for (const entry of allowedEnv.split(',')) {
          const clean = entry.trim().replace(/\/+$/, '');
          if (!clean) continue;
          if (clean.startsWith('https://*.')) {
            wildcardSuffixes.push(clean.slice('https://*'.length));
          } else {
            normalizedAllowed.add(clean);
          }
        }
      }

      const appUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
      if (appUrl && /^https?:\/\//i.test(appUrl)) {
        normalizedAllowed.add(appUrl);
      }

      const reqHost = String(req.headers.host || '').trim();
      if (reqHost) {
        normalizedAllowed.add(`https://${reqHost}`);
        normalizedAllowed.add(`http://${reqHost}`);
      }

      const isAllowedExact = normalizedAllowed.has(requestOrigin);
      const isAllowedWildcard = wildcardSuffixes.some(
        (suffix) => requestOrigin.startsWith('https://') && requestOrigin.endsWith(suffix)
      );
      const isLocalDevOrigin =
        process.env.NODE_ENV !== 'production' &&
        /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(requestOrigin);

      if (isAllowedExact || isAllowedWildcard || isLocalDevOrigin) {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader('Vary', 'Origin');
      }
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization,Accept');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    return next();
  });

  // Render / Load balancer health check
  app.get('/api/health', (_req: Request, res: Response) => {
    const config = loadCloudflareConfig();
    res.json({
      ok: true,
      service: 'shule101-backend',
      cloudflareMode: getConnectionMode(config),
      databaseName: config.databaseName,
      timestamp: new Date().toISOString(),
    });
  });

  // ==========================================================================
  // SERVER-SIDE RECOVERY RATE LIMITER & ADMIN SECURITY ENDPOINTS
  // ==========================================================================
  app.post(
    '/api/admin/recovery/check-limit',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    (req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const scopeRaw = String(req.body?.scope || 'recovery_key');
      const scope = scopeRaw === 'succession_key' ? 'succession_key' : 'recovery_key';
      const key = `${actor.uid}:${scope}`;
      const now = Date.now();
      const windowMs = 15 * 60 * 1000;
      const maxAttempts = 5;

      // Bound map growth by evicting expired entries if threshold is exceeded
      if (recoveryAttemptWindows.size >= MAX_RATE_LIMIT_ENTRIES) {
        for (const [entryKey, val] of recoveryAttemptWindows.entries()) {
          const activeTimestamps = val.timestamps.filter((ts) => now - ts < windowMs);
          if (val.lockedUntilMs <= now && activeTimestamps.length === 0) {
            recoveryAttemptWindows.delete(entryKey);
          }
        }
      }

      const entry = recoveryAttemptWindows.get(key) || { timestamps: [], lockedUntilMs: 0 };
      if (entry.lockedUntilMs > now) {
        const retryAfterSeconds = Math.ceil((entry.lockedUntilMs - now) / 1000);
        return res.status(429).json({
          ok: false,
          retryAfterSeconds,
          lockedUntilIso: new Date(entry.lockedUntilMs).toISOString(),
          reason: `Server throttle: too many recovery attempts. Wait ${retryAfterSeconds}s before retrying.`,
        });
      }

      entry.timestamps = entry.timestamps.filter((ts) => now - ts < windowMs);
      entry.timestamps.push(now);

      if (entry.timestamps.length > maxAttempts) {
        entry.lockedUntilMs = now + windowMs;
        recoveryAttemptWindows.set(key, entry);
        return res.status(429).json({
          ok: false,
          retryAfterSeconds: Math.ceil(windowMs / 1000),
          lockedUntilIso: new Date(entry.lockedUntilMs).toISOString(),
          reason: 'Server throttle: 15-minute lockout triggered after repeated recovery key checks.',
        });
      }

      recoveryAttemptWindows.set(key, entry);
      return res.json({
        ok: true,
        attemptsInWindow: entry.timestamps.length,
        maxAttempts,
      });
    }
  );

  // Trusted initial Root Super Administrator provisioning endpoint
  // Strictly verifies caller's Firebase ID token, requires verified email == adembadickson@gmail.com,
  // verifies authoritative UID via Firebase Auth Admin SDK, writes /admins/{uid}, /user_directory/{uid},
  // /admin_security/succession_config, and records an immutable /admin_audit_logs entry.
  app.post('/api/admin/bootstrap-root', async (req: Request, res: Response) => {
    const authHeader = String(req.headers.authorization || '');
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({
        success: false,
        error: '401 Unauthorized: Missing verified Firebase Bearer token.',
      });
    }

    let claims: { uid: string; email: string; authTimeMs: number };
    try {
      claims = await verifyFirebaseIdToken(match[1].trim());
    } catch (err: any) {
      return res.status(401).json({
        success: false,
        error: `401 Unauthorized: ${err?.message || 'Invalid Firebase ID token'}`,
      });
    }

    if (claims.email !== ROOT_ADMIN_EMAIL || claims.uid !== ROOT_ADMIN_UID) {
      logBackendAdminAudit(
        loadCloudflareConfig(),
        {
          uid: claims.uid,
          email: claims.email,
          isAdmin: false,
          portalRole: 'parent',
          authorizedSchoolIds: [],
          linkedStudentIds: [],
          authTimeMs: claims.authTimeMs,
        },
        'AUTH_FAILURE_403',
        'critical',
        '/api/admin/bootstrap-root',
        `Unauthorized root bootstrap attempt by UID ${claims.uid} (${claims.email}).`,
        'blocked'
      );
      return res.status(403).json({
        success: false,
        error: '403 Forbidden: Only the designated Root Super Administrator account is eligible for root provisioning.',
      });
    }

    try {
      const result = await provisionRootSuperAdmin({
        callerUid: claims.uid,
        callerEmail: claims.email,
        source: 'api_bootstrap',
      });
      return res.json({
        success: true,
        admin: result,
      });
    } catch (err: any) {
      if (isAdminSdkIamError(err)) {
        return res.status(503).json({
          success: false,
          code: 'ADMIN_SDK_IAM_REQUIRED',
          error:
            'Firebase Admin SDK IAM permissions (roles/datastore.user and roles/firebaseauth.admin) are required on this Google Cloud project before server-side provisioning can write Firestore and verify Auth users.',
        });
      }
      const msg = String(err?.message || 'Root provisioning failed.');
      const status = msg.startsWith('403') ? 403 : 400;
      return res.status(status).json({
        success: false,
        error: msg,
      });
    }
  });

  // Trusted Firebase Admin SDK endpoint for Super Admin registering/updating Tier-2/Tier-3 admins
  app.post(
    '/api/admin/admins/grant',
    requireFirebaseAdmin(['super_admin']),
    async (req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const { uid, email, displayName, title, adminLevel, departmentScope } = req.body || {};
      const resolvedLevel = adminLevel === 'department_admin' ? 'department_admin' : 'system_admin';
      if (adminLevel === 'super_admin') {
        return res.status(403).json({
          success: false,
          error: '403 Forbidden: Super Administrator transfer can only occur through designated succession.',
        });
      }

      try {
        const result = await grantAdminViaAdminSdk({
          callerUid: actor.uid,
          callerEmail: actor.email,
          targetUid: typeof uid === 'string' ? uid : undefined,
          targetEmail: typeof email === 'string' ? email : undefined,
          displayName: typeof displayName === 'string' ? displayName : undefined,
          title: typeof title === 'string' ? title : undefined,
          adminLevel: resolvedLevel,
          departmentScope,
        });
        return res.json({ success: true, admin: result });
      } catch (err: any) {
        if (isAdminSdkIamError(err)) {
          return res.status(503).json({
            success: false,
            code: 'ADMIN_SDK_IAM_REQUIRED',
            error:
              'Firebase Admin SDK IAM permissions (roles/datastore.user and roles/firebaseauth.admin) are required.',
          });
        }
        const msg = String(err?.message || 'Admin provisioning failed.');
        const status = msg.startsWith('403') ? 403 : msg.startsWith('400') ? 400 : 500;
        return res.status(status).json({ success: false, error: msg });
      }
    }
  );

  // Trusted Firebase Admin SDK endpoint for Super Admin revoking Tier-2/Tier-3 admins (and revoking Auth refresh tokens)
  app.post(
    '/api/admin/admins/revoke',
    requireFirebaseAdmin(['super_admin']),
    async (req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const { uid, reason, notes } = req.body || {};
      if (typeof uid !== 'string' || !uid.trim()) {
        return res.status(400).json({ success: false, error: 'Target administrator UID is required.' });
      }

      try {
        const result = await revokeAdminViaAdminSdk({
          callerUid: actor.uid,
          callerEmail: actor.email,
          targetUid: uid,
          reason: typeof reason === 'string' && reason.trim() ? reason : 'Administrative revocation',
          notes: typeof notes === 'string' ? notes : undefined,
        });
        return res.json({ success: true, ...result });
      } catch (err: any) {
        if (isAdminSdkIamError(err)) {
          return res.status(503).json({
            success: false,
            code: 'ADMIN_SDK_IAM_REQUIRED',
            error:
              'Firebase Admin SDK IAM permissions (roles/datastore.user and roles/firebaseauth.admin) are required.',
          });
        }
        const msg = String(err?.message || 'Admin revocation failed.');
        const status = msg.startsWith('403') ? 403 : msg.startsWith('400') ? 400 : 500;
        return res.status(status).json({ success: false, error: msg });
      }
    }
  );

  // ==========================================================================
  // CLOUDFLARE DATABASE API ENDPOINTS (AUTHENTICATED & AUTHORIZED)
  // ==========================================================================

  // 1. Get current Cloudflare configuration & status
  app.get(
    '/api/cloudflare/config',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    (_req: Request, res: Response) => {
      const config = loadCloudflareConfig();
      const mode = getConnectionMode(config);
      const hasCredentials = mode !== 'unconfigured';

      res.json({
        success: true,
        configured: hasCredentials,
        mode,
        accountIdMasked: maskString(config.accountId),
        databaseIdMasked: maskString(config.databaseId),
        hasToken: Boolean(config.apiToken),
        workerUrl: config.workerUrl,
        databaseName: config.databaseName,
        autoSync: config.autoSync,
        lastSyncAt: config.lastSyncAt,
      });
    }
  );

  // 2. Update Cloudflare configuration (Super Admin Only)
  app.post(
    '/api/cloudflare/config',
    requireFirebaseAdmin(['super_admin']),
    (req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const current = loadCloudflareConfig();
      const { accountId, databaseId, apiToken, workerUrl, databaseName, autoSync } = req.body;

      const nextAccountId = accountId !== undefined ? String(accountId).trim() : current.accountId;
      const nextDatabaseId = databaseId !== undefined ? String(databaseId).trim() : current.databaseId;

      if (nextAccountId && !VALID_CLOUDFLARE_ID_REGEX.test(nextAccountId)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Cloudflare Account ID format.',
        });
      }
      if (nextDatabaseId && !VALID_CLOUDFLARE_ID_REGEX.test(nextDatabaseId)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid Cloudflare D1 Database ID format.',
        });
      }

      let nextWorkerUrl = current.workerUrl;
      if (workerUrl !== undefined) {
        try {
          nextWorkerUrl = validateSafeWorkerUrl(String(workerUrl));
        } catch (err: any) {
          return res.status(400).json({
            success: false,
            error: err?.message || 'Invalid Cloudflare Worker URL.',
          });
        }
      }

      const updated: CloudflareConfig = {
        ...current,
        accountId: nextAccountId,
        databaseId: nextDatabaseId,
        // If client sent masked token or empty, keep existing token
        apiToken: apiToken && !String(apiToken).includes('••••') ? String(apiToken).trim() : current.apiToken,
        workerUrl: nextWorkerUrl,
        databaseName: databaseName !== undefined ? String(databaseName).trim() : current.databaseName,
        autoSync: autoSync !== undefined ? Boolean(autoSync) : current.autoSync,
      };

      saveCloudflareConfig(updated);
      const mode = getConnectionMode(updated);
      logBackendAdminAudit(
        updated,
        actor,
        'CLOUDFLARE_CONFIG_UPDATE',
        'warning',
        '/api/cloudflare/config',
        `Super Admin updated Cloudflare D1 connection parameters (mode: ${mode}, db: ${updated.databaseName}).`,
        'success'
      );

      res.json({
        success: true,
        message: 'Cloudflare configuration successfully updated',
        configured: mode !== 'unconfigured',
        mode,
        accountIdMasked: maskString(updated.accountId),
        databaseIdMasked: maskString(updated.databaseId),
        hasToken: Boolean(updated.apiToken),
        workerUrl: updated.workerUrl,
        databaseName: updated.databaseName,
        autoSync: updated.autoSync,
        lastSyncAt: updated.lastSyncAt,
      });
    }
  );

  // 3. Test Cloudflare Database connection
  app.post(
    '/api/cloudflare/test',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    async (_req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const config = loadCloudflareConfig();
      const startTime = Date.now();

    if (hasDirectD1Credentials(config)) {
      try {
        const testSql = 'SELECT 1 as ping, CURRENT_TIMESTAMP as edge_timestamp, "Cloudflare D1 Edge" as engine;';
        const result = await executeD1Query(config, testSql);
        const latency = Date.now() - startTime;
        logBackendAdminAudit(
          config,
          actor,
          'CLOUDFLARE_CONNECTION_TEST',
          'info',
          '/api/cloudflare/test',
          `Verified direct Cloudflare D1 edge ping (${latency}ms).`,
          'success'
        );

        return res.json({
          success: true,
          mode: 'd1_direct',
          latencyMs: latency,
          message: 'Direct Cloudflare D1 edge database connection verified',
          result,
          database: config.databaseName || 'shule101-db',
        });
      } catch (err: any) {
        return res.status(400).json({
          success: false,
          latencyMs: Date.now() - startTime,
          error: `Cloudflare D1 API Error: ${err.message}`,
        });
      }
    }

    if (hasWorkerUrl(config)) {
      try {
        const safeWorkerBase = validateSafeWorkerUrl(config.workerUrl);
        const workerHealthUrl = safeWorkerBase + '/health';
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (config.apiToken) {
          headers.Authorization = `Bearer ${config.apiToken}`;
        }

        const response = await fetch(workerHealthUrl, { method: 'GET', headers, redirect: 'error' });
        const latency = Date.now() - startTime;
        const data = await safeFetchJson(response, 'Cloudflare Worker');

        if (response.ok) {
          return res.json({
            success: true,
            mode: 'worker',
            latencyMs: latency,
            message: 'Connected to Cloudflare Worker Edge Database successfully',
            edgeLocation: data?.edgeLocation || 'GLOBAL_EDGE',
            details: data,
          });
        }

        return res.status(400).json({
          success: false,
          latencyMs: latency,
          error: data?.error || `Worker returned HTTP ${response.status}: ${response.statusText}`,
        });
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          latencyMs: Date.now() - startTime,
          error: `Failed to connect to Cloudflare Worker at ${config.workerUrl}: ${err.message}`,
        });
      }
    }

    const simulatedLatency = Math.floor(Math.random() * 25) + 35;
    return res.json({
      success: true,
      mode: 'demo_standby',
      latencyMs: simulatedLatency,
      message: 'Cloudflare D1 Driver ready. Enter your Account ID, D1 Database ID, and API Token (or Worker URL) to connect to your live database.',
      edgeLocation: 'Standby (Unconfigured)',
      tablesReady: true,
    });
  });

  // 4. Initialize Cloudflare D1 Database Schema (Super Admin Only)
  app.post(
    '/api/cloudflare/init-schema',
    requireFirebaseAdmin(['super_admin']),
    async (_req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const config = loadCloudflareConfig();
      const schemaPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'schema.sql');

      logBackendAdminAudit(
        config,
        actor,
        'CLOUDFLARE_SCHEMA_INIT',
        'warning',
        '/api/cloudflare/init-schema',
        'Super Admin initiated idempotent Cloudflare D1 schema initialization.',
        'success'
      );

    if (!fs.existsSync(schemaPath)) {
      return res.status(500).json({ success: false, error: 'Schema file not found on server' });
    }

    const schemaSql = fs.readFileSync(schemaPath, 'utf-8');

    if (hasDirectD1Credentials(config)) {
      try {
        await ensureD1Schema(config);
        return res.json({
          success: true,
          mode: 'd1_direct',
          message: 'All Cloudflare D1 database tables and indexes deployed successfully!',
          tables: [
            'schools',
            'students',
            'attendance',
            'academic_records',
            'fee_invoices',
            'announcements',
            'security_audit_logs',
            'parent_student_links',
            'user_access_grants',
            'cloudflare_sync_meta',
          ],
        });
      } catch (err: any) {
        return res.status(400).json({
          success: false,
          error: `Failed to initialize Cloudflare D1 schema: ${err.message}`,
        });
      }
    }

    if (hasWorkerUrl(config)) {
      try {
        const safeWorkerBase = validateSafeWorkerUrl(config.workerUrl);
        const workerQueryUrl = safeWorkerBase + '/api/query';
        const statements = schemaSql
          .split(/;\s*\n/)
          .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
          .filter(Boolean);

        for (const stmt of statements) {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          const bearer = buildWorkerBearerToken(config, safeWorkerBase, res.locals.firebaseIdToken);
          if (bearer) headers.Authorization = `Bearer ${bearer}`;
          const workerRes = await fetch(workerQueryUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ sql: stmt }),
            redirect: 'error',
          });
          const workerData = await safeFetchJson(workerRes, 'Cloudflare Worker');
          if (!workerRes.ok || !workerData.success) {
            throw new Error(workerData.error || `Worker HTTP ${workerRes.status}`);
          }
        }

        return res.json({
          success: true,
          mode: 'worker',
          message: 'All Cloudflare D1 database tables and indexes deployed via Worker!',
          tables: [
            'schools',
            'students',
            'attendance',
            'academic_records',
            'fee_invoices',
            'announcements',
            'security_audit_logs',
            'parent_student_links',
            'user_access_grants',
            'cloudflare_sync_meta',
          ],
        });
      } catch (err: any) {
        return res.status(400).json({
          success: false,
          error: `Failed to initialize schema via Worker: ${err.message}`,
        });
      }
    }

    return res.json({
      success: true,
      message: 'Schema validated locally (Demo Standby). Add your Cloudflare D1 credentials to deploy these 10 tables to your live D1 database.',
      tables: [
        'schools',
        'students',
        'attendance',
        'academic_records',
        'fee_invoices',
        'announcements',
        'security_audit_logs',
        'parent_student_links',
        'user_access_grants',
        'cloudflare_sync_meta',
      ],
      sqlLength: schemaSql.length,
      mode: 'demo_standby',
    });
  });

  // 5. Two-Way Sync Pull: Hydrate Shule 101 state from Cloudflare D1
  app.get(
    '/api/cloudflare/sync/pull',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    async (_req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const config = loadCloudflareConfig();
      const mode = getConnectionMode(config);
      logBackendAdminAudit(
        config,
        actor,
        'CLOUDFLARE_SYNC_PULL',
        'info',
        '/api/cloudflare/sync/pull',
        `Admin pulled dataset snapshot from Cloudflare D1 (mode: ${mode}).`,
        'success'
      );

    if (mode === 'unconfigured') {
      return res.json({
        success: true,
        configured: false,
        mode: 'demo_standby',
        data: null,
        message: 'Cloudflare D1 is not configured yet; using local browser state.',
      });
    }

    // Direct Cloudflare D1 REST API pull across all 6 tables
    if (hasDirectD1Credentials(config)) {
      const fetchAllTables = () =>
        Promise.all([
          executeD1Query(config, 'SELECT * FROM schools ORDER BY updated_at DESC'),
          executeD1Query(config, 'SELECT * FROM students ORDER BY roll_number ASC'),
          executeD1Query(config, 'SELECT * FROM attendance ORDER BY date DESC'),
          executeD1Query(config, 'SELECT * FROM fee_invoices ORDER BY issue_date DESC'),
          executeD1Query(config, 'SELECT * FROM academic_records ORDER BY year DESC, term DESC'),
          executeD1Query(config, 'SELECT * FROM announcements ORDER BY date DESC'),
          executeD1Query(config, "SELECT * FROM cloudflare_sync_meta WHERE key = 'last_sync_timestamp'"),
        ]);

      try {
        let queryResults;
        try {
          queryResults = await fetchAllTables();
        } catch (firstErr: any) {
          if (String(firstErr?.message || '').toLowerCase().includes('no such table')) {
            await ensureD1Schema(config);
            queryResults = await fetchAllTables();
          } else {
            throw firstErr;
          }
        }

        const [
          schoolsRes,
          studentsRes,
          attendanceRes,
          invoicesRes,
          academicsRes,
          announcementsRes,
          metaRes,
        ] = queryResults;

        const schools = (schoolsRes[0]?.results || []).map((row: any) => {
          const extra = safeJsonParse<Record<string, any>>(row.sub_county, {});
          return {
            id: row.id,
            code: row.code,
            name: row.name,
            countyOrCity: row.county,
            level: row.level,
            curriculum:
              extra.curriculum ||
              (typeof row.sub_county === 'string' && !row.sub_county.startsWith('{')
                ? row.sub_county
                : 'CBC (Kenya)'),
            studentCount: extra.studentCount,
            emailDomain: extra.emailDomain,
            isVerified: extra.isVerified ?? true,
            address: row.address || '',
            phone: row.phone || '',
            principalName: row.principal_name || '',
            principalEmail: row.email || '',
          };
        });

        const students = (studentsRes[0]?.results || []).map((row: any) => {
          const meta = safeJsonParse<Record<string, any>>(row.metadata_json, {});
          return {
            id: row.id,
            schoolId: row.school_id,
            admissionNo: meta.admissionNo || row.roll_number,
            rollNumber: row.roll_number,
            firstName: row.first_name,
            lastName: row.last_name,
            grade: row.grade,
            section: row.section,
            gender: row.gender || 'Other',
            dob: row.dob || '2010-01-01',
            avatar: row.avatar || '',
            bloodGroup: meta.bloodGroup || 'O+',
            guardian: safeJsonParse(row.guardian_json, {
              name: '',
              relation: 'Guardian',
              phone: '',
              email: '',
              address: '',
            }),
            enrollmentDate: meta.enrollmentDate || row.admission_date || '2024-01-08',
            assignedTeacher: meta.assignedTeacher,
          };
        });

        const attendance = (attendanceRes[0]?.results || []).map((row: any) => ({
          id: row.id,
          schoolId: row.school_id,
          date: row.date,
          studentId: row.student_id,
          status: row.status,
          notes: row.notes || undefined,
          timeIn: row.time_in || undefined,
          whereabouts: row.whereabouts || undefined,
          emergencyNotes: row.emergency_notes || undefined,
          reportedBy: row.reported_by || undefined,
        }));

        const invoices = (invoicesRes[0]?.results || []).map((row: any) => ({
          id: row.id,
          schoolId: row.school_id,
          invoiceNo: row.invoice_no,
          studentId: row.student_id,
          term: row.term,
          academicYear: String(row.year),
          issuedDate: row.issue_date,
          dueDate: row.due_date,
          items: safeJsonParse(row.items_json, []),
          totalAmount: Number(row.total_amount || 0),
          paidAmount: Number(row.paid_amount || 0),
          balance: Number(row.balance || 0),
          status: row.status,
          paymentHistory: safeJsonParse(row.payments_json, []),
        }));

        const academics = (academicsRes[0]?.results || []).map((row: any) => {
          const meta = safeJsonParse<Record<string, any>>(row.cbc_competencies_json, {});
          return {
            schoolId: row.school_id,
            studentId: row.student_id,
            term: row.term,
            academicYear: String(row.year),
            subjects: safeJsonParse(row.subjects_json, []),
            overallGpa: Number(row.gpa || 0),
            rank: Number(row.rank || 0),
            totalStudentsInClass: Number(meta.totalStudentsInClass || 40),
            attendancePercentage: Number(row.attendance_rate || 100),
            conductRemarks: row.teacher_remarks || '',
            principalRemarks: row.principal_remarks || '',
          };
        });

        const announcements = (announcementsRes[0]?.results || []).map((row: any) => {
          const meta = safeJsonParse<Record<string, any>>(row.target_audience, {});
          return {
            id: row.id,
            schoolId: row.school_id,
            title: row.title,
            content: row.content,
            author: row.author_name,
            authorRole: row.author_role,
            date: row.date,
            targetAudience:
              meta.targetAudience ||
              (typeof row.target_audience === 'string' && !row.target_audience.startsWith('{')
                ? row.target_audience
                : 'All Parents & Students'),
            priority: mapAnnouncementPriorityFromDb(row.priority),
            tag: meta.tag || row.category || 'General',
            readByCount: Number(meta.readByCount || 0),
          };
        });

        const lastSyncRow = metaRes[0]?.results?.[0] as { value?: string } | undefined;
        if (lastSyncRow?.value && lastSyncRow.value !== config.lastSyncAt) {
          config.lastSyncAt = lastSyncRow.value;
          saveCloudflareConfig(config);
        }

        return res.json({
          success: true,
          configured: true,
          mode: 'd1_direct',
          lastSyncAt: lastSyncRow?.value || config.lastSyncAt,
          data: {
            school: schools[0] || null,
            schools,
            students,
            attendance,
            invoices,
            academics,
            announcements,
          },
        });
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          configured: true,
          mode: 'd1_direct',
          error: `Cloudflare D1 pull error: ${err.message}`,
        });
      }
    }

    // Worker URL fallback pull
    try {
      const safeWorkerBase = validateSafeWorkerUrl(config.workerUrl);
      const pullUrl = safeWorkerBase + '/api/sync/pull';
      const headers: Record<string, string> = { Accept: 'application/json' };
      const bearer = buildWorkerBearerToken(config, safeWorkerBase, res.locals.firebaseIdToken);
      if (bearer) headers.Authorization = `Bearer ${bearer}`;

      const workerRes = await fetch(pullUrl, { method: 'GET', headers, redirect: 'error' });
      const workerData = await safeFetchJson(workerRes, 'Cloudflare Worker');
      if (!workerRes.ok || !workerData.success) {
        return res.status(502).json({
          success: false,
          configured: true,
          mode: 'worker',
          error: workerData.error || `Worker pull failed (${workerRes.status})`,
        });
      }

      return res.json({
        success: true,
        configured: true,
        mode: 'worker',
        lastSyncAt: workerData.lastSyncAt || config.lastSyncAt,
        data: workerData.data,
      });
    } catch (err: any) {
      return res.status(502).json({
        success: false,
        configured: true,
        mode: 'worker',
        error: `Failed to pull from Cloudflare Worker: ${err.message}`,
      });
    }
  });

  // 6. Two-Way Batch Push Sync from Shule 101 to Cloudflare D1 (All 6 tables)
  app.post(
    '/api/cloudflare/sync/push',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    async (req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const config = loadCloudflareConfig();
      const payload = req.body || {};
      const {
        students = [],
        attendance = [],
        invoices = [],
        academics = [],
        announcements = [],
        school,
      } = payload;

      const syncTimestamp = new Date().toISOString();
      logBackendAdminAudit(
        config,
        actor,
        'CLOUDFLARE_SYNC_PUSH',
        'info',
        '/api/cloudflare/sync/push',
        `Admin pushed ${students.length} students, ${attendance.length} attendance, ${invoices.length} invoices to D1.`,
        'success'
      );

    // Direct Cloudflare D1 REST API mode (preferred when credentials are configured)
    if (hasDirectD1Credentials(config)) {
      const pushAllTablesToD1 = async () => {
        const schoolId = school?.id || 'sch-01';
        const referencedSchools = new Set<string>([schoolId]);
        for (const s of students) if (s.schoolId) referencedSchools.add(s.schoolId);
        for (const a of attendance) if (a.schoolId) referencedSchools.add(a.schoolId);
        for (const inv of invoices) if (inv.schoolId) referencedSchools.add(inv.schoolId);
        for (const rec of academics) if (rec.schoolId) referencedSchools.add(rec.schoolId);
        for (const ann of announcements) if (ann.schoolId) referencedSchools.add(ann.schoolId);

        // 1. Schools upsert (ensure FK parent rows exist before child tables)
        if (school) {
          await executeD1BatchUpsert(
            config,
            'schools',
            [
              'id',
              'name',
              'code',
              'level',
              'county',
              'sub_county',
              'logo',
              'motto',
              'address',
              'phone',
              'email',
              'principal_name',
            ],
            [
              [
                school.id,
                school.name,
                school.code || 'SCH-101',
                school.level || 'National School',
                school.countyOrCity || school.county || 'Nairobi',
                JSON.stringify({
                  curriculum: school.curriculum,
                  emailDomain: school.emailDomain,
                  isVerified: school.isVerified,
                  studentCount: school.studentCount,
                }),
                school.logo || '',
                school.motto || '',
                school.address || '',
                school.phone || '',
                school.principalEmail || school.email || '',
                school.principalName || '',
              ],
            ],
            `ON CONFLICT(id) DO UPDATE SET
              name = excluded.name,
              code = excluded.code,
              level = excluded.level,
              county = excluded.county,
              sub_county = excluded.sub_county,
              address = excluded.address,
              phone = excluded.phone,
              email = excluded.email,
              principal_name = excluded.principal_name,
              updated_at = CURRENT_TIMESTAMP`
          );
        }

        const extraSchools = Array.from(referencedSchools).filter((id) => !school || id !== school.id);
        if (extraSchools.length > 0) {
          await executeD1BatchUpsert(
            config,
            'schools',
            ['id', 'name', 'code', 'level', 'county'],
            extraSchools.map((refId) => [refId, `Institution ${refId}`, refId.toUpperCase().slice(0, 16), 'National School', 'Nairobi']),
            'ON CONFLICT(id) DO NOTHING'
          );
        }

        // 2. Students upsert (all records, chunked safely)
        if (students.length > 0) {
          const studentRows = students.map((s: any) => [
            s.id,
            s.schoolId || schoolId,
            s.firstName,
            s.lastName,
            s.rollNumber,
            s.grade,
            s.section || 'A',
            s.gender || 'Other',
            s.dob || '2010-01-01',
            s.enrollmentDate || s.admissionDate || '2024-01-08',
            s.avatar || '',
            'active',
            JSON.stringify(s.guardian || {}),
            JSON.stringify({
              admissionNo: s.admissionNo,
              bloodGroup: s.bloodGroup,
              enrollmentDate: s.enrollmentDate,
              assignedTeacher: s.assignedTeacher,
            }),
          ]);

          await executeD1BatchUpsert(
            config,
            'students',
            [
              'id',
              'school_id',
              'first_name',
              'last_name',
              'roll_number',
              'grade',
              'section',
              'gender',
              'dob',
              'admission_date',
              'avatar',
              'status',
              'guardian_json',
              'metadata_json',
            ],
            studentRows,
            `ON CONFLICT(id) DO UPDATE SET
              school_id = excluded.school_id,
              first_name = excluded.first_name,
              last_name = excluded.last_name,
              roll_number = excluded.roll_number,
              grade = excluded.grade,
              section = excluded.section,
              gender = excluded.gender,
              dob = excluded.dob,
              admission_date = excluded.admission_date,
              avatar = excluded.avatar,
              guardian_json = excluded.guardian_json,
              metadata_json = excluded.metadata_json,
              updated_at = CURRENT_TIMESTAMP`
          );
        }

        // 3. Attendance upsert (all records, chunked safely)
        if (attendance.length > 0) {
          const attendanceRows = attendance.map((a: any) => [
            a.id || `att-${a.studentId}-${a.date}`,
            a.schoolId || schoolId,
            a.studentId,
            a.date,
            a.status,
            a.notes || null,
            a.timeIn || null,
            a.whereabouts || null,
            a.emergencyNotes || null,
            a.reportedBy || null,
          ]);

          await executeD1BatchUpsert(
            config,
            'attendance',
            [
              'id',
              'school_id',
              'student_id',
              'date',
              'status',
              'notes',
              'time_in',
              'whereabouts',
              'emergency_notes',
              'reported_by',
            ],
            attendanceRows,
            `ON CONFLICT(student_id, date) DO UPDATE SET
              school_id = excluded.school_id,
              status = excluded.status,
              notes = excluded.notes,
              time_in = excluded.time_in,
              whereabouts = excluded.whereabouts,
              emergency_notes = excluded.emergency_notes,
              reported_by = excluded.reported_by,
              updated_at = CURRENT_TIMESTAMP`
          );
        }

        // 4. Fee Invoices upsert (all records, chunked safely)
        if (invoices.length > 0) {
          const invoiceRows = invoices.map((inv: any) => [
            inv.id,
            inv.schoolId || schoolId,
            inv.studentId,
            inv.invoiceNo,
            inv.term,
            inv.academicYear || inv.year || '2026',
            inv.issuedDate || inv.issueDate || '2026-08-15',
            inv.dueDate || '2026-09-15',
            Number(inv.totalAmount || 0),
            Number(inv.paidAmount || 0),
            Number(inv.balance || 0),
            inv.status,
            JSON.stringify(inv.items || []),
            JSON.stringify(inv.paymentHistory || inv.payments || []),
          ]);

          await executeD1BatchUpsert(
            config,
            'fee_invoices',
            [
              'id',
              'school_id',
              'student_id',
              'invoice_no',
              'term',
              'year',
              'issue_date',
              'due_date',
              'total_amount',
              'paid_amount',
              'balance',
              'status',
              'items_json',
              'payments_json',
            ],
            invoiceRows,
            `ON CONFLICT(id) DO UPDATE SET
              school_id = excluded.school_id,
              term = excluded.term,
              year = excluded.year,
              due_date = excluded.due_date,
              total_amount = excluded.total_amount,
              paid_amount = excluded.paid_amount,
              balance = excluded.balance,
              status = excluded.status,
              items_json = excluded.items_json,
              payments_json = excluded.payments_json,
              updated_at = CURRENT_TIMESTAMP`
          );
        }

        // 5. Academic Records upsert (all records, chunked safely)
        if (academics.length > 0) {
          const academicRows = academics.map((rec: any) => [
            `acad-${rec.studentId}-${rec.term}-${rec.academicYear}`.replace(/\s+/g, '_'),
            rec.schoolId || schoolId,
            rec.studentId,
            rec.term,
            rec.academicYear || '2026',
            Number(rec.overallGpa || 0),
            Number(rec.rank || 0),
            Number(rec.attendancePercentage || 100),
            JSON.stringify(rec.subjects || []),
            JSON.stringify({ totalStudentsInClass: rec.totalStudentsInClass || 40 }),
            rec.conductRemarks || '',
            rec.principalRemarks || '',
          ]);

          await executeD1BatchUpsert(
            config,
            'academic_records',
            [
              'id',
              'school_id',
              'student_id',
              'term',
              'year',
              'gpa',
              'rank',
              'attendance_rate',
              'subjects_json',
              'cbc_competencies_json',
              'teacher_remarks',
              'principal_remarks',
            ],
            academicRows,
            `ON CONFLICT(student_id, term, year) DO UPDATE SET
              school_id = excluded.school_id,
              gpa = excluded.gpa,
              rank = excluded.rank,
              attendance_rate = excluded.attendance_rate,
              subjects_json = excluded.subjects_json,
              cbc_competencies_json = excluded.cbc_competencies_json,
              teacher_remarks = excluded.teacher_remarks,
              principal_remarks = excluded.principal_remarks,
              updated_at = CURRENT_TIMESTAMP`
          );
        }

        // 6. Announcements upsert (all records, chunked safely)
        if (announcements.length > 0) {
          const announcementRows = announcements.map((ann: any) => [
            ann.id,
            ann.schoolId || schoolId,
            ann.title,
            ann.content,
            ann.date,
            mapAnnouncementCategory(ann.tag),
            ann.author || 'School Administration',
            ann.authorRole || 'Administration',
            mapAnnouncementPriorityToDb(ann.priority),
            JSON.stringify({
              targetAudience: ann.targetAudience || 'All Parents & Students',
              tag: ann.tag || 'General',
              readByCount: ann.readByCount || 0,
            }),
          ]);

          await executeD1BatchUpsert(
            config,
            'announcements',
            [
              'id',
              'school_id',
              'title',
              'content',
              'date',
              'category',
              'author_name',
              'author_role',
              'priority',
              'target_audience',
            ],
            announcementRows,
            `ON CONFLICT(id) DO UPDATE SET
              school_id = excluded.school_id,
              title = excluded.title,
              content = excluded.content,
              date = excluded.date,
              category = excluded.category,
              author_name = excluded.author_name,
              author_role = excluded.author_role,
              priority = excluded.priority,
              target_audience = excluded.target_audience`
          );
        }

        // 7. Update sync metadata timestamp in D1
        await executeD1Query(
          config,
          `INSERT INTO cloudflare_sync_meta (key, value, updated_at)
           VALUES ('last_sync_timestamp', ?, CURRENT_TIMESTAMP)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP;`,
          [syncTimestamp]
        );

        config.lastSyncAt = syncTimestamp;
        saveCloudflareConfig(config);
      };

      try {
        try {
          await pushAllTablesToD1();
        } catch (firstErr: any) {
          if (String(firstErr?.message || '').toLowerCase().includes('no such table')) {
            await ensureD1Schema(config);
            await pushAllTablesToD1();
          } else {
            throw firstErr;
          }
        }

        return res.json({
          success: true,
          mode: 'd1_direct',
          persistedToCloudflare: true,
          message: 'All 6 tables synchronized to Cloudflare D1 (SQLite) Edge',
          timestamp: syncTimestamp,
          syncedCounts: {
            schools: school ? 1 : 0,
            students: students.length,
            attendance: attendance.length,
            invoices: invoices.length,
            academics: academics.length,
            announcements: announcements.length,
          },
        });
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          mode: 'd1_direct',
          persistedToCloudflare: false,
          timestamp: syncTimestamp,
          error: `Cloudflare D1 sync failed: ${err.message}`,
        });
      }
    }

    // Worker URL fallback mode
    if (hasWorkerUrl(config)) {
      try {
        const safeWorkerBase = validateSafeWorkerUrl(config.workerUrl);
        const pushUrl = safeWorkerBase + '/api/sync/push';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        const bearer = buildWorkerBearerToken(config, safeWorkerBase, res.locals.firebaseIdToken);
        if (bearer) headers.Authorization = `Bearer ${bearer}`;

        const workerRes = await fetch(pushUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
          redirect: 'error',
        });
        const workerData = await safeFetchJson(workerRes, 'Cloudflare Worker');

        if (!workerRes.ok || !workerData.success) {
          return res.status(502).json({
            success: false,
            mode: 'worker',
            persistedToCloudflare: false,
            timestamp: syncTimestamp,
            error: workerData.error || `Worker sync failed (${workerRes.status})`,
          });
        }

        config.lastSyncAt = workerData.timestamp || syncTimestamp;
        saveCloudflareConfig(config);

        return res.json({
          success: true,
          mode: 'worker',
          persistedToCloudflare: true,
          message: 'All database records synchronized to Cloudflare Worker D1',
          timestamp: config.lastSyncAt,
          syncedCounts: workerData.syncedCounts || {
            schools: school ? 1 : 0,
            students: students.length,
            attendance: attendance.length,
            invoices: invoices.length,
            academics: academics.length,
            announcements: announcements.length,
          },
        });
      } catch (err: any) {
        return res.status(502).json({
          success: false,
          mode: 'worker',
          persistedToCloudflare: false,
          timestamp: syncTimestamp,
          error: `Cloudflare Worker sync failed: ${err.message}`,
        });
      }
    }

    // Standby mode (credentials not configured)
    return res.json({
      success: true,
      mode: 'demo_standby',
      persistedToCloudflare: false,
      message: 'Cloudflare D1 is not configured yet — data saved locally in browser storage only.',
      timestamp: syncTimestamp,
      syncedCounts: {
        schools: school ? 1 : 0,
        students: students.length,
        attendance: attendance.length,
        invoices: invoices.length,
        academics: academics.length,
        announcements: announcements.length,
      },
    });
  });

  // 7. Execute SQL Query Console on Cloudflare D1
  app.post(
    '/api/cloudflare/query',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    async (req: Request, res: Response) => {
      const actor = res.locals.verifiedAdmin as VerifiedAdminContext;
      const config = loadCloudflareConfig();
      const { sql } = req.body;

      if (!sql || typeof sql !== 'string') {
        return res.status(400).json({ success: false, error: 'Valid SQL query required' });
      }

      const sqlSafety = analyzeSqlQuerySafety(sql);
      const trimmed = sqlSafety.trimmed;
      if (!trimmed) {
        return res.status(400).json({ success: false, error: 'Valid SQL query required' });
      }

      // Block destructive DDL commands from interactive SQL console (comment-aware)
      if (sqlSafety.isDestructive) {
        logBackendAdminAudit(
          config,
          actor,
          'CLOUDFLARE_D1_QUERY_BLOCKED',
          'critical',
          '/api/cloudflare/query',
          `Blocked destructive SQL attempt: ${trimmed.slice(0, 120)}`,
          'blocked'
        );
        return res.status(403).json({
          success: false,
          error: '403 Forbidden: Destructive SQL statements (DROP/TRUNCATE/ATTACH/VACUUM) are blocked on the console.',
        });
      }

      // Prevent multi-statement semicolon chaining & write operations for non-Super Admins
      if (!sqlSafety.isReadOnly && actor.adminLevel !== 'super_admin') {
        logBackendAdminAudit(
          config,
          actor,
          'CLOUDFLARE_D1_QUERY_BLOCKED',
          'warning',
          '/api/cloudflare/query',
          sqlSafety.isMultiStatement
            ? `Blocked multi-statement SQL injection attempt by ${actor.adminLevel}: ${trimmed.slice(0, 120)}`
            : `Non-Super Admin attempted write SQL: ${trimmed.slice(0, 120)}`,
          'blocked'
        );
        return res.status(403).json({
          success: false,
          error: sqlSafety.isMultiStatement
            ? '403 Forbidden: Multi-statement SQL execution requires Super Administrator clearance.'
            : '403 Forbidden: Only the Super Administrator may execute single-statement write/mutation SQL.',
        });
      }

      logBackendAdminAudit(
        config,
        actor,
        'CLOUDFLARE_D1_QUERY',
        sqlSafety.isReadOnly ? 'info' : 'warning',
        '/api/cloudflare/query',
        `Executed SQL: ${trimmed.slice(0, 140)}`,
        'success'
      );

      const startTime = Date.now();

      if (hasDirectD1Credentials(config)) {
        try {
          const result = await executeD1Query(config, trimmed);
          const latency = Date.now() - startTime;

          return res.json({
            success: true,
            latencyMs: latency,
            results: result?.[0]?.results || [],
            meta: result?.[0]?.meta || {},
            message: 'Cloudflare D1 Edge',
          });
        } catch (err: any) {
          return res.status(400).json({
            success: false,
            latencyMs: Date.now() - startTime,
            error: err.message,
          });
        }
      }

      if (hasWorkerUrl(config)) {
        try {
          const safeWorkerBase = validateSafeWorkerUrl(config.workerUrl);
          const queryUrl = safeWorkerBase + '/api/query';
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          const bearer = buildWorkerBearerToken(config, safeWorkerBase, res.locals.firebaseIdToken);
          if (bearer) headers.Authorization = `Bearer ${bearer}`;

          const workerRes = await fetch(queryUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ sql: trimmed }),
            redirect: 'error',
          });
          const workerData = await safeFetchJson(workerRes, 'Cloudflare Worker');
          const latency = Date.now() - startTime;

          if (workerRes.ok && workerData.success) {
            return res.json({
              success: true,
              latencyMs: latency,
              results: workerData.results || workerData.result?.results || [],
              meta: workerData.meta || workerData.result?.meta || {},
              message: 'Cloudflare Worker D1',
            });
          }

          return res.status(400).json({
            success: false,
            latencyMs: latency,
            error: workerData.error || 'Worker query execution error',
          });
        } catch (err: any) {
          return res.status(502).json({
            success: false,
            latencyMs: Date.now() - startTime,
            error: err.message,
          });
        }
      }

      if (process.env.NODE_ENV === 'production') {
        return res.status(503).json({
          success: false,
          error: 'Cloudflare D1 credentials are not configured in production.',
        });
      }

      const latency = Math.floor(Math.random() * 20) + 30;
      return res.json({
        success: true,
        latencyMs: latency,
        query: trimmed,
        message: 'Executed against Cloudflare D1 Edge Simulation (Configure D1 credentials for live queries)',
        results: [
          { table_name: 'students', row_count: 12, edge_status: 'STANDBY_LOCAL', latency_avg: '38ms' },
          { table_name: 'attendance', row_count: 72, edge_status: 'STANDBY_LOCAL', latency_avg: '35ms' },
          { table_name: 'fee_invoices', row_count: 12, edge_status: 'STANDBY_LOCAL', latency_avg: '40ms' },
          { table_name: 'academic_records', row_count: 12, edge_status: 'STANDBY_LOCAL', latency_avg: '39ms' },
          { table_name: 'announcements', row_count: 4, edge_status: 'STANDBY_LOCAL', latency_avg: '34ms' },
          { table_name: 'schools', row_count: 1, edge_status: 'STANDBY_LOCAL', latency_avg: '30ms' },
        ],
      });
    }
  );

  // 8. Get raw schema SQL & wrangler.toml content
  app.get(
    '/api/cloudflare/schema-sql',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    (_req: Request, res: Response) => {
      const schemaPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'schema.sql');
      const wranglerPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'wrangler.toml');

      const schemaSql = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf-8') : '';
      const wranglerToml = fs.existsSync(wranglerPath) ? fs.readFileSync(wranglerPath, 'utf-8') : '';

      res.json({
        success: true,
        schemaSql,
        wranglerToml,
      });
    }
  );

  // 9. SQLite Schema & Table Introspection for Cloudflare D1
  app.get(
    '/api/cloudflare/tables',
    requireFirebaseAdmin(['super_admin', 'system_admin']),
    async (_req: Request, res: Response) => {
      const config = loadCloudflareConfig();

    const defaultTables = [
      {
        name: 'students',
        type: 'TABLE (SQLite)',
        description: 'Pupil registry, bio data, enrollment status, and emergency guardian JSON',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'school_id', type: 'TEXT', pk: false, notnull: true },
          { name: 'first_name', type: 'TEXT', pk: false, notnull: true },
          { name: 'last_name', type: 'TEXT', pk: false, notnull: true },
          { name: 'roll_number', type: 'TEXT', pk: false, notnull: true },
          { name: 'grade', type: 'TEXT', pk: false, notnull: true },
          { name: 'section', type: 'TEXT', pk: false, notnull: true },
          { name: 'guardian_json', type: 'TEXT (JSON)', pk: false, notnull: false },
          { name: 'status', type: 'TEXT', pk: false, notnull: false },
        ],
        indexes: ['idx_students_school', 'idx_students_grade', 'idx_students_roll'],
        rowCount: 12,
      },
      {
        name: 'attendance',
        type: 'TABLE (SQLite)',
        description: 'Daily roll-call records, student whereabouts, arrival timestamps, and emergency notes',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'student_id', type: 'TEXT', pk: false, notnull: true },
          { name: 'date', type: 'TEXT', pk: false, notnull: true },
          { name: 'status', type: 'TEXT (CHECK)', pk: false, notnull: true },
          { name: 'time_in', type: 'TEXT', pk: false, notnull: false },
          { name: 'whereabouts', type: 'TEXT', pk: false, notnull: false },
          { name: 'emergency_notes', type: 'TEXT', pk: false, notnull: false },
        ],
        indexes: ['idx_attendance_date', 'idx_attendance_student', 'idx_attendance_status'],
        rowCount: 72,
      },
      {
        name: 'fee_invoices',
        type: 'TABLE (SQLite)',
        description: 'Tuition balances, payments ledger, receipt records, and billing status',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'student_id', type: 'TEXT', pk: false, notnull: true },
          { name: 'invoice_no', type: 'TEXT (UNIQUE)', pk: false, notnull: true },
          { name: 'total_amount', type: 'REAL', pk: false, notnull: true },
          { name: 'paid_amount', type: 'REAL', pk: false, notnull: true },
          { name: 'balance', type: 'REAL', pk: false, notnull: true },
          { name: 'status', type: 'TEXT (CHECK)', pk: false, notnull: true },
          { name: 'payments_json', type: 'TEXT (JSON)', pk: false, notnull: false },
        ],
        indexes: ['idx_invoices_student', 'idx_invoices_status', 'idx_invoices_no'],
        rowCount: 12,
      },
      {
        name: 'academic_records',
        type: 'TABLE (SQLite)',
        description: 'Term exam assessments, CBC competency ratings, core values, and teacher remarks',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'student_id', type: 'TEXT', pk: false, notnull: true },
          { name: 'term', type: 'TEXT', pk: false, notnull: true },
          { name: 'year', type: 'INTEGER', pk: false, notnull: true },
          { name: 'gpa', type: 'REAL', pk: false, notnull: false },
          { name: 'subjects_json', type: 'TEXT (JSON)', pk: false, notnull: true },
          { name: 'teacher_remarks', type: 'TEXT', pk: false, notnull: false },
        ],
        indexes: ['idx_academics_student', 'idx_academics_term_year'],
        rowCount: 12,
      },
      {
        name: 'schools',
        type: 'TABLE (SQLite)',
        description: 'Institution profiles, Ministry accreditation codes, and branding configuration',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'name', type: 'TEXT', pk: false, notnull: true },
          { name: 'code', type: 'TEXT (UNIQUE)', pk: false, notnull: true },
          { name: 'county', type: 'TEXT', pk: false, notnull: true },
          { name: 'principal_name', type: 'TEXT', pk: false, notnull: false },
        ],
        indexes: [],
        rowCount: 3,
      },
      {
        name: 'announcements',
        type: 'TABLE (SQLite)',
        description: 'School circulars, administrative alerts, and parent messaging broadcasts',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'title', type: 'TEXT', pk: false, notnull: true },
          { name: 'category', type: 'TEXT (CHECK)', pk: false, notnull: true },
          { name: 'priority', type: 'TEXT', pk: false, notnull: false },
          { name: 'date', type: 'TEXT', pk: false, notnull: true },
        ],
        indexes: ['idx_announcements_school', 'idx_announcements_category'],
        rowCount: 4,
      },
      {
        name: 'security_audit_logs',
        type: 'TABLE (SQLite)',
        description: 'Administrative access trails, 403 authorization intercepts, and 2FA validations',
        columns: [
          { name: 'id', type: 'TEXT', pk: true, notnull: true },
          { name: 'event_type', type: 'TEXT', pk: false, notnull: true },
          { name: 'severity', type: 'TEXT (CHECK)', pk: false, notnull: true },
          { name: 'actor_email', type: 'TEXT', pk: false, notnull: true },
          { name: 'status', type: 'TEXT', pk: false, notnull: true },
          { name: 'timestamp', type: 'TEXT', pk: false, notnull: true },
        ],
        indexes: ['idx_audit_logs_timestamp', 'idx_audit_logs_event'],
        rowCount: 24,
      },
      {
        name: 'cloudflare_sync_meta',
        type: 'TABLE (SQLite)',
        description: 'Cloudflare D1 edge replication state and database schema versioning marker',
        columns: [
          { name: 'key', type: 'TEXT', pk: true, notnull: true },
          { name: 'value', type: 'TEXT', pk: false, notnull: true },
          { name: 'updated_at', type: 'TEXT', pk: false, notnull: false },
        ],
        indexes: [],
        rowCount: 2,
      },
    ];

    if (hasDirectD1Credentials(config)) {
      try {
        const result = await executeD1Query(
          config,
          "SELECT name, type, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
        );
        const liveTables = result?.[0]?.results || [];
        return res.json({
          success: true,
          engine: 'Cloudflare D1 (SQLite Edge)',
          databaseName: config.databaseName || 'shule101-db',
          tables: defaultTables,
          liveMaster: liveTables,
          isLive: true,
        });
      } catch (err: any) {
        console.warn('Live D1 sqlite_master query fallback:', err.message);
      }
    }

    res.json({
      success: true,
      engine: 'Cloudflare D1 (SQLite Edge Engine)',
      databaseName: config.databaseName || 'shule101-db',
      tables: defaultTables,
      isLive: getConnectionMode(config) !== 'unconfigured',
    });
  });

  // ==========================================================================
  // SCOPED MULTI-ROLE PORTAL API (/api/portal/*) WITH STRICT ABAC & IDOR GUARD
  // ==========================================================================
  const portalDeny = (req: Request, res: Response, principal: ServerPrincipalContext, reason: string, schoolId: string | null = null) => {
    logBackendAdminAudit(
      loadCloudflareConfig(),
      principal,
      'AUTH_FAILURE_403',
      'warning',
      `${req.method} ${req.originalUrl}`,
      reason,
      'blocked',
      schoolId
    );
    return res.status(403).json({
      success: false,
      error: `403 Forbidden: ${reason}`,
    });
  };

  const portalHasDeptScope = (principal: ServerPrincipalContext, scope: string) =>
    principal.adminLevel === 'super_admin' ||
    principal.adminLevel === 'system_admin' ||
    (principal.adminLevel === 'department_admin' &&
      (principal.departmentScope === 'all' || principal.departmentScope === scope));

  const portalHasSchoolAuth = (principal: ServerPrincipalContext, targetSchoolId: string) =>
    principal.isAdmin || principal.authorizedSchoolIds.includes(targetSchoolId);

  async function forwardPortalToWorkerIfConfigured(req: Request, res: Response, config: CloudflareConfig): Promise<boolean> {
    if (hasDirectD1Credentials(config) || !hasWorkerUrl(config)) {
      return false;
    }
    try {
      const safeWorkerBase = validateSafeWorkerUrl(config.workerUrl);
      const targetUrl = `${safeWorkerBase}${req.originalUrl}`;
      const idToken = String(res.locals.firebaseIdToken || '');
      const headers: Record<string, string> = {
        Authorization: `Bearer ${idToken}`,
        Accept: 'application/json',
      };
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        headers['Content-Type'] = 'application/json';
      }
      const workerRes = await fetch(targetUrl, {
        method: req.method,
        headers,
        body: req.method !== 'GET' && req.method !== 'HEAD' ? JSON.stringify(req.body || {}) : undefined,
        redirect: 'error',
      });
      const workerData = await safeFetchJson(workerRes, 'Cloudflare Worker');
      res.status(workerRes.status).json(workerData);
      return true;
    } catch (err: any) {
      res.status(502).json({
        success: false,
        error: `Cloudflare Worker portal proxy error: ${err?.message || 'error'}`,
      });
      return true;
    }
  }

  // 1. GET /api/portal/context
  app.get('/api/portal/context', requirePortalPrincipal(), (_req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    return res.json({
      success: true,
      context: {
        uid: p.uid,
        email: p.email,
        isAdmin: p.isAdmin,
        adminLevel: p.adminLevel,
        departmentScope: p.departmentScope,
        portalRole: p.portalRole,
        schoolId: p.schoolId,
        authorizedSchoolIds: p.authorizedSchoolIds,
        assignedClass: p.assignedClass,
        linkedStudentIds: p.linkedStudentIds,
      },
    });
  });

  // 2. GET /api/portal/students & /api/portal/students/:studentId
  const handleGetPortalStudents = async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.isAdmin && !portalHasDeptScope(p, 'academics') && !portalHasDeptScope(p, 'operations') && !portalHasDeptScope(p, 'finance')) {
      return portalDeny(req, res, p, 'Department administrator scope does not permit pupil directory access.');
    }
    const requestedSchoolId = String(req.query.schoolId || '').trim() || undefined;
    if (requestedSchoolId && !portalHasSchoolAuth(p, requestedSchoolId)) {
      return portalDeny(req, res, p, `Cross-school student read blocked for schoolId "${requestedSchoolId}".`, requestedSchoolId);
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    const targetStudentId = req.params.studentId ? String(req.params.studentId) : undefined;
    if (targetStudentId) {
      const stuRes = await executeD1Query(config, 'SELECT * FROM students WHERE id = ? LIMIT 1', [targetStudentId]);
      const row = stuRes[0]?.results?.[0];
      if (!row) {
        if (p.portalRole === 'parent' && !p.linkedStudentIds.includes(targetStudentId)) {
          return portalDeny(req, res, p, `Parent attempted access to unlinked pupil ${targetStudentId}.`);
        }
        return res.status(404).json({ success: false, error: 'Student not found' });
      }
      if (!portalHasSchoolAuth(p, row.school_id)) {
        return portalDeny(req, res, p, `Cross-school access denied for pupil ${targetStudentId} (${row.school_id}).`, row.school_id);
      }
      if (p.portalRole === 'parent' && !p.linkedStudentIds.includes(row.id)) {
        return portalDeny(req, res, p, `Parent IDOR blocked: ${p.email} is not linked to pupil ${row.id}.`, row.school_id);
      }
      const classSection = `${row.grade}-${row.section}`;
      if (p.portalRole === 'teacher' && classSection !== p.assignedClass) {
        return portalDeny(
          req,
          res,
          p,
          `Teacher class isolation blocked: assigned ${p.assignedClass || 'none'}, requested ${classSection}.`,
          row.school_id
        );
      }
      return res.json({ success: true, student: row });
    }

    let rows: any[] = [];
    if (p.isAdmin) {
      const q = requestedSchoolId
        ? await executeD1Query(config, 'SELECT * FROM students WHERE school_id = ? ORDER BY roll_number ASC', [requestedSchoolId])
        : await executeD1Query(config, 'SELECT * FROM students ORDER BY roll_number ASC');
      rows = q[0]?.results || [];
    } else if (p.portalRole === 'parent') {
      if (p.linkedStudentIds.length > 0) {
        const ph = p.linkedStudentIds.map(() => '?').join(', ');
        const q = await executeD1Query(config, `SELECT * FROM students WHERE id IN (${ph}) ORDER BY roll_number ASC`, p.linkedStudentIds);
        rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
      }
    } else if (p.portalRole === 'teacher') {
      if (!p.assignedClass || !p.authorizedSchoolIds.length) {
        return portalDeny(req, res, p, 'Teacher missing assigned class or active school membership.');
      }
      const [g, sec] = p.assignedClass.split('-');
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT * FROM students WHERE school_id IN (${schPh}) AND grade = ? AND section = ? ORDER BY roll_number ASC`,
        [...p.authorizedSchoolIds, g, sec || 'A']
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    } else {
      if (!p.authorizedSchoolIds.length) {
        return portalDeny(req, res, p, 'Missing authorized school membership.');
      }
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT * FROM students WHERE school_id IN (${schPh}) ORDER BY roll_number ASC`,
        p.authorizedSchoolIds
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    }

    return res.json({ success: true, students: rows });
  };
  app.get('/api/portal/students', requirePortalPrincipal(), handleGetPortalStudents);
  app.get('/api/portal/students/:studentId', requirePortalPrincipal(), handleGetPortalStudents);

  // 3. POST /api/portal/students
  app.post('/api/portal/students', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'parent' || p.portalRole === 'teacher' || (p.isAdmin && !portalHasDeptScope(p, 'operations'))) {
      return portalDeny(req, res, p, 'Role is not permitted to enroll new pupils.');
    }
    const targetSchoolId = String(req.body?.schoolId || p.schoolId || '').trim();
    if (!targetSchoolId || !portalHasSchoolAuth(p, targetSchoolId)) {
      return portalDeny(req, res, p, `Cannot enroll student into unauthorized school "${targetSchoolId}".`, targetSchoolId || null);
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }
    await executeD1Query(
      config,
      `INSERT INTO students (id, school_id, first_name, last_name, roll_number, grade, section, status, guardian_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, grade = excluded.grade, section = excluded.section, updated_at = CURRENT_TIMESTAMP`,
      [
        String(req.body.id || `std-${Date.now()}`),
        targetSchoolId,
        String(req.body.firstName || ''),
        String(req.body.lastName || ''),
        String(req.body.rollNumber || `ADM-${Date.now()}`),
        String(req.body.grade || 'Grade 10'),
        String(req.body.section || 'A'),
        JSON.stringify(req.body.guardian || {}),
      ]
    );
    return res.json({ success: true, schoolId: targetSchoolId });
  });

  // 4. GET & POST /api/portal/attendance
  app.get('/api/portal/attendance', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'finance') {
      return portalDeny(req, res, p, 'Finance division cannot access student attendance registers.');
    }
    if (p.isAdmin && !portalHasDeptScope(p, 'academics') && !portalHasDeptScope(p, 'operations')) {
      return portalDeny(req, res, p, 'Department scope does not include attendance.');
    }
    const requestedSchoolId = String(req.query.schoolId || '').trim() || undefined;
    const requestedStudentId = String(req.query.studentId || '').trim() || undefined;
    if (requestedSchoolId && !portalHasSchoolAuth(p, requestedSchoolId)) {
      return portalDeny(req, res, p, `Cross-school attendance read blocked for "${requestedSchoolId}".`, requestedSchoolId);
    }
    if (requestedStudentId && p.portalRole === 'parent' && !p.linkedStudentIds.includes(requestedStudentId)) {
      return portalDeny(req, res, p, `Parent IDOR blocked on attendance for ${requestedStudentId}.`);
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    let rows: any[] = [];
    if (p.isAdmin) {
      const q = requestedSchoolId
        ? await executeD1Query(config, 'SELECT * FROM attendance WHERE school_id = ? ORDER BY date DESC', [requestedSchoolId])
        : await executeD1Query(config, 'SELECT * FROM attendance ORDER BY date DESC');
      rows = q[0]?.results || [];
    } else if (p.portalRole === 'parent') {
      if (p.linkedStudentIds.length > 0) {
        const ph = p.linkedStudentIds.map(() => '?').join(', ');
        const q = await executeD1Query(config, `SELECT * FROM attendance WHERE student_id IN (${ph}) ORDER BY date DESC`, p.linkedStudentIds);
        rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
      }
    } else if (p.portalRole === 'teacher') {
      if (!p.assignedClass || !p.authorizedSchoolIds.length) {
        return portalDeny(req, res, p, 'Teacher missing assigned class or school membership.');
      }
      const [g, sec] = p.assignedClass.split('-');
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT a.* FROM attendance a INNER JOIN students s ON a.student_id = s.id
         WHERE a.school_id IN (${schPh}) AND s.grade = ? AND s.section = ? ORDER BY a.date DESC`,
        [...p.authorizedSchoolIds, g, sec || 'A']
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    } else {
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT * FROM attendance WHERE school_id IN (${schPh}) ORDER BY date DESC`,
        p.authorizedSchoolIds
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    }

    if (requestedStudentId) {
      const filtered = rows.filter((r: any) => r.student_id === requestedStudentId);
      if (filtered.length === 0 && p.portalRole === 'teacher') {
        return portalDeny(req, res, p, `Teacher cannot inspect attendance for out-of-class pupil ${requestedStudentId}.`);
      }
      rows = filtered;
    }
    return res.json({ success: true, attendance: rows });
  });

  app.post('/api/portal/attendance', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'parent' || p.portalRole === 'finance' || p.portalRole === 'principal') {
      return portalDeny(req, res, p, 'Role is not permitted to modify attendance registers.');
    }
    if (p.isAdmin && !portalHasDeptScope(p, 'academics') && !portalHasDeptScope(p, 'operations')) {
      return portalDeny(req, res, p, 'Department scope cannot modify attendance.');
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    const studentId = String(req.body?.studentId || '').trim();
    const stuQ = await executeD1Query(config, 'SELECT id, school_id, grade, section FROM students WHERE id = ? LIMIT 1', [studentId]);
    const stuRow = stuQ[0]?.results?.[0];
    if (!stuRow) {
      return res.status(404).json({ success: false, error: 'Student not found' });
    }
    if (!portalHasSchoolAuth(p, stuRow.school_id)) {
      return portalDeny(req, res, p, `Cross-school attendance write denied for ${stuRow.school_id}.`, stuRow.school_id);
    }
    if (p.portalRole === 'teacher') {
      const studentClass = `${stuRow.grade}-${stuRow.section}`;
      if (studentClass !== p.assignedClass) {
        return portalDeny(
          req,
          res,
          p,
          `Teacher class isolation blocked attendance write for ${studentClass} (assigned: ${p.assignedClass || 'none'}).`,
          stuRow.school_id
        );
      }
    }
    await executeD1Query(
      config,
      `INSERT INTO attendance (id, school_id, student_id, date, status, notes, whereabouts, reported_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(student_id, date) DO UPDATE SET status = excluded.status, notes = excluded.notes, whereabouts = excluded.whereabouts, updated_at = CURRENT_TIMESTAMP`,
      [
        String(req.body.id || `att-${studentId}-${req.body.date}`),
        stuRow.school_id,
        studentId,
        String(req.body.date || new Date().toISOString().slice(0, 10)),
        String(req.body.status || 'present'),
        req.body.notes || null,
        req.body.whereabouts || null,
        p.email || 'staff',
      ]
    );
    return res.json({ success: true });
  });

  // 5. GET /api/portal/academics & PUT /api/portal/academics/:studentId
  app.get('/api/portal/academics', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'finance') {
      return portalDeny(req, res, p, 'Finance division cannot access student academic transcripts.');
    }
    if (p.isAdmin && !portalHasDeptScope(p, 'academics')) {
      return portalDeny(req, res, p, 'Department scope does not permit academic record access.');
    }
    const requestedSchoolId = String(req.query.schoolId || '').trim() || undefined;
    const requestedStudentId = String(req.query.studentId || '').trim() || undefined;
    if (requestedSchoolId && !portalHasSchoolAuth(p, requestedSchoolId)) {
      return portalDeny(req, res, p, `Cross-school academic access blocked for "${requestedSchoolId}".`, requestedSchoolId);
    }
    if (requestedStudentId && p.portalRole === 'parent' && !p.linkedStudentIds.includes(requestedStudentId)) {
      return portalDeny(req, res, p, `Parent IDOR blocked on academics for ${requestedStudentId}.`);
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    let rows: any[] = [];
    if (p.isAdmin) {
      const q = requestedSchoolId
        ? await executeD1Query(config, 'SELECT * FROM academic_records WHERE school_id = ?', [requestedSchoolId])
        : await executeD1Query(config, 'SELECT * FROM academic_records');
      rows = q[0]?.results || [];
    } else if (p.portalRole === 'parent') {
      if (p.linkedStudentIds.length > 0) {
        const ph = p.linkedStudentIds.map(() => '?').join(', ');
        const q = await executeD1Query(config, `SELECT * FROM academic_records WHERE student_id IN (${ph})`, p.linkedStudentIds);
        rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
      }
    } else if (p.portalRole === 'teacher') {
      if (!p.assignedClass || !p.authorizedSchoolIds.length) {
        return portalDeny(req, res, p, 'Teacher missing assigned class or active school membership.');
      }
      const [g, sec] = p.assignedClass.split('-');
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT ar.* FROM academic_records ar INNER JOIN students s ON ar.student_id = s.id
         WHERE ar.school_id IN (${schPh}) AND s.grade = ? AND s.section = ?`,
        [...p.authorizedSchoolIds, g, sec || 'A']
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    } else {
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT * FROM academic_records WHERE school_id IN (${schPh})`,
        p.authorizedSchoolIds
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    }

    if (requestedStudentId) {
      if (p.portalRole === 'teacher') {
        const stuQ = await executeD1Query(config, 'SELECT school_id, grade, section FROM students WHERE id = ? LIMIT 1', [requestedStudentId]);
        const stu = stuQ[0]?.results?.[0];
        if (!stu || !portalHasSchoolAuth(p, stu.school_id) || `${stu.grade}-${stu.section}` !== p.assignedClass) {
          return portalDeny(req, res, p, `Teacher cannot inspect grades for out-of-class pupil ${requestedStudentId}.`);
        }
      }
      rows = rows.filter((r: any) => r.student_id === requestedStudentId);
    }
    return res.json({ success: true, academics: rows });
  });

  app.put('/api/portal/academics/:studentId', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'parent' || p.portalRole === 'finance') {
      return portalDeny(req, res, p, 'Role is not permitted to modify academic grades.');
    }
    if (p.isAdmin && !portalHasDeptScope(p, 'academics')) {
      return portalDeny(req, res, p, 'Department scope cannot modify academic grades.');
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    const targetStudentId = String(req.params.studentId);
    const stuQ = await executeD1Query(config, 'SELECT id, school_id, grade, section FROM students WHERE id = ? LIMIT 1', [targetStudentId]);
    const stu = stuQ[0]?.results?.[0];
    if (!stu) {
      return res.status(404).json({ success: false, error: 'Student not found' });
    }
    if (!portalHasSchoolAuth(p, stu.school_id)) {
      return portalDeny(req, res, p, `Cross-school grade modification denied for ${stu.school_id}.`, stu.school_id);
    }
    if (p.portalRole === 'teacher' && `${stu.grade}-${stu.section}` !== p.assignedClass) {
      return portalDeny(
        req,
        res,
        p,
        `Teacher class isolation blocked grade edit on ${stu.grade}-${stu.section} (assigned: ${p.assignedClass || 'none'}).`,
        stu.school_id
      );
    }
    await executeD1Query(
      config,
      `UPDATE academic_records SET gpa = COALESCE(?, gpa), subjects_json = COALESCE(?, subjects_json), teacher_remarks = COALESCE(?, teacher_remarks), updated_at = CURRENT_TIMESTAMP
       WHERE student_id = ?`,
      [
        req.body?.overallGpa ?? null,
        req.body?.subjects ? JSON.stringify(req.body.subjects) : null,
        req.body?.conductRemarks ?? null,
        targetStudentId,
      ]
    );
    return res.json({ success: true });
  });

  // 6. FINANCIAL ENDPOINTS (/api/portal/fees*) — EXPLICITLY DENIED TO TEACHERS
  app.get('/api/portal/fees', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'teacher') {
      return portalDeny(req, res, p, 'Teachers are strictly restricted from accessing student fee balances or financial ledgers.');
    }
    if (p.isAdmin && !portalHasDeptScope(p, 'finance')) {
      return portalDeny(req, res, p, 'Department administrator scope does not permit financial ledger access.');
    }
    const requestedSchoolId = String(req.query.schoolId || '').trim() || undefined;
    const requestedStudentId = String(req.query.studentId || '').trim() || undefined;
    if (requestedSchoolId && !portalHasSchoolAuth(p, requestedSchoolId)) {
      return portalDeny(req, res, p, `Cross-school financial read blocked for "${requestedSchoolId}".`, requestedSchoolId);
    }
    if (requestedStudentId && p.portalRole === 'parent' && !p.linkedStudentIds.includes(requestedStudentId)) {
      return portalDeny(req, res, p, `Parent IDOR blocked on fee ledger for unlinked pupil ${requestedStudentId}.`);
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    let rows: any[] = [];
    if (p.isAdmin) {
      const q = requestedSchoolId
        ? await executeD1Query(config, 'SELECT * FROM fee_invoices WHERE school_id = ? ORDER BY issue_date DESC', [requestedSchoolId])
        : await executeD1Query(config, 'SELECT * FROM fee_invoices ORDER BY issue_date DESC');
      rows = q[0]?.results || [];
    } else if (p.portalRole === 'parent') {
      if (p.linkedStudentIds.length > 0) {
        const ph = p.linkedStudentIds.map(() => '?').join(', ');
        const q = await executeD1Query(config, `SELECT * FROM fee_invoices WHERE student_id IN (${ph}) ORDER BY issue_date DESC`, p.linkedStudentIds);
        rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
      }
    } else {
      if (!p.authorizedSchoolIds.length) {
        return portalDeny(req, res, p, 'Missing authorized school membership.');
      }
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT * FROM fee_invoices WHERE school_id IN (${schPh}) ORDER BY issue_date DESC`,
        p.authorizedSchoolIds
      );
      rows = (q[0]?.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
    }

    if (requestedStudentId) {
      rows = rows.filter((r: any) => r.student_id === requestedStudentId);
    }
    return res.json({ success: true, invoices: rows });
  });

  app.post('/api/portal/fees/pay', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole === 'teacher') {
      return portalDeny(req, res, p, 'Teachers cannot record or submit financial fee payments.');
    }
    if (p.isAdmin && !portalHasDeptScope(p, 'finance')) {
      return portalDeny(req, res, p, 'Department scope cannot submit fee payments.');
    }
    if (p.portalRole === 'principal') {
      return portalDeny(req, res, p, 'Fee payment posting requires Finance Bursar or linked Guardian authority.', p.schoolId || null);
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    const invoiceId = String(req.body?.invoiceId || '').trim();
    const invQ = await executeD1Query(config, 'SELECT * FROM fee_invoices WHERE id = ? LIMIT 1', [invoiceId]);
    const inv = invQ[0]?.results?.[0];
    if (!inv) {
      return res.status(404).json({ success: false, error: 'Invoice not found' });
    }
    if (!portalHasSchoolAuth(p, inv.school_id)) {
      return portalDeny(req, res, p, `Cross-school fee payment blocked for ${inv.school_id}.`, inv.school_id);
    }
    if (p.portalRole === 'parent' && !p.linkedStudentIds.includes(inv.student_id)) {
      return portalDeny(req, res, p, `Parent IDOR blocked on fee payment for unlinked pupil ${inv.student_id}.`, inv.school_id);
    }
    const payAmount = Math.max(0, Number(req.body?.amount || 0));
    if (payAmount <= 0) {
      return res.status(400).json({ success: false, error: 'Valid positive payment amount required' });
    }
    const nextPaid = Number(inv.paid_amount || 0) + payAmount;
    const nextBalance = Math.max(0, Number(inv.total_amount || 0) - nextPaid);
    const nextStatus = nextBalance <= 0 ? 'paid' : nextPaid > 0 ? 'partial' : inv.status;
    await executeD1Query(
      config,
      'UPDATE fee_invoices SET paid_amount = ?, balance = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [nextPaid, nextBalance, nextStatus, invoiceId]
    );
    return res.json({ success: true, invoiceId, paidAmount: nextPaid, balance: nextBalance, status: nextStatus });
  });

  app.post('/api/portal/fees/adjust', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (p.portalRole !== 'finance' && !(p.isAdmin && portalHasDeptScope(p, 'finance'))) {
      return portalDeny(req, res, p, 'Only same-school Finance Administrators or Finance Directorate may adjust invoice balances.');
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }

    const invoiceId = String(req.body?.invoiceId || '').trim();
    const invQ = await executeD1Query(config, 'SELECT * FROM fee_invoices WHERE id = ? LIMIT 1', [invoiceId]);
    const inv = invQ[0]?.results?.[0];
    if (!inv) {
      return res.status(404).json({ success: false, error: 'Invoice not found' });
    }
    if (!portalHasSchoolAuth(p, inv.school_id)) {
      return portalDeny(req, res, p, `Cross-school invoice adjustment blocked for ${inv.school_id}.`, inv.school_id);
    }
    const nextTotal = Math.max(0, Number(req.body?.totalAmount ?? inv.total_amount));
    const nextPaid = Math.max(0, Number(req.body?.paidAmount ?? inv.paid_amount));
    const nextBalance = Math.max(0, nextTotal - nextPaid);
    const nextStatus = nextBalance <= 0 ? 'paid' : nextPaid > 0 ? 'partial' : 'pending';
    await executeD1Query(
      config,
      'UPDATE fee_invoices SET total_amount = ?, paid_amount = ?, balance = ?, status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [nextTotal, nextPaid, nextBalance, nextStatus, invoiceId]
    );
    return res.json({
      success: true,
      invoiceId,
      totalAmount: nextTotal,
      paidAmount: nextPaid,
      balance: nextBalance,
      status: nextStatus,
    });
  });

  // 7. GET /api/portal/audit-logs (Directorate IT/All or School-scoped Principal)
  app.get('/api/portal/audit-logs', requirePortalPrincipal(), async (req: Request, res: Response) => {
    const p = res.locals.portalPrincipal as ServerPrincipalContext;
    if (!portalHasDeptScope(p, 'it_security') && p.portalRole !== 'principal') {
      return portalDeny(req, res, p, 'Security audit log access restricted to authorized Administrators or School Principals.');
    }
    const config = loadCloudflareConfig();
    if (await forwardPortalToWorkerIfConfigured(req, res, config)) return;
    if (!hasDirectD1Credentials(config)) {
      return res.status(503).json({ success: false, error: 'D1 database is not configured.' });
    }
    if (p.portalRole === 'principal') {
      if (!p.authorizedSchoolIds.length) {
        return res.json({ success: true, logs: [] });
      }
      const schPh = p.authorizedSchoolIds.map(() => '?').join(', ');
      const q = await executeD1Query(
        config,
        `SELECT * FROM security_audit_logs WHERE school_id IN (${schPh}) ORDER BY timestamp DESC LIMIT 100`,
        p.authorizedSchoolIds
      );
      return res.json({ success: true, logs: q[0]?.results || [] });
    }
    const q = await executeD1Query(config, 'SELECT * FROM security_audit_logs ORDER BY timestamp DESC LIMIT 200');
    return res.json({ success: true, logs: q[0]?.results || [] });
  });

  // ==========================================================================
  // VITE DEVELOPMENT MIDDLEWARE OR PRODUCTION STATIC SERVING
  // ==========================================================================
  if (!options?.skipFrontend) {
    if (process.env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distPath = path.resolve(PROJECT_ROOT, 'dist');
      if (fs.existsSync(distPath)) {
        app.use(express.static(distPath));
        app.get('*', (_req: Request, res: Response) => {
          res.sendFile(path.resolve(distPath, 'index.html'));
        });
      } else {
        app.get('/', (_req: Request, res: Response) => {
          res.json({
            ok: true,
            service: 'Shule 101 Cloudflare D1 Backend API',
            health: '/api/health',
          });
        });
      }
    }
  }

  return app;
}

export async function startServer() {
  const app = await createApp();
  const PORT = parseInt(process.env.PORT || '3000', 10);
  return app.listen(PORT, '0.0.0.0', () => {
    console.log(`Shule 101 Server running with Cloudflare D1 integration on http://0.0.0.0:${PORT}`);
  });
}

if (process.env.SHULE_SKIP_AUTO_LISTEN !== '1') {
  startServer().catch((err) => {
    console.error('Fatal error starting server:', err);
    process.exit(1);
  });
}
