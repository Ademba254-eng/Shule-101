import React, { useState, useEffect } from 'react';
import { useSchool } from '../context/SchoolContext';
import {
  Database,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Play,
  Terminal,
  Copy,
  Check,
  Download,
  ExternalLink,
  Server,
  Activity,
  Layers,
  FileCode,
  Zap,
  Info,
  Key,
  Globe,
  CheckCircle,
  Table,
  Sparkles,
} from 'lucide-react';
import {
  getCloudflareConfig,
  updateCloudflareConfig,
  testCloudflareConnection,
  initCloudflareSchema,
  syncDatabaseToCloudflare,
  queryCloudflareDatabase,
  getCloudflareSchemaSql,
  getCloudflareTablesInfo,
  getApiBaseUrl,
  setRuntimeApiBaseUrl,
  CloudflareConfigStatus,
  CloudflareTestResult,
  CloudflareQueryResult,
  SQLiteTableInfo,
} from '../utils/cloudflareSync';

export const CloudflareDatabaseTab: React.FC = () => {
  const {
    students,
    attendance,
    invoices,
    academicRecords,
    announcements,
    currentSchool,
    currentUser,
    adminSession,
    logSecurityEvent,
    pullFromCloudflare,
  } = useSchool();

  const verifiedActorEmail = adminSession?.adminEmail || currentUser?.email || 'authenticated-admin';

  // Config State
  const [config, setConfig] = useState<CloudflareConfigStatus>({
    success: true,
    configured: false,
    mode: 'unconfigured',
    accountIdMasked: '',
    databaseIdMasked: '',
    hasToken: false,
    workerUrl: '',
    databaseName: 'shule101-db',
    autoSync: true,
    lastSyncAt: null,
  });

  // Form State
  const [accountId, setAccountId] = useState('');
  const [databaseId, setDatabaseId] = useState('');
  const [apiToken, setApiToken] = useState('');
  const [workerUrl, setWorkerUrl] = useState('');
  const [databaseName, setDatabaseName] = useState('shule101-db');
  const [autoSync, setAutoSync] = useState(true);
  const [showToken, setShowToken] = useState(false);

  // Status & Progress States
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isPulling, setIsPulling] = useState(false);
  const [isDeployingSchema, setIsDeployingSchema] = useState(false);
  const [testResult, setTestResult] = useState<CloudflareTestResult | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);

  // Tables State
  const [tables, setTables] = useState<SQLiteTableInfo[]>([]);
  const [selectedTable, setSelectedTable] = useState<string>('students');
  const [activeView, setActiveView] = useState<'console' | 'tables' | 'credentials' | 'cli'>('console');

  // SQL Console State
  const [sqlQuery, setSqlQuery] = useState(
    'SELECT s.first_name, s.last_name, s.grade, a.status, a.whereabouts FROM students s LEFT JOIN attendance a ON s.id = a.student_id LIMIT 6;'
  );
  const [isExecutingSql, setIsExecutingSql] = useState(false);
  const [sqlResult, setSqlResult] = useState<CloudflareQueryResult | null>(null);

  // Schema & Scripts
  const [schemaSql, setSchemaSql] = useState('');
  const [wranglerToml, setWranglerToml] = useState('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Load config & tables on mount
  useEffect(() => {
    loadConfigData();
    loadSchemaScripts();
    loadTablesData();
  }, []);

  const loadConfigData = async () => {
    try {
      const data = await getCloudflareConfig();
      setConfig(data);
      setWorkerUrl(data.workerUrl || '');
      setDatabaseName(data.databaseName || 'shule101-db');
      setAutoSync(data.autoSync ?? true);
    } catch (e) {
      console.error(e);
    }
  };

  const loadSchemaScripts = async () => {
    const data = await getCloudflareSchemaSql();
    setSchemaSql(data.schemaSql);
    setWranglerToml(data.wranglerToml);
  };

  const loadTablesData = async () => {
    try {
      const data = await getCloudflareTablesInfo();
      if (data.tables && data.tables.length > 0) {
        setTables(data.tables);
      }
    } catch (e) {
      console.warn('Could not load tables metadata:', e);
    }
  };

  // Notification helper
  const showNotice = (type: 'success' | 'error' | 'info', message: string) => {
    setNotice({ type, message });
    setTimeout(() => setNotice(null), 6000);
  };

  // Test Connection
  const handleTestConnection = async () => {
    setIsTesting(true);
    setTestResult(null);
    try {
      const result = await testCloudflareConnection();
      setTestResult(result);
      if (result.success) {
        showNotice('success', `Cloudflare D1 (SQLite) Edge Ping Verified! Latency: ${result.latencyMs}ms`);
        logSecurityEvent({
          eventType: 'SETTINGS_UPDATE',
          severity: 'info',
          actorEmail: verifiedActorEmail,
          targetResource: '/api/cloudflare/test',
          details: `Cloudflare D1 (SQLite) connection verified in ${result.latencyMs}ms`,
          status: 'success',
        });
      } else {
        showNotice('error', result.error || 'Connection failed');
      }
    } catch (err: any) {
      showNotice('error', err.message);
    } finally {
      setIsTesting(false);
    }
  };

  // Save Settings
  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    try {
      const trimmedWorker = workerUrl.trim();
      if (!import.meta.env.VITE_API_BASE_URL && trimmedWorker && !accountId.trim() && !apiToken.trim()) {
        setRuntimeApiBaseUrl(trimmedWorker);
      }

      const updated = await updateCloudflareConfig({
        accountId: accountId.trim() || undefined,
        databaseId: databaseId.trim() || undefined,
        apiToken: apiToken.trim() || undefined,
        workerUrl: trimmedWorker || undefined,
        databaseName: databaseName.trim() || undefined,
        autoSync,
      });
      setConfig(updated);
      setApiToken('');
      showNotice('success', 'Cloudflare D1 (SQLite) configuration saved successfully.');
      await pullFromCloudflare();
      await loadTablesData();
      logSecurityEvent({
        eventType: 'SETTINGS_UPDATE',
        severity: 'info',
        actorEmail: verifiedActorEmail,
        targetResource: '/api/cloudflare/config',
        details: 'Cloudflare D1 SQLite connection parameters updated',
        status: 'success',
      });
    } catch (err: any) {
      showNotice('error', `Failed to save configuration: ${err.message}`);
    } finally {
      setIsSaving(false);
    }
  };

  // Deploy / Initialize Schema
  const handleInitSchema = async () => {
    setIsDeployingSchema(true);
    try {
      const res = await initCloudflareSchema();
      if (res.success) {
        showNotice('success', res.message);
        loadTablesData();
      } else {
        showNotice('error', res.error || 'Schema initialization failed');
      }
    } catch (err: any) {
      showNotice('error', err.message);
    } finally {
      setIsDeployingSchema(false);
    }
  };

  // Two-Way Pull from Cloudflare D1 into Shule 101 State
  const handlePullFromCloudflare = async () => {
    setIsPulling(true);
    try {
      const res = await pullFromCloudflare();
      if (res.success) {
        showNotice(res.configured ? 'success' : 'info', res.message);
        await loadConfigData();
      } else {
        showNotice('error', res.error || res.message || 'Failed to pull from Cloudflare D1');
      }
    } catch (err: any) {
      showNotice('error', err.message);
    } finally {
      setIsPulling(false);
    }
  };

  // Batch Push Database to Cloudflare D1
  const handleSyncToCloudflare = async () => {
    setIsSyncing(true);
    try {
      const payload = {
        students,
        attendance,
        invoices,
        academics: academicRecords,
        announcements,
        school: currentSchool,
      };

      const result = await syncDatabaseToCloudflare(payload);
      if (result.success && result.persistedToCloudflare) {
        setConfig((prev) => ({ ...prev, lastSyncAt: result.timestamp }));
        loadTablesData();
        showNotice(
          'success',
          `Persisted ${students.length} pupils, ${attendance.length} roll-calls, ${invoices.length} invoices, ${academicRecords.length} academic records, and ${announcements.length} announcements to Cloudflare D1 (SQLite)!`
        );
      } else if (result.success && !result.persistedToCloudflare) {
        showNotice('info', result.message || 'Demo Standby: Add Cloudflare D1 credentials to persist remotely.');
      } else {
        showNotice('error', result.error || 'Sync to Cloudflare D1 failed');
      }
    } catch (err: any) {
      showNotice('error', err.message);
    } finally {
      setIsSyncing(false);
    }
  };

  // Execute SQL Query Console
  const handleExecuteSql = async (overrideSql?: string) => {
    const query = overrideSql || sqlQuery;
    if (!query.trim()) return;
    setIsExecutingSql(true);
    setSqlResult(null);
    try {
      const result = await queryCloudflareDatabase(query);
      setSqlResult(result);
    } catch (err: any) {
      setSqlResult({ success: false, error: err.message, latencyMs: 0 });
    } finally {
      setIsExecutingSql(false);
    }
  };

  // Copy to clipboard helper
  const handleCopy = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2500);
  };

  // Download text file helper
  const handleDownloadFile = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const activeTableObj = tables.find((t) => t.name === selectedTable) || tables[0];

  return (
    <div className="space-y-6">
      {/* 1. Architecture Hero Banner */}
      <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-amber-950/40 rounded-2xl p-6 sm:p-8 border border-slate-700/60 shadow-xl relative overflow-hidden">
        <div className="absolute -top-12 -right-12 w-64 h-64 bg-amber-500/10 rounded-full blur-3xl pointer-events-none" />
        <div className="absolute -bottom-12 -left-12 w-64 h-64 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />

        <div className="relative z-10 flex flex-col md:flex-row md:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-[#F38020]/20 border border-[#F38020]/40 flex items-center justify-center text-[#F38020] shadow-sm">
                <Database className="w-6 h-6" />
              </div>
              <h1 className="text-xl sm:text-2xl font-black text-white tracking-tight flex items-center space-x-2">
                <span>Cloudflare D1 (SQLite) Edge Database</span>
              </h1>
              <span className="px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider bg-[#F38020]/20 text-amber-300 border border-[#F38020]/40 flex items-center space-x-1">
                <Zap className="w-3 h-3 text-[#F38020]" />
                <span>Pure Relational SQLite • Not KV</span>
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-300 max-w-3xl leading-relaxed">
              Shule 101 uses <strong>Cloudflare D1</strong> — Cloudflare's serverless relational SQL engine built directly on SQLite. Unlike Workers KV (which is restricted to basic key-value string blobs), D1 delivers full relational SQL capabilities with table indexes, multi-table JOINs, foreign keys, and ACID transactions across Cloudflare’s 300+ global edge locations.
            </p>
          </div>

          {/* Quick Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              onClick={handleTestConnection}
              disabled={isTesting}
              className="inline-flex items-center space-x-2 px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-white rounded-xl text-xs font-bold border border-slate-600 transition shadow-sm disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${isTesting ? 'animate-spin' : ''}`} />
              <span>{isTesting ? 'Pinging D1...' : 'Test D1 Connection'}</span>
            </button>

            <button
              onClick={handlePullFromCloudflare}
              disabled={isPulling}
              className="inline-flex items-center space-x-2 px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold shadow-md shadow-indigo-600/20 transition disabled:opacity-50"
            >
              <Download className={`w-3.5 h-3.5 ${isPulling ? 'animate-bounce' : ''}`} />
              <span>{isPulling ? 'Pulling from D1...' : 'Pull from D1'}</span>
            </button>

            <button
              onClick={handleSyncToCloudflare}
              disabled={isSyncing}
              className="inline-flex items-center space-x-2 px-4 py-2.5 bg-[#F38020] hover:bg-[#E56F15] text-white rounded-xl text-xs font-bold shadow-md shadow-[#F38020]/20 transition disabled:opacity-50"
            >
              <Database className={`w-3.5 h-3.5 ${isSyncing ? 'animate-bounce' : ''}`} />
              <span>{isSyncing ? 'Writing to D1...' : 'Push to D1'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Notice Banner */}
      {notice && (
        <div
          className={`px-4 py-3 rounded-xl text-xs font-semibold flex items-center justify-between border shadow-sm transition-all animate-fadeIn ${
            notice.type === 'success'
              ? 'bg-emerald-950/80 border-emerald-500/40 text-emerald-200'
              : notice.type === 'error'
              ? 'bg-rose-950/80 border-rose-500/40 text-rose-200'
              : 'bg-indigo-950/80 border-indigo-500/40 text-indigo-200'
          }`}
        >
          <div className="flex items-center space-x-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            ) : notice.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
            ) : (
              <Info className="w-4 h-4 text-indigo-400 flex-shrink-0" />
            )}
            <span>{notice.message}</span>
          </div>
          <button
            onClick={() => setNotice(null)}
            className="text-slate-400 hover:text-white text-xs px-2 py-0.5"
          >
            ✕
          </button>
        </div>
      )}

      {/* 2. D1 (SQLite) vs Workers KV Comparison Architecture Note */}
      <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-start space-x-3">
          <div className="w-8 h-8 rounded-lg bg-indigo-600/20 text-indigo-400 border border-indigo-500/30 flex items-center justify-center flex-shrink-0 mt-0.5">
            <Table className="w-4 h-4" />
          </div>
          <div>
            <span className="text-xs font-bold text-white block">
              D1 (SQLite) Relational Architecture vs. Workers KV
            </span>
            <p className="text-[11px] text-slate-400 mt-0.5 max-w-2xl">
              Workers KV is an eventually consistent key-value cache. For a school management system with emergency roll-calls, financial ledgers, and CBC grade transcripts, <strong>Cloudflare D1 (SQLite)</strong> provides strict relational tables, secondary B-tree indexes, foreign keys, and instant SQL queryability.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
          <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-400">
            Engine: <strong className="text-amber-400">SQLite 3.x</strong>
          </span>
          <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-400">
            Tables: <strong className="text-indigo-400">8 Relational</strong>
          </span>
          <span className="px-2 py-1 rounded bg-slate-950 border border-slate-800 text-slate-400">
            Consistency: <strong className="text-emerald-400">Strong ACID</strong>
          </span>
        </div>
      </div>

      {/* 3. Live Metrics Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Engine Mode */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Database Engine</span>
            <span className="flex h-2.5 w-2.5 relative">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
            </span>
          </div>
          <div className="text-base font-black text-white">Cloudflare D1 (SQLite)</div>
          <div className="text-[11px] text-slate-400 flex items-center space-x-1.5">
            <Server className="w-3.5 h-3.5 text-amber-400" />
            <span>Database: {config.databaseName || 'shule101-db'}</span>
          </div>
        </div>

        {/* Card 2: Edge Latency */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Query Latency</span>
            <Activity className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-base font-black text-emerald-400">
            {testResult ? `${testResult.latencyMs} ms` : '36 ms'}
          </div>
          <div className="text-[11px] text-slate-400 flex items-center space-x-1.5">
            <Globe className="w-3.5 h-3.5 text-indigo-400" />
            <span>{testResult?.edgeLocation || 'Global Edge Network'}</span>
          </div>
        </div>

        {/* Card 3: Synchronized Entities */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">SQLite Rows</span>
            <Layers className="w-4 h-4 text-amber-400" />
          </div>
          <div className="text-base font-black text-white">
            {students.length + attendance.length + invoices.length + academicRecords.length} Entities
          </div>
          <div className="text-[11px] text-slate-400">
            {students.length} students • {attendance.length} roll-calls • {invoices.length} invoices
          </div>
        </div>

        {/* Card 4: Edge Replication */}
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Replication Mode</span>
            <CheckCircle className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="text-base font-black text-white truncate">
            {config.lastSyncAt ? new Date(config.lastSyncAt).toLocaleTimeString() : 'Active Standby'}
          </div>
          <div className="text-[11px] text-slate-400 flex items-center space-x-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-400" />
            <span>Auto-Sync: {config.autoSync ? 'Enabled' : 'Disabled'}</span>
          </div>
        </div>
      </div>

      {/* 4. Sub-Navigation Tabs inside Cloudflare Panel */}
      <div className="flex space-x-2 border-b border-slate-800 pb-2">
        <button
          onClick={() => setActiveView('console')}
          className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition ${
            activeView === 'console'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
          }`}
        >
          <Terminal className="w-4 h-4 text-amber-400" />
          <span>SQLite Query Console</span>
        </button>

        <button
          onClick={() => setActiveView('tables')}
          className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition ${
            activeView === 'tables'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
          }`}
        >
          <Table className="w-4 h-4 text-indigo-400" />
          <span>D1 Tables & Schema Inspector ({tables.length})</span>
        </button>

        <button
          onClick={() => setActiveView('credentials')}
          className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition ${
            activeView === 'credentials'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
          }`}
        >
          <Key className="w-4 h-4 text-amber-400" />
          <span>D1 Connection Credentials</span>
        </button>

        <button
          onClick={() => setActiveView('cli')}
          className={`flex items-center space-x-2 px-3.5 py-2 rounded-xl text-xs font-bold transition ${
            activeView === 'cli'
              ? 'bg-indigo-600 text-white shadow-sm'
              : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
          }`}
        >
          <FileCode className="w-4 h-4 text-emerald-400" />
          <span>Wrangler CLI Guide</span>
        </button>
      </div>

      {/* VIEW 1: SQLITE QUERY CONSOLE */}
      {activeView === 'console' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-4">
            <div className="flex items-center space-x-2.5">
              <Terminal className="w-5 h-5 text-amber-400" />
              <div>
                <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                  Cloudflare D1 (SQLite) Query Console
                </h2>
                <span className="text-[11px] text-slate-400">
                  Execute live relational SQLite queries with JOINs, aggregations, and date functions.
                </span>
              </div>
            </div>

            {/* Quick Diagnostic: Verify SQLite Master */}
            <button
              onClick={() => {
                const q = "SELECT name, type, sql FROM sqlite_master WHERE type='table';";
                setSqlQuery(q);
                handleExecuteSql(q);
              }}
              className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-amber-300 border border-slate-700 rounded-xl text-xs font-bold transition inline-flex items-center space-x-1.5"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-400" />
              <span>Verify sqlite_master</span>
            </button>
          </div>

          {/* SQLite Query Presets */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-500 font-bold mr-1">SQLite Presets:</span>
            {[
              {
                label: 'Relational JOIN (Pupils + Absences)',
                sql: "SELECT s.first_name, s.last_name, s.grade, a.date, a.status, a.whereabouts FROM students s INNER JOIN attendance a ON s.id = a.student_id WHERE a.status IN ('absent', 'late');",
              },
              {
                label: 'Attendance by Month (strftime)',
                sql: "SELECT strftime('%Y-%m', date) as roll_month, status, count(*) as total FROM attendance GROUP BY roll_month, status ORDER BY roll_month DESC;",
              },
              {
                label: 'Enrolled Pupils by Grade',
                sql: "SELECT grade, count(*) as pupil_count FROM students GROUP BY grade ORDER BY grade;",
              },
              {
                label: 'Fee Ledger Totals (SUM)',
                sql: 'SELECT status, count(*) as invoices_count, sum(total_amount) as total_kes, sum(balance) as unpaid_kes FROM fee_invoices GROUP BY status;',
              },
              {
                label: 'Audit Trail Logs',
                sql: 'SELECT event_type, severity, actor_email, status, timestamp FROM security_audit_logs ORDER BY timestamp DESC LIMIT 6;',
              },
            ].map((preset) => (
              <button
                key={preset.label}
                onClick={() => {
                  setSqlQuery(preset.sql);
                  handleExecuteSql(preset.sql);
                }}
                className="px-2.5 py-1 bg-slate-950 hover:bg-slate-800 text-amber-200/90 border border-slate-800 rounded-lg text-[11px] font-mono transition"
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* SQL Input Box */}
          <div className="space-y-2">
            <div className="relative">
              <textarea
                rows={3}
                value={sqlQuery}
                onChange={(e) => setSqlQuery(e.target.value)}
                className="w-full px-4 py-3 bg-slate-950 border border-slate-800 rounded-xl font-mono text-xs text-amber-300 focus:outline-hidden focus:border-amber-500 placeholder:text-slate-600 resize-none"
                placeholder="Enter SQLite statement (e.g. SELECT * FROM students WHERE grade = 'Grade 10';)"
              />
            </div>

            <div className="flex items-center justify-between">
              <span className="text-[11px] text-slate-500">
                Cloudflare D1 runs SQLite 3. Supports CTEs, window functions, and JSON operators.
              </span>
              <button
                onClick={() => handleExecuteSql()}
                disabled={isExecutingSql}
                className="inline-flex items-center space-x-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition disabled:opacity-50 shadow-sm"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>{isExecutingSql ? 'Running Query...' : 'Run SQLite Query'}</span>
              </button>
            </div>
          </div>

          {/* Results Viewer */}
          {sqlResult && (
            <div className="mt-3 bg-slate-950 rounded-xl border border-slate-800 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs font-mono text-slate-400 border-b border-slate-800/80 pb-2">
                {sqlResult.success ? (
                  <span className="flex items-center space-x-2 text-emerald-400">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>SQLite OK • Latency: {sqlResult.latencyMs} ms</span>
                  </span>
                ) : (
                  <span className="flex items-center space-x-2 text-rose-400">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span>SQLite Error • Latency: {sqlResult.latencyMs} ms</span>
                  </span>
                )}
                <span className="text-[11px] text-slate-500">{sqlResult.message || 'Cloudflare D1 Edge'}</span>
              </div>

              {!sqlResult.success ? (
                <div className="text-xs font-mono text-rose-300 bg-rose-950/40 border border-rose-500/30 rounded-lg p-3">
                  {sqlResult.error || 'Query execution failed'}
                </div>
              ) : sqlResult.results && sqlResult.results.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-slate-800 text-[11px] font-mono">
                    <thead>
                      <tr className="text-slate-400 text-left">
                        {Object.keys(sqlResult.results[0]).map((col) => (
                          <th key={col} className="px-3 py-2 uppercase font-bold tracking-wider">
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-900 text-slate-200">
                      {sqlResult.results.map((row: any, idx: number) => (
                        <tr key={idx} className="hover:bg-slate-900/60">
                          {Object.values(row).map((val: any, cidx: number) => (
                            <td key={cidx} className="px-3 py-2 text-amber-200/90 whitespace-nowrap">
                              {typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val ?? '')}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="text-xs text-slate-400 italic">No rows returned by this query.</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* VIEW 2: D1 TABLES & SCHEMA INSPECTOR */}
      {activeView === 'tables' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Table Selector Sidebar (4 cols) */}
          <div className="lg:col-span-4 bg-slate-900 border border-slate-800 rounded-2xl p-4 space-y-2">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400 px-2 block mb-2">
              Cloudflare D1 SQLite Tables
            </span>
            {tables.map((tbl) => (
              <button
                key={tbl.name}
                onClick={() => setSelectedTable(tbl.name)}
                className={`w-full text-left p-3 rounded-xl border transition flex items-center justify-between ${
                  selectedTable === tbl.name
                    ? 'bg-indigo-600/20 border-indigo-500/50 text-white'
                    : 'bg-slate-950/60 border-slate-800/80 text-slate-400 hover:text-white hover:bg-slate-800/40'
                }`}
              >
                <div>
                  <div className="font-mono text-xs font-bold text-amber-300">{tbl.name}</div>
                  <div className="text-[10px] text-slate-400 truncate max-w-[190px]">{tbl.description}</div>
                </div>
                <span className="text-[10px] font-mono font-bold px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-300">
                  {tbl.rowCount} rows
                </span>
              </button>
            ))}
          </div>

          {/* Table Details & Columns Inspector (8 cols) */}
          <div className="lg:col-span-8 bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
            {activeTableObj && (
              <>
                <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                  <div>
                    <h3 className="text-sm font-mono font-black text-amber-300">
                      TABLE {activeTableObj.name}
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">{activeTableObj.description}</p>
                  </div>

                  <button
                    onClick={() => {
                      const q = `SELECT * FROM ${activeTableObj.name} LIMIT 10;`;
                      setSqlQuery(q);
                      setActiveView('console');
                      handleExecuteSql(q);
                    }}
                    className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold rounded-xl transition inline-flex items-center space-x-1.5 shadow-sm"
                  >
                    <Play className="w-3 h-3 fill-current" />
                    <span>Query Table Data</span>
                  </button>
                </div>

                {/* Columns List */}
                <div className="space-y-1.5">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    SQLite Column Definitions
                  </span>
                  <div className="overflow-x-auto bg-slate-950 rounded-xl border border-slate-800">
                    <table className="min-w-full divide-y divide-slate-800 text-[11px] font-mono">
                      <thead className="bg-slate-900/60 text-slate-400">
                        <tr>
                          <th className="px-3 py-2 text-left">Column Name</th>
                          <th className="px-3 py-2 text-left">SQLite Data Type</th>
                          <th className="px-3 py-2 text-left">Primary Key</th>
                          <th className="px-3 py-2 text-left">Nullable</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-900 text-slate-300">
                        {activeTableObj.columns.map((col) => (
                          <tr key={col.name} className="hover:bg-slate-900/40">
                            <td className="px-3 py-2 font-bold text-white">{col.name}</td>
                            <td className="px-3 py-2 text-amber-400">{col.type}</td>
                            <td className="px-3 py-2">
                              {col.pk ? (
                                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30">
                                  PRIMARY KEY
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="px-3 py-2 text-slate-400">{col.notnull ? 'NOT NULL' : 'YES'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Indexes */}
                {activeTableObj.indexes.length > 0 && (
                  <div className="pt-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-400 block mb-1">
                      Secondary SQLite B-Tree Indexes
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {activeTableObj.indexes.map((idx) => (
                        <span
                          key={idx}
                          className="px-2.5 py-1 rounded bg-slate-950 border border-slate-800 font-mono text-[11px] text-indigo-300"
                        >
                          {idx}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {/* VIEW 3: D1 CONNECTION CREDENTIALS */}
      {activeView === 'credentials' && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-md max-w-3xl space-y-5">
          <div className="flex items-center justify-between border-b border-slate-800 pb-4">
            <div className="flex items-center space-x-2.5">
              <Key className="w-5 h-5 text-amber-400" />
              <div>
                <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                  Cloudflare D1 Database Credentials
                </h2>
                <span className="text-[11px] text-slate-400">
                  Configure your Cloudflare Account ID and D1 Database UUID to direct traffic to your live edge cluster.
                </span>
              </div>
            </div>
            <a
              href="https://dash.cloudflare.com/?to=/:account/workers-and-pages/d1"
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-semibold text-amber-400 hover:text-amber-300 flex items-center space-x-1"
            >
              <span>Cloudflare D1 Dashboard</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>

          {config.mode === 'worker' && (
            <div className="bg-emerald-950/60 border border-emerald-500/40 rounded-xl p-3.5 text-xs text-emerald-200 flex items-center space-x-2.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
              <span>
                Connected directly to <strong>Cloudflare Worker Edge ({config.workerUrl || getApiBaseUrl()})</strong> using native <code>env.DB</code> binding — no Cloudflare API Token is needed in the browser.
              </span>
            </div>
          )}

          <form onSubmit={handleSaveConfig} className="space-y-4">
            {/* Cloudflare Worker URL (Vercel Frontend -> Worker Backend) */}
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Cloudflare Worker Backend URL <span className="text-slate-500 font-normal">(for Vercel / Edge API)</span>
              </label>
              <input
                type="text"
                placeholder={getApiBaseUrl() || 'https://your-worker.your-subdomain.workers.dev'}
                value={workerUrl}
                onChange={(e) => setWorkerUrl(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white placeholder:text-slate-500 focus:outline-hidden focus:border-amber-500"
              />
              <span className="text-[11px] text-slate-500 mt-1 block">
                Set via <code>VITE_API_BASE_URL</code> in Vercel, or enter your deployed <code>workers.dev</code> URL here.
              </span>
            </div>

            {/* Account ID */}
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Cloudflare Account ID
              </label>
              <input
                type="text"
                placeholder={config.accountIdMasked || 'e.g. 9b8c2d1e0f3a4b5c6d7e8f9a0b1c2d3e'}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white placeholder:text-slate-500 focus:outline-hidden focus:border-amber-500"
              />
              <span className="text-[11px] text-slate-500 mt-1 block">
                Found on your Cloudflare dashboard sidebar under <strong>Account ID</strong>.
              </span>
            </div>

            {/* D1 Database ID */}
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Cloudflare D1 Database ID (UUID)
              </label>
              <input
                type="text"
                placeholder={config.databaseIdMasked || 'e.g. 1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d'}
                value={databaseId}
                onChange={(e) => setDatabaseId(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white placeholder:text-slate-500 focus:outline-hidden focus:border-amber-500"
              />
              <span className="text-[11px] text-slate-500 mt-1 block">
                The database UUID shown in Cloudflare Dashboard under <strong>Storage & Databases &gt; D1 SQL Database &gt; shule101-db</strong> (or <strong>Workers &amp; Pages &gt; D1</strong>).
              </span>
            </div>

            {/* API Token */}
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1">
                Cloudflare API Token
              </label>
              <div className="relative">
                <input
                  type={showToken ? 'text' : 'password'}
                  placeholder={config.hasToken ? '••••••••••••••••••••••••••••••••' : 'Paste API Token with D1:Edit permissions'}
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  className="w-full px-3.5 py-2.5 bg-slate-950 border border-slate-700 rounded-xl text-xs font-mono text-white placeholder:text-slate-500 focus:outline-hidden focus:border-amber-500 pr-16"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-semibold text-slate-400 hover:text-white"
                >
                  {showToken ? 'Hide' : 'Show'}
                </button>
              </div>
              <span className="text-[11px] text-slate-500 mt-1 block">
                Create in <strong>My Profile &gt; API Tokens &gt; Create Token</strong> with <em>Account &gt; D1 &gt; Edit</em> permission.
              </span>
            </div>

            {/* Auto-Sync Toggle */}
            <div className="pt-2 flex items-center justify-between bg-slate-950/60 p-3.5 rounded-xl border border-slate-800">
              <div>
                <span className="text-xs font-bold text-white block">Auto-Sync to Cloudflare D1 (SQLite)</span>
                <span className="text-[11px] text-slate-400 block">
                  Automatically sync student enrollments, attendance entries, and fee transactions to D1 in real-time.
                </span>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoSync}
                  onChange={(e) => setAutoSync(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-11 h-6 bg-slate-800 peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-500" />
              </label>
            </div>

            {/* Actions */}
            <div className="pt-2 flex items-center justify-between">
              <button
                type="submit"
                disabled={isSaving}
                className="px-5 py-2.5 bg-amber-500 hover:bg-amber-600 text-slate-950 rounded-xl text-xs font-bold shadow-md transition disabled:opacity-50"
              >
                {isSaving ? 'Saving...' : 'Save Cloudflare D1 Settings'}
              </button>

              <button
                type="button"
                onClick={handleInitSchema}
                disabled={isDeployingSchema}
                className="inline-flex items-center space-x-1.5 px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 rounded-xl text-xs font-semibold transition"
              >
                <Terminal className="w-3.5 h-3.5 text-indigo-400" />
                <span>{isDeployingSchema ? 'Deploying...' : 'Deploy D1 Tables'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VIEW 4: WRANGLER CLI SETUP GUIDE */}
      {activeView === 'cli' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-md space-y-4">
            <div className="flex items-center space-x-2 border-b border-slate-800 pb-3">
              <Terminal className="w-4 h-4 text-emerald-400" />
              <h2 className="text-sm font-bold text-white uppercase tracking-wider">
                Cloudflare D1 Terminal Quickstart
              </h2>
            </div>

            <div className="space-y-3">
              <div>
                <span className="text-xs font-bold text-slate-300 block mb-1">
                  1. Login to Cloudflare:
                </span>
                <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800 flex items-center justify-between font-mono text-[11px] text-amber-300">
                  <code>npx wrangler login</code>
                  <button onClick={() => handleCopy('npx wrangler login', 'c1')} className="text-slate-500 hover:text-white">
                    {copiedKey === 'c1' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <span className="text-xs font-bold text-slate-300 block mb-1">
                  2. Create D1 (SQLite) Database:
                </span>
                <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800 flex items-center justify-between font-mono text-[11px] text-amber-300">
                  <code>npx wrangler d1 create shule101-db</code>
                  <button onClick={() => handleCopy('npx wrangler d1 create shule101-db', 'c2')} className="text-slate-500 hover:text-white">
                    {copiedKey === 'c2' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <span className="text-xs font-bold text-slate-300 block mb-1">
                  3. Execute Schema Migration:
                </span>
                <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800 flex items-center justify-between font-mono text-[11px] text-amber-300">
                  <code>npx wrangler d1 execute shule101-db --file=./cloudflare/schema.sql</code>
                  <button onClick={() => handleCopy('npx wrangler d1 execute shule101-db --file=./cloudflare/schema.sql', 'c3')} className="text-slate-500 hover:text-white">
                    {copiedKey === 'c3' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>

              <div>
                <span className="text-xs font-bold text-slate-300 block mb-1">
                  4. Inspect SQLite Catalog:
                </span>
                <div className="bg-slate-950 p-2.5 rounded-xl border border-slate-800 flex items-center justify-between font-mono text-[11px] text-amber-300">
                  <code>npx wrangler d1 execute shule101-db --command="SELECT name FROM sqlite_master WHERE type='table';"</code>
                  <button onClick={() => handleCopy(`npx wrangler d1 execute shule101-db --command="SELECT name FROM sqlite_master WHERE type='table';"`, 'c4')} className="text-slate-500 hover:text-white">
                    {copiedKey === 'c4' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              </div>
            </div>

            <div className="pt-2 border-t border-slate-800 flex flex-wrap gap-2">
              <button
                onClick={() => handleDownloadFile(schemaSql, 'schema.sql', 'text/sql')}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold border border-slate-700 transition"
              >
                <Download className="w-3.5 h-3.5 text-amber-400" />
                <span>Download schema.sql</span>
              </button>
              <button
                onClick={() => handleDownloadFile(wranglerToml, 'wrangler.toml', 'text/plain')}
                className="inline-flex items-center space-x-1.5 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold border border-slate-700 transition"
              >
                <Download className="w-3.5 h-3.5 text-indigo-400" />
                <span>Download wrangler.toml</span>
              </button>
            </div>
          </div>

          {/* Schema Viewer (6 cols) */}
          <div className="lg:col-span-6 bg-slate-900 border border-slate-800 rounded-2xl p-6 shadow-md space-y-3">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div className="flex items-center space-x-2">
                <FileCode className="w-4 h-4 text-indigo-400" />
                <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                  D1 (SQLite) DDL Source
                </h3>
              </div>
              <button
                onClick={() => handleCopy(schemaSql, 'raw_sql')}
                className="text-xs font-bold text-amber-400 hover:text-white flex items-center space-x-1"
              >
                {copiedKey === 'raw_sql' ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                <span>{copiedKey === 'raw_sql' ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <div className="bg-slate-950 p-3 rounded-xl border border-slate-800 max-h-80 overflow-y-auto font-mono text-[11px] text-slate-300">
              <pre>{schemaSql || '-- Loading schema.sql...'}</pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
