import React, { useState } from 'react';
import {
  Database,
  ArrowLeftRight,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Play,
  Eye,
  EyeOff,
  Server,
  Cloud,
} from 'lucide-react';
import {
  testDbSyncConnection,
  compareDbSync,
  executeDbSync,
  DbSyncTestResult,
  DbSyncCompareResult,
  DbSyncExecuteResult,
} from '../api/client';

export const DatabaseSync: React.FC = () => {
  // Source config (defaults to local server .env PostgreSQL)
  const [sourceUseDefault, setSourceUseDefault] = useState(true);
  const [sourceUrl, setSourceUrl] = useState('');
  const [showSourceUrl, setShowSourceUrl] = useState(false);
  const [testingSource, setTestingSource] = useState(false);
  const [sourceTest, setSourceTest] = useState<DbSyncTestResult | null>(null);

  // Target config (e.g. Neon or any online PostgreSQL)
  const [targetUrl, setTargetUrl] = useState('');
  const [showTargetUrl, setShowTargetUrl] = useState(false);
  const [testingTarget, setTestingTarget] = useState(false);
  const [targetTest, setTargetTest] = useState<DbSyncTestResult | null>(null);

  // Sync options
  const [syncMode, setSyncMode] = useState<'upsert' | 'replace'>('upsert');
  const [selectedSchemas, setSelectedSchemas] = useState<string[]>([]);
  const [availableSchemas, setAvailableSchemas] = useState<string[]>([]);

  // Compare & execute states
  const [comparing, setComparing] = useState(false);
  const [compareResult, setCompareResult] = useState<DbSyncCompareResult | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState<DbSyncExecuteResult | null>(null);
  const [errorMessage, setErrorMessage] = useState('');

  const handleTestSource = async () => {
    setErrorMessage('');
    setTestingSource(true);
    setSourceTest(null);
    try {
      const res = await testDbSyncConnection({
        use_default: sourceUseDefault,
        pg_url: sourceUseDefault ? undefined : sourceUrl.trim(),
      });
      setSourceTest(res);
      if (res.ok && res.schemas) {
        setAvailableSchemas(res.schemas);
      }
    } catch (err: any) {
      setSourceTest({
        ok: false,
        message: err.response?.data?.detail || 'Failed to test source connection.',
      });
    } finally {
      setTestingSource(false);
    }
  };

  const handleTestTarget = async () => {
    setErrorMessage('');
    if (!targetUrl.trim()) {
      setTargetTest({ ok: false, message: 'Enter a target PostgreSQL connection string first.' });
      return;
    }
    setTestingTarget(true);
    setTargetTest(null);
    try {
      const res = await testDbSyncConnection({
        use_default: false,
        pg_url: targetUrl.trim(),
      });
      setTargetTest(res);
    } catch (err: any) {
      setTargetTest({
        ok: false,
        message: err.response?.data?.detail || 'Failed to test target connection.',
      });
    } finally {
      setTestingTarget(false);
    }
  };

  const handleSwapDirections = () => {
    if (sourceUseDefault) {
      // Cannot put default into target URL input without exposing server secret; flip source to manual targetUrl
      setSourceUseDefault(false);
      setSourceUrl(targetUrl);
      setTargetUrl('');
    } else {
      const prevSrc = sourceUrl;
      setSourceUrl(targetUrl);
      setTargetUrl(prevSrc);
    }
    setSourceTest(null);
    setTargetTest(null);
    setCompareResult(null);
    setSyncResult(null);
  };

  const toggleSchema = (schemaName: string) => {
    setSelectedSchemas((prev) =>
      prev.includes(schemaName) ? prev.filter((s) => s !== schemaName) : [...prev, schemaName]
    );
  };

  const handleCompare = async () => {
    setErrorMessage('');
    setSyncResult(null);
    if (!targetUrl.trim()) {
      setErrorMessage('Enter the Target PostgreSQL connection string (e.g., Neon URL) before comparing.');
      return;
    }
    if (!sourceUseDefault && !sourceUrl.trim()) {
      setErrorMessage('Enter the Source PostgreSQL connection string or switch back to Local Server DB.');
      return;
    }
    setComparing(true);
    try {
      const res = await compareDbSync({
        source_use_default: sourceUseDefault,
        source_url: sourceUseDefault ? undefined : sourceUrl.trim(),
        target_url: targetUrl.trim(),
        schemas: selectedSchemas.length > 0 ? selectedSchemas : undefined,
      });
      setCompareResult(res);
      if (availableSchemas.length === 0 && res.schemas.length > 0) {
        setAvailableSchemas(res.schemas);
      }
    } catch (err: any) {
      setErrorMessage(err.response?.data?.detail || 'Failed to compare databases.');
    } finally {
      setComparing(false);
    }
  };

  const handleSync = async () => {
    setErrorMessage('');
    if (!targetUrl.trim()) {
      setErrorMessage('Enter the Target PostgreSQL connection string before syncing.');
      return;
    }
    if (!sourceUseDefault && !sourceUrl.trim()) {
      setErrorMessage('Enter the Source PostgreSQL connection string or use Local Server DB.');
      return;
    }
    if (syncMode === 'replace') {
      const confirmed = window.confirm(
        'WARNING: Replace mode will DELETE existing rows in matching Target tables before restoring from Source. Continue?'
      );
      if (!confirmed) return;
    }
    setSyncing(true);
    setSyncResult(null);
    try {
      const res = await executeDbSync({
        source_use_default: sourceUseDefault,
        source_url: sourceUseDefault ? undefined : sourceUrl.trim(),
        target_url: targetUrl.trim(),
        mode: syncMode,
        schemas: selectedSchemas.length > 0 ? selectedSchemas : undefined,
      });
      setSyncResult(res);
    } catch (err: any) {
      setErrorMessage(err.response?.data?.detail || 'Database sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
            <Database className="w-5 h-5 text-indigo-600" />
            Database Backup &amp; Sync (PostgreSQL)
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Backup from your local PostgreSQL database and restore/sync directly to Neon or any online PostgreSQL database.
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Source & Target Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-stretch">
        {/* Source Card */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-slate-100 text-slate-700 flex items-center justify-center">
                <Server className="w-4 h-4" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-slate-900">Source Database</h2>
                <p className="text-[11px] text-slate-500">Data will be read (backed up) from here</p>
              </div>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={sourceUseDefault}
              onChange={(e) => {
                setSourceUseDefault(e.target.checked);
                setSourceTest(null);
              }}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>Use Local Server Database (backend/.env)</span>
          </label>

          {!sourceUseDefault && (
            <div>
              <label className="ui-label">Source PostgreSQL Connection String</label>
              <div className="relative">
                <input
                  type={showSourceUrl ? 'text' : 'password'}
                  value={sourceUrl}
                  onChange={(e) => {
                    setSourceUrl(e.target.value);
                    setSourceTest(null);
                  }}
                  placeholder="postgresql://postgres:password@localhost:5432/s_clinic"
                  className="ui-input font-mono text-xs pr-9"
                />
                <button
                  type="button"
                  onClick={() => setShowSourceUrl((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                  title={showSourceUrl ? 'Hide URL' : 'Show URL'}
                >
                  {showSourceUrl ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            onClick={handleTestSource}
            disabled={testingSource}
            className="w-full h-9 px-3 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-800 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {testingSource ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Testing Source...</span>
              </>
            ) : (
              <>
                <Database className="w-3.5 h-3.5" />
                <span>Test Source Connection</span>
              </>
            )}
          </button>

          {sourceTest && (
            <div
              className={`p-2.5 rounded-lg border text-xs space-y-1 ${
                sourceTest.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {sourceTest.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                <span>{sourceTest.message}</span>
              </div>
              {sourceTest.ok && (
                <div className="text-[11px] text-emerald-800 space-y-0.5">
                  <p>{sourceTest.version} &bull; DB: <strong>{sourceTest.database}</strong></p>
                  <p>Schemas: <strong>{sourceTest.schemas?.length || 0}</strong> &bull; Tables: <strong>{sourceTest.tables_count || 0}</strong></p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Swap Arrow */}
        <div className="lg:col-span-2 flex items-center justify-center py-1">
          <button
            type="button"
            onClick={handleSwapDirections}
            title="Swap Source and Target"
            className="h-10 w-10 rounded-full border border-slate-200 bg-white hover:bg-indigo-50 hover:border-indigo-300 text-slate-600 hover:text-indigo-700 shadow-xs flex items-center justify-center transition"
          >
            <ArrowLeftRight className="w-4 h-4" />
          </button>
        </div>

        {/* Target Card */}
        <div className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-indigo-50 text-indigo-700 flex items-center justify-center">
              <Cloud className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">Target Database (Neon / Online PG)</h2>
              <p className="text-[11px] text-slate-500">Data will be restored / synced into here</p>
            </div>
          </div>

          <div>
            <label className="ui-label">Target PostgreSQL Connection String</label>
            <div className="relative">
              <input
                type={showTargetUrl ? 'text' : 'password'}
                value={targetUrl}
                onChange={(e) => {
                  setTargetUrl(e.target.value);
                  setTargetTest(null);
                  setCompareResult(null);
                }}
                placeholder="postgresql://user:pass@ep-xxx.neon.tech/neondb?sslmode=require"
                className="ui-input font-mono text-xs pr-9"
              />
              <button
                type="button"
                onClick={() => setShowTargetUrl((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                title={showTargetUrl ? 'Hide URL' : 'Show URL'}
              >
                {showTargetUrl ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <button
            type="button"
            onClick={handleTestTarget}
            disabled={testingTarget}
            className="w-full h-9 px-3 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {testingTarget ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Testing Target...</span>
              </>
            ) : (
              <>
                <Cloud className="w-3.5 h-3.5" />
                <span>Test Target Connection</span>
              </>
            )}
          </button>

          {targetTest && (
            <div
              className={`p-2.5 rounded-lg border text-xs space-y-1 ${
                targetTest.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              <div className="flex items-center gap-1.5 font-bold">
                {targetTest.ok ? <CheckCircle2 className="w-3.5 h-3.5" /> : <AlertCircle className="w-3.5 h-3.5" />}
                <span>{targetTest.message}</span>
              </div>
              {targetTest.ok && (
                <div className="text-[11px] text-emerald-800 space-y-0.5">
                  <p>{targetTest.version} &bull; DB: <strong>{targetTest.database}</strong></p>
                  <p>Schemas: <strong>{targetTest.schemas?.length || 0}</strong> &bull; Tables: <strong>{targetTest.tables_count || 0}</strong></p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Sync Options & Actions */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Sync Mode */}
          <div>
            <label className="ui-label">Restore / Sync Mode</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setSyncMode('upsert')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  syncMode === 'upsert'
                    ? 'bg-indigo-50 border-indigo-400 text-indigo-900'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <p className="text-xs font-bold">Upsert / Merge</p>
                <p className="text-[10px] text-slate-500">Insert new &amp; update existing (Safe)</p>
              </button>
              <button
                type="button"
                onClick={() => setSyncMode('replace')}
                className={`p-2.5 rounded-xl border text-left transition ${
                  syncMode === 'replace'
                    ? 'bg-rose-50 border-rose-400 text-rose-900'
                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <p className="text-xs font-bold flex items-center gap-1">
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                  Replace Target
                </p>
                <p className="text-[10px] text-slate-500">Clear target tables &amp; restore</p>
              </button>
            </div>
          </div>

          {/* Schema Selection */}
          <div>
            <div className="flex items-center justify-between">
              <label className="ui-label">Schemas to Sync</label>
              {selectedSchemas.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedSchemas([])}
                  className="text-[11px] font-semibold text-indigo-600 hover:underline"
                >
                  Select All
                </button>
              )}
            </div>
            {availableSchemas.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                All schemas will be synced by default. Click <strong>Test Source Connection</strong> to filter specific schemas.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {availableSchemas.map((s) => {
                  const active = selectedSchemas.includes(s);
                  return (
                    <button
                      key={s}
                      type="button"
                      onClick={() => toggleSchema(s)}
                      className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
          <button
            type="button"
            onClick={handleCompare}
            disabled={comparing || syncing}
            className="h-9 px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {comparing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Comparing...</span>
              </>
            ) : (
              <>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Compare Databases</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleSync}
            disabled={syncing || comparing}
            className={`h-9 px-4 rounded-xl text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 shadow-sm ${
              syncMode === 'replace'
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-indigo-600 hover:bg-indigo-700'
            }`}
          >
            {syncing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Syncing Database...</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" />
                <span>{syncMode === 'replace' ? 'Replace & Restore Now' : 'Backup & Sync Now'}</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Comparison Preview */}
      {compareResult && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">Database Comparison Preview</h3>
            <div className="flex items-center gap-3 text-xs">
              <span className="text-slate-600">
                Source Rows: <strong className="text-slate-900">{compareResult.total_source_rows}</strong>
              </span>
              <span className="text-slate-600">
                Target Rows: <strong className="text-slate-900">{compareResult.total_target_rows}</strong>
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-[11px] uppercase text-slate-500">
                  <th className="py-2 pr-3">Schema</th>
                  <th className="py-2 pr-3">Table</th>
                  <th className="py-2 pr-3 text-right">Source Rows</th>
                  <th className="py-2 pr-3 text-right">Target Rows</th>
                  <th className="py-2 pr-3 text-right">Diff</th>
                  <th className="py-2">Target Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {compareResult.tables.map((t) => (
                  <tr key={`${t.schema}.${t.table}`}>
                    <td className="py-1.5 pr-3 font-mono text-slate-600">{t.schema}</td>
                    <td className="py-1.5 pr-3 font-mono font-semibold text-slate-900">{t.table}</td>
                    <td className="py-1.5 pr-3 text-right font-semibold">{t.source_count}</td>
                    <td className="py-1.5 pr-3 text-right">{t.target_count}</td>
                    <td
                      className={`py-1.5 pr-3 text-right font-bold ${
                        t.diff > 0 ? 'text-amber-700' : t.diff < 0 ? 'text-indigo-700' : 'text-emerald-700'
                      }`}
                    >
                      {t.diff > 0 ? `+${t.diff}` : t.diff}
                    </td>
                    <td className="py-1.5">
                      {t.exists_in_target ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Exists
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                          Will Create
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Execution Report */}
      {syncResult && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              {syncResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              ) : (
                <AlertCircle className="w-4 h-4 text-amber-600" />
              )}
              Sync {syncResult.ok ? 'Completed Successfully' : 'Completed with Errors'}
            </h3>
            <div className="flex items-center gap-3 text-xs text-slate-600">
              <span>Tables: <strong className="text-slate-900">{syncResult.total_tables}</strong></span>
              <span>Rows Copied: <strong className="text-emerald-700">{syncResult.total_rows_copied}</strong></span>
              <span>Errors: <strong className={syncResult.error_count > 0 ? 'text-rose-600' : 'text-slate-900'}>{syncResult.error_count}</strong></span>
              <span>Time: <strong className="text-slate-900">{syncResult.duration_seconds}s</strong></span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-left text-[11px] uppercase text-slate-500">
                  <th className="py-2 pr-3">Schema</th>
                  <th className="py-2 pr-3">Table</th>
                  <th className="py-2 pr-3 text-right">Source</th>
                  <th className="py-2 pr-3 text-right">Synced</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {syncResult.results.map((r, idx) => (
                  <tr key={`${r.schema}.${r.table}.${idx}`}>
                    <td className="py-1.5 pr-3 font-mono text-slate-600">{r.schema}</td>
                    <td className="py-1.5 pr-3 font-mono font-semibold text-slate-900">{r.table}</td>
                    <td className="py-1.5 pr-3 text-right">{r.source_count}</td>
                    <td className="py-1.5 pr-3 text-right font-bold text-emerald-700">{r.synced_count}</td>
                    <td className="py-1.5 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                          r.status === 'OK'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                            : r.status === 'SKIPPED'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-rose-50 text-rose-700 border-rose-200'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="py-1.5 text-[11px] text-rose-600">{r.error || ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
