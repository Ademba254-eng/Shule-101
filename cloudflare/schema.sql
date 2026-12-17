-- ============================================================================
-- SHULE 101 - CLOUDFLARE D1 DATABASE SCHEMA
-- Compatible with Cloudflare D1 (Serverless SQLite at the Edge)
-- ============================================================================

-- 1. INSTITUTIONS / SCHOOLS TABLE
CREATE TABLE IF NOT EXISTS schools (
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
);

-- 2. STUDENTS TABLE
CREATE TABLE IF NOT EXISTS students (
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
  guardian_json TEXT, -- JSON: { name, relationship, phone, email, address, nationalId }
  emergency_contacts_json TEXT, -- JSON array of emergency contacts
  medical_notes TEXT,
  metadata_json TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_students_school ON students(school_id);
CREATE INDEX IF NOT EXISTS idx_students_grade ON students(grade);
CREATE INDEX IF NOT EXISTS idx_students_roll ON students(roll_number);

-- 3. DAILY ATTENDANCE & WHEREABOUTS TABLE
CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  date TEXT NOT NULL, -- YYYY-MM-DD
  status TEXT NOT NULL CHECK(status IN ('present', 'absent', 'late', 'excused')),
  notes TEXT,
  time_in TEXT,
  whereabouts TEXT, -- Critical whereabouts for emergency drills & absent/late tracking
  emergency_notes TEXT,
  reported_by TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(student_id, date),
  FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date);
CREATE INDEX IF NOT EXISTS idx_attendance_student ON attendance(student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_status ON attendance(status);

-- 4. ACADEMIC & CBC PERFORMANCE RECORDS TABLE
CREATE TABLE IF NOT EXISTS academic_records (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  term TEXT NOT NULL,
  year INTEGER NOT NULL,
  gpa REAL,
  rank INTEGER,
  attendance_rate REAL,
  subjects_json TEXT NOT NULL, -- JSON array of SubjectAssessment items
  cbc_competencies_json TEXT, -- JSON array of CBC competency assessments
  cbc_values_json TEXT, -- JSON array of core values
  teacher_remarks TEXT,
  principal_remarks TEXT,
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  UNIQUE(student_id, term, year),
  FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_academics_student ON academic_records(student_id);
CREATE INDEX IF NOT EXISTS idx_academics_term_year ON academic_records(term, year);

-- 5. FEE INVOICES & PAYMENTS TABLE
CREATE TABLE IF NOT EXISTS fee_invoices (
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
  items_json TEXT NOT NULL, -- JSON array of invoice line items
  payments_json TEXT, -- JSON array of FeePaymentRecord receipts
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (school_id) REFERENCES schools(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_invoices_student ON fee_invoices(student_id);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON fee_invoices(status);
CREATE INDEX IF NOT EXISTS idx_invoices_no ON fee_invoices(invoice_no);

-- 6. SCHOOL ANNOUNCEMENTS & CIRCULARS TABLE
CREATE TABLE IF NOT EXISTS announcements (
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
);

CREATE INDEX IF NOT EXISTS idx_announcements_school ON announcements(school_id);
CREATE INDEX IF NOT EXISTS idx_announcements_category ON announcements(category);

-- 7. SECURITY & TELEMETRY AUDIT LOGS TABLE
CREATE TABLE IF NOT EXISTS security_audit_logs (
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
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_timestamp ON security_audit_logs(timestamp);
CREATE INDEX IF NOT EXISTS idx_audit_logs_event ON security_audit_logs(event_type);

-- 8. VERIFIED PARENT-STUDENT OWNERSHIP LINKS TABLE
CREATE TABLE IF NOT EXISTS parent_student_links (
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
);

CREATE INDEX IF NOT EXISTS idx_parent_links_uid ON parent_student_links(parent_uid);
CREATE INDEX IF NOT EXISTS idx_parent_links_email ON parent_student_links(parent_email);
CREATE INDEX IF NOT EXISTS idx_parent_links_student ON parent_student_links(student_id);
CREATE INDEX IF NOT EXISTS idx_parent_links_school ON parent_student_links(school_id);

-- 9. AUTHORITATIVE USER ACCESS GRANTS TABLE (SCHOOL, DIVISION, CLASS ISOLATION)
CREATE TABLE IF NOT EXISTS user_access_grants (
  uid TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  school_id TEXT NOT NULL,
  authorized_school_ids_json TEXT,
  role TEXT NOT NULL CHECK(role IN ('parent', 'teacher', 'finance', 'principal')),
  staff_division TEXT,
  assigned_class TEXT,
  account_status TEXT NOT NULL DEFAULT 'active' CHECK(account_status IN ('active', 'revoked')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_access_grants_email ON user_access_grants(email);
CREATE INDEX IF NOT EXISTS idx_access_grants_school ON user_access_grants(school_id);

-- 10. CLOUDFLARE SYNC METADATA & REPLICATION STATE
CREATE TABLE IF NOT EXISTS cloudflare_sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT DEFAULT (datetime('now'))
);

-- Initial sync metadata marker
INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) 
VALUES ('schema_version', '1.1.0', datetime('now'));

INSERT OR REPLACE INTO cloudflare_sync_meta (key, value, updated_at) 
VALUES ('system_name', 'Shule 101 Cloudflare D1 Edge Database', datetime('now'));

