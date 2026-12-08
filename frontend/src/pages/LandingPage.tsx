import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  MessageSquare,
  CalendarDays,
  BellRing,
  ShieldCheck,
  CheckCircle2,
  ArrowRight,
  Stethoscope,
  Users,
} from 'lucide-react';
import { MarketingLayout } from '../components/MarketingLayout';
import { SubscriptionPlanConfig } from '../types';
import { getPublicPlansApi } from '../api/client';

export const LandingPage: React.FC = () => {
  const [plans, setPlans] = useState<SubscriptionPlanConfig[]>([]);

  useEffect(() => {
    getPublicPlansApi()
      .then((data) => setPlans(data.filter((p) => p.plan_key !== 'TRIAL')))
      .catch(() => {});
  }, []);

  return (
    <MarketingLayout>
      {/* Hero */}
      <section className="bg-slate-900 text-white py-16 sm:py-20 border-b border-slate-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-2 gap-10 items-center">
          <div className="space-y-5">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-xs font-semibold">
              DPS Software Solutions &bull; Healthcare SaaS
            </span>
            <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight leading-tight">
              Automate Clinic Bookings &amp; Patient Reminders on WhatsApp
            </h1>
            <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
              Manage doctors, appointment slots, patient records, and 24/7 WhatsApp AI appointment booking from one secure clinic workspace.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link to="/signup" className="ui-btn-primary h-10 px-5 text-xs font-bold">
                <span>Start 14-Day Free Trial</span>
                <ArrowRight className="w-4 h-4" />
              </Link>
              <Link
                to="/login"
                className="h-10 px-5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-white text-xs font-bold inline-flex items-center transition"
              >
                Clinic Login
              </Link>
              <Link
                to="/contact"
                className="h-10 px-4 rounded-lg text-slate-300 hover:text-white text-xs font-semibold inline-flex items-center"
              >
                Request Demo &rarr;
              </Link>
            </div>
          </div>

          <div className="bg-slate-800/70 border border-slate-700 rounded-2xl p-6 space-y-4">
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-400">Included in Every Clinic Workspace</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              {[
                { icon: MessageSquare, title: 'WhatsApp AI Receptionist', desc: 'Patients book, reschedule, or cancel via chat.' },
                { icon: CalendarDays, title: 'Smart Slot Management', desc: 'Prevent double-booking with per-doctor schedules.' },
                { icon: BellRing, title: '1-Hour Auto Reminders', desc: 'Reduce no-shows with automated WhatsApp alerts.' },
                { icon: ShieldCheck, title: 'Role-Based Access', desc: 'Separate permissions for doctors & front desk staff.' },
              ].map((f) => {
                const Icon = f.icon;
                return (
                  <div key={f.title} className="p-3.5 rounded-xl bg-slate-900/70 border border-slate-700/70 space-y-1.5">
                    <Icon className="w-4 h-4 text-emerald-400" />
                    <p className="font-bold text-white">{f.title}</p>
                    <p className="text-[11px] text-slate-400 leading-relaxed">{f.desc}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* Capabilities */}
      <section className="py-14 max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
        <div className="text-center max-w-2xl mx-auto space-y-2">
          <h2 className="text-2xl font-bold text-slate-900">Built for Clinics, Polyclinics &amp; Hospitals</h2>
          <p className="text-xs sm:text-sm text-slate-500">
            Everything your front desk and doctors need to run daily consultations smoothly.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              icon: Stethoscope,
              title: 'Multi-Doctor & Specialization Directory',
              desc: 'Configure morning/evening shifts, custom slot durations (5–60 min), leave dates, and medical specializations.',
            },
            {
              icon: Users,
              title: 'Patient Directory & Visit History',
              desc: 'Instant name/mobile autocomplete when booking, full visit timeline per patient, and one-click CSV exports.',
            },
            {
              icon: ShieldCheck,
              title: 'Dedicated Clinic Isolation',
              desc: 'Every clinic runs in an isolated workspace with subscription quota controls, audit logs, and secure JWT access.',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.title} className="ui-card p-5 space-y-2">
                <div className="w-9 h-9 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Icon className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-slate-900">{item.title}</h3>
                <p className="text-xs text-slate-500 leading-relaxed">{item.desc}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* Plans Preview */}
      {plans.length > 0 && (
        <section className="py-12 bg-white border-t border-slate-200">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">Simple, Transparent Pricing</h2>
                <p className="text-xs text-slate-500 mt-1">Start with a 14-day free trial. Save with 3-month and annual plans.</p>
              </div>
              <Link to="/pricing" className="text-xs font-bold text-indigo-600 hover:underline">
                Compare all plans &amp; discounts &rarr;
              </Link>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {plans.map((p) => (
                <div key={p.plan_key} className="ui-card p-5 flex flex-col justify-between space-y-4">
                  <div className="space-y-1.5">
                    <h3 className="text-sm font-bold text-slate-900">{p.display_name}</h3>
                    <p className="text-2xl font-extrabold text-slate-900">
                      ₹{p.monthly_price.toLocaleString()} <span className="text-xs font-normal text-slate-500">/ month</span>
                    </p>
                    <p className="text-xs text-slate-500">{p.description}</p>
                    <ul className="text-xs text-slate-700 space-y-1 pt-2 border-t border-slate-100">
                      <li className="flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Up to {p.max_doctors} Doctors</li>
                      <li className="flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Up to {p.max_staff} Staff</li>
                      {p.discount_3m_pct > 0 && (
                        <li className="flex items-center gap-1.5 text-emerald-700 font-semibold">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> {p.discount_3m_pct}% off on 3 Months &middot; {p.discount_1y_pct}% off on 1 Year
                        </li>
                      )}
                    </ul>
                  </div>
                  <Link to="/signup" className="ui-btn-primary w-full justify-center">
                    Start Free Trial
                  </Link>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}
    </MarketingLayout>
  );
};
