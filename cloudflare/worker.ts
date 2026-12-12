/**
 * ============================================================================
 * CLOUDFLARE WORKER: SHULE 101 D1 EDGE DATABASE & BACKEND API
 * ============================================================================
 * Standalone serverless backend on Cloudflare Workers bound directly to D1 ("DB").
 * Supports both direct Vercel frontend calls (/api/cloudflare/*) and Worker sync routes.
 */

export interface D1PreparedStatement {
  bind(...values: any[]): D1PreparedStatement;
  first<T = unknown>(colName?: string): Promise<T | null>;
  run<T = unknown>(): Promise<{ success: boolean; meta: any; results?: T[] }>;
  all<T = unknown>(): Promise<{ success: boolean; meta: any; results: T[] }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  dump(): Promise<ArrayBuffer>;
  batch<T = unknown>(
    statements: D1PreparedStatement[]
  ): Promise<Array<{ success: boolean; meta: any; results?: T[] }>>;
  exec(query: string): Promise<{ count: number; duration: number }>;
}

export interface Env {
  DB: D1Database;
  ENVIRONMENT?: string;
  APP_NAME?: string;
  DATABASE_NAME?: string;
  ALLOWED_ORIGIN?: string;
  API_SECRET?: string;
  FIREBASE_PROJECT_ID?: string;
  FIRESTORE_DATABASE_ID?: string;
}

const DEFAULT_FIREBASE_PROJECT_ID = 'utilitarian-buckeye-tg33w';
const DEFAULT_FIRESTORE_DB_ID = 'ai-studio-schoolmanagement-1c8a302b-a547-48e3-b287-841011073173';
const VALID_WORKER_UID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
let cachedGoogleJwks: { keys: JsonWebKey[]; expiresAtMs: number } | null = null;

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

