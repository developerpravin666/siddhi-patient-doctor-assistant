import React from 'react';
import { Link, NavLink } from 'react-router-dom';
import { Stethoscope, ArrowRight, LogIn } from 'lucide-react';
import { getStoredUser } from '../api/client';

interface MarketingLayoutProps {
  children: React.ReactNode;
}

export const MarketingLayout: React.FC<MarketingLayoutProps> = ({ children }) => {
  const storedUser = getStoredUser();

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-brand-600 to-emerald-500 flex items-center justify-center text-white shadow-sm">
              <Stethoscope className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-extrabold text-slate-900 leading-tight">DPS Software Solutions</p>
              <p className="text-[11px] text-slate-500 font-medium">Clinic &amp; Patient Assistant</p>
            </div>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-xs font-semibold">
            <NavLink to="/" end className={({ isActive }) => (isActive ? 'text-indigo-600' : 'text-slate-600 hover:text-slate-900')}>
              Home
            </NavLink>
            <NavLink to="/pricing" className={({ isActive }) => (isActive ? 'text-indigo-600' : 'text-slate-600 hover:text-slate-900')}>
              Plans &amp; Pricing
            </NavLink>
            <NavLink to="/about" className={({ isActive }) => (isActive ? 'text-indigo-600' : 'text-slate-600 hover:text-slate-900')}>
              About Us
            </NavLink>
            <NavLink to="/contact" className={({ isActive }) => (isActive ? 'text-indigo-600' : 'text-slate-600 hover:text-slate-900')}>
              Contact &amp; Enquiry
            </NavLink>
          </nav>

          <div className="flex items-center gap-2">
            {storedUser ? (
              <Link
                to={storedUser.role === 'RECEPTIONIST' ? '/appointments' : '/dashboard'}
                className="ui-btn-primary"
              >
                <span>Open Portal</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 transition"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Login</span>
                </Link>
                <Link to="/signup" className="ui-btn-primary">
                  <span>Start Free Trial</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </>
            )}
          </div>
        </div>
      </header>

      <main className="flex-1">{children}</main>

      <footer className="bg-slate-900 text-slate-400 border-t border-slate-800">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 grid grid-cols-1 md:grid-cols-4 gap-8 text-xs">
          <div className="space-y-2 md:col-span-2">
            <p className="text-sm font-bold text-white">DPS Software Solutions</p>
            <p className="text-slate-400 leading-relaxed max-w-md">
              Cloud-based clinic operations, WhatsApp AI appointment booking, automated patient reminders, and multi-doctor scheduling built for modern medical practices.
            </p>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-300">Product</p>
            <ul className="space-y-1.5">
              <li><Link to="/" className="hover:text-white">Overview</Link></li>
              <li><Link to="/pricing" className="hover:text-white">Plans &amp; Pricing</Link></li>
              <li><Link to="/signup" className="hover:text-white">14-Day Free Trial</Link></li>
              <li><Link to="/login" className="hover:text-white">Portal Login</Link></li>
            </ul>
          </div>
          <div className="space-y-2">
            <p className="text-xs font-bold uppercase tracking-wider text-slate-300">Company</p>
            <ul className="space-y-1.5">
              <li><Link to="/about" className="hover:text-white">About Us</Link></li>
              <li><Link to="/contact" className="hover:text-white">Contact &amp; Enquiry</Link></li>
            </ul>
          </div>
        </div>
        <div className="border-t border-slate-800 py-4 text-center text-[11px] text-slate-500">
          &copy; {new Date().getFullYear()} DPS Software Solutions. All rights reserved.
        </div>
      </footer>
    </div>
  );
};
