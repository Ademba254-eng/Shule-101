/**
 * ============================================================================
 * CLOUDFLARE DATABASE CLIENT SERVICE (SHULE 101)
 * ============================================================================
 * Handles communication with the server-side Cloudflare D1 proxy endpoints.
 */

const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/+$/, '');
const apiUrl = (path: string) => `${API_BASE}${path}`;

export interface CloudflareConfigStatus {
  success: boolean;
  configured: boolean;
  mode: 'd1_direct' | 'worker' | 'unconfigured' | 'demo_standby';
  accountIdMasked: string;
  databaseIdMasked: string;
  hasToken: boolean;
  workerUrl: string;
  databaseName: string;
  autoSync: boolean;
  lastSyncAt: string | null;
}

export interface CloudflareTestResult {
  success: boolean;
  mode?: string;
  latencyMs: number;
  message: string;
  edgeLocation?: string;
  database?: string;
  error?: string;
  rawErrors?: any[];
}

export interface CloudflareSyncResult {
  success: boolean;
  mode?: string;
  persistedToCloudflare?: boolean;
  message: string;
  timestamp: string;
  syncedCounts?: {
    schools?: number;
    students: number;
    attendance: number;
    invoices: number;
    academics: number;
    announcements: number;
  };
  error?: string;
}

export interface CloudflarePullResult {
  success: boolean;
  configured: boolean;
  mode: string;
  lastSyncAt?: string | null;
  message?: string;
  error?: string;
  data: {
    school?: any | null;
    schools?: any[];
    students?: any[];
    attendance?: any[];
    invoices?: any[];
    academics?: any[];
    announcements?: any[];
  } | null;
}

export interface CloudflareQueryResult {
  success: boolean;
  latencyMs: number;
  query?: string;
  results?: any[];
  meta?: any;
  message?: string;
  error?: string;
}

// 1. Fetch current Cloudflare configuration & status
export async function getCloudflareConfig(): Promise<CloudflareConfigStatus> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/config'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err: any) {
    console.warn('Failed to fetch Cloudflare config from backend:', err);
    return {
      success: false,
      configured: false,
      mode: 'unconfigured',
      accountIdMasked: '',
      databaseIdMasked: '',
      hasToken: false,
      workerUrl: '',
      databaseName: 'shule101-db',
      autoSync: false,
      lastSyncAt: null,
    };
  }
}

// 2. Update Cloudflare credentials & options
export async function updateCloudflareConfig(payload: {
  accountId?: string;
  databaseId?: string;
  apiToken?: string;
  workerUrl?: string;
  databaseName?: string;
  autoSync?: boolean;
}): Promise<CloudflareConfigStatus> {
  const res = await fetch(apiUrl('/api/cloudflare/config'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

// 3. Test Cloudflare edge connection
export async function testCloudflareConnection(): Promise<CloudflareTestResult> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/test'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    const data = await res.json();
    return data;
  } catch (err: any) {
    return {
      success: false,
      latencyMs: 0,
      message: 'Network request failed',
      error: err.message,
    };
  }
}

// 4. Initialize Cloudflare D1 Schema
export async function initCloudflareSchema(): Promise<{
  success: boolean;
  message: string;
  tables?: string[];
  error?: string;
}> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/init-schema'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
    return await res.json();
  } catch (err: any) {
    return {
      success: false,
      message: 'Failed to request schema deployment',
      error: err.message,
    };
  }
}

// 5. Two-way sync pull: load records from Cloudflare D1 edge database
export async function pullDatabaseFromCloudflare(): Promise<CloudflarePullResult> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/sync/pull'), {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    const data = await res.json();
    if (!res.ok) {
      return {
        success: false,
        configured: data.configured ?? true,
        mode: data.mode || 'd1_direct',
        data: null,
        error: data.error || `HTTP ${res.status}`,
      };
    }
    return data;
  } catch (err: any) {
    return {
      success: false,
      configured: false,
      mode: 'unconfigured',
      data: null,
      error: err.message,
    };
  }
}

// 6. Batch push local state to Cloudflare edge database
export async function syncDatabaseToCloudflare(data: {
  students: any[];
  attendance: any[];
  invoices: any[];
  academics: any[];
  announcements?: any[];
  school?: any;
}): Promise<CloudflareSyncResult> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/sync/push'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    const parsed = await res.json();
    if (!res.ok) {
      return {
        success: false,
        mode: parsed.mode,
        persistedToCloudflare: false,
        message: parsed.error || `HTTP ${res.status}`,
        timestamp: parsed.timestamp || new Date().toISOString(),
        error: parsed.error || `HTTP ${res.status}`,
      };
    }
    return parsed;
  } catch (err: any) {
    return {
      success: false,
      persistedToCloudflare: false,
      message: 'Sync network failure',
      timestamp: new Date().toISOString(),
      error: err.message,
    };
  }
}

// 6. Execute SQL Query Console against Cloudflare D1
export async function queryCloudflareDatabase(sql: string): Promise<CloudflareQueryResult> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/query'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sql }),
    });
    return await res.json();
  } catch (err: any) {
    return {
      success: false,
      latencyMs: 0,
      error: err.message,
    };
  }
}

// 7. Get raw schema SQL & wrangler.toml scripts
export async function getCloudflareSchemaSql(): Promise<{
  schemaSql: string;
  wranglerToml: string;
}> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/schema-sql'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return {
      schemaSql: data.schemaSql || '',
      wranglerToml: data.wranglerToml || '',
    };
  } catch (err: any) {
    return {
      schemaSql: '',
      wranglerToml: '',
    };
  }
}

export interface SQLiteColumnInfo {
  name: string;
  type: string;
  pk: boolean;
  notnull: boolean;
}

export interface SQLiteTableInfo {
  name: string;
  type: string;
  description: string;
  columns: SQLiteColumnInfo[];
  indexes: string[];
  rowCount: number;
}

export interface CloudflareTablesResponse {
  success: boolean;
  engine: string;
  databaseName: string;
  tables: SQLiteTableInfo[];
  liveMaster?: any[];
  isLive: boolean;
}

// 8. Fetch SQLite Table Schema & Column Introspection from Cloudflare D1
export async function getCloudflareTablesInfo(): Promise<CloudflareTablesResponse> {
  try {
    const res = await fetch(apiUrl('/api/cloudflare/tables'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err: any) {
    return {
      success: false,
      engine: 'Cloudflare D1 (SQLite Edge)',
      databaseName: 'shule101-db',
      tables: [],
      isLive: false,
    };
  }
}
