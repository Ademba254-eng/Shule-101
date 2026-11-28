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
  `CREATE TABLE IF NOT EXISTS cloudflare_sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT DEFAULT (datetime('now'))
  )`,
  `INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) VALUES ('schema_version', '1.0.0', datetime('now'))`,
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

function resolveCorsOrigin(request: Request, env: Env): string {
  const allowedEnv = (env.ALLOWED_ORIGIN || '*').trim();
  if (allowedEnv === '*') return '*';

  const requestOrigin = (request.headers.get('Origin') || '').replace(/\/+$/, '');
  if (!requestOrigin) return '';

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
  const schoolId = school?.id || 'sch-1';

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
  } else if (
    students.length > 0 ||
    attendance.length > 0 ||
    invoices.length > 0 ||
    academics.length > 0 ||
    announcements.length > 0
  ) {
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO schools (id, name, code, level, county)
           VALUES (?, 'Shule 101 Institution', 'SCH-101', 'National School', 'Nairobi')`
        )
        .bind(schoolId)
    );
  }

  // 2. Upsert Students
  for (const s of students) {
    statements.push(
      db
        .prepare(
          `INSERT INTO students (id, school_id, first_name, last_name, roll_number, grade, section, gender, dob, admission_date, avatar, status, guardian_json, metadata_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(id) DO UPDATE SET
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
          schoolId,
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
    statements.push(
      db
        .prepare(
          `INSERT INTO attendance (id, school_id, student_id, date, status, notes, time_in, whereabouts, emergency_notes, reported_by, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(student_id, date) DO UPDATE SET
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
          schoolId,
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
    statements.push(
      db
        .prepare(
          `INSERT INTO fee_invoices (id, school_id, student_id, invoice_no, term, year, issue_date, due_date, total_amount, paid_amount, balance, status, items_json, payments_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(id) DO UPDATE SET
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
          schoolId,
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
    const recId = `acad-${rec.studentId}-${rec.term}-${rec.academicYear}`.replace(/\s+/g, '_');
    statements.push(
      db
        .prepare(
          `INSERT INTO academic_records (id, school_id, student_id, term, year, gpa, rank, attendance_rate, subjects_json, cbc_competencies_json, teacher_remarks, principal_remarks, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
           ON CONFLICT(student_id, term, year) DO UPDATE SET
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
          schoolId,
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
    statements.push(
      db
        .prepare(
          `INSERT INTO announcements (id, school_id, title, content, date, category, author_name, author_role, priority, target_audience)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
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
          schoolId,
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
    const corsOrigin = resolveCorsOrigin(request, env);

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

    // Optional Bearer auth check if API_SECRET is set on Worker
    const isPublicHealth = url.pathname === '/' || url.pathname === '/health' || url.pathname === '/api/health';
    if (env.API_SECRET && !isPublicHealth) {
      const authHeader = request.headers.get('Authorization') || '';
      if (authHeader !== `Bearer ${env.API_SECRET}`) {
        return new Response(JSON.stringify({ success: false, error: 'Unauthorized' }), {
          status: 401,
          headers: corsHeaders,
        });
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

    // 3. Initialize Schema
    if (url.pathname === '/api/cloudflare/init-schema' && request.method === 'POST') {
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
        return new Response(JSON.stringify({ success: false, error: err.message }), {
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
        if (!body.sql) {
          return new Response(
            JSON.stringify({ success: false, latencyMs: 0, error: 'Missing SQL statement' }),
            { status: 400, headers: corsHeaders }
          );
        }

        const stmt = env.DB.prepare(body.sql);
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
