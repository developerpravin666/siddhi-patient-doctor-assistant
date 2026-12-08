import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  CreditCard,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Edit3,
  CalendarPlus,
  Users,
  Stethoscope,
  X,
  Save,
  Building2,
  Sliders,
} from 'lucide-react';
import { z } from 'zod';
import { ClinicSubscription, SubscriptionPlanConfig } from '../types';
import {
  getSubscriptions,
  updateSubscription,
  renewSubscription,
  getSubscriptionPlans,
  updateSubscriptionPlan,
} from '../api/client';
import { DataTable, ColumnDef } from '../components/DataTable';
import { SearchableSelect } from '../components/SearchableSelect';
import { useConfirm } from '../context/ConfirmationContext';
import { clearOrValidateField } from '../utils/validation';

const PLAN_PRESETS: Record<string, { max_doctors: number; max_staff: number; monthly_price: number }> = {
  TRIAL: { max_doctors: 2, max_staff: 3, monthly_price: 0 },
  BASIC: { max_doctors: 5, max_staff: 10, monthly_price: 999 },
  PRO: { max_doctors: 20, max_staff: 50, monthly_price: 2499 },
  ENTERPRISE: { max_doctors: 100, max_staff: 250, monthly_price: 5999 },
};

const subscriptionEditSchema = z.object({
  subscription_plan: z.string().min(1, 'Plan is required'),
  subscription_status: z.string().min(1, 'Status is required'),
  subscription_end_date: z.string().min(1, 'Expiry date is required'),
  max_doctors: z.number().min(1, 'At least 1 doctor required'),
  max_staff: z.number().min(1, 'At least 1 staff required'),
  monthly_price: z.number().min(0, 'Price cannot be negative'),
});

