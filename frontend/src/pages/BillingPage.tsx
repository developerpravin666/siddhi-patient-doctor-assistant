import React, { useEffect, useState } from 'react';
import { CreditCard, CheckCircle2, AlertCircle, Stethoscope, Users, Calendar, Receipt, ArrowUpRight } from 'lucide-react';
import { BillingSummary } from '../types';
import { getMyBilling, upgradeMySubscription } from '../api/client';
import { useConfirm } from '../context/ConfirmationContext';

const PLANS = [
  { key: 'BASIC', name: 'Basic', price: 999, doctors: 5, staff: 10, desc: 'For single-specialty clinics' },
  { key: 'PRO', name: 'Pro', price: 2499, doctors: 20, staff: 50, desc: 'For growing multi-doctor clinics' },
  { key: 'ENTERPRISE', name: 'Enterprise', price: 5999, doctors: 100, staff: 250, desc: 'For hospitals & clinic chains' },
];

export const BillingPage: React.FC = () => {
  const [billing, setBilling] = useState<BillingSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [upgradingPlan, setUpgradingPlan] = useState<string | null>(null);
  const [months, setMonths] = useState<number>(1);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const confirm = useConfirm();

  const loadBilling = async () => {
    try {
      setLoading(true);
      const data = await getMyBilling();
      setBilling(data);
    } catch (err: any) {
      setToast({ text: err.response?.data?.detail || 'Failed to load billing details', type: 'error' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBilling();
  }, []);

  const handleUpgrade = async (planKey: string, price: number) => {
    const total = price * months;
    const ok = await confirm({
      title: `Confirm ${planKey} Plan`,
      message: `Activate ${planKey} plan for ${months} month(s) (Total: ₹${total.toLocaleString()})?`,
      description: 'Your subscription limits and expiry date will be updated immediately and an invoice will be generated.',
      confirmText: `Pay ₹${total.toLocaleString()} & Activate`,
      cancelText: 'Cancel',
      variant: 'info',
    });
    if (!ok) return;

    try {
      setUpgradingPlan(planKey);
      const inv = await upgradeMySubscription({
        subscription_plan: planKey,
        months,
        payment_method: 'ONLINE',
      });
      setToast({ text: `Plan updated to ${planKey}. Invoice ${inv.invoice_number} generated.`, type: 'success' });
      await loadBilling();
    } catch (err: any) {
      setToast({ text: err.response?.data?.detail || 'Upgrade failed', type: 'error' });
    } finally {
      setUpgradingPlan(null);
    }
  };

  if (loading) {
    return <div className="p-6 text-xs text-slate-500">Loading subscription & billing...</div>;
  }

  if (!billing) {
    return (
      <div className="ui-card text-xs text-rose-600 flex items-center gap-2">
        <AlertCircle className="w-4 h-4" />
        <span>{toast?.text || 'No subscription record found.'}</span>
      </div>
    );
  }

  return (
    <div className="w-full space-y-4">
      {toast && (
        <div
          className={`p-3 rounded-lg border text-xs font-semibold flex items-center justify-between ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)}>✕</button>
        </div>
      )}

      <div className="flex items-center justify-between pb-2.5 border-b border-slate-200">
        <div>
          <h1 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-indigo-600" />
            Subscription &amp; Billing
          </h1>
          <p className="text-[11px] text-slate-500">Manage your clinic plan, usage limits, and invoices</p>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="text-slate-500 font-medium">Billing Cycle:</span>
          {[1, 3, 12].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMonths(m)}
              className={`px-2.5 py-1 rounded-lg font-semibold border transition ${
                months === m ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {m === 1 ? '1 Month' : m === 3 ? '3 Months' : '1 Year'}
            </button>
          ))}
        </div>
      </div>

      {/* Current Plan & Usage */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="ui-card space-y-1.5">
          <span className="text-[11px] font-semibold text-slate-500">Current Plan</span>
          <div className="flex items-center justify-between">
            <span className="text-lg font-bold text-slate-900">{billing.subscription_plan}</span>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
              {billing.subscription_status}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" />
            {billing.subscription_end_date
              ? `Valid until ${billing.subscription_end_date.slice(0, 10)} (${billing.days_remaining ?? 0}d left)`
              : 'No expiry date set'}
          </p>
        </div>

        <div className="ui-card space-y-1.5">
          <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
            <Stethoscope className="w-3.5 h-3.5 text-indigo-600" /> Active Doctors
          </span>
          <p className="text-lg font-bold text-slate-900">
            {billing.active_doctors_count} <span className="text-xs font-normal text-slate-400">/ {billing.max_doctors}</span>
          </p>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-indigo-600"
              style={{ width: `${Math.min(100, (billing.active_doctors_count / Math.max(1, billing.max_doctors)) * 100)}%` }}
            />
          </div>
        </div>

        <div className="ui-card space-y-1.5">
          <span className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
            <Users className="w-3.5 h-3.5 text-emerald-600" /> Active Staff
          </span>
          <p className="text-lg font-bold text-slate-900">
            {billing.active_staff_count} <span className="text-xs font-normal text-slate-400">/ {billing.max_staff}</span>
          </p>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-emerald-600"
              style={{ width: `${Math.min(100, (billing.active_staff_count / Math.max(1, billing.max_staff)) * 100)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Plans */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {PLANS.map((p) => {
          const isCurrent = billing.subscription_plan === p.key;
          return (
            <div
              key={p.key}
              className={`ui-card flex flex-col justify-between space-y-3 ${isCurrent ? 'border-indigo-300 ring-1 ring-indigo-200' : ''}`}
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-slate-900">{p.name}</h3>
                  {isCurrent && (
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">Current</span>
                  )}
                </div>
                <p className="text-xl font-bold text-slate-900">
                  ₹{p.price.toLocaleString()} <span className="text-xs font-normal text-slate-500">/ month</span>
                </p>
                <p className="text-[11px] text-slate-500">{p.desc}</p>
                <ul className="text-xs text-slate-700 space-y-1 pt-2 border-t border-slate-100">
                  <li className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Up to {p.doctors} Doctors
                  </li>
                  <li className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Up to {p.staff} Staff Accounts
                  </li>
                  <li className="flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Automated WhatsApp Reminders
                  </li>
                </ul>
              </div>

              <button
                type="button"
                disabled={upgradingPlan === p.key}
                onClick={() => handleUpgrade(p.key, p.price)}
                className="ui-btn-primary w-full justify-center"
              >
                <span>{upgradingPlan === p.key ? 'Processing...' : isCurrent ? `Renew (${months}m)` : `Switch to ${p.name}`}</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>

      {/* Invoice History */}
      <div className="ui-card space-y-2.5">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
          <Receipt className="w-4 h-4 text-indigo-600" /> Invoice History
        </h3>
        {billing.invoices.length === 0 ? (
          <p className="text-xs text-slate-400 py-3">No invoices generated yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-[11px] uppercase text-slate-500 border-b border-slate-200">
                <tr>
                  <th className="py-2 pr-3">Invoice #</th>
                  <th className="py-2 pr-3">Plan</th>
                  <th className="py-2 pr-3">Period</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Reference</th>
                  <th className="py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {billing.invoices.map((inv) => (
                  <tr key={inv.id}>
                    <td className="py-2 pr-3 font-mono font-semibold text-slate-800">{inv.invoice_number}</td>
                    <td className="py-2 pr-3 font-semibold">{inv.plan}</td>
                    <td className="py-2 pr-3 text-slate-500">
                      {inv.period_start.slice(0, 10)} → {inv.period_end.slice(0, 10)}
                    </td>
                    <td className="py-2 pr-3 font-bold">₹{inv.amount.toLocaleString()}</td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-slate-500">{inv.payment_reference || '-'}</td>
                    <td className="py-2">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                        {inv.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
