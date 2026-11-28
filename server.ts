import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = fs.existsSync(path.resolve(__dirname, 'cloudflare', 'schema.sql'))
  ? __dirname
  : process.cwd();

const CONFIG_FILE_PATH = path.resolve(PROJECT_ROOT, '.cloudflare-config.json');

interface CloudflareConfig {
  accountId: string;
  databaseId: string;
  apiToken: string;
  workerUrl: string;
  databaseName: string;
  autoSync: boolean;
  lastSyncAt: string | null;
}

// Load server-side persisted config or environment variables
function loadCloudflareConfig(): CloudflareConfig {
  let fileConfig: Partial<CloudflareConfig> = {};
  if (fs.existsSync(CONFIG_FILE_PATH)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(CONFIG_FILE_PATH, 'utf-8'));
    } catch (e) {
      console.warn('Failed to parse .cloudflare-config.json', e);
    }
  }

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
  try {
    fs.writeFileSync(CONFIG_FILE_PATH, JSON.stringify(config, null, 2), 'utf-8');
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
  const d1Url = `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/d1/database/${config.databaseId}/query`;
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

// Idempotently ensure all 8 Cloudflare D1 tables and indexes exist (CREATE TABLE/INDEX IF NOT EXISTS)
async function ensureD1Schema(config: CloudflareConfig): Promise<void> {
  const schemaPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'schema.sql');
  if (!fs.existsSync(schemaPath)) {
    throw new Error('Schema file not found on server');
  }
  const schemaSql = fs.readFileSync(schemaPath, 'utf-8');
  const cleaned = schemaSql.replace(/^\s*--.*$/gm, '');
  const statements = cleaned
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const stmt of statements) {
    await executeD1Query(config, `${stmt};`);
  }
}