export const SubscriptionsManagement: React.FC = () => {
  const [activeView, setActiveView] = useState<'clinics' | 'plans'>('clinics');
  const [items, setItems] = useState<ClinicSubscription[]>([]);
  const [planConfigs, setPlanConfigs] = useState<SubscriptionPlanConfig[]>([]);
  const [savingPlanKey, setSavingPlanKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const confirm = useConfirm();

  // Edit Modal State
  const [editingItem, setEditingItem] = useState<ClinicSubscription | null>(null);
  const [plan, setPlan] = useState('TRIAL');
  const [subStatus, setSubStatus] = useState('ACTIVE');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [maxDoctors, setMaxDoctors] = useState(5);
  const [maxStaff, setMaxStaff] = useState(10);
  const [monthlyPrice, setMonthlyPrice] = useState(0);
  const [billingNotes, setBillingNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4000);
  };

  const loadSubscriptions = useCallback(async () => {
    try {
      setLoading(true);
      const [subsData, plansData] = await Promise.all([
        getSubscriptions(),
        getSubscriptionPlans(),
      ]);
      setItems(subsData);
      setPlanConfigs(plansData);
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to load subscriptions', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  const handlePlanFieldChange = (planKey: string, field: keyof SubscriptionPlanConfig, value: any) => {
    setPlanConfigs((prev) =>
      prev.map((p) => (p.plan_key === planKey ? { ...p, [field]: value } : p))
    );
  };

  const handleSavePlanConfig = async (cfg: SubscriptionPlanConfig) => {
    try {
      setSavingPlanKey(cfg.plan_key);
      const updated = await updateSubscriptionPlan(cfg.plan_key, {
        display_name: cfg.display_name,
        description: cfg.description || '',
        monthly_price: Number(cfg.monthly_price) || 0,
        max_doctors: Math.max(1, Number(cfg.max_doctors) || 1),
        max_staff: Math.max(1, Number(cfg.max_staff) || 1),
        discount_3m_pct: Math.min(90, Math.max(0, Number(cfg.discount_3m_pct) || 0)),
        discount_1y_pct: Math.min(90, Math.max(0, Number(cfg.discount_1y_pct) || 0)),
        is_active: cfg.is_active,
      });
      setPlanConfigs((prev) => prev.map((p) => (p.plan_key === updated.plan_key ? updated : p)));
      showToast(`Saved ${updated.display_name} pricing & discounts`);
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to save plan settings', 'error');
    } finally {
      setSavingPlanKey(null);
    }
  };

  useEffect(() => {
    loadSubscriptions();
  }, [loadSubscriptions]);

  const openEditModal = (sub: ClinicSubscription) => {
    setEditingItem(sub);
    setPlan(sub.subscription_plan || 'TRIAL');
    setSubStatus(sub.subscription_status || 'ACTIVE');
    setStartDate(sub.subscription_start_date ? sub.subscription_start_date.slice(0, 10) : new Date().toISOString().slice(0, 10));
    setEndDate(
      sub.subscription_end_date
        ? sub.subscription_end_date.slice(0, 10)
        : new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
    );
    setMaxDoctors(sub.max_doctors || 5);
    setMaxStaff(sub.max_staff || 10);
    setMonthlyPrice(sub.monthly_price || 0);
    setBillingNotes(sub.billing_notes || '');
    setFormErrors({});
  };

  const handlePlanChange = (nextPlan: string) => {
    setPlan(nextPlan);
    const liveCfg = planConfigs.find((p) => p.plan_key === nextPlan);
    const preset = liveCfg || PLAN_PRESETS[nextPlan];
    if (preset) {
      setMaxDoctors(preset.max_doctors);
      setMaxStaff(preset.max_staff);
      setMonthlyPrice(preset.monthly_price);
    }
  };

  const extendEndDateByDays = (days: number) => {
    const base = endDate && new Date(endDate) > new Date() ? new Date(endDate) : new Date();
    base.setDate(base.getDate() + days);
    const nextStr = base.toISOString().slice(0, 10);
    setEndDate(nextStr);
    setSubStatus('ACTIVE');
    setFormErrors((prev) => clearOrValidateField(subscriptionEditSchema, 'subscription_end_date', nextStr, prev));
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingItem) return;

    const validation = subscriptionEditSchema.safeParse({
      subscription_plan: plan,
      subscription_status: subStatus,
      subscription_end_date: endDate,
      max_doctors: maxDoctors,
      max_staff: maxStaff,
      monthly_price: monthlyPrice,
    });

    if (!validation.success) {
      const errs: Record<string, string> = {};
      validation.error.issues.forEach((issue) => {
        const key = issue.path[0] ? String(issue.path[0]) : '_global';
        if (!errs[key]) errs[key] = issue.message;
      });
      setFormErrors(errs);
      return;
    }

    try {
      setSaving(true);
      await updateSubscription(editingItem.tenant_id, {
        subscription_plan: plan,
        subscription_status: subStatus,
        subscription_start_date: startDate ? `${startDate}T00:00:00Z` : undefined,
        subscription_end_date: endDate ? `${endDate}T23:59:59Z` : undefined,
        max_doctors: maxDoctors,
        max_staff: maxStaff,
        monthly_price: monthlyPrice,
        billing_notes: billingNotes.trim() || undefined,
      });
      showToast(`Subscription updated for ${editingItem.clinic_name}`);
      setEditingItem(null);
      loadSubscriptions();
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to update subscription', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (sub: ClinicSubscription) => {
    const isCurrentlyActive = sub.subscription_status === 'ACTIVE';
    const nextStatus = isCurrentlyActive ? 'INACTIVE' : 'ACTIVE';
    const ok = await confirm({
      title: isCurrentlyActive ? 'Deactivate Subscription' : 'Activate Subscription',
      message: `Are you sure you want to set ${sub.clinic_name}'s subscription to ${nextStatus}?`,
      description: isCurrentlyActive
        ? 'Clinic staff and doctors will be blocked from signing in until reactivated.'
        : 'Clinic staff and doctors will immediately regain access.',
      confirmText: isCurrentlyActive ? 'Deactivate' : 'Activate',
      cancelText: 'Cancel',
      variant: isCurrentlyActive ? 'warning' : 'info',
    });
    if (!ok) return;

    try {
      await updateSubscription(sub.tenant_id, { subscription_status: nextStatus });
      showToast(`${sub.clinic_name} subscription is now ${nextStatus}`);
      loadSubscriptions();
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to update status', 'error');
    }
  };

  const handleQuickRenew = async (sub: ClinicSubscription, days = 30, label?: string) => {
    try {
      await renewSubscription(sub.tenant_id, { days });
      showToast(`Extended ${sub.clinic_name} by ${label || `+${days} days`}`);
      loadSubscriptions();
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to renew subscription', 'error');
    }
  };

  const filteredItems = useMemo(() => {
    if (statusFilter === 'ALL') return items;
    return items.filter((i) => i.subscription_status === statusFilter);
  }, [items, statusFilter]);

  // KPI Metrics
  const kpis = useMemo(() => {
    const total = items.length;
    const active = items.filter((i) => i.subscription_status === 'ACTIVE').length;
    const expiringSoon = items.filter(
      (i) => i.subscription_status === 'ACTIVE' && i.days_remaining !== null && i.days_remaining !== undefined && i.days_remaining <= 7 && i.days_remaining >= 0
    ).length;
    const expiredOrInactive = items.filter((i) => i.subscription_status !== 'ACTIVE').length;
    const mrr = items
      .filter((i) => i.subscription_status === 'ACTIVE')
      .reduce((acc, i) => acc + (i.monthly_price || 0), 0);
    return { total, active, expiringSoon, expiredOrInactive, mrr };
  }, [items]);

  const columns: ColumnDef<ClinicSubscription>[] = useMemo(() => [
    {
      key: 'clinic_name',
      header: 'Clinic',
      sortable: true,
      render: (sub) => (
        <div className="flex items-center gap-2.5">
          <div className="w-7 h-7 rounded-lg bg-purple-50 text-purple-700 font-bold flex items-center justify-center text-xs border border-purple-200 shrink-0">
            <Building2 className="w-3.5 h-3.5" />
          </div>
          <div>
            <p className="font-bold text-slate-900">{sub.clinic_name}</p>
            <p className="text-[11px] text-slate-400">{sub.owner_name || sub.schema_name}</p>
          </div>
        </div>
      ),
    },
    {
      key: 'subscription_plan',
      header: 'Plan',
      sortable: true,
      render: (sub) => {
        const badgeStyle =
          sub.subscription_plan === 'ENTERPRISE'
            ? 'bg-purple-100 text-purple-800 border-purple-200'
            : sub.subscription_plan === 'PRO'
            ? 'bg-indigo-100 text-indigo-800 border-indigo-200'
            : sub.subscription_plan === 'BASIC'
            ? 'bg-sky-100 text-sky-800 border-sky-200'
            : 'bg-slate-100 text-slate-700 border-slate-200';
        return (
          <div>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeStyle}`}>
              {sub.subscription_plan}
            </span>
            <p className="text-[11px] text-slate-500 mt-0.5 font-medium">
              {sub.monthly_price > 0 ? `₹${sub.monthly_price}/mo` : 'Free'}
            </p>
          </div>
        );
      },
    },
    {
      key: 'subscription_status',
      header: 'Status',
      sortable: true,
      render: (sub) => {
        const st = sub.subscription_status;
        const style =
          st === 'ACTIVE'
            ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
            : st === 'EXPIRED'
            ? 'bg-rose-50 text-rose-700 border-rose-200'
            : 'bg-amber-50 text-amber-800 border-amber-200';
        return (
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${style}`}>
            {st === 'ACTIVE' ? <CheckCircle2 className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
            {st}
          </span>
        );
      },
    },
    {
      key: 'subscription_end_date',
      header: 'Expiry Date',
      sortable: true,
      render: (sub) => {
        const dateStr = sub.subscription_end_date ? sub.subscription_end_date.slice(0, 10) : 'No Expiry';
        const days = sub.days_remaining;
        let pill = null;
        if (days !== null && days !== undefined) {
          if (days < 0) {
            pill = <span className="text-[10px] font-bold text-rose-600">Expired ({Math.abs(days)}d ago)</span>;
          } else if (days <= 7) {
            pill = <span className="text-[10px] font-bold text-amber-600">{days}d remaining</span>;
          } else {
            pill = <span className="text-[10px] font-semibold text-emerald-600">{days}d remaining</span>;
          }
        }
        return (
          <div>
            <p className="font-mono font-semibold text-slate-800 text-xs">{dateStr}</p>
            {pill}
          </div>
        );
      },
    },
    {
      key: 'limits',
      header: 'Usage / Limits',
      sortable: false,
      render: (sub) => (
        <div className="flex items-center gap-3 text-[11px] text-slate-600">
          <span className="inline-flex items-center gap-1" title="Doctors">
            <Stethoscope className="w-3 h-3 text-indigo-500" />
            <b>{sub.active_doctors_count}</b>/{sub.max_doctors}
          </span>
          <span className="inline-flex items-center gap-1" title="Staff Accounts">
            <Users className="w-3 h-3 text-emerald-500" />
            <b>{sub.active_staff_count}</b>/{sub.max_staff}
          </span>
        </div>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'right',
      sortable: false,
      render: (sub) => (
        <div className="flex items-center justify-end gap-1">
          <button
            onClick={() => handleQuickRenew(sub, 30, '1 Month (+30d)')}
            className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold transition inline-flex items-center gap-1"
            title="Extend expiry by 1 Month (30 days)"
          >
            <CalendarPlus className="w-3 h-3" /> +1M
          </button>
          <button
            onClick={() => handleQuickRenew(sub, 90, '3 Months (+90d)')}
            className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold transition"
            title="Extend expiry by 3 Months (90 days)"
          >
            +3M
          </button>
          <button
            onClick={() => handleQuickRenew(sub, 365, '1 Year (+365d)')}
            className="px-2 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 text-[11px] font-semibold transition"
            title="Extend expiry by 1 Year (365 days)"
          >
            +1Y
          </button>
          <button
            onClick={() => handleToggleActive(sub)}
            className={`px-2 py-1 rounded-lg text-[11px] font-semibold border transition ${
              sub.subscription_status === 'ACTIVE'
                ? 'bg-rose-50 hover:bg-rose-100 text-rose-700 border-rose-200'
                : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-indigo-200'
            }`}
          >
            {sub.subscription_status === 'ACTIVE' ? 'Deactivate' : 'Activate'}
          </button>
          <button
            onClick={() => openEditModal(sub)}
            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 border border-slate-200 transition"
            title="Edit Subscription Plan & Dates"
          >
            <Edit3 className="w-3.5 h-3.5" />
          </button>
        </div>
      ),
    },
  ], []);

  return (
    <div className="space-y-3.5">
      {toast && (
        <div
          className={`p-3 rounded-lg border text-xs font-semibold flex items-center justify-between ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="font-bold">×</button>
        </div>
      )}

      {/* Top View Switcher */}
      <div className="flex items-center justify-between gap-2 pb-1">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveView('clinics')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
              activeView === 'clinics'
                ? 'bg-purple-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>Clinic Subscriptions</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveView('plans')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
              activeView === 'plans'
                ? 'bg-purple-600 text-white'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Plans, Pricing &amp; Discounts</span>
          </button>
        </div>
      </div>

      {activeView === 'plans' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {planConfigs.map((cfg) => {
            const total3m = Math.round(cfg.monthly_price * 3 * (100 - (cfg.discount_3m_pct || 0)) / 100);
            const total1y = Math.round(cfg.monthly_price * 12 * (100 - (cfg.discount_1y_pct || 0)) / 100);
            return (
              <div key={cfg.plan_key} className="ui-card space-y-3">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-800">
                      {cfg.plan_key}
                    </span>
                    <input
                      type="text"
                      value={cfg.display_name}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'display_name', e.target.value)}
                      className="ui-input h-7 w-36 font-bold"
                    />
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cfg.is_active}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'is_active', e.target.checked)}
                      className="rounded text-purple-600"
                    />
                    <span>Active</span>
                  </label>
                </div>

                <div>
                  <label className="ui-label">Description</label>
                  <input
                    type="text"
                    value={cfg.description || ''}
                    onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'description', e.target.value)}
                    className="ui-input"
                  />
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="ui-label">Monthly Price (₹)</label>
                    <input
                      type="number"
                      min={0}
                      value={cfg.monthly_price}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'monthly_price', Number(e.target.value))}
                      className="ui-input"
                    />
                  </div>
                  <div>
                    <label className="ui-label">3M Discount (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={cfg.discount_3m_pct}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'discount_3m_pct', Number(e.target.value))}
                      className="ui-input"
                    />
                  </div>
                  <div>
                    <label className="ui-label">1Y Discount (%)</label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={cfg.discount_1y_pct}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'discount_1y_pct', Number(e.target.value))}
                      className="ui-input"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="ui-label">Max Doctors</label>
                    <input
                      type="number"
                      min={1}
                      value={cfg.max_doctors}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'max_doctors', Number(e.target.value))}
                      className="ui-input"
                    />
                  </div>
                  <div>
                    <label className="ui-label">Max Staff</label>
                    <input
                      type="number"
                      min={1}
                      value={cfg.max_staff}
                      onChange={(e) => handlePlanFieldChange(cfg.plan_key, 'max_staff', Number(e.target.value))}
                      className="ui-input"
                    />
                  </div>
                </div>

                {cfg.monthly_price > 0 && (
                  <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600 flex flex-wrap items-center justify-between gap-2">
                    <span>1M: <b>₹{cfg.monthly_price.toLocaleString()}</b></span>
                    <span>3M ({cfg.discount_3m_pct}% off): <b>₹{total3m.toLocaleString()}</b></span>
                    <span>1Y ({cfg.discount_1y_pct}% off): <b>₹{total1y.toLocaleString()}</b></span>
                  </div>
                )}

                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    disabled={savingPlanKey === cfg.plan_key}
                    onClick={() => handleSavePlanConfig(cfg)}
                    className="ui-btn-primary bg-purple-600 hover:bg-purple-700"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingPlanKey === cfg.plan_key ? 'Saving...' : 'Save Plan'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <>
      {/* Compact Subscription KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div className="ui-card py-3">
          <p className="text-[11px] font-semibold text-slate-500">Total Clinics</p>
          <p className="text-xl font-bold text-slate-900 mt-0.5">{kpis.total}</p>
        </div>
        <div className="ui-card py-3">
          <p className="text-[11px] font-semibold text-emerald-600">Active Plans</p>
          <p className="text-xl font-bold text-emerald-700 mt-0.5">{kpis.active}</p>
        </div>
        <div className="ui-card py-3">
          <p className="text-[11px] font-semibold text-amber-600">Expiring ≤ 7d</p>
          <p className="text-xl font-bold text-amber-700 mt-0.5">{kpis.expiringSoon}</p>
        </div>
        <div className="ui-card py-3">
          <p className="text-[11px] font-semibold text-rose-600">Inactive / Expired</p>
          <p className="text-xl font-bold text-rose-700 mt-0.5">{kpis.expiredOrInactive}</p>
        </div>
        <div className="ui-card py-3 col-span-2 sm:col-span-1">
          <p className="text-[11px] font-semibold text-purple-600">Monthly Revenue</p>
          <p className="text-xl font-bold text-purple-800 mt-0.5">₹{kpis.mrr.toLocaleString()}</p>
        </div>
      </div>

      {/* Subscriptions Grid */}
      <DataTable<ClinicSubscription>
        title={
          <span className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-purple-600" />
            Subscriptions
          </span>
        }
        subtitle="Manage clinic plans, active status, expiry dates, and usage limits"
        data={filteredItems}
        columns={columns}
        keyExtractor={(s) => s.tenant_id}
        loading={loading}
        mode="client"
        searchPlaceholder="Search clinic, owner, or plan..."
        extraFilters={
          <div className="flex items-center gap-1">
            {['ALL', 'ACTIVE', 'INACTIVE', 'EXPIRED'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                  statusFilter === st
                    ? 'bg-purple-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        }
        actionButton={
          <button
            onClick={loadSubscriptions}
            disabled={loading}
            className="ui-btn-secondary"
            title="Refresh Subscriptions"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        }
      />
        </>
      )}

      {/* Edit Subscription Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-2xl w-full max-w-2xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-purple-600" />
                  Manage Subscription: {editingItem.clinic_name}
                </h3>
                <p className="text-[11px] text-slate-500">Update plan, expiry date, status, and resource limits</p>
              </div>
              <button
                onClick={() => setEditingItem(null)}
                className="p-1 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSubscription} noValidate className="p-5 space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="ui-label">Subscription Plan *</label>
                  <SearchableSelect
                    searchable={false}
                    value={plan}
                    onChange={(val) => handlePlanChange(val)}
                    options={[
                      { value: 'TRIAL', label: 'TRIAL (Free · 2 Doctors)' },
                      { value: 'BASIC', label: 'BASIC (₹999/mo · 5 Doctors)' },
                      { value: 'PRO', label: 'PRO (₹2,499/mo · 20 Doctors)' },
                      { value: 'ENTERPRISE', label: 'ENTERPRISE (₹5,999/mo · 100 Doctors)' },
                    ]}
                  />
                </div>

                <div>
                  <label className="ui-label">Subscription Status *</label>
                  <SearchableSelect
                    searchable={false}
                    value={subStatus}
                    onChange={(val) => setSubStatus(val)}
                    options={[
                      { value: 'ACTIVE', label: 'ACTIVE (Full Access)' },
                      { value: 'INACTIVE', label: 'INACTIVE (Blocked)' },
                      { value: 'EXPIRED', label: 'EXPIRED (Renewal Needed)' },
                      { value: 'SUSPENDED', label: 'SUSPENDED (Blocked)' },
                    ]}
                  />
                </div>

                <div>
                  <label className="ui-label">Start Date</label>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="ui-input"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="ui-label mb-0">Expiry Date *</label>
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => extendEndDateByDays(30)} className="text-[10px] font-semibold text-indigo-600 hover:underline">+1M</button>
                      <span className="text-slate-300">|</span>
                      <button type="button" onClick={() => extendEndDateByDays(90)} className="text-[10px] font-semibold text-indigo-600 hover:underline">+3M</button>
                      <span className="text-slate-300">|</span>
                      <button type="button" onClick={() => extendEndDateByDays(365)} className="text-[10px] font-semibold text-indigo-600 hover:underline">+1Y</button>
                    </div>
                  </div>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEndDate(val);
                      setFormErrors((prev) => clearOrValidateField(subscriptionEditSchema, 'subscription_end_date', val, prev));
                    }}
                    className={`ui-input ${formErrors.subscription_end_date ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                  {formErrors.subscription_end_date && (
                    <p className="text-[11px] text-rose-600 mt-1">{formErrors.subscription_end_date}</p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="ui-label">Max Doctors</label>
                  <input
                    type="number"
                    min={1}
                    value={maxDoctors}
                    onChange={(e) => setMaxDoctors(Number(e.target.value))}
                    className="ui-input"
                  />
                </div>
                <div>
                  <label className="ui-label">Max Staff</label>
                  <input
                    type="number"
                    min={1}
                    value={maxStaff}
                    onChange={(e) => setMaxStaff(Number(e.target.value))}
                    className="ui-input"
                  />
                </div>
                <div>
                  <label className="ui-label">Monthly Price (₹)</label>
                  <input
                    type="number"
                    min={0}
                    value={monthlyPrice}
                    onChange={(e) => setMonthlyPrice(Number(e.target.value))}
                    className="ui-input"
                  />
                </div>
              </div>

              <div>
                <label className="ui-label">Billing Notes (Optional)</label>
                <input
                  type="text"
                  value={billingNotes}
                  onChange={(e) => setBillingNotes(e.target.value)}
                  placeholder="Invoice reference, payment method, or notes"
                  className="ui-input"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="ui-btn-secondary"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="ui-btn-primary bg-purple-600 hover:bg-purple-700"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{saving ? 'Saving...' : 'Save Subscription'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
