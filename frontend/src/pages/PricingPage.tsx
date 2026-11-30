import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, ArrowRight } from 'lucide-react';
import { MarketingLayout } from '../components/MarketingLayout';
import { SubscriptionPlanConfig } from '../types';
import { getPublicPlansApi } from '../api/client';

export const PricingPage: React.FC = () => {
  const [plans, setPlans] = useState<SubscriptionPlanConfig[]>([]);
  const [months, setMonths] = useState<1 | 3 | 12>(1);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getPublicPlansApi()
      .then((data) => setPlans(data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <MarketingLayout>
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-12 space-y-8">
        <div className="text-center max-w-2xl mx-auto space-y-3">
          <h1 className="text-3xl font-extrabold text-slate-900">Plans &amp; Pricing</h1>
          <p className="text-sm text-slate-500">
            Choose the plan that fits your clinic. Upgrade anytime or save with 3-month and 1-year billing.
          </p>

          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-white border border-slate-200 shadow-xs">
            {[
              { m: 1 as const, label: 'Monthly' },
              { m: 3 as const, label: '3 Months' },
              { m: 12 as const, label: '1 Year' },
            ].map((opt) => (
              <button
                key={opt.m}
                type="button"
                onClick={() => setMonths(opt.m)}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition ${
                  months === opt.m ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <p className="text-center text-xs text-slate-400">Loading plans...</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {plans.map((p) => {
              const isTrial = p.plan_key === 'TRIAL' || p.monthly_price === 0;
              const baseTotal = p.monthly_price * months;
              const discountPct = isTrial
                ? 0
                : months === 3
                ? p.discount_3m_pct
                : months === 12
                ? p.discount_1y_pct
                : 0;
              const finalTotal = Math.round(baseTotal * (100 - discountPct) / 100);

              return (
                <div
                  key={p.plan_key}
                  className={`ui-card p-5 flex flex-col justify-between space-y-4 ${
                    p.plan_key === 'PRO' ? 'border-indigo-400 ring-1 ring-indigo-200' : ''
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900">{p.display_name}</h3>
                      {discountPct > 0 && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                          Save {discountPct}%
                        </span>
                      )}
                    </div>

                    {isTrial ? (
                      <p className="text-2xl font-extrabold text-slate-900">
                        Free <span className="text-xs font-normal text-slate-500">/ {p.trial_days} days</span>
                      </p>
                    ) : (
                      <div>
                        <p className="text-2xl font-extrabold text-slate-900">
                          ₹{finalTotal.toLocaleString()}{' '}
                          {discountPct > 0 && (
                            <span className="text-xs font-normal text-slate-400 line-through">
                              ₹{baseTotal.toLocaleString()}
                            </span>
                          )}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {months === 1 ? 'Per month (30 days)' : months === 3 ? 'For 3 months (90 days)' : 'For 1 year (365 days)'}
                        </p>
                      </div>
                    )}

                    <p className="text-xs text-slate-500">{p.description}</p>

                    <ul className="text-xs text-slate-700 space-y-1.5 pt-2 border-t border-slate-100">
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        Up to {p.max_doctors} Doctors
                      </li>
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        Up to {p.max_staff} Staff Accounts
                      </li>
                      <li className="flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                        WhatsApp AI Booking &amp; Reminders
                      </li>
                    </ul>
                  </div>

                  <Link to="/signup" className="ui-btn-primary w-full justify-center">
                    <span>{isTrial ? 'Start Free Trial' : 'Get Started'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </MarketingLayout>
  );
};