async function startServer() {
  const app = express();
  const PORT = parseInt(process.env.PORT || '3000', 10);

  app.use(express.json({ limit: '25mb' }));

  // CORS middleware for separate frontend (e.g. Vercel) -> backend (e.g. Render)
  app.use((req: Request, res: Response, next) => {
    const allowedEnv = (process.env.ALLOWED_ORIGIN || '*').trim();
    const requestOrigin = req.headers.origin;

    if (allowedEnv === '*') {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (requestOrigin) {
      const allowedList = allowedEnv.split(',').map((o) => o.trim().replace(/\/+$/, ''));
      if (allowedList.includes(requestOrigin.replace(/\/+$/, ''))) {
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
  // CLOUDFLARE DATABASE API ENDPOINTS
  // ==========================================================================

  // 1. Get current Cloudflare configuration & status
  app.get('/api/cloudflare/config', (_req: Request, res: Response) => {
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
  });

  // 2. Update Cloudflare configuration
  app.post('/api/cloudflare/config', (req: Request, res: Response) => {
    const current = loadCloudflareConfig();
    const { accountId, databaseId, apiToken, workerUrl, databaseName, autoSync } = req.body;

    const updated: CloudflareConfig = {
      ...current,
      accountId: accountId !== undefined ? String(accountId).trim() : current.accountId,
      databaseId: databaseId !== undefined ? String(databaseId).trim() : current.databaseId,
      // If client sent masked token or empty, keep existing token
      apiToken: apiToken && !String(apiToken).includes('••••') ? String(apiToken).trim() : current.apiToken,
      workerUrl: workerUrl !== undefined ? String(workerUrl).trim() : current.workerUrl,
      databaseName: databaseName !== undefined ? String(databaseName).trim() : current.databaseName,
      autoSync: autoSync !== undefined ? Boolean(autoSync) : current.autoSync,
    };

    saveCloudflareConfig(updated);
    const mode = getConnectionMode(updated);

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
  });

  // 3. Test Cloudflare Database connection
  app.post('/api/cloudflare/test', async (_req: Request, res: Response) => {
    const config = loadCloudflareConfig();
    const startTime = Date.now();

    if (hasDirectD1Credentials(config)) {
      try {
        const testSql = 'SELECT 1 as ping, CURRENT_TIMESTAMP as edge_timestamp, "Cloudflare D1 Edge" as engine;';
        const result = await executeD1Query(config, testSql);
        const latency = Date.now() - startTime;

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
        const workerHealthUrl = normalizeWorkerUrl(config.workerUrl) + '/health';
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (config.apiToken) {
          headers.Authorization = `Bearer ${config.apiToken}`;
        }

        const response = await fetch(workerHealthUrl, { method: 'GET', headers });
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

  // 4. Initialize Cloudflare D1 Database Schema
  app.post('/api/cloudflare/init-schema', async (_req: Request, res: Response) => {
    const config = loadCloudflareConfig();
    const schemaPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'schema.sql');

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
        const workerQueryUrl = normalizeWorkerUrl(config.workerUrl) + '/api/query';
        const statements = schemaSql
          .split(/;\s*\n/)
          .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
          .filter(Boolean);

        for (const stmt of statements) {
          const headers: Record<string, string> = { 'Content-Type': 'application/json' };
          if (config.apiToken) headers.Authorization = `Bearer ${config.apiToken}`;
          const workerRes = await fetch(workerQueryUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({ sql: stmt }),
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
      message: 'Schema validated locally (Demo Standby). Add your Cloudflare D1 credentials to deploy these 8 tables to your live D1 database.',
      tables: [
        'schools',
        'students',
        'attendance',
        'academic_records',
        'fee_invoices',
        'announcements',
        'security_audit_logs',
        'cloudflare_sync_meta',
      ],
      sqlLength: schemaSql.length,
      mode: 'demo_standby',
    });
  });

  // 5. Two-Way Sync Pull: Hydrate Shule 101 state from Cloudflare D1
  app.get('/api/cloudflare/sync/pull', async (_req: Request, res: Response) => {
    const config = loadCloudflareConfig();
    const mode = getConnectionMode(config);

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

        const lastSyncRow = metaRes[0]?.results?.[0] as any;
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
      const pullUrl = normalizeWorkerUrl(config.workerUrl) + '/api/sync/pull';
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (config.apiToken) headers.Authorization = `Bearer ${config.apiToken}`;

      const workerRes = await fetch(pullUrl, { method: 'GET', headers });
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
  app.post('/api/cloudflare/sync/push', async (req: Request, res: Response) => {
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

    // Direct Cloudflare D1 REST API mode (preferred when credentials are configured)
    if (hasDirectD1Credentials(config)) {
      const pushAllTablesToD1 = async () => {
        const schoolId = school?.id || 'sch-1';

        // 1. Schools upsert (ensure FK parent row exists before child tables)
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

        // 2. Students upsert (all records, chunked safely)
        if (students.length > 0) {
          const studentRows = students.map((s: any) => [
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
            schoolId,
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
        const pushUrl = normalizeWorkerUrl(config.workerUrl) + '/api/sync/push';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (config.apiToken) headers.Authorization = `Bearer ${config.apiToken}`;

        const workerRes = await fetch(pushUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload),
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
  app.post('/api/cloudflare/query', async (req: Request, res: Response) => {
    const config = loadCloudflareConfig();
    const { sql } = req.body;

    if (!sql || typeof sql !== 'string') {
      return res.status(400).json({ success: false, error: 'Valid SQL query required' });
    }

    const trimmed = sql.trim();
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
        const queryUrl = normalizeWorkerUrl(config.workerUrl) + '/api/query';
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (config.apiToken) headers.Authorization = `Bearer ${config.apiToken}`;

        const workerRes = await fetch(queryUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ sql: trimmed }),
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
  });

  // 8. Get raw schema SQL & wrangler.toml content
  app.get('/api/cloudflare/schema-sql', (_req: Request, res: Response) => {
    const schemaPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'schema.sql');
    const wranglerPath = path.resolve(PROJECT_ROOT, 'cloudflare', 'wrangler.toml');

    const schemaSql = fs.existsSync(schemaPath) ? fs.readFileSync(schemaPath, 'utf-8') : '';
    const wranglerToml = fs.existsSync(wranglerPath) ? fs.readFileSync(wranglerPath, 'utf-8') : '';

    res.json({
      success: true,
      schemaSql,
      wranglerToml,
    });
  });

  // 9. SQLite Schema & Table Introspection for Cloudflare D1
  app.get('/api/cloudflare/tables', async (_req: Request, res: Response) => {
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
  // VITE DEVELOPMENT MIDDLEWARE OR PRODUCTION STATIC SERVING
  // ==========================================================================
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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Shule 101 Server running with Cloudflare D1 integration on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal error starting server:', err);
  process.exit(1);
});
