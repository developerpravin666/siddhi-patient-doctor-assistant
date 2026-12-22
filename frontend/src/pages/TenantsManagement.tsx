import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Building2, Plus, CheckCircle2, XCircle, Stethoscope, Edit3, Database, FileSpreadsheet, History, X, Download } from 'lucide-react';
import {
  getTenants,
  updateTenant,
  downloadTenantExcelBackup,
  runTenantBackup,
  getTenantBackups,
  downloadSavedTenantBackup,
} from '../api/client';
import { Tenant, TenantBackupItem } from '../types';
import { DataTable, ColumnDef } from '../components/DataTable';
import { useConfirm } from '../context/ConfirmationContext';

export const TenantsManagement: React.FC<{ defaultMode?: 'server' | 'client' }> = (props) => {
  const navigate = useNavigate();
  const [gridMode] = useState<'server' | 'client'>(props.defaultMode || 'server');

  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(10);
  const [sortKey, setSortKey] = useState<string | null>('created_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [totalCount, setTotalCount] = useState<number>(0);

  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [backupModalTenant, setBackupModalTenant] = useState<Tenant | null>(null);
  const [backupItems, setBackupItems] = useState<TenantBackupItem[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [runningBackup, setRunningBackup] = useState(false);
  const confirm = useConfirm();

  const openBackupModal = async (tenant: Tenant) => {
    setBackupModalTenant(tenant);
    setLoadingBackups(true);
    try {
      const list = await getTenantBackups(tenant.id);
      setBackupItems(list);
    } catch {
      setBackupItems([]);
    } finally {
      setLoadingBackups(false);
    }
  };

  const handleToggleDailyBackup = async (tenant: Tenant) => {
    const nextFreq = tenant.backup_frequency === 'DAILY' ? 'NONE' : 'DAILY';
    try {
      await updateTenant(tenant.id, { backup_frequency: nextFreq });
      loadTenants();
    } catch (err) {
      console.error('Failed to toggle daily auto backup:', err);
    }
  };

  const handleRunServerBackup = async () => {
    if (!backupModalTenant) return;
    try {
      setRunningBackup(true);
      await runTenantBackup(backupModalTenant.id);
      const list = await getTenantBackups(backupModalTenant.id);
      setBackupItems(list);
      loadTenants();
    } catch (err) {
      console.error('Backup failed:', err);
    } finally {
      setRunningBackup(false);
    }
  };

  const loadTenants = useCallback(async (overrides?: {
    search?: string;
    sortKey?: string | null;
    sortDir?: 'asc' | 'desc';
    page?: number;
    pageSize?: number;
    mode?: 'server' | 'client';
  }) => {
    try {
      setLoading(true);
      const effMode = overrides?.mode || gridMode;
      const effSearch = overrides?.search !== undefined ? overrides.search : searchTerm;
      const effSortKey = overrides?.sortKey !== undefined ? overrides.sortKey : sortKey;
      const effSortDir = overrides?.sortDir !== undefined ? overrides.sortDir : sortDir;
      const effPage = overrides?.page !== undefined ? overrides.page : page;
      const effPageSize = overrides?.pageSize !== undefined ? overrides.pageSize : pageSize;

      const params: any = {};
      if (effMode === 'server') {
        if (effSearch) params.search = effSearch;
        if (effSortKey) params.sort_by = effSortKey;
        if (effSortDir) params.sort_dir = effSortDir;
        params.page = effPage;
        params.page_size = effPageSize;
      }

      const data = await getTenants(params);
      setTenants(data);
      setTotalCount((data as any).total ?? data.length);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [gridMode, searchTerm, sortKey, sortDir, page, pageSize]);

  useEffect(() => {
    loadTenants();
  }, [gridMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleDataTableParamsChange = (params: {
    page: number;
    pageSize: number;
    sortKey: string | null;
    sortDir: 'asc' | 'desc';
    search: string;
  }) => {
    setPage(params.page);
    setPageSize(params.pageSize);
    setSortKey(params.sortKey);
    setSortDir(params.sortDir);
    setSearchTerm(params.search);

    if (gridMode === 'server') {
      loadTenants({
        page: params.page,
        pageSize: params.pageSize,
        sortKey: params.sortKey,
        sortDir: params.sortDir,
        search: params.search,
      });
    }
  };

  const handleToggleStatus = async (tenant: Tenant) => {
    const nextStatus = tenant.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    if (nextStatus === 'SUSPENDED') {
      const ok = await confirm({
        title: 'Suspend Clinic Tenant',
        message: `Are you sure you want to suspend clinic tenant "${tenant.name}"?`,
        description: '⚠️ Clinic admin and front desk staff will temporarily lose access to the portal until reactivated.',
        confirmText: 'Yes, Suspend Clinic',
        cancelText: 'Keep Active',
        variant: 'warning',
      });
      if (!ok) return;
    }
    try {
      await updateTenant(tenant.id, { status: nextStatus });
      loadTenants();
    } catch (err) {
      console.error(err);
    }
  };

  const columns: ColumnDef<Tenant>[] = useMemo(() => [
    {
      key: 'name',
      header: 'Clinic Tenant',
      sortable: true,
      sortValue: (t: Tenant) => t.name,
      searchValue: (t: Tenant) => `${t.name} ${t.id}`,
      render: (tenant: Tenant) => (
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-purple-50 border border-purple-100 flex items-center justify-center text-purple-700 shrink-0 font-bold">
            <Building2 className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-slate-900 text-sm">{tenant.name}</div>
            <div className="text-slate-400 text-[10px] font-mono">{tenant.id}</div>
          </div>
        </div>
      )
    },
    {
      key: 'schema_name',
      header: 'Workspace ID',
      sortable: true,
      sortValue: (t: Tenant) => t.schema_name || '',
      searchValue: (t: Tenant) => t.schema_name || '',
      render: (tenant: Tenant) => (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono font-semibold bg-slate-100 text-slate-800 border border-slate-200">
          <Database className="w-3 h-3 text-purple-600" />
          <span>{tenant.schema_name || 'clinic_default'}</span>
        </span>
      )
    },
    {
      key: 'owner_name',
      header: 'Clinic Doctor / Owner',
      sortable: true,
      sortValue: (t: Tenant) => t.owner_name || '',
      searchValue: (t: Tenant) => `${t.owner_name || ''} ${t.owner_phone || ''}`,
      render: (tenant: Tenant) => (
        <div>
          <div className="font-semibold text-slate-800 flex items-center gap-1">
            <Stethoscope className="w-3 h-3 text-emerald-600" />
            <span>{tenant.owner_name || 'Not provided'}</span>
          </div>
          <div className="text-slate-400 text-[11px] mt-0.5">
            {tenant.owner_phone || '—'}
          </div>
        </div>
      )
    },
    {
      key: 'status',
      header: 'Status',
      sortable: true,
      sortValue: (t: Tenant) => t.status,
      render: (tenant: Tenant) => (
        <span
          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-semibold ${
            tenant.status === 'ACTIVE'
              ? 'bg-emerald-100 text-emerald-800'
              : 'bg-rose-100 text-rose-800'
          }`}
        >
          {tenant.status === 'ACTIVE' ? (
            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
          ) : (
            <XCircle className="w-3 h-3 text-rose-600" />
          )}
          <span>{tenant.status}</span>
        </span>
      )
    },
    {
      key: 'db_type',
      header: 'Database & Backup',
      sortable: false,
      render: (tenant: Tenant) => (
        <div className="space-y-0.5 text-[11px]">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-bold border ${
              tenant.db_type === 'SQLITE'
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : 'bg-indigo-50 text-indigo-700 border-indigo-200'
            }`}
          >
            <Database className="w-3 h-3" />
            {tenant.db_type === 'SQLITE'
              ? 'SQLite (Local)'
              : tenant.pg_mode === 'CLOUD'
              ? 'PostgreSQL (Cloud)'
              : 'PostgreSQL (Local)'}
          </span>
          <div className="flex items-center gap-1.5 pt-0.5">
            <button
              type="button"
              onClick={() => handleToggleDailyBackup(tenant)}
              title="Enable or disable daily automated Excel backup"
              className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition ${
                tenant.backup_frequency === 'DAILY'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                  : 'bg-slate-100 text-slate-600 border-slate-200 hover:bg-slate-200'
              }`}
            >
              Daily Auto: {tenant.backup_frequency === 'DAILY' ? 'ON' : 'OFF'}
            </button>
            {tenant.backup_frequency && tenant.backup_frequency !== 'NONE' && tenant.backup_frequency !== 'DAILY' && (
              <span className="text-[10px] text-slate-500 font-semibold">({tenant.backup_frequency})</span>
            )}
          </div>
        </div>
      )
    },
    {
      key: 'created_at',
      header: 'Created',
      sortable: true,
      sortValue: (t: Tenant) => t.created_at,
      render: (tenant: Tenant) => (
        <span className="text-slate-500 font-mono text-[11px]">
          {new Date(tenant.created_at).toLocaleDateString()}
        </span>
      )
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      render: (tenant: Tenant) => (
        <div className="flex items-center justify-end gap-1.5">
          <button
            onClick={() => downloadTenantExcelBackup(tenant.id, tenant.schema_name)}
            className="px-2 py-1 text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 rounded-lg transition inline-flex items-center gap-1 border border-emerald-200"
            title="Export all clinic tables to Excel (.xlsx)"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>.xlsx</span>
          </button>

          <button
            onClick={() => openBackupModal(tenant)}
            className="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg border border-slate-200 transition"
            title="Backup Schedule & Saved Backups"
          >
            <History className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => navigate(`/tenants/${tenant.id}/edit`)}
            className="px-2.5 py-1 text-xs font-bold bg-purple-50 text-purple-700 hover:bg-purple-100 rounded-lg transition inline-flex items-center gap-1 border border-purple-200"
            title="Edit Clinic Profile"
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Edit</span>
          </button>

          <button
            onClick={() => handleToggleStatus(tenant)}
            className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition ${
              tenant.status === 'ACTIVE'
                ? 'border-rose-200 text-rose-700 hover:bg-rose-50'
                : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
            }`}
          >
            {tenant.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
          </button>
        </div>
      )
    }
  ], [navigate, confirm]);

  return (
    <div className="space-y-3.5">
      <DataTable<Tenant>
        title="Clinics"
        subtitle="Manage registered clinics and account status"
        data={tenants}
        columns={columns}
        keyExtractor={(t) => t.id}
        loading={loading}
        searchPlaceholder="Search by clinic name, doctor, or workspace..."
        mode={gridMode}
        totalCount={totalCount}
        page={page}
        pageSize={pageSize}
        sortKey={sortKey}
        sortDir={sortDir}
        searchTerm={searchTerm}
        onParamsChange={handleDataTableParamsChange}
        actionButton={
          <button
            onClick={() => navigate('/tenants/new')}
            className="ui-btn-primary bg-purple-600 hover:bg-purple-700"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Clinic</span>
          </button>
        }
        emptyMessage="No clinics found."
        defaultPageSize={10}
        initialSortKey="created_at"
        initialSortDir="desc"
      />

      {/* Tenant Backups Modal */}
      {backupModalTenant && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">{backupModalTenant.name} — Excel Backups</h3>
                <p className="text-[11px] text-slate-500">
                  Schedule: <b>{backupModalTenant.backup_frequency || 'NONE'}</b> &middot; Engine: <b>{backupModalTenant.db_type || 'POSTGRESQL'}</b>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBackupModalTenant(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-slate-600">Saved `.xlsx` snapshots (one sheet per table)</span>
                <button
                  type="button"
                  disabled={runningBackup}
                  onClick={handleRunServerBackup}
                  className="ui-btn-primary"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>{runningBackup ? 'Creating...' : 'Create Backup Now'}</span>
                </button>
              </div>

              <div className="max-h-64 overflow-y-auto space-y-1.5">
                {loadingBackups ? (
                  <p className="text-xs text-slate-400 text-center py-6">Loading backups...</p>
                ) : backupItems.length === 0 ? (
                  <p className="text-xs text-slate-400 text-center py-6">No saved server backups yet.</p>
                ) : (
                  backupItems.map((b) => (
                    <div key={b.filename} className="p-2.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-slate-800 truncate">{b.filename}</p>
                        <p className="text-[10px] text-slate-500">
                          {new Date(b.created_at).toLocaleString()} &middot; {(b.size_bytes / 1024).toFixed(1)} KB
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => downloadSavedTenantBackup(backupModalTenant.id, b.filename)}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 font-semibold inline-flex items-center gap-1 shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Download</span>
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
