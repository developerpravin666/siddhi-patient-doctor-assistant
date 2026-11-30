import React from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck, HeartPulse, Sparkles, ArrowRight } from 'lucide-react';
import { MarketingLayout } from '../components/MarketingLayout';

export const AboutPage: React.FC = () => {
  return (
    <MarketingLayout>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 space-y-8">
        <div className="space-y-3">
          <span className="text-xs font-bold uppercase tracking-wider text-indigo-600">About DPS Software Solutions</span>
          <h1 className="text-3xl font-extrabold text-slate-900">Empowering Clinics with Reliable Healthcare Software</h1>
          <p className="text-sm text-slate-600 leading-relaxed max-w-3xl">
            DPS Software Solutions builds practical, easy-to-use healthcare automation software designed for doctors, reception teams, and multi-specialty clinics. Our platform combines intuitive front-desk workflows with automated WhatsApp patient communication so clinics spend less time on phone calls and more time on patient care.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            {
              icon: HeartPulse,
              title: 'Healthcare-First Design',
              desc: 'Clean, compact screens tailored for busy clinic front desks and doctors managing daily queues.',
            },
            {
              icon: Sparkles,
              title: 'WhatsApp-Native Engagement',
              desc: 'Automated appointment booking, rescheduling, and 1-hour consultation reminders right where patients chat.',
            },
            {
              icon: ShieldCheck,
              title: 'Isolated & Secure',
              desc: 'Dedicated clinic data isolation, role-based permissions, and complete audit trails for peace of mind.',
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.title} className="ui-card p-5 space-y-2">
                <Icon className="w-5 h-5 text-indigo-600" />
                <h2 className="text-sm font-bold text-slate-900">{card.title}</h2>
                <p className="text-xs text-slate-500 leading-relaxed">{card.desc}</p>
              </div>
            );
          })}
        </div>

        <div className="ui-card p-6 bg-slate-900 text-white border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-bold">Ready to modernize your clinic?</h3>
            <p className="text-xs text-slate-300 mt-0.5">Start a 14-day free trial or talk to our team for a guided walkthrough.</p>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <Link to="/contact" className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs font-bold hover:bg-slate-800">
              Contact Sales
            </Link>
            <Link to="/signup" className="ui-btn-primary">
              <span>Start Free Trial</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </div>
    </MarketingLayout>
  );
};
