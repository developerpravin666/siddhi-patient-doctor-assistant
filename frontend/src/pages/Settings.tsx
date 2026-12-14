import React, { useState, useEffect } from 'react';
import { useOutletContext } from 'react-router-dom';
import {
  Building2,
  MapPin,
  User,
  Lock,
  Save,
  CheckCircle2,
  AlertCircle,
  ShieldCheck,
} from 'lucide-react';
import { z } from 'zod';
import { Clinic, AppContextType } from '../types';
import { getClinics, updateClinic, updateMyProfileApi, getStoredUser } from '../api/client';
import { SearchableSelect } from '../components/SearchableSelect';
import { clearOrValidateField } from '../utils/validation';

const clinicProfileSchema = z.object({
  name: z.string().trim().min(2, 'Clinic name must be at least 2 characters').max(150),
  phone: z.string().trim().max(30).optional().or(z.literal('')),
  address: z.string().trim().min(3, 'Clinic address is required').max(255),
  timezone: z.string().trim().min(1, 'Timezone is required'),
  consultation_hours: z.string().trim().max(255).optional().or(z.literal('')),
});

const accountProfileFieldSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name must be at least 2 characters').max(100),
  newPassword: z.string().optional().or(z.literal('')),
  confirmPassword: z.string().optional().or(z.literal('')),
});

const accountProfileSchema = accountProfileFieldSchema
  .refine((d) => !d.newPassword || d.newPassword.length >= 6, {
    message: 'New password must be at least 6 characters',
    path: ['newPassword'],
  })
  .refine((d) => !d.newPassword || d.newPassword === d.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  });

interface SettingsProps {
  clinic?: Clinic;
}

