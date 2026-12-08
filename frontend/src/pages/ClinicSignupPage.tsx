import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Building2, User, Mail, Phone, Lock, CheckCircle2, AlertCircle, ArrowRight, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { z } from 'zod';
import { signupClinicApi } from '../api/client';
import { clearOrValidateField } from '../utils/validation';

const signupSchema = z.object({
  clinic_name: z.string().trim().min(2, 'Clinic name must be at least 2 characters').max(100),
  owner_name: z.string().trim().min(2, 'Your name must be at least 2 characters').max(100),
  owner_email: z.string().trim().email('Please enter a valid email address').max(100),
  owner_phone: z.string().trim().min(10, 'Phone must be at least 10 digits').max(20),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
});

export const ClinicSignupPage: React.FC = () => {
  const navigate = useNavigate();
  const [clinicName, setClinicName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErrors({});
    setErrorMessage('');

    const validation = signupSchema.safeParse({
      clinic_name: clinicName,
      owner_name: ownerName,
      owner_email: ownerEmail,
      owner_phone: ownerPhone,
      password,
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
      setLoading(true);
      await signupClinicApi({
        clinic_name: clinicName.trim(),
        owner_name: ownerName.trim(),
        owner_email: ownerEmail.trim(),
        owner_phone: ownerPhone.trim(),
        password,
      });
      navigate('/dashboard', { replace: true });
    } catch (err: any) {
      setErrorMessage(err.response?.data?.detail || 'Could not create trial account. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-900 flex flex-col justify-center items-center p-4">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-brand-900/30 via-slate-900 to-slate-950 pointer-events-none" />

      <div className="relative w-full max-w-md bg-white rounded-2xl p-6 shadow-2xl border border-slate-100 space-y-4">
        <div className="text-center space-y-1">
          <p className="text-[11px] font-bold uppercase tracking-wider text-brand-600">
            DPS Software Solutions
          </p>
          <h1 className="text-lg font-bold text-slate-900">Start Your 14-Day Free Trial</h1>
          <p className="text-xs text-slate-500">Launch your clinic workspace in seconds — no credit card required</p>
        </div>

        <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-700 font-medium">
          <div className="flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>14 Days Free</span>
          </div>
          <div className="flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Up to 2 Doctors</span>
          </div>
          <div className="flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>WhatsApp AI</span>
          </div>
        </div>

        {errorMessage && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div>
            <label className="ui-label">Clinic / Hospital Name <span className="text-rose-500">*</span></label>
            <div className="relative">
              <Building2 className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={clinicName}
                onChange={(e) => {
                  const val = e.target.value;
                  setClinicName(val);
                  setFormErrors((prev) => clearOrValidateField(signupSchema, 'clinic_name', val, prev));
                }}
                placeholder="Enter clinic name"
                className={`ui-input pl-8 ${formErrors.clinic_name ? 'border-rose-400 bg-rose-50' : ''}`}
              />
            </div>
            {formErrors.clinic_name && <p className="text-[11px] text-rose-600 mt-1">{formErrors.clinic_name}</p>}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="ui-label">Owner / Doctor Name <span className="text-rose-500">*</span></label>
              <div className="relative">
                <User className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={ownerName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOwnerName(val);
                    setFormErrors((prev) => clearOrValidateField(signupSchema, 'owner_name', val, prev));
                  }}
                  placeholder="Enter full name"
                  className={`ui-input pl-8 ${formErrors.owner_name ? 'border-rose-400 bg-rose-50' : ''}`}
                />
              </div>
              {formErrors.owner_name && <p className="text-[11px] text-rose-600 mt-1">{formErrors.owner_name}</p>}
            </div>

            <div>
              <label className="ui-label">Phone Number <span className="text-rose-500">*</span></label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={ownerPhone}
                  onChange={(e) => {
                    const val = e.target.value;
                    setOwnerPhone(val);
                    setFormErrors((prev) => clearOrValidateField(signupSchema, 'owner_phone', val, prev));
                  }}
                  placeholder="Enter phone number"
                  className={`ui-input pl-8 ${formErrors.owner_phone ? 'border-rose-400 bg-rose-50' : ''}`}
                />
              </div>
              {formErrors.owner_phone && <p className="text-[11px] text-rose-600 mt-1">{formErrors.owner_phone}</p>}
            </div>
          </div>

          <div>
            <label className="ui-label">Work Email (used for Sign In) <span className="text-rose-500">*</span></label>
            <div className="relative">
              <Mail className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="email"
                value={ownerEmail}
                onChange={(e) => {
                  const val = e.target.value;
                  setOwnerEmail(val);
                  setFormErrors((prev) => clearOrValidateField(signupSchema, 'owner_email', val, prev));
                }}
                placeholder="Enter email address"
                className={`ui-input pl-8 ${formErrors.owner_email ? 'border-rose-400 bg-rose-50' : ''}`}
              />
            </div>
            {formErrors.owner_email && <p className="text-[11px] text-rose-600 mt-1">{formErrors.owner_email}</p>}
          </div>

          <div>
            <label className="ui-label">Password <span className="text-rose-500">*</span></label>
            <div className="relative">
              <Lock className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => {
                  const val = e.target.value;
                  setPassword(val);
                  setFormErrors((prev) => clearOrValidateField(signupSchema, 'password', val, prev));
                }}
                placeholder="Min 6 characters"
                className={`ui-input pl-8 pr-9 ${formErrors.password ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              <button
                type="button"
                onClick={() => setShowPassword((p) => !p)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            {formErrors.password && <p className="text-[11px] text-rose-600 mt-1">{formErrors.password}</p>}
          </div>

          <button type="submit" disabled={loading} className="ui-btn-primary w-full h-9 text-xs font-bold">
            {loading ? 'Creating Workspace...' : (
              <>
                <span>Create Trial Workspace</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </>
            )}
          </button>
        </form>

        <div className="text-center text-xs text-slate-500 pt-2 border-t border-slate-100 space-y-1.5">
          <p>
            Already have an account?{' '}
            <Link to="/login" className="font-semibold text-indigo-600 hover:underline">
              Sign In
            </Link>
          </p>
          <div className="text-[11px] text-slate-400 flex items-center justify-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" />
            <span>Powered by DPS Software Solutions</span>
          </div>
        </div>
      </div>
    </div>
  );
};
