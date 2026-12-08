import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { Mail, RefreshCw } from 'lucide-react';
import { Enquiry } from '../types';
import { getEnquiriesApi, updateEnquiryStatusApi } from '../api/client';
import { DataTable, ColumnDef } from '../components/DataTable';

export const EnquiriesPage: React.FC = () => {
  const [items, setItems] = useState<Enquiry[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('ALL');

  const loadEnquiries = useCallback(async () => {
    try {
      setLoading(true);
      const data = await getEnquiriesApi(statusFilter);
      setItems(data);
    } catch (err) {
      console.error('Failed to load enquiries:', err);
    } finally {
      setLoading(false);
    }
  }, [statusFilter]);

  useEffect(() => {
    loadEnquiries();
  }, [loadEnquiries]);

  const handleStatusChange = async (id: string, nextStatus: string) => {
    try {
      await updateEnquiryStatusApi(id, nextStatus);
      loadEnquiries();
    } catch (err) {
      console.error('Failed to update enquiry status:', err);
    }
  };

  const columns: ColumnDef<Enquiry>[] = useMemo(() => [
    {
      key: 'created_at',
      header: 'Received',
      render: (e) => (
        <span className="font-mono text-[11px] text-slate-500">
          {new Date(e.created_at).toLocaleString()}
        </span>
      ),
    },
    {
      key: 'full_name',
      header: 'Contact',
      render: (e) => (
        <div>
          <p className="text-xs font-bold text-slate-900">{e.full_name}</p>
          <p className="text-[11px] text-slate-500">{e.clinic_name || 'Individual'}</p>
        </div>
      ),
    },
    {
      key: 'email',
      header: 'Email / Phone',
      render: (e) => (
        <div className="text-xs">
          <p className="text-slate-700">{e.email}</p>
          <p className="font-mono text-[11px] text-slate-500">{e.phone}</p>
        </div>
      ),
    },
    {
      key: 'message',
      header: 'Message',
      render: (e) => <p className="text-xs text-slate-700 max-w-md whitespace-pre-wrap">{e.message}</p>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (e) => (
        <select
          value={e.status}
          onChange={(ev) => handleStatusChange(e.id, ev.target.value)}
          className="ui-input h-7 text-xs font-semibold w-32"
        >
          <option value="NEW">NEW</option>
          <option value="CONTACTED">CONTACTED</option>
          <option value="CLOSED">CLOSED</option>
        </select>
      ),
    },
  ], []);

  return (
    <div className="space-y-3.5">
      <DataTable<Enquiry>
        title={
          <span className="flex items-center gap-2">
            <Mail className="w-4 h-4 text-indigo-600" />
            Enquiries
          </span>
        }
        subtitle="Website sales and contact enquiries"
        data={items}
        columns={columns}
        keyExtractor={(e) => e.id}
        loading={loading}
        mode="client"
        searchPlaceholder="Search name, clinic, email, or message..."
        extraFilters={
          <div className="flex items-center gap-1">
            {['ALL', 'NEW', 'CONTACTED', 'CLOSED'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                  statusFilter === st ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        }
        actionButton={
          <button onClick={loadEnquiries} disabled={loading} className="ui-btn-secondary">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        }
        emptyMessage="No enquiries submitted yet."
      />
    </div>
  );
};
