import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { RefreshCw } from 'lucide-react';
import { AuditLog } from '../types';
import { getAuditLogs } from '../api/client';
import { DataTable, ColumnDef } from '../components/DataTable';

export const AuditLogsPage: React.FC = () => {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [totalCount, setTotalCount] = useState(0);

  const fetchLogs = useCallback(async (overrides?: { search?: string; page?: number; pageSize?: number }) => {
    try {
      setLoading(true);
      const data = await getAuditLogs({
        search: (overrides?.search !== undefined ? overrides.search : searchTerm) || undefined,
        page: overrides?.page ?? page,
        page_size: overrides?.pageSize ?? pageSize,
      });
      setLogs(data);
      setTotalCount((data as any).total ?? data.length);
    } catch (err) {
      console.error('Failed to load audit logs:', err);
    } finally {
      setLoading(false);
    }
  }, [searchTerm, page, pageSize]);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const columns: ColumnDef<AuditLog>[] = useMemo(() => [
    {
      key: 'created_at',
      header: 'Timestamp',
      render: (log) => (
        <span className="font-mono text-[11px] text-slate-500">
          {new Date(log.created_at).toLocaleString()}
        </span>
      ),
    },
    {
      key: 'actor_username',
      header: 'Actor',
      render: (log) => (
        <div>
          <p className="text-xs font-bold text-slate-800">{log.actor_username}</p>
          <p className="text-[10px] text-slate-400">{log.actor_role}</p>
        </div>
      ),
    },
    {
      key: 'action',
      header: 'Action',
      render: (log) => (
        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
          {log.action}
        </span>
      ),
    },
    {
      key: 'entity_type',
      header: 'Target',
      render: (log) => (
        <span className="text-xs text-slate-600 font-mono">
          {log.entity_type} {log.entity_id ? `(${log.entity_id.slice(0, 8)})` : ''}
        </span>
      ),
    },
    {
      key: 'details',
      header: 'Details',
      render: (log) => <span className="text-xs text-slate-700">{log.details || '-'}</span>,
    },
  ], []);

  return (
    <div className="space-y-3.5">
      <DataTable<AuditLog>
        title="Audit Logs"
        subtitle="Track administrative, subscription, and billing events"
        data={logs}
        columns={columns}
        keyExtractor={(l) => l.id}
        loading={loading}
        mode="server"
        totalCount={totalCount}
        page={page}
        pageSize={pageSize}
        searchTerm={searchTerm}
        searchPlaceholder="Search actor, action, or details..."
        onParamsChange={(p) => {
          if (p.search !== undefined) setSearchTerm(p.search);
          if (p.page !== undefined) setPage(p.page);
          if (p.pageSize !== undefined) setPageSize(p.pageSize);
          fetchLogs({ search: p.search, page: p.page, pageSize: p.pageSize });
        }}
        actionButton={
          <button
            type="button"
            onClick={() => fetchLogs()}
            className="ui-btn-secondary"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        }
        emptyMessage="No audit logs recorded yet."
      />
    </div>
  );
};