function analyzeWorkerSqlSafety(rawSql: string) {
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

function timingSafeEqualString(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function base64UrlToUint8Array(input: string): Uint8Array {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function getGoogleJwks(forceRefresh = false): Promise<JsonWebKey[]> {
  if (!forceRefresh && cachedGoogleJwks && Date.now() < cachedGoogleJwks.expiresAtMs) {
    return cachedGoogleJwks.keys;
  }
  const res = await fetch(
    'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
  );
  if (!res.ok) {
    throw new Error(`Unable to fetch Google JWK keys (HTTP ${res.status})`);
  }
  const data = (await res.json()) as { keys?: JsonWebKey[] };
  const keys = data.keys || [];
  cachedGoogleJwks = { keys, expiresAtMs: Date.now() + 3600_000 };
  return keys;
}

export type WorkerAdminLevel = 'super_admin' | 'system_admin' | 'department_admin' | 'trusted_backend';
export type WorkerPortalRole = 'directorate' | 'principal' | 'finance' | 'teacher' | 'parent';

export interface WorkerAuthContext {
  authorized: boolean;
  statusCode: number;
  error?: string;
  uid?: string;
  actorEmail?: string;
  isAdmin: boolean;
  adminLevel?: WorkerAdminLevel;
  departmentScope?: string;
  portalRole?: WorkerPortalRole;
  schoolId?: string;
  authorizedSchoolIds: string[];
  assignedClass?: string;
  linkedStudentIds: string[];
  bearerToken?: string;
}

async function fetchFirestoreDocWorker(
  fsBase: string,
  docPath: string,
  bearerToken: string
): Promise<{ ok: boolean; status: number; fields?: Record<string, any> }> {
  const res = await fetch(`${fsBase}/${docPath}`, {
    headers: { Authorization: `Bearer ${bearerToken}`, Accept: 'application/json' },
  });
  if (!res.ok) return { ok: false, status: res.status };
  const data = (await res.json()) as { fields?: Record<string, any> };
  return { ok: true, status: res.status, fields: data.fields || {} };
}

async function queryFirestoreParentLinksWorker(
  fsBase: string,
  parentUid: string,
  bearerToken: string
): Promise<Array<{ studentId: string; schoolId: string }>> {
  try {
    const res = await fetch(`${fsBase}:runQuery`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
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

async function resolveWorkerAuthContext(
  request: Request,
  env: Env
): Promise<WorkerAuthContext> {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return {
      authorized: false,
      statusCode: 401,
      isAdmin: false,
      authorizedSchoolIds: [],
      linkedStudentIds: [],
      error: '401 Unauthorized: Missing Bearer authorization token.',
    };
  }
  const token = match[1].trim();

  // Path 1: Trusted server-to-server API_SECRET (server proxy ONLY)
  if (env.API_SECRET && timingSafeEqualString(token, env.API_SECRET.trim())) {
    return {
      authorized: true,
      statusCode: 200,
      uid: 'trusted-backend',
      actorEmail: 'trusted-backend',
      isAdmin: true,
      adminLevel: 'trusted_backend',
      departmentScope: 'all',
      portalRole: 'directorate',
      authorizedSchoolIds: [],
      linkedStudentIds: [],
      bearerToken: token,
    };
  }

  // Path 2: Firebase RS256 ID Token + Live Firestore/D1 Role & Revocation Check
  const parts = token.split('.');
  if (parts.length !== 3) {
    return {
      authorized: false,
      statusCode: 401,
      isAdmin: false,
      authorizedSchoolIds: [],
      linkedStudentIds: [],
      error: '401 Unauthorized: Invalid Bearer credentials.',
    };
  }

  try {
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(headerB64))) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToUint8Array(payloadB64))) as {
      aud?: string;
      iss?: string;
      sub?: string;
      exp?: number;
      iat?: number;
      auth_time?: number;
      email?: string;
      email_verified?: boolean;
    };

    if (header.alg !== 'RS256' || !header.kid) {
      return {
        authorized: false,
        statusCode: 401,
        isAdmin: false,
        authorizedSchoolIds: [],
        linkedStudentIds: [],
        error: 'Unsupported token header',
      };
    }

    let keys = await getGoogleJwks(false);
    let jwk = keys.find((k: any) => k.kid === header.kid);
    if (!jwk) {
      keys = await getGoogleJwks(true);
      jwk = keys.find((k: any) => k.kid === header.kid);
    }
    if (!jwk) {
      return {
        authorized: false,
        statusCode: 401,
        isAdmin: false,
        authorizedSchoolIds: [],
        linkedStudentIds: [],
        error: 'Unrecognized signing key ID',
      };
    }

    const cryptoKey = await crypto.subtle.importKey(
      'jwk',
      jwk,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigBytes = base64UrlToUint8Array(sigB64);
    const signedBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const sigValid = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      cryptoKey,
      sigBytes.buffer as ArrayBuffer,
      signedBytes.buffer as ArrayBuffer
    );

    const projectId = env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID;
    const dbId = env.FIRESTORE_DATABASE_ID || DEFAULT_FIRESTORE_DB_ID;
    const nowSec = Math.floor(Date.now() / 1000);

    if (
      !sigValid ||
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      !payload.sub ||
      typeof payload.sub !== 'string' ||
      !VALID_WORKER_UID_REGEX.test(payload.sub) ||
      typeof payload.exp !== 'number' ||
      payload.exp <= nowSec ||
      typeof payload.iat !== 'number' ||
      payload.iat > nowSec + 300 ||
      !payload.email_verified ||
      !payload.email
    ) {
      return {
        authorized: false,
        statusCode: 401,
        isAdmin: false,
        authorizedSchoolIds: [],
        linkedStudentIds: [],
        error: '401 Unauthorized: Invalid or expired token claims',
      };
    }

    const uid = payload.sub;
    const email = payload.email.trim().toLowerCase();
    const authTimeMs = (typeof payload.auth_time === 'number' ? payload.auth_time : payload.iat || 0) * 1000;
    const fsBase = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(dbId)}/documents`;

    // Check live Super Admin succession config (UID-anchored)
    let hasSuccessionDoc = false;
    let primarySuperAdminUid = '';
    let primarySuperAdminEmail = '';
    try {
      const succRes = await fetchFirestoreDocWorker(fsBase, 'admin_security/succession_config', token);
      if (succRes.ok && succRes.fields) {
        hasSuccessionDoc = true;
        primarySuperAdminUid = succRes.fields.primarySuperAdminUid?.stringValue?.trim() || '';
        primarySuperAdminEmail =
          succRes.fields.primarySuperAdminEmail?.stringValue?.trim().toLowerCase() || '';
      }
    } catch {
      // Non-super-admins receive 403 on succession_config
    }

    const isPrimaryOwner = Boolean(
      hasSuccessionDoc &&
        primarySuperAdminUid &&
        uid === primarySuperAdminUid &&
        (!primarySuperAdminEmail || email === primarySuperAdminEmail)
    );

    // 1. Check immediate revocation marker (/admin_revocations/{uid}) and directory status (/user_directory/{uid})
    {
      let revRes: Response;
      try {
        revRes = await fetch(`${fsBase}/admin_revocations/${encodeURIComponent(uid)}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch {
        return {
          authorized: false,
          statusCode: 503,
          isAdmin: false,
          authorizedSchoolIds: [],
          linkedStudentIds: [],
          error: '503 Service Unavailable: Unable to verify revocation status.',
        };
      }
      if (revRes.status !== 404 && !revRes.ok) {
        return {
          authorized: false,
          statusCode: 503,
          isAdmin: false,
          authorizedSchoolIds: [],
          linkedStudentIds: [],
          error: '503 Service Unavailable: Revocation verification check failed.',
        };
      }
      if (revRes.ok) {
        const revJson = (await revRes.json()) as { fields?: { revokedAt?: { timestampValue?: string } } };
        const revokedIso = revJson.fields?.revokedAt?.timestampValue;
        if (revokedIso && authTimeMs < Date.parse(revokedIso)) {
          return {
            authorized: false,
            statusCode: 401,
            isAdmin: false,
            authorizedSchoolIds: [],
            linkedStudentIds: [],
            error: '401 Session Revoked: Credentials were revoked after sign-in.',
          };
        }
      }

      const dirDoc = await fetchFirestoreDocWorker(fsBase, `user_directory/${encodeURIComponent(uid)}`, token);
      if (dirDoc.ok && dirDoc.fields?.accountStatus?.stringValue === 'revoked') {
        return {
          authorized: false,
          statusCode: 403,
          isAdmin: false,
          authorizedSchoolIds: [],
          linkedStudentIds: [],
          error: '403 Forbidden: Account status is revoked.',
        };
      }
    }

    // 2. Check live /admins/{uid} for Directorate tiers
    const adminDoc = await fetchFirestoreDocWorker(fsBase, `admins/${encodeURIComponent(uid)}`, token);
    if (isPrimaryOwner || adminDoc.ok) {
      const rawLevel = adminDoc.fields?.adminLevel?.stringValue;
      const isEffectiveSuperAdmin =
        isPrimaryOwner || (rawLevel === 'super_admin' && (!hasSuccessionDoc || primarySuperAdminUid === uid));
      const level: WorkerAdminLevel = isEffectiveSuperAdmin
        ? 'super_admin'
        : rawLevel === 'system_admin' || rawLevel === 'department_admin'
        ? rawLevel
        : 'department_admin';
      const departmentScope = isEffectiveSuperAdmin
        ? 'all'
        : adminDoc.fields?.departmentScope?.stringValue || (level === 'system_admin' ? 'all' : 'operations');

      return {
        authorized: true,
        statusCode: 200,
        uid,
        actorEmail: email,
        isAdmin: true,
        adminLevel: level,
        departmentScope,
        portalRole: 'directorate',
        authorizedSchoolIds: [],
        linkedStudentIds: [],
        bearerToken: token,
      };
    }

    // 3. Resolve non-admin School Membership from Firestore /school_memberships/{uid} or D1 user_access_grants
    let portalRole: WorkerPortalRole | undefined;
    let schoolId: string | undefined;
    let authorizedSchoolIds: string[] = [];
    let assignedClass: string | undefined;

    const memberDoc = await fetchFirestoreDocWorker(fsBase, `school_memberships/${encodeURIComponent(uid)}`, token);
    if (memberDoc.ok && memberDoc.fields) {
      if (memberDoc.fields.status?.stringValue === 'revoked') {
        return {
          authorized: false,
          statusCode: 403,
          isAdmin: false,
          authorizedSchoolIds: [],
          linkedStudentIds: [],
          error: '403 Forbidden: School membership has been revoked.',
        };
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

    // Check D1 user_access_grants if Firestore school_memberships wasn't found
    if (!portalRole) {
      try {
        const grantRow = await env.DB.prepare(
          'SELECT school_id, authorized_school_ids_json, role, staff_division, assigned_class, account_status FROM user_access_grants WHERE uid = ? OR LOWER(email) = ? LIMIT 1'
        )
          .bind(uid, email)
          .first<{
            school_id: string;
            authorized_school_ids_json?: string;
            role: string;
            staff_division?: string;
            assigned_class?: string;
            account_status: string;
          }>();
        if (grantRow) {
          if (grantRow.account_status === 'revoked') {
            return {
              authorized: false,
              statusCode: 403,
              isAdmin: false,
              authorizedSchoolIds: [],
              linkedStudentIds: [],
              error: '403 Forbidden: User access grant is revoked.',
            };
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
        // Table may not exist yet prior to init-schema
      }
    }

    // Resolve parent_student_links (Firestore + D1)
    const linkedStudentSet = new Set<string>();
    const linkedSchoolSet = new Set<string>(authorizedSchoolIds);

    const fsLinks = await queryFirestoreParentLinksWorker(fsBase, uid, token);
    for (const lnk of fsLinks) {
      linkedStudentSet.add(lnk.studentId);
      linkedSchoolSet.add(lnk.schoolId);
    }

    try {
      const d1Links = await env.DB.prepare(
        "SELECT student_id, school_id FROM parent_student_links WHERE (parent_uid = ? OR LOWER(parent_email) = ?) AND portal_access_status = 'active'"
      )
        .bind(uid, email)
        .all<{ student_id: string; school_id: string }>();
      for (const row of d1Links.results || []) {
        linkedStudentSet.add(row.student_id);
        linkedSchoolSet.add(row.school_id);
      }
    } catch {
      // Table may not exist yet prior to init-schema
    }

    if (!portalRole && linkedStudentSet.size > 0) {
      portalRole = 'parent';
    }

    if (!portalRole) {
      // Check users/{uid}/public/profile ONLY to identify unlinked parent vs unapproved staff (least privilege: no data access granted without membership or parent link)
      const pubDoc = await fetchFirestoreDocWorker(fsBase, `users/${encodeURIComponent(uid)}/public/profile`, token);
      if (pubDoc.ok && pubDoc.fields?.role?.stringValue === 'parent') {
        portalRole = 'parent';
        if (pubDoc.fields.schoolId?.stringValue) {
          schoolId = pubDoc.fields.schoolId.stringValue;
          linkedSchoolSet.add(schoolId);
        }
      } else {
        return {
          authorized: false,
          statusCode: 403,
          isAdmin: false,
          authorizedSchoolIds: [],
          linkedStudentIds: [],
          error: '403 Forbidden: No active school membership or verified parent-student link assigned.',
        };
      }
    }

    const finalSchools = Array.from(linkedSchoolSet).filter(Boolean);
    return {
      authorized: true,
      statusCode: 200,
      uid,
      actorEmail: email,
      isAdmin: false,
      portalRole,
      schoolId: schoolId || finalSchools[0],
      authorizedSchoolIds: finalSchools,
      assignedClass,
      linkedStudentIds: Array.from(linkedStudentSet),
      bearerToken: token,
    };
  } catch (err: any) {
    return {
      authorized: false,
      statusCode: 401,
      isAdmin: false,
      authorizedSchoolIds: [],
      linkedStudentIds: [],
      error: `401 Unauthorized: ${err?.message || 'Verification failed'}`,
    };
  }
}

async function logWorkerSecurityAudit(
  db: D1Database,
  schoolId: string | null,
  eventType: string,
  severity: 'info' | 'warning' | 'critical',
  actorEmail: string,
  targetResource: string,
  details: string,
  status: 'success' | 'blocked' | 'flagged'
): Promise<void> {
  try {
    const id = `wrk_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await db
      .prepare(
        `INSERT INTO security_audit_logs (id, school_id, event_type, severity, actor_email, ip_address, target_resource, details, status, timestamp)
         VALUES (?, ?, ?, ?, ?, 'cloudflare-worker', ?, ?, ?, datetime('now'))`
      )
      .bind(id, schoolId, eventType, severity, actorEmail, targetResource, details.slice(0, 480), status)
      .run();
  } catch {
    // Non-blocking audit log persistence
  }
}

const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS schools (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    level TEXT NOT NULL,
    county TEXT NOT NULL,
    sub_county TEXT,
    logo TEXT,
    motto TEXT,
    address TEXT,
    phone TEXT,
    email TEXT,
    principal_name TEXT,
    primary_color TEXT DEFAULT '#4F46E5',
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    roll_number TEXT NOT NULL,
    grade TEXT NOT NULL,
    section TEXT NOT NULL,
    gender TEXT,
    dob TEXT,
    admission_date TEXT,
    avatar TEXT,
    status TEXT DEFAULT 'active',
    guardian_json TEXT,
    emergency_contacts_json TEXT,
    medical_notes TEXT,
    metadata_json TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_students_school ON students(school_id)`,
  `CREATE INDEX IF NOT EXISTS idx_students_grade ON students(grade)`,
  `CREATE INDEX IF NOT EXISTS idx_students_roll ON students(roll_number)`,
  `CREATE TABLE IF NOT EXISTS attendance (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    date TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('present', 'absent', 'late', 'excused')),
    notes TEXT,
    time_in TEXT,
    whereabouts TEXT,
    emergency_notes TEXT,
    reported_by TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(student_id, date),
    FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date)`,
  `CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance(student_id)`,
  `CREATE INDEX IF NOT EXISTS idx_attendance_status ON attendance(status)`,
  `CREATE TABLE IF NOT EXISTS academic_records (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    term TEXT NOT NULL,
    year INTEGER NOT NULL,
    gpa REAL,
    rank INTEGER,
    attendance_rate REAL,
    subjects_json TEXT NOT NULL,
    cbc_competencies_json TEXT,
    cbc_values_json TEXT,
    teacher_remarks TEXT,
    principal_remarks TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(student_id, term, year),
    FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_academics_student ON academic_records(student_id)`,
  `CREATE INDEX IF NOT EXISTS idx_academics_term_year ON academic_records(term, year)`,
  `CREATE TABLE IF NOT EXISTS fee_invoices (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    invoice_no TEXT NOT NULL UNIQUE,
    term TEXT NOT NULL,
    year INTEGER NOT NULL,
    issue_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    total_amount REAL NOT NULL,
    paid_amount REAL NOT NULL DEFAULT 0,
    balance REAL NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('paid', 'partial', 'pending', 'overdue')),
    items_json TEXT NOT NULL,
    payments_json TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_student ON fee_invoices(student_id)`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_status ON fee_invoices(status)`,
  `CREATE INDEX IF NOT EXISTS idx_invoices_no ON fee_invoices(invoice_no)`,
  `CREATE TABLE IF NOT EXISTS announcements (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    date TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('general', 'academic', 'emergency', 'finance', 'event')),
    author_name TEXT NOT NULL,
    author_role TEXT NOT NULL,
    priority TEXT DEFAULT 'normal' CHECK(priority IN ('normal', 'high', 'urgent')),
    target_audience TEXT DEFAULT 'all',
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_announcements_school ON announcements(school_id)`,
  `CREATE INDEX IF NOT EXISTS idx_announcements_category ON announcements(category)`,
  `CREATE TABLE IF NOT EXISTS security_audit_logs (
    id TEXT PRIMARY KEY,
    school_id TEXT,
    event_type TEXT NOT NULL,
    severity TEXT NOT NULL CHECK(severity IN ('info', 'warning', 'critical')),
    actor_email TEXT NOT NULL,
    ip_address TEXT,
    target_resource TEXT NOT NULL,
    details TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('success', 'blocked', 'flagged')),
    timestamp TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON security_audit_logs(timestamp)`,
  `CREATE INDEX IF NOT EXISTS idx_audit_logs_event ON security_audit_logs(event_type)`,
  `CREATE TABLE IF NOT EXISTS parent_student_links (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    student_id TEXT NOT NULL,
    parent_uid TEXT,
    parent_email TEXT NOT NULL,
    relationship TEXT NOT NULL DEFAULT 'Guardian',
    portal_access_status TEXT NOT NULL DEFAULT 'active' CHECK(portal_access_status IN ('active', 'pending_invitation', 'suspended', 'revoked')),
    access_code TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    updated_at TEXT DEFAULT (datetime('now')),
    UNIQUE(parent_email, student_id),
    FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
    FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS idx_parent_links_uid ON parent_student_links(parent_uid)`,
  `CREATE INDEX IF NOT EXISTS idx_parent_links_email ON parent_student_links(parent_email)`,
  `CREATE INDEX IF NOT EXISTS idx_parent_links_student ON parent_student_links(student_id)`,
  `CREATE INDEX IF NOT EXISTS idx_parent_links_school ON parent_student_links(school_id)`,
  `CREATE TABLE IF NOT EXISTS user_access_grants (
    uid TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    school_id TEXT NOT NULL,
    authorized_school_ids_json TEXT,
    role TEXT NOT NULL CHECK(role IN ('parent', 'teacher', 'finance', 'principal')),
    staff_division TEXT,
    assigned_class TEXT,
    account_status TEXT NOT NULL DEFAULT 'active' CHECK(account_status IN ('active', 'revoked')),
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `CREATE INDEX IF NOT EXISTS idx_access_grants_email ON user_access_grants(email)`,
  `CREATE INDEX IF NOT EXISTS idx_access_grants_school ON user_access_grants(school_id)`,
  `CREATE TABLE IF NOT EXISTS cloudflare_sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) VALUES ('schema_version', '1.1.0', datetime('now'))`,
  `INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) VALUES ('system_name', 'Shule 101 Cloudflare D1 Edge Database', datetime('now'))`,
];

const SCHEMA_TABLE_NAMES = [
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
];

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

function resolveCorsOrigin(request: Request, env: Env, isPublicHealth: boolean, workerOrigin: string): string {
  const allowedEnv = (env.ALLOWED_ORIGIN || '').trim();
  const requestOrigin = (request.headers.get('Origin') || '').replace(/\/+$/, '');

  if (isPublicHealth && (!allowedEnv || allowedEnv === '*')) {
    return '*';
  }
  if (!requestOrigin) return '';
  if (requestOrigin === workerOrigin) return requestOrigin;
  if (!allowedEnv || allowedEnv === '*') {
    return '';
  }

  const patterns = allowedEnv.split(',').map((p) => p.trim().replace(/\/+$/, '')).filter(Boolean);
  for (const pattern of patterns) {
    if (pattern === requestOrigin) return requestOrigin;
    if (pattern.startsWith('https://*.')) {
      const suffix = pattern.slice('https://*'.length); // ".vercel.app"
      if (requestOrigin.startsWith('https://') && requestOrigin.endsWith(suffix)) {
        return requestOrigin;
      }
    }
  }
  return '';
}

async function ensureWorkerSchema(db: D1Database): Promise<void> {
  await db.batch(SCHEMA_STATEMENTS.map((sql) => db.prepare(sql)));
}

async function pullAllFromD1(db: D1Database) {
  const runBatch = () =>
    db.batch([
      db.prepare('SELECT * FROM schools ORDER BY updated_at DESC'),
      db.prepare('SELECT * FROM students ORDER BY roll_number ASC'),
      db.prepare('SELECT * FROM attendance ORDER BY date DESC'),
      db.prepare('SELECT * FROM fee_invoices ORDER BY issue_date DESC'),
      db.prepare('SELECT * FROM academic_records ORDER BY year DESC, term DESC'),
      db.prepare('SELECT * FROM announcements ORDER BY date DESC'),
      db.prepare("SELECT * FROM cloudflare_sync_meta WHERE key = 'last_sync_timestamp'"),
    ]);

  let results;
  try {
    results = await runBatch();
  } catch (err: any) {
    if (String(err?.message || '').toLowerCase().includes('no such table')) {
      await ensureWorkerSchema(db);
      results = await runBatch();
    } else {
      throw err;
    }
  }

  const [schoolsRes, studentsRes, attendanceRes, invoicesRes, academicsRes, announcementsRes, metaRes] =
    results;

  const schools = (schoolsRes.results || []).map((row: any) => {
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

  const students = (studentsRes.results || []).map((row: any) => {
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

  const attendance = (attendanceRes.results || []).map((row: any) => ({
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

  const invoices = (invoicesRes.results || []).map((row: any) => ({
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

  const academics = (academicsRes.results || []).map((row: any) => {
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

  const announcements = (announcementsRes.results || []).map((row: any) => {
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

  const lastSyncRow = (metaRes.results || [])[0] as any;
  return {
    lastSyncAt: lastSyncRow?.value || null,
    data: {
      school: schools[0] || null,
      schools,
      students,
      attendance,
      invoices,
      academics,
      announcements,
    },
  };
}

async function pushAllToD1(db: D1Database, payload: any) {
  const {
    students = [],
    attendance = [],
    invoices = [],
    academics = [],
    announcements = [],
    school,
  } = payload || {};

  const statements: D1PreparedStatement[] = [];
  const schoolId = school?.id || 'sch-01';

  // Ensure every referenced schoolId exists as FK parent before child inserts
  const referencedSchools = new Set<string>([schoolId]);
  for (const s of students) if (s.schoolId) referencedSchools.add(s.schoolId);
  for (const a of attendance) if (a.schoolId) referencedSchools.add(a.schoolId);
  for (const inv of invoices) if (inv.schoolId) referencedSchools.add(inv.schoolId);
  for (const rec of academics) if (rec.schoolId) referencedSchools.add(rec.schoolId);
  for (const ann of announcements) if (ann.schoolId) referencedSchools.add(ann.schoolId);

  // 1. Upsert School
  if (school) {
    statements.push(
      db
        .prepare(
          `INSERT INTO schools (id, name, code, level, county, sub_county, logo, motto, address, phone, email, principal_name, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             code = excluded.code,
             level = excluded.level,
             county = excluded.county,
             sub_county = excluded.sub_county,
             address = excluded.address,
             phone = excluded.phone,
             email = excluded.email,
             principal_name = excluded.principal_name,
             updated_at = datetime('now');`
        )
        .bind(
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
          school.principalName || ''
        )
    );
  }
  for (const refSchoolId of referencedSchools) {
    if (!school || refSchoolId !== school.id) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO schools (id, name, code, level, county)
             VALUES (?, ?, ?, 'National School', 'Nairobi')`
          )
          .bind(refSchoolId, `Institution ${refSchoolId}`, refSchoolId.toUpperCase().slice(0, 16))
      );
    }
  }

  // 2. Upsert Students
  for (const s of students) {
    const recSchoolId = s.schoolId || schoolId;
    statements.push(
      db
        .prepare(
          `INSERT INTO students (id, school_id, first_name, last_name, roll_number, grade, section, gender, dob, admission_date, avatar, status, guardian_json, metadata_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(id) DO UPDATE SET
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
             updated_at = datetime('now');`
        )
        .bind(
          s.id,
          recSchoolId,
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
          })
        )
    );
  }

  // 3. Upsert Attendance
  for (const a of attendance) {
    const recSchoolId = a.schoolId || schoolId;
    statements.push(
      db
        .prepare(
          `INSERT INTO attendance (id, school_id, student_id, date, status, notes, time_in, whereabouts, emergency_notes, reported_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(student_id, date) DO UPDATE SET
             school_id = excluded.school_id,
             status = excluded.status,
             notes = excluded.notes,
             time_in = excluded.time_in,
             whereabouts = excluded.whereabouts,
             emergency_notes = excluded.emergency_notes,
             reported_by = excluded.reported_by,
             updated_at = datetime('now');`
        )
        .bind(
          a.id || `att-${a.studentId}-${a.date}`,
          recSchoolId,
          a.studentId,
          a.date,
          a.status,
          a.notes || null,
          a.timeIn || null,
          a.whereabouts || null,
          a.emergencyNotes || null,
          a.reportedBy || null
        )
    );
  }

  // 4. Upsert Fee Invoices
  for (const inv of invoices) {
    const recSchoolId = inv.schoolId || schoolId;
    statements.push(
      db
        .prepare(
          `INSERT INTO fee_invoices (id, school_id, student_id, invoice_no, term, year, issue_date, due_date, total_amount, paid_amount, balance, status, items_json, payments_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(id) DO UPDATE SET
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
             updated_at = datetime('now');`
        )
        .bind(
          inv.id,
          recSchoolId,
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
          JSON.stringify(inv.paymentHistory || inv.payments || [])
        )
    );
  }

  // 5. Upsert Academic Records
  for (const rec of academics) {
    const recSchoolId = rec.schoolId || schoolId;
    const recId = `acad-${rec.studentId}-${rec.term}-${rec.academicYear}`.replace(/\s+/g, '_');
    statements.push(
      db
        .prepare(
          `INSERT INTO academic_records (id, school_id, student_id, term, year, gpa, rank, attendance_rate, subjects_json, cbc_competencies_json, teacher_remarks, principal_remarks, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(student_id, term, year) DO UPDATE SET
             school_id = excluded.school_id,
             gpa = excluded.gpa,
             rank = excluded.rank,
             attendance_rate = excluded.attendance_rate,
             subjects_json = excluded.subjects_json,
             cbc_competencies_json = excluded.cbc_competencies_json,
             teacher_remarks = excluded.teacher_remarks,
             principal_remarks = excluded.principal_remarks,
             updated_at = datetime('now');`
        )
        .bind(
          recId,
          recSchoolId,
          rec.studentId,
          rec.term,
          rec.academicYear || '2026',
          Number(rec.overallGpa || 0),
          Number(rec.rank || 0),
          Number(rec.attendancePercentage || 100),
          JSON.stringify(rec.subjects || []),
          JSON.stringify({ totalStudentsInClass: rec.totalStudentsInClass || 40 }),
          rec.conductRemarks || '',
          rec.principalRemarks || ''
        )
    );
  }

  // 6. Upsert Announcements
  for (const ann of announcements) {
    const recSchoolId = ann.schoolId || schoolId;
    statements.push(
      db
        .prepare(
          `INSERT INTO announcements (id, school_id, title, content, date, category, author_name, author_role, priority, target_audience)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             school_id = excluded.school_id,
             title = excluded.title,
             content = excluded.content,
             date = excluded.date,
             category = excluded.category,
             author_name = excluded.author_name,
             author_role = excluded.author_role,
             priority = excluded.priority,
             target_audience = excluded.target_audience;`
        )
        .bind(
          ann.id,
          recSchoolId,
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
          })
        )
    );
  }

  const syncTimestamp = new Date().toISOString();
  statements.push(
    db
      .prepare(
        `INSERT INTO cloudflare_sync_meta (key, value, updated_at)
         VALUES ('last_sync_timestamp', ?, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now');`
      )
      .bind(syncTimestamp)
  );

  const runBatches = async () => {
    for (let i = 0; i < statements.length; i += 50) {
      await db.batch(statements.slice(i, i + 50));
    }
  };

  try {
    await runBatches();
  } catch (err: any) {
    if (String(err?.message || '').toLowerCase().includes('no such table')) {
      await ensureWorkerSchema(db);
      await runBatches();
    } else {
      throw err;
    }
  }

  return {
    syncTimestamp,
    syncedCounts: {
      schools: school ? 1 : 0,
      students: students.length,
      attendance: attendance.length,
      invoices: invoices.length,
      academics: academics.length,
      announcements: announcements.length,
    },
  };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const isPublicHealth = url.pathname === '/' || url.pathname === '/health' || url.pathname === '/api/health';
    const corsOrigin = resolveCorsOrigin(request, env, isPublicHealth, url.origin);

    // CORS preflight handling
    if (request.method === 'OPTIONS') {
      const headers: Record<string, string> = {
        'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization, Accept',
        'Access-Control-Max-Age': '86400',
      };
      if (corsOrigin) {
        headers['Access-Control-Allow-Origin'] = corsOrigin;
        if (corsOrigin !== '*') headers['Vary'] = 'Origin';
      }
      return new Response(null, { status: 204, headers });
    }

    const corsHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (corsOrigin) {
      corsHeaders['Access-Control-Allow-Origin'] = corsOrigin;
      if (corsOrigin !== '*') corsHeaders['Vary'] = 'Origin';
    }

    // Fail-closed authentication check on all non-health endpoints
    let authContext: WorkerAuthContext | null = null;
    if (!isPublicHealth) {
      authContext = await resolveWorkerAuthContext(request, env);
      if (!authContext.authorized) {
        return new Response(
          JSON.stringify({ success: false, error: authContext.error || 'Unauthorized' }),
          {
            status: authContext.statusCode,
            headers: corsHeaders,
          }
        );
      }
    }

    // Root & Health Check
    if (url.pathname === '/' || url.pathname === '/health' || url.pathname === '/api/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          status: 'ok',
          service: 'Shule 101 Cloudflare D1 Edge API',
          mode: 'worker',
          databaseName: env.DATABASE_NAME || 'shule101-db',
          timestamp: new Date().toISOString(),
          edgeLocation: (request as any).cf?.colo || 'EDGE',
        }),
        { headers: corsHeaders }
      );
    }

    // ========================================================================
    // SCOPED MULTI-ROLE PORTAL API (/api/portal/*) WITH STRICT ABAC & IDOR GUARD
    // ========================================================================
    if (url.pathname.startsWith('/api/portal/') && authContext) {
      const denyPortal = async (reason: string, schoolId: string | null = null) => {
        await logWorkerSecurityAudit(
          env.DB,
          schoolId,
          'AUTH_FAILURE_403',
          'warning',
          authContext!.actorEmail || 'unknown',
          `${request.method} ${url.pathname}`,
          reason,
          'blocked'
        );
        return new Response(JSON.stringify({ success: false, error: `403 Forbidden: ${reason}` }), {
          status: 403,
          headers: corsHeaders,
        });
      };

      const isDirectorate = authContext.isAdmin;
      const isSuperOrSystem =
        authContext.adminLevel === 'super_admin' ||
        authContext.adminLevel === 'system_admin' ||
        authContext.adminLevel === 'trusted_backend';
      const hasDeptScope = (scope: string) =>
        isSuperOrSystem ||
        (authContext!.adminLevel === 'department_admin' &&
          (authContext!.departmentScope === 'all' || authContext!.departmentScope === scope));

      const hasSchoolAuth = (targetSchoolId: string) =>
        isDirectorate || authContext!.authorizedSchoolIds.includes(targetSchoolId);

      // GET /api/portal/context
      if (url.pathname === '/api/portal/context' && request.method === 'GET') {
        return new Response(
          JSON.stringify({
            success: true,
            context: {
              uid: authContext.uid,
              email: authContext.actorEmail,
              isAdmin: authContext.isAdmin,
              adminLevel: authContext.adminLevel,
              departmentScope: authContext.departmentScope,
              portalRole: authContext.portalRole,
              schoolId: authContext.schoolId,
              authorizedSchoolIds: authContext.authorizedSchoolIds,
              assignedClass: authContext.assignedClass,
              linkedStudentIds: authContext.linkedStudentIds,
            },
          }),
          { headers: corsHeaders }
        );
      }

      // GET /api/portal/students & GET /api/portal/students/:id
      if (
        (url.pathname === '/api/portal/students' || url.pathname.startsWith('/api/portal/students/')) &&
        request.method === 'GET'
      ) {
        if (isDirectorate && !hasDeptScope('academics') && !hasDeptScope('operations') && !hasDeptScope('finance')) {
          return denyPortal('Department administrator scope does not permit pupil directory access.');
        }

        const requestedSchoolId = url.searchParams.get('schoolId')?.trim();
        if (requestedSchoolId && !hasSchoolAuth(requestedSchoolId)) {
          return denyPortal(
            `Cross-school student read blocked for schoolId "${requestedSchoolId}".`,
            requestedSchoolId
          );
        }

        const targetStudentId =
          url.pathname.startsWith('/api/portal/students/')
            ? decodeURIComponent(url.pathname.slice('/api/portal/students/'.length))
            : undefined;

        if (targetStudentId) {
          const row = await env.DB.prepare('SELECT * FROM students WHERE id = ? LIMIT 1')
            .bind(targetStudentId)
            .first<any>();
          if (!row) {
            if (authContext.portalRole === 'parent' && !authContext.linkedStudentIds.includes(targetStudentId)) {
              return denyPortal(`Parent attempted access to unlinked pupil ${targetStudentId}.`);
            }
            return new Response(JSON.stringify({ success: false, error: 'Student not found' }), {
              status: 404,
              headers: corsHeaders,
            });
          }
          if (!hasSchoolAuth(row.school_id)) {
            return denyPortal(`Cross-school access denied for pupil ${targetStudentId} (${row.school_id}).`, row.school_id);
          }
          if (authContext.portalRole === 'parent' && !authContext.linkedStudentIds.includes(row.id)) {
            return denyPortal(`Parent IDOR blocked: ${authContext.actorEmail} is not linked to pupil ${row.id}.`, row.school_id);
          }
          const classSection = `${row.grade}-${row.section}`;
          if (authContext.portalRole === 'teacher' && classSection !== authContext.assignedClass) {
            return denyPortal(
              `Teacher class isolation blocked: assigned ${authContext.assignedClass || 'none'}, requested ${classSection}.`,
              row.school_id
            );
          }
          return new Response(JSON.stringify({ success: true, student: row }), { headers: corsHeaders });
        }

        // Collection query strictly filtered by role/school/class/links
        let rows: any[] = [];
        if (isDirectorate) {
          const res = requestedSchoolId
            ? await env.DB.prepare('SELECT * FROM students WHERE school_id = ? ORDER BY roll_number ASC')
                .bind(requestedSchoolId)
                .all()
            : await env.DB.prepare('SELECT * FROM students ORDER BY roll_number ASC').all();
          rows = res.results || [];
        } else if (authContext.portalRole === 'parent') {
          if (authContext.linkedStudentIds.length > 0) {
            const placeholders = authContext.linkedStudentIds.map(() => '?').join(', ');
            const res = await env.DB.prepare(
              `SELECT * FROM students WHERE id IN (${placeholders}) ORDER BY roll_number ASC`
            )
              .bind(...authContext.linkedStudentIds)
              .all();
            rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
          }
        } else if (authContext.portalRole === 'teacher') {
          if (!authContext.assignedClass || !authContext.authorizedSchoolIds.length) {
            return denyPortal('Teacher missing assigned class or active school membership.');
          }
          const [g, sec] = authContext.assignedClass.split('-');
          const schPlaceholders = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(
            `SELECT * FROM students WHERE school_id IN (${schPlaceholders}) AND grade = ? AND section = ? ORDER BY roll_number ASC`
          )
            .bind(...authContext.authorizedSchoolIds, g, sec || 'A')
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        } else {
          // Principal or Finance scoped strictly to authorizedSchoolIds
          if (!authContext.authorizedSchoolIds.length) {
            return denyPortal('Missing authorized school membership.');
          }
          const schPlaceholders = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(
            `SELECT * FROM students WHERE school_id IN (${schPlaceholders}) ORDER BY roll_number ASC`
          )
            .bind(...authContext.authorizedSchoolIds)
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        }

        return new Response(JSON.stringify({ success: true, students: rows }), { headers: corsHeaders });
      }

      // POST /api/portal/students (Principal / Finance in own school, or Super/System Admin)
      if (url.pathname === '/api/portal/students' && request.method === 'POST') {
        if (
          authContext.portalRole === 'parent' ||
          authContext.portalRole === 'teacher' ||
          (isDirectorate && !hasDeptScope('operations'))
        ) {
          return denyPortal('Role is not permitted to enroll new pupils.');
        }
        const body = (await request.json()) as any;
        const targetSchoolId = String(body?.schoolId || authContext.schoolId || '').trim();
        if (!targetSchoolId || !hasSchoolAuth(targetSchoolId)) {
          return denyPortal(`Cannot enroll student into unauthorized school "${targetSchoolId}".`, targetSchoolId || null);
        }
        await env.DB.prepare(
          `INSERT INTO students (id, school_id, first_name, last_name, roll_number, grade, section, status, guardian_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, datetime('now'))
           ON CONFLICT(id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, grade = excluded.grade, section = excluded.section, updated_at = datetime('now')`
        )
          .bind(
            String(body.id || `std-${Date.now()}`),
            targetSchoolId,
            String(body.firstName || ''),
            String(body.lastName || ''),
            String(body.rollNumber || `ADM-${Date.now()}`),
            String(body.grade || 'Grade 10'),
            String(body.section || 'A'),
            JSON.stringify(body.guardian || {})
          )
          .run();
        return new Response(JSON.stringify({ success: true, schoolId: targetSchoolId }), { headers: corsHeaders });
      }

      // GET /api/portal/attendance & POST /api/portal/attendance
      if (url.pathname === '/api/portal/attendance' && request.method === 'GET') {
        if (authContext.portalRole === 'finance') {
          return denyPortal('Finance division cannot access student attendance registers.');
        }
        if (isDirectorate && !hasDeptScope('academics') && !hasDeptScope('operations')) {
          return denyPortal('Department scope does not include attendance.');
        }
        const requestedSchoolId = url.searchParams.get('schoolId')?.trim();
        const requestedStudentId = url.searchParams.get('studentId')?.trim();
        if (requestedSchoolId && !hasSchoolAuth(requestedSchoolId)) {
          return denyPortal(`Cross-school attendance read blocked for "${requestedSchoolId}".`, requestedSchoolId);
        }
        if (requestedStudentId && authContext.portalRole === 'parent' && !authContext.linkedStudentIds.includes(requestedStudentId)) {
          return denyPortal(`Parent IDOR blocked on attendance for ${requestedStudentId}.`);
        }

        let rows: any[] = [];
        if (isDirectorate) {
          const res = requestedSchoolId
            ? await env.DB.prepare('SELECT * FROM attendance WHERE school_id = ? ORDER BY date DESC').bind(requestedSchoolId).all()
            : await env.DB.prepare('SELECT * FROM attendance ORDER BY date DESC').all();
          rows = res.results || [];
        } else if (authContext.portalRole === 'parent') {
          if (authContext.linkedStudentIds.length > 0) {
            const ph = authContext.linkedStudentIds.map(() => '?').join(', ');
            const res = await env.DB.prepare(`SELECT * FROM attendance WHERE student_id IN (${ph}) ORDER BY date DESC`)
              .bind(...authContext.linkedStudentIds)
              .all();
            rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
          }
        } else if (authContext.portalRole === 'teacher') {
          if (!authContext.assignedClass || !authContext.authorizedSchoolIds.length) {
            return denyPortal('Teacher missing assigned class or school membership.');
          }
          const [g, sec] = authContext.assignedClass.split('-');
          const schPh = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(
            `SELECT a.* FROM attendance a INNER JOIN students s ON a.student_id = s.id
             WHERE a.school_id IN (${schPh}) AND s.grade = ? AND s.section = ? ORDER BY a.date DESC`
          )
            .bind(...authContext.authorizedSchoolIds, g, sec || 'A')
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        } else {
          const schPh = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(`SELECT * FROM attendance WHERE school_id IN (${schPh}) ORDER BY date DESC`)
            .bind(...authContext.authorizedSchoolIds)
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        }

        if (requestedStudentId) {
          const filtered = rows.filter((r: any) => r.student_id === requestedStudentId);
          if (filtered.length === 0 && authContext.portalRole === 'teacher') {
            return denyPortal(`Teacher cannot inspect attendance for out-of-class pupil ${requestedStudentId}.`);
          }
          rows = filtered;
        }
        return new Response(JSON.stringify({ success: true, attendance: rows }), { headers: corsHeaders });
      }

      if (url.pathname === '/api/portal/attendance' && request.method === 'POST') {
        if (
          authContext.portalRole === 'parent' ||
          authContext.portalRole === 'finance' ||
          authContext.portalRole === 'principal'
        ) {
          return denyPortal('Role is not permitted to modify attendance registers.');
        }
        if (isDirectorate && !hasDeptScope('academics') && !hasDeptScope('operations')) {
          return denyPortal('Department scope cannot modify attendance.');
        }
        const body = (await request.json()) as any;
        const studentId = String(body?.studentId || '').trim();
        const studentRow = await env.DB.prepare('SELECT id, school_id, grade, section FROM students WHERE id = ? LIMIT 1')
          .bind(studentId)
          .first<{ id: string; school_id: string; grade: string; section: string }>();
        if (!studentRow) {
          return new Response(JSON.stringify({ success: false, error: 'Student not found' }), {
            status: 404,
            headers: corsHeaders,
          });
        }
        if (!hasSchoolAuth(studentRow.school_id)) {
          return denyPortal(`Cross-school attendance write denied for ${studentRow.school_id}.`, studentRow.school_id);
        }
        if (authContext.portalRole === 'teacher') {
          const studentClass = `${studentRow.grade}-${studentRow.section}`;
          if (studentClass !== authContext.assignedClass) {
            return denyPortal(
              `Teacher class isolation blocked attendance write for ${studentClass} (assigned: ${authContext.assignedClass || 'none'}).`,
              studentRow.school_id
            );
          }
        }
        await env.DB.prepare(
          `INSERT INTO attendance (id, school_id, student_id, date, status, notes, whereabouts, reported_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(student_id, date) DO UPDATE SET status = excluded.status, notes = excluded.notes, whereabouts = excluded.whereabouts, updated_at = datetime('now')`
        )
          .bind(
            String(body.id || `att-${studentId}-${body.date}`),
            studentRow.school_id,
            studentId,
            String(body.date || new Date().toISOString().slice(0, 10)),
            String(body.status || 'present'),
            body.notes || null,
            body.whereabouts || null,
            authContext.actorEmail || 'staff'
          )
          .run();
        return new Response(JSON.stringify({ success: true }), { headers: corsHeaders });
      }

      // GET /api/portal/academics & PUT /api/portal/academics/:studentId
      if (url.pathname === '/api/portal/academics' && request.method === 'GET') {
        if (authContext.portalRole === 'finance') {
          return denyPortal('Finance division cannot access student academic transcripts.');
        }
        if (isDirectorate && !hasDeptScope('academics')) {
          return denyPortal('Department scope does not permit academic record access.');
        }
        const requestedSchoolId = url.searchParams.get('schoolId')?.trim();
        const requestedStudentId = url.searchParams.get('studentId')?.trim();
        if (requestedSchoolId && !hasSchoolAuth(requestedSchoolId)) {
          return denyPortal(`Cross-school academic access blocked for "${requestedSchoolId}".`, requestedSchoolId);
        }
        if (requestedStudentId && authContext.portalRole === 'parent' && !authContext.linkedStudentIds.includes(requestedStudentId)) {
          return denyPortal(`Parent IDOR blocked on academics for ${requestedStudentId}.`);
        }

        let rows: any[] = [];
        if (isDirectorate) {
          const res = requestedSchoolId
            ? await env.DB.prepare('SELECT * FROM academic_records WHERE school_id = ?').bind(requestedSchoolId).all()
            : await env.DB.prepare('SELECT * FROM academic_records').all();
          rows = res.results || [];
        } else if (authContext.portalRole === 'parent') {
          if (authContext.linkedStudentIds.length > 0) {
            const ph = authContext.linkedStudentIds.map(() => '?').join(', ');
            const res = await env.DB.prepare(`SELECT * FROM academic_records WHERE student_id IN (${ph})`)
              .bind(...authContext.linkedStudentIds)
              .all();
            rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
          }
        } else if (authContext.portalRole === 'teacher') {
          if (!authContext.assignedClass || !authContext.authorizedSchoolIds.length) {
            return denyPortal('Teacher missing assigned class or active school membership.');
          }
          const [g, sec] = authContext.assignedClass.split('-');
          const schPh = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(
            `SELECT ar.* FROM academic_records ar INNER JOIN students s ON ar.student_id = s.id
             WHERE ar.school_id IN (${schPh}) AND s.grade = ? AND s.section = ?`
          )
            .bind(...authContext.authorizedSchoolIds, g, sec || 'A')
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        } else {
          const schPh = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(`SELECT * FROM academic_records WHERE school_id IN (${schPh})`)
            .bind(...authContext.authorizedSchoolIds)
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        }

        if (requestedStudentId) {
          if (authContext.portalRole === 'teacher') {
            const stu = await env.DB.prepare('SELECT school_id, grade, section FROM students WHERE id = ? LIMIT 1')
              .bind(requestedStudentId)
              .first<{ school_id: string; grade: string; section: string }>();
            if (!stu || !hasSchoolAuth(stu.school_id) || `${stu.grade}-${stu.section}` !== authContext.assignedClass) {
              return denyPortal(`Teacher cannot inspect grades for out-of-class pupil ${requestedStudentId}.`);
            }
          }
          rows = rows.filter((r: any) => r.student_id === requestedStudentId);
        }
        return new Response(JSON.stringify({ success: true, academics: rows }), { headers: corsHeaders });
      }

      if (url.pathname.startsWith('/api/portal/academics/') && request.method === 'PUT') {
        if (authContext.portalRole === 'parent' || authContext.portalRole === 'finance') {
          return denyPortal('Role is not permitted to modify academic grades.');
        }
        if (isDirectorate && !hasDeptScope('academics')) {
          return denyPortal('Department scope cannot modify academic grades.');
        }
        const targetStudentId = decodeURIComponent(url.pathname.slice('/api/portal/academics/'.length));
        const stu = await env.DB.prepare('SELECT id, school_id, grade, section FROM students WHERE id = ? LIMIT 1')
          .bind(targetStudentId)
          .first<{ id: string; school_id: string; grade: string; section: string }>();
        if (!stu) {
          return new Response(JSON.stringify({ success: false, error: 'Student not found' }), {
            status: 404,
            headers: corsHeaders,
          });
        }
        if (!hasSchoolAuth(stu.school_id)) {
          return denyPortal(`Cross-school grade modification denied for ${stu.school_id}.`, stu.school_id);
        }
        if (authContext.portalRole === 'teacher' && `${stu.grade}-${stu.section}` !== authContext.assignedClass) {
          return denyPortal(
            `Teacher class isolation blocked grade edit on ${stu.grade}-${stu.section} (assigned: ${authContext.assignedClass || 'none'}).`,
            stu.school_id
          );
        }
        const body = (await request.json()) as any;
        await env.DB.prepare(
          `UPDATE academic_records SET gpa = COALESCE(?, gpa), subjects_json = COALESCE(?, subjects_json), teacher_remarks = COALESCE(?, teacher_remarks), updated_at = datetime('now')
           WHERE student_id = ?`
        )
          .bind(
            body.overallGpa ?? null,
            body.subjects ? JSON.stringify(body.subjects) : null,
            body.conductRemarks ?? null,
            targetStudentId
          )
          .run();
        return new Response(JSON.stringify({ success: true }), { headers: corsHeaders });
      }

      // FINANCIAL ENDPOINTS (/api/portal/fees*) — EXPLICITLY DENIED TO TEACHERS
      if (url.pathname === '/api/portal/fees' && request.method === 'GET') {
        if (authContext.portalRole === 'teacher') {
          return denyPortal('Teachers are strictly restricted from accessing student fee balances or financial ledgers.');
        }
        if (isDirectorate && !hasDeptScope('finance')) {
          return denyPortal('Department administrator scope does not permit financial ledger access.');
        }
        const requestedSchoolId = url.searchParams.get('schoolId')?.trim();
        const requestedStudentId = url.searchParams.get('studentId')?.trim();
        if (requestedSchoolId && !hasSchoolAuth(requestedSchoolId)) {
          return denyPortal(`Cross-school financial read blocked for "${requestedSchoolId}".`, requestedSchoolId);
        }
        if (requestedStudentId && authContext.portalRole === 'parent' && !authContext.linkedStudentIds.includes(requestedStudentId)) {
          return denyPortal(`Parent IDOR blocked on fee ledger for unlinked pupil ${requestedStudentId}.`);
        }

        let rows: any[] = [];
        if (isDirectorate) {
          const res = requestedSchoolId
            ? await env.DB.prepare('SELECT * FROM fee_invoices WHERE school_id = ? ORDER BY issue_date DESC').bind(requestedSchoolId).all()
            : await env.DB.prepare('SELECT * FROM fee_invoices ORDER BY issue_date DESC').all();
          rows = res.results || [];
        } else if (authContext.portalRole === 'parent') {
          if (authContext.linkedStudentIds.length > 0) {
            const ph = authContext.linkedStudentIds.map(() => '?').join(', ');
            const res = await env.DB.prepare(`SELECT * FROM fee_invoices WHERE student_id IN (${ph}) ORDER BY issue_date DESC`)
              .bind(...authContext.linkedStudentIds)
              .all();
            rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
          }
        } else {
          // Finance or Principal within own authorizedSchoolIds ONLY
          if (!authContext.authorizedSchoolIds.length) {
            return denyPortal('Missing authorized school membership.');
          }
          const schPh = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(`SELECT * FROM fee_invoices WHERE school_id IN (${schPh}) ORDER BY issue_date DESC`)
            .bind(...authContext.authorizedSchoolIds)
            .all();
          rows = (res.results || []).filter((r: any) => !requestedSchoolId || r.school_id === requestedSchoolId);
        }

        if (requestedStudentId) {
          rows = rows.filter((r: any) => r.student_id === requestedStudentId);
        }
        return new Response(JSON.stringify({ success: true, invoices: rows }), { headers: corsHeaders });
      }

      if (url.pathname === '/api/portal/fees/pay' && request.method === 'POST') {
        if (authContext.portalRole === 'teacher') {
          return denyPortal('Teachers cannot record or submit financial fee payments.');
        }
        if (isDirectorate && !hasDeptScope('finance')) {
          return denyPortal('Department scope cannot submit fee payments.');
        }
        const body = (await request.json()) as any;
        const invoiceId = String(body?.invoiceId || '').trim();
        const inv = await env.DB.prepare('SELECT * FROM fee_invoices WHERE id = ? LIMIT 1')
          .bind(invoiceId)
          .first<any>();
        if (!inv) {
          return new Response(JSON.stringify({ success: false, error: 'Invoice not found' }), {
            status: 404,
            headers: corsHeaders,
          });
        }
        if (!hasSchoolAuth(inv.school_id)) {
          return denyPortal(`Cross-school fee payment blocked for ${inv.school_id}.`, inv.school_id);
        }
        if (authContext.portalRole === 'parent' && !authContext.linkedStudentIds.includes(inv.student_id)) {
          return denyPortal(`Parent IDOR blocked on fee payment for unlinked pupil ${inv.student_id}.`, inv.school_id);
        }
        if (authContext.portalRole === 'principal') {
          return denyPortal('Fee payment posting requires Finance Bursar or linked Guardian authority.', inv.school_id);
        }
        const payAmount = Math.max(0, Number(body?.amount || 0));
        if (payAmount <= 0) {
          return new Response(JSON.stringify({ success: false, error: 'Valid positive payment amount required' }), {
            status: 400,
            headers: corsHeaders,
          });
        }
        const nextPaid = Number(inv.paid_amount || 0) + payAmount;
        const nextBalance = Math.max(0, Number(inv.total_amount || 0) - nextPaid);
        const nextStatus = nextBalance <= 0 ? 'paid' : nextPaid > 0 ? 'partial' : inv.status;
        await env.DB.prepare(
          `UPDATE fee_invoices SET paid_amount = ?, balance = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
        )
          .bind(nextPaid, nextBalance, nextStatus, invoiceId)
          .run();
        return new Response(
          JSON.stringify({ success: true, invoiceId, paidAmount: nextPaid, balance: nextBalance, status: nextStatus }),
          { headers: corsHeaders }
        );
      }

      if (url.pathname === '/api/portal/fees/adjust' && request.method === 'POST') {
        if (authContext.portalRole !== 'finance' && !(isDirectorate && hasDeptScope('finance'))) {
          return denyPortal('Only same-school Finance Administrators or Finance Directorate may adjust invoice balances.');
        }
        const body = (await request.json()) as any;
        const invoiceId = String(body?.invoiceId || '').trim();
        const inv = await env.DB.prepare('SELECT * FROM fee_invoices WHERE id = ? LIMIT 1')
          .bind(invoiceId)
          .first<any>();
        if (!inv) {
          return new Response(JSON.stringify({ success: false, error: 'Invoice not found' }), {
            status: 404,
            headers: corsHeaders,
          });
        }
        if (!hasSchoolAuth(inv.school_id)) {
          return denyPortal(`Cross-school invoice adjustment blocked for ${inv.school_id}.`, inv.school_id);
        }
        const nextTotal = Math.max(0, Number(body?.totalAmount ?? inv.total_amount));
        const nextPaid = Math.max(0, Number(body?.paidAmount ?? inv.paid_amount));
        const nextBalance = Math.max(0, nextTotal - nextPaid);
        const nextStatus = nextBalance <= 0 ? 'paid' : nextPaid > 0 ? 'partial' : 'pending';
        await env.DB.prepare(
          `UPDATE fee_invoices SET total_amount = ?, paid_amount = ?, balance = ?, status = ?, updated_at = datetime('now') WHERE id = ?`
        )
          .bind(nextTotal, nextPaid, nextBalance, nextStatus, invoiceId)
          .run();
        return new Response(
          JSON.stringify({ success: true, invoiceId, totalAmount: nextTotal, paidAmount: nextPaid, balance: nextBalance, status: nextStatus }),
          { headers: corsHeaders }
        );
      }

      // GET /api/portal/audit-logs (Directorate IT/All or School-scoped Principal)
      if (url.pathname === '/api/portal/audit-logs' && request.method === 'GET') {
        if (
          !hasDeptScope('it_security') &&
          authContext.portalRole !== 'principal'
        ) {
          return denyPortal('Security audit log access restricted to authorized Administrators or School Principals.');
        }
        if (authContext.portalRole === 'principal') {
          const schPh = authContext.authorizedSchoolIds.map(() => '?').join(', ');
          const res = await env.DB.prepare(
            `SELECT * FROM security_audit_logs WHERE school_id IN (${schPh}) ORDER BY timestamp DESC LIMIT 100`
          )
            .bind(...authContext.authorizedSchoolIds)
            .all();
          return new Response(JSON.stringify({ success: true, logs: res.results || [] }), { headers: corsHeaders });
        }
        const res = await env.DB.prepare('SELECT * FROM security_audit_logs ORDER BY timestamp DESC LIMIT 200').all();
        return new Response(JSON.stringify({ success: true, logs: res.results || [] }), { headers: corsHeaders });
      }

      return new Response(
        JSON.stringify({ success: false, error: `Portal route not found: ${request.method} ${url.pathname}` }),
        { status: 404, headers: corsHeaders }
      );
    }

    // All /api/cloudflare/*, /api/query, /api/status, /api/sync/* routes strictly require Super or System Admin (never department_admin or school staff/parents)
    if (
      authContext &&
      authContext.adminLevel !== 'super_admin' &&
      authContext.adminLevel !== 'system_admin' &&
      authContext.adminLevel !== 'trusted_backend'
    ) {
      await logWorkerSecurityAudit(
        env.DB,
        authContext.schoolId || null,
        'AUTH_FAILURE_403',
        'critical',
        authContext.actorEmail || 'unknown',
        `${request.method} ${url.pathname}`,
        'Blocked non-System/Super Admin access to Directorate D1 infrastructure endpoint.',
        'blocked'
      );
      return new Response(
        JSON.stringify({
          success: false,
          error: '403 Forbidden: Super or System Administrator clearance required for D1 infrastructure endpoints.',
        }),
        { status: 403, headers: corsHeaders }
      );
    }

    // 1. Worker Config Metadata (for Vercel Frontend)
    if (url.pathname === '/api/cloudflare/config' && request.method === 'GET') {
      let lastSyncAt: string | null = null;
      let autoSync = true;
      let databaseName = env.DATABASE_NAME || 'shule101-db';

      try {
        const metaRows = await env.DB.prepare(
          "SELECT key, value FROM cloudflare_sync_meta WHERE key IN ('last_sync_timestamp', 'auto_sync', 'database_name')"
        ).all<{ key: string; value: string }>();

        for (const row of metaRows.results || []) {
          if (row.key === 'last_sync_timestamp') lastSyncAt = row.value;
          if (row.key === 'auto_sync') autoSync = row.value !== 'false';
          if (row.key === 'database_name' && row.value) databaseName = row.value;
        }
      } catch {
        // Table may not exist yet before first pull/init
      }

      return new Response(
        JSON.stringify({
          success: true,
          configured: true,
          mode: 'worker',
          accountIdMasked: 'Cloudflare Edge',
          databaseIdMasked: 'D1 Binding (env.DB)',
          hasToken: true,
          workerUrl: url.origin,
          databaseName,
          autoSync,
          lastSyncAt,
        }),
        { headers: corsHeaders }
      );
    }

    if (url.pathname === '/api/cloudflare/config' && request.method === 'POST') {
      if (authContext?.adminLevel !== 'super_admin' && authContext?.adminLevel !== 'trusted_backend') {
        return new Response(
          JSON.stringify({
            success: false,
            error: '403 Forbidden: Updating Cloudflare configuration requires Super Administrator clearance.',
          }),
          { status: 403, headers: corsHeaders }
        );
      }
      try {
        const body = (await request.json()) as { databaseName?: string; autoSync?: boolean };
        await ensureWorkerSchema(env.DB);
        const stmts: D1PreparedStatement[] = [];
        if (body.autoSync !== undefined) {
          stmts.push(
            env.DB.prepare(
              `INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) VALUES ('auto_sync', ?, datetime('now'))`
            ).bind(body.autoSync ? 'true' : 'false')
          );
        }
        if (body.databaseName) {
          stmts.push(
            env.DB.prepare(
              `INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) VALUES ('database_name', ?, datetime('now'))`
            ).bind(String(body.databaseName).trim())
          );
        }
        if (stmts.length > 0) await env.DB.batch(stmts);

        const lastSyncRow = await env.DB.prepare(
          "SELECT value FROM cloudflare_sync_meta WHERE key = 'last_sync_timestamp'"
        ).first<{ value: string }>();

        return new Response(
          JSON.stringify({
            success: true,
            configured: true,
            mode: 'worker',
            accountIdMasked: 'Cloudflare Edge',
            databaseIdMasked: 'D1 Binding (env.DB)',
            hasToken: true,
            workerUrl: url.origin,
            databaseName: body.databaseName || env.DATABASE_NAME || 'shule101-db',
            autoSync: body.autoSync ?? true,
            lastSyncAt: lastSyncRow?.value || null,
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), {
          status: 500,
          headers: corsHeaders,
        });
      }
    }

    // 2. Test D1 Connection
    if (url.pathname === '/api/cloudflare/test' && request.method === 'POST') {
      const startTime = Date.now();
      try {
        const result = await env.DB.prepare(
          'SELECT 1 as ping, CURRENT_TIMESTAMP as edge_timestamp, "Cloudflare Worker D1" as engine;'
        ).all();
        return new Response(
          JSON.stringify({
            success: true,
            mode: 'worker',
            latencyMs: Date.now() - startTime,
            message: 'Connected to Cloudflare Worker Edge Database successfully',
            edgeLocation: (request as any).cf?.colo || 'GLOBAL_EDGE',
            database: env.DATABASE_NAME || 'shule101-db',
            result: result.results || [],
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            mode: 'worker',
            latencyMs: Date.now() - startTime,
            error: err.message,
          }),
          { status: 500, headers: corsHeaders }
        );
      }
    }

    // 3. Initialize Schema (Super Admin or trusted backend only)
    if (url.pathname === '/api/cloudflare/init-schema' && request.method === 'POST') {
      if (authContext?.adminLevel !== 'super_admin' && authContext?.adminLevel !== 'trusted_backend') {
        return new Response(
          JSON.stringify({
            success: false,
            error: '403 Forbidden: Initializing D1 schema requires Super Administrator clearance.',
          }),
          { status: 403, headers: corsHeaders }
        );
      }
      try {
        await ensureWorkerSchema(env.DB);
        return new Response(
          JSON.stringify({
            success: true,
            mode: 'worker',
            message: 'All Cloudflare D1 database tables and indexes deployed successfully!',
            tables: SCHEMA_TABLE_NAMES,
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err?.message || 'Schema initialization error' }), {
          status: 500,
          headers: corsHeaders,
        });
      }
    }

    // 4. Direct SQL Query Console
    if (
      (url.pathname === '/api/query' || url.pathname === '/api/cloudflare/query') &&
      request.method === 'POST'
    ) {
      const startTime = Date.now();
      try {
        const body = (await request.json()) as { sql: string; params?: any[] };
        if (!body.sql || typeof body.sql !== 'string') {
          return new Response(
            JSON.stringify({ success: false, latencyMs: 0, error: 'Missing SQL statement' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const sqlSafety = analyzeWorkerSqlSafety(body.sql);
        const trimmedSql = sqlSafety.trimmed;
        if (!trimmedSql) {
          return new Response(
            JSON.stringify({ success: false, latencyMs: 0, error: 'Missing SQL statement' }),
            { status: 400, headers: corsHeaders }
          );
        }

        if (sqlSafety.isDestructive) {
          return new Response(
            JSON.stringify({
              success: false,
              latencyMs: 0,
              error: '403 Forbidden: Destructive DDL statements (DROP/TRUNCATE/ATTACH/VACUUM) are blocked.',
            }),
            { status: 403, headers: corsHeaders }
          );
        }

        if (
          !sqlSafety.isReadOnly &&
          authContext?.adminLevel !== 'super_admin' &&
          authContext?.adminLevel !== 'trusted_backend'
        ) {
          return new Response(
            JSON.stringify({
              success: false,
              latencyMs: 0,
              error: sqlSafety.isMultiStatement
                ? '403 Forbidden: Multi-statement SQL execution requires Super Administrator clearance.'
                : '403 Forbidden: Write SQL operations require Super Administrator clearance.',
            }),
            { status: 403, headers: corsHeaders }
          );
        }

        const stmt = env.DB.prepare(trimmedSql);
        const boundStmt = body.params && body.params.length > 0 ? stmt.bind(...body.params) : stmt;
        const result = await boundStmt.all();

        return new Response(
          JSON.stringify({
            success: true,
            latencyMs: Date.now() - startTime,
            results: result.results || [],
            meta: result.meta || {},
            message: 'Cloudflare Worker D1',
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            latencyMs: Date.now() - startTime,
            error: err.message,
          }),
          { status: 400, headers: corsHeaders }
        );
      }
    }

    // 5. Database Status & Table Counts
    if (url.pathname === '/api/status' && request.method === 'GET') {
      const fetchStatusCounts = () =>
        env.DB.batch([
          env.DB.prepare('SELECT count(*) as count FROM students'),
          env.DB.prepare('SELECT count(*) as count FROM attendance'),
          env.DB.prepare('SELECT count(*) as count FROM fee_invoices'),
          env.DB.prepare('SELECT count(*) as count FROM academic_records'),
          env.DB.prepare('SELECT count(*) as count FROM announcements'),
        ]);

      try {
        let countResults;
        try {
          countResults = await fetchStatusCounts();
        } catch (firstErr: any) {
          if (String(firstErr?.message || '').toLowerCase().includes('no such table')) {
            await ensureWorkerSchema(env.DB);
            countResults = await fetchStatusCounts();
          } else {
            throw firstErr;
          }
        }
        const [studentsCount, attendanceCount, invoicesCount, academicsCount, announcementsCount] =
          countResults;

        return new Response(
          JSON.stringify({
            success: true,
            database: 'Cloudflare D1',
            edgeLocation: (request as any).cf?.colo || 'GLOBAL',
            tables: {
              students: (studentsCount.results?.[0] as any)?.count || 0,
              attendance: (attendanceCount.results?.[0] as any)?.count || 0,
              invoices: (invoicesCount.results?.[0] as any)?.count || 0,
              academics: (academicsCount.results?.[0] as any)?.count || 0,
              announcements: (announcementsCount.results?.[0] as any)?.count || 0,
            },
            timestamp: new Date().toISOString(),
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(JSON.stringify({ success: false, error: err.message }), {
          status: 500,
          headers: corsHeaders,
        });
      }
    }

    // 6. Table Schema & Live Introspection
    if (url.pathname === '/api/cloudflare/tables' && request.method === 'GET') {
      try {
        const queryTables = async () => {
          const masterRes = await env.DB.prepare(
            "SELECT name, type, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;"
          ).all();
          const counts = await env.DB.prepare(
            `SELECT
              (SELECT COUNT(*) FROM schools) AS schools,
              (SELECT COUNT(*) FROM students) AS students,
              (SELECT COUNT(*) FROM attendance) AS attendance,
              (SELECT COUNT(*) FROM fee_invoices) AS fee_invoices,
              (SELECT COUNT(*) FROM academic_records) AS academic_records,
              (SELECT COUNT(*) FROM announcements) AS announcements,
              (SELECT COUNT(*) FROM security_audit_logs) AS security_audit_logs,
              (SELECT COUNT(*) FROM cloudflare_sync_meta) AS cloudflare_sync_meta`
          ).first<Record<string, number>>();
          return { liveMaster: masterRes.results || [], countsQuery: counts };
        };

        let tableIntrospection;
        try {
          tableIntrospection = await queryTables();
        } catch (firstErr: any) {
          if (String(firstErr?.message || '').toLowerCase().includes('no such table')) {
            await ensureWorkerSchema(env.DB);
            tableIntrospection = await queryTables();
          } else {
            throw firstErr;
          }
        }
        const { liveMaster, countsQuery } = tableIntrospection;

        const tableSpecs = [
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
            rowCount: countsQuery?.students ?? 0,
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
            rowCount: countsQuery?.attendance ?? 0,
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
            rowCount: countsQuery?.fee_invoices ?? 0,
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
            rowCount: countsQuery?.academic_records ?? 0,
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
            rowCount: countsQuery?.schools ?? 0,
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
            rowCount: countsQuery?.announcements ?? 0,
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
            rowCount: countsQuery?.security_audit_logs ?? 0,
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
            rowCount: countsQuery?.cloudflare_sync_meta ?? 0,
          },
        ];

        return new Response(
          JSON.stringify({
            success: true,
            engine: 'Cloudflare D1 (SQLite Edge)',
            databaseName: env.DATABASE_NAME || 'shule101-db',
            tables: tableSpecs,
            liveMaster,
            isLive: true,
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            engine: 'Cloudflare D1 (SQLite Edge)',
            databaseName: env.DATABASE_NAME || 'shule101-db',
            tables: [],
            isLive: false,
            error: err.message,
          }),
          { status: 500, headers: corsHeaders }
        );
      }
    }

    // 7. Schema SQL & Wrangler Quickstart
    if (url.pathname === '/api/cloudflare/schema-sql' && request.method === 'GET') {
      const schemaSql = SCHEMA_STATEMENTS.join(';\n\n') + ';';
      const wranglerToml = `name = "shule101-d1-api"\nmain = "worker.ts"\ncompatibility_date = "2024-09-23"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "${env.DATABASE_NAME || 'shule101-db'}"\ndatabase_id = "00000000-0000-0000-0000-000000000000"\n`;
      return new Response(
        JSON.stringify({ success: true, schemaSql, wranglerToml }),
        { headers: corsHeaders }
      );
    }

    // 8. Two-Way Sync Pull (both Worker & Frontend paths)
    if (
      (url.pathname === '/api/sync/pull' || url.pathname === '/api/cloudflare/sync/pull') &&
      request.method === 'GET'
    ) {
      try {
        const pullResult = await pullAllFromD1(env.DB);
        return new Response(
          JSON.stringify({
            success: true,
            configured: true,
            mode: 'worker',
            lastSyncAt: pullResult.lastSyncAt,
            data: pullResult.data,
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            configured: true,
            mode: 'worker',
            error: err.message,
          }),
          { status: 500, headers: corsHeaders }
        );
      }
    }

    // 9. Two-Way Sync Push (both Worker & Frontend paths)
    if (
      (url.pathname === '/api/sync/push' || url.pathname === '/api/cloudflare/sync/push') &&
      request.method === 'POST'
    ) {
      try {
        const payload = await request.json();
        const pushResult = await pushAllToD1(env.DB, payload);

        return new Response(
          JSON.stringify({
            success: true,
            mode: 'worker',
            persistedToCloudflare: true,
            message: 'All 6 tables synchronized to Cloudflare Worker D1 Edge',
            syncedCounts: pushResult.syncedCounts,
            timestamp: pushResult.syncTimestamp,
          }),
          { headers: corsHeaders }
        );
      } catch (err: any) {
        return new Response(
          JSON.stringify({
            success: false,
            mode: 'worker',
            persistedToCloudflare: false,
            error: err.message,
          }),
          { status: 500, headers: corsHeaders }
        );
      }
    }

    return new Response(
      JSON.stringify({
        success: false,
        error: `Route not found: ${request.method} ${url.pathname}`,
      }),
      { status: 404, headers: corsHeaders }
    );
  },
};