export const SettingsPage: React.FC<SettingsProps> = (props) => {
  const outlet = useOutletContext<AppContextType>();
  const [activeTab, setActiveTab] = useState<'clinic' | 'profile'>('clinic');
  const [clinicData, setClinicData] = useState<Clinic | null>(props.clinic || null);
  const [currentUser, setCurrentUser] = useState(() => outlet?.currentUser || getStoredUser());

  // Clinic Profile Form state
  const [clinicName, setClinicName] = useState('');
  const [clinicPhone, setClinicPhone] = useState('');
  const [clinicAddress, setClinicAddress] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [consultationHours, setConsultationHours] = useState('');
  const [showDoctorFee, setShowDoctorFee] = useState(false);
  const [isSavingClinic, setIsSavingClinic] = useState(false);
  const [clinicErrors, setClinicErrors] = useState<Record<string, string>>({});

  // User Profile Form state
  const [fullName, setFullName] = useState(currentUser?.full_name || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [profileErrors, setProfileErrors] = useState<Record<string, string>>({});

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);

  const showToast = (message: string, type: 'success' | 'error') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4000);
  };

  useEffect(() => {
    getClinics()
      .then((data) => {
        if (data && data.length > 0) {
          const c = data[0];
          setClinicData(c);
          setClinicName(c.name || '');
          setClinicPhone(c.phone || '');
          setClinicAddress(c.address || '');
          setTimezone(c.timezone || 'Asia/Kolkata');
          setConsultationHours(c.consultation_hours || '');
          setShowDoctorFee(Boolean(c.bot_config?.show_doctor_fee));
        }
      })
      .catch((err) => {
        console.error('Failed to load clinic settings:', err);
      });
  }, []);

  useEffect(() => {
    if (currentUser?.full_name) {
      setFullName(currentUser.full_name);
    }
  }, [currentUser]);

  const handleSaveClinic = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clinicData) return;
    setClinicErrors({});

    const validation = clinicProfileSchema.safeParse({
      name: clinicName,
      phone: clinicPhone,
      address: clinicAddress,
      timezone,
      consultation_hours: consultationHours,
    });

    if (!validation.success) {
      const errs: Record<string, string> = {};
      validation.error.issues.forEach((issue) => {
        const key = issue.path[0] ? String(issue.path[0]) : '_global';
        if (!errs[key]) errs[key] = issue.message;
      });
      setClinicErrors(errs);
      return;
    }

    try {
      setIsSavingClinic(true);
      const updated = await updateClinic(clinicData.id, {
        name: clinicName.trim(),
        phone: clinicPhone.trim() || undefined,
        address: clinicAddress.trim(),
        timezone: timezone.trim() || 'Asia/Kolkata',
        consultation_hours: consultationHours.trim() || undefined,
        bot_config: {
          ...(clinicData.bot_config || {}),
          show_doctor_fee: showDoctorFee,
        },
      });
      setClinicData(updated);
      showToast('Clinic profile updated successfully.', 'success');
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to update clinic profile', 'error');
    } finally {
      setIsSavingClinic(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileErrors({});

    const validation = accountProfileSchema.safeParse({
      fullName,
      newPassword,
      confirmPassword,
    });

    if (!validation.success) {
      const errs: Record<string, string> = {};
      validation.error.issues.forEach((issue) => {
        const key = issue.path[0] ? String(issue.path[0]) : '_global';
        if (!errs[key]) errs[key] = issue.message;
      });
      setProfileErrors(errs);
      return;
    }

    try {
      setIsSavingProfile(true);
      const updatedUser = await updateMyProfileApi({
        full_name: fullName.trim(),
        password: newPassword.trim() || undefined,
      });
      setCurrentUser(updatedUser);
      setNewPassword('');
      setConfirmPassword('');
      showToast('Profile updated successfully.', 'success');
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to update account profile', 'error');
    } finally {
      setIsSavingProfile(false);
    }
  };

  return (
    <div className="w-full space-y-3.5">
      {toast && (
        <div
          className={`p-3 rounded-lg border text-xs font-semibold flex items-center justify-between ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            )}
            <span>{toast.message}</span>
          </div>
          <button onClick={() => setToast(null)} className="font-bold opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-slate-200">
        <div>
          <h1 className="text-lg font-bold text-slate-900">Settings</h1>
          <p className="text-[11px] text-slate-500">Manage clinic facility details and your account profile</p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab('clinic')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
              activeTab === 'clinic'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <Building2 className="w-3.5 h-3.5" />
            <span>Clinic Profile</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('profile')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 ${
              activeTab === 'profile'
                ? 'bg-indigo-600 text-white'
                : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
            }`}
          >
            <User className="w-3.5 h-3.5" />
            <span>My Account</span>
          </button>
        </div>
      </div>

      {activeTab === 'clinic' && (
        <form onSubmit={handleSaveClinic} noValidate className="ui-card space-y-3.5">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <MapPin className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">Clinic Details</h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="ui-label">
                Clinic Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={clinicName}
                onChange={(e) => {
                  const val = e.target.value;
                  setClinicName(val);
                  setClinicErrors((prev) => clearOrValidateField(clinicProfileSchema, 'name', val, prev));
                }}
                placeholder="Enter clinic name"
                className={`ui-input ${clinicErrors.name ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              {clinicErrors.name && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{clinicErrors.name}</p>
              )}
            </div>

            <div>
              <label className="ui-label">Contact Phone</label>
              <input
                type="text"
                value={clinicPhone}
                onChange={(e) => setClinicPhone(e.target.value)}
                placeholder="Enter clinic phone number"
                className="ui-input"
              />
            </div>

            <div className="md:col-span-2">
              <label className="ui-label">
                Physical Address <span className="text-rose-500">*</span>
              </label>
              <textarea
                rows={2}
                value={clinicAddress}
                onChange={(e) => {
                  const val = e.target.value;
                  setClinicAddress(val);
                  setClinicErrors((prev) => clearOrValidateField(clinicProfileSchema, 'address', val, prev));
                }}
                placeholder="Enter clinic address"
                className={`ui-textarea ${clinicErrors.address ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              {clinicErrors.address && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{clinicErrors.address}</p>
              )}
            </div>

            <div>
              <label className="ui-label">Timezone</label>
              <SearchableSelect
                size="sm"
                value={timezone}
                onChange={(val) => setTimezone(val)}
                placeholder="Select timezone"
                options={[
                  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST +5:30)' },
                  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST +4:00)' },
                  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
                  { value: 'America/New_York', label: 'America/New_York (EST/EDT)' },
                  { value: 'UTC', label: 'UTC (Universal)' },
                ]}
              />
            </div>

            <div>
              <label className="ui-label">Consultation Hours</label>
              <input
                type="text"
                value={consultationHours}
                onChange={(e) => setConsultationHours(e.target.value)}
                placeholder="Enter consultation hours"
                className="ui-input"
              />
            </div>

            <div className="md:col-span-2 pt-2 border-t border-slate-100">
              <label className="flex items-start gap-2.5 cursor-pointer select-none p-3 rounded-xl bg-slate-50 border border-slate-200 hover:bg-slate-100/70 transition">
                <input
                  type="checkbox"
                  checked={showDoctorFee}
                  onChange={(e) => setShowDoctorFee(e.target.checked)}
                  className="mt-0.5 rounded text-indigo-600 focus:ring-indigo-500"
                />
                <div>
                  <span className="text-xs font-bold text-slate-800 block">
                    Show Doctor Consultation Fee
                  </span>
                  <span className="text-[11px] text-slate-500">
                    When enabled, the Consultation Fee field is shown when creating or updating doctors and displayed on doctor listings &amp; booking links.
                  </span>
                </div>
              </label>
            </div>
          </div>

          <div className="flex items-center justify-end pt-2 border-t border-slate-100">
            <button type="submit" disabled={isSavingClinic} className="ui-btn-primary">
              <Save className="w-3.5 h-3.5" />
              <span>{isSavingClinic ? 'Saving...' : 'Save Clinic Profile'}</span>
            </button>
          </div>
        </form>
      )}

      {activeTab === 'profile' && (
        <form onSubmit={handleSaveProfile} noValidate className="ui-card space-y-3.5">
          <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
            <User className="w-4 h-4 text-indigo-600" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">Account Profile</h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="ui-label">Username</label>
              <input
                type="text"
                readOnly
                value={currentUser?.username || ''}
                className="ui-input bg-slate-100 text-slate-500 font-mono cursor-not-allowed"
              />
            </div>

            <div>
              <label className="ui-label">Role</label>
              <div className="h-8 px-2.5 rounded-lg bg-slate-100 border border-slate-200 text-xs text-slate-700 font-semibold flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-indigo-600" />
                <span>{currentUser?.role || 'CLINIC_ADMIN'}</span>
              </div>
            </div>

            <div>
              <label className="ui-label">
                Full Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => {
                  const val = e.target.value;
                  setFullName(val);
                  setProfileErrors((prev) => clearOrValidateField(accountProfileFieldSchema, 'fullName', val, prev));
                }}
                placeholder="Enter your full name"
                className={`ui-input ${profileErrors.fullName ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              {profileErrors.fullName && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{profileErrors.fullName}</p>
              )}
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2.5">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <Lock className="w-3.5 h-3.5 text-indigo-600" />
              <span>Optional Password Update</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="ui-label">New Password</label>
                <input
                  type="password"
                  value={newPassword}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewPassword(val);
                    setProfileErrors((prev) => {
                      const next = { ...prev };
                      if (!val || val.length >= 6) delete next.newPassword;
                      else next.newPassword = 'New password must be at least 6 characters';
                      if (next.confirmPassword && val === confirmPassword) delete next.confirmPassword;
                      return next;
                    });
                  }}
                  placeholder="Min 6 characters"
                  className={`ui-input ${profileErrors.newPassword ? 'border-rose-400 bg-rose-50' : ''}`}
                />
                {profileErrors.newPassword && (
                  <p className="text-[11px] text-rose-600 mt-1 font-medium">{profileErrors.newPassword}</p>
                )}
              </div>
              <div>
                <label className="ui-label">Confirm New Password</label>
                <input
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => {
                    const val = e.target.value;
                    setConfirmPassword(val);
                    setProfileErrors((prev) => {
                      const next = { ...prev };
                      if (!newPassword || val === newPassword) delete next.confirmPassword;
                      else next.confirmPassword = 'Passwords do not match';
                      return next;
                    });
                  }}
                  placeholder="Re-enter new password"
                  className={`ui-input ${profileErrors.confirmPassword ? 'border-rose-400 bg-rose-50' : ''}`}
                />
                {profileErrors.confirmPassword && (
                  <p className="text-[11px] text-rose-600 mt-1 font-medium">{profileErrors.confirmPassword}</p>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end pt-2 border-t border-slate-100">
            <button type="submit" disabled={isSavingProfile} className="ui-btn-primary">
              <Save className="w-3.5 h-3.5" />
              <span>{isSavingProfile ? 'Updating...' : 'Save Account Profile'}</span>
            </button>
          </div>
        </form>
      )}
    </div>
  );
};
