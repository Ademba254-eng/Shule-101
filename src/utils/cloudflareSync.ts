/**
 * ============================================================================
 * CLOUDFLARE DATABASE CLIENT SERVICE (SHULE 101)
 * ============================================================================
 * Handles communication with the Cloudflare Worker D1 API (via VITE_API_BASE_URL
 * on Vercel) or the local Express /api/cloudflare/* proxy in development.
 */

import { getCurrentFirebaseIdToken } from '../firebase';

const RUNTIME_API_BASE_KEY = 'shule101_api_base_url';

async function buildAuthHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const token = await getCurrentFirebaseIdToken();
  return token
    ? {
        ...extra,
        Authorization: `Bearer ${token}`,
      }
    : { ...extra };
}

function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : trimmed.includes('://')
    ? ''
    : `https://${trimmed}`;
  if (!candidate) return '';
  try {
    const parsed = new URL(candidate);
    const host = parsed.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal)) {
      return parsed.toString().replace(/\/+$/, '');
    }
    return '';
  } catch {
    return '';
  }
}

export function getApiBaseUrl(): string {
  const envUrl = normalizeBaseUrl(import.meta.env.VITE_API_BASE_URL || '');
  if (envUrl) return envUrl;
  try {
    return normalizeBaseUrl(localStorage.getItem(RUNTIME_API_BASE_KEY) || '');
  } catch {
    return '';
  }
}

export function setRuntimeApiBaseUrl(url: string): void {
  try {
    const normalized = normalizeBaseUrl(url);
    if (normalized) {
      localStorage.setItem(RUNTIME_API_BASE_KEY, normalized);
    } else {
      localStorage.removeItem(RUNTIME_API_BASE_KEY);
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

const apiUrl = (path: string) => `${getApiBaseUrl()}${path}`;

async function safeParseJson(res: Response): Promise<any> {
  const raw = await res.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    const looksLikeHtml = /^\s*<!doctype|^\s*<html/i.test(raw);
    if (looksLikeHtml) {
      throw new Error(
        'Backend API returned HTML instead of JSON. Set VITE_API_BASE_URL in Vercel (or enter your Cloudflare Worker URL below).'
      );
    }
    throw new Error(`Invalid JSON response from backend (HTTP ${res.status})`);
  }
}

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

interface CloudflareSyncResult {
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

interface CloudflarePullResult {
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
    const headers = await buildAuthHeaders({ Accept: 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/config'), { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await safeParseJson(res);
  } catch (err: any) {
    console.warn('Failed to fetch Cloudflare config from backend:', err);
    return {
      success: false,
      configured: false,
      mode: 'unconfigured',
      accountIdMasked: '',
      databaseIdMasked: '',
      hasToken: false,
      workerUrl: getApiBaseUrl(),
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
  const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
  const res = await fetch(apiUrl('/api/cloudflare/config'), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await safeParseJson(res);
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

// 3. Test Cloudflare edge connection
export async function testCloudflareConnection(): Promise<CloudflareTestResult> {
  try {
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/test'), {
      method: 'POST',
      headers,
    });
    return await safeParseJson(res);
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
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/init-schema'), {
      method: 'POST',
      headers,
    });
    return await safeParseJson(res);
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
    const headers = await buildAuthHeaders({ Accept: 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/sync/pull'), {
      method: 'GET',
      headers,
    });
    const data = await safeParseJson(res);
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
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/sync/push'), {
      method: 'POST',
      headers,
      body: JSON.stringify(data),
    });
    const parsed = await safeParseJson(res);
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

// 7. Execute SQL Query Console against Cloudflare D1
export async function queryCloudflareDatabase(sql: string): Promise<CloudflareQueryResult> {
  try {
    const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/query'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ sql }),
    });
    return await safeParseJson(res);
  } catch (err: any) {
    return {
      success: false,
      latencyMs: 0,
      error: err.message,
    };
  }
}

// 8. Get raw schema SQL & wrangler.toml scripts
export async function getCloudflareSchemaSql(): Promise<{
  schemaSql: string;
  wranglerToml: string;
}> {
  try {
    const headers = await buildAuthHeaders({ Accept: 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/schema-sql'), { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await safeParseJson(res);
    return {
      schemaSql: data.schemaSql || '',
      wranglerToml: data.wranglerToml || '',
    };
  } catch {
    return {
      schemaSql: '',
      wranglerToml: '',
    };
  }
}

interface SQLiteColumnInfo {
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

interface CloudflareTablesResponse {
  success: boolean;
  engine: string;
  databaseName: string;
  tables: SQLiteTableInfo[];
  liveMaster?: any[];
  isLive: boolean;
}

// 9. Fetch SQLite Table Schema & Column Introspection from Cloudflare D1
export async function getCloudflareTablesInfo(): Promise<CloudflareTablesResponse> {
  try {
    const headers = await buildAuthHeaders({ Accept: 'application/json' });
    const res = await fetch(apiUrl('/api/cloudflare/tables'), { headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await safeParseJson(res);
  } catch {
    return {
      success: false,
      engine: 'Cloudflare D1 (SQLite Edge)',
      databaseName: 'shule101-db',
      tables: [],
      isLive: false,
    };
  }
}
