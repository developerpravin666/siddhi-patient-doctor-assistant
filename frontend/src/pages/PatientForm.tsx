import React, { useState, useEffect } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import {
  Users,
  ArrowLeft,
  User,
  Phone,
  Mail,
  MapPin,
  AlertCircle,
  Save,
  HeartPulse
} from 'lucide-react';
import { z } from 'zod';
import { getPatient, createPatient, updatePatient } from '../api/client';
import { Patient } from '../types';
import { SearchableSelect } from '../components/SearchableSelect';
import { clearOrValidateField } from '../utils/validation';

const patientSchema = z.object({
  full_name: z.string().trim().min(2, 'Full Name must be at least 2 characters').max(100, 'Full Name cannot exceed 100 characters'),
  mobile_number: z.string().trim()
    .min(10, 'Mobile number must be at least 10 digits')
    .max(15, 'Mobile number cannot exceed 15 digits')
    .regex(/^[0-9]+$/, 'Mobile number can only contain digits'),
  email: z.string().trim().email('Please enter a valid email address').optional().or(z.literal('')),
  gender: z.enum(['MALE', 'FEMALE', 'OTHER', '']).optional(),
  age: z.number().int().min(1, 'Age must be between 1 and 120').max(120, 'Age must be between 1 and 120').optional().nullable(),
  height_cm: z.number().min(0, 'Height must be positive').max(300, 'Height cannot exceed 300 cm').refine((v) => Math.round(v * 100) === v * 100, 'Max 2 decimal places allowed').optional().nullable(),
  weight_kg: z.number().min(0, 'Weight must be positive').max(500, 'Weight cannot exceed 500 kg').refine((v) => Math.round(v * 100) === v * 100, 'Max 2 decimal places allowed').optional().nullable(),
  address: z.string().trim().max(255, 'Address cannot exceed 255 characters').optional().or(z.literal('')),
  status: z.enum(['ACTIVE', 'INACTIVE']).default('ACTIVE'),
});

export const PatientForm: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const isEditMode = Boolean(id);
  const navigate = useNavigate();

  const [loading, setLoading] = useState(isEditMode);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const [formData, setFormData] = useState<{
    full_name: string;
    mobile_number: string;
    email: string;
    gender: 'MALE' | 'FEMALE' | 'OTHER' | '';
    age: string;
    height_cm: string;
    weight_kg: string;
    address: string;
    status: 'ACTIVE' | 'INACTIVE';
  }>({
    full_name: '',
    mobile_number: '',
    email: '',
    gender: '',
    age: '',
    height_cm: '',
    weight_kg: '',
    address: '',
    status: 'ACTIVE',
  });

  useEffect(() => {
    if (isEditMode && id) {
      const fetchPatient = async () => {
        try {
          setLoading(true);
          const pt = await getPatient(id);
          setFormData({
            full_name: pt.full_name,
            mobile_number: pt.mobile_number,
            email: pt.email || '',
            gender: (pt.gender as any) || '',
            age: pt.age ? pt.age.toString() : '',
            height_cm: pt.height_cm !== null && pt.height_cm !== undefined ? String(pt.height_cm) : '',
            weight_kg: pt.weight_kg !== null && pt.weight_kg !== undefined ? String(pt.weight_kg) : '',
            address: pt.address || '',
            status: pt.status || 'ACTIVE',
          });
        } catch (err: any) {
          setErrorMessage(err.response?.data?.detail || 'Failed to load patient record.');
        } finally {
          setLoading(false);
        }
      };
      fetchPatient();
    }
  }, [id, isEditMode]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErrors({});
    setErrorMessage('');

    const parsedAge = formData.age ? parseInt(formData.age, 10) : undefined;
    const parsedHeight = formData.height_cm ? parseFloat(formData.height_cm) : undefined;
    const parsedWeight = formData.weight_kg ? parseFloat(formData.weight_kg) : undefined;

    const validation = patientSchema.safeParse({
      ...formData,
      age: isNaN(parsedAge as any) ? undefined : parsedAge,
      height_cm: isNaN(parsedHeight as any) ? undefined : parsedHeight,
      weight_kg: isNaN(parsedWeight as any) ? undefined : parsedWeight,
      gender: formData.gender || undefined,
      email: formData.email || undefined,
      address: formData.address || undefined,
    });

    if (!validation.success) {
      const fieldErrors: Record<string, string> = {};
      validation.error.issues.forEach((issue) => {
        if (issue.path[0]) {
          fieldErrors[issue.path[0].toString()] = issue.message;
        }
      });
      setFormErrors(fieldErrors);
      return;
    }

    try {
      setSaving(true);
      const payload: Partial<Patient> = {
        full_name: formData.full_name.trim(),
        mobile_number: formData.mobile_number.trim(),
        email: formData.email.trim() || undefined,
        gender: formData.gender || undefined,
        age: parsedAge,
        height_cm: parsedHeight,
        weight_kg: parsedWeight,
        address: formData.address.trim() || undefined,
        status: formData.status,
        is_active: formData.status === 'ACTIVE',
      };

      if (isEditMode && id) {
        await updatePatient(id, payload);
      } else {
        await createPatient(payload);
      }

      navigate('/patients');
    } catch (err: any) {
      setErrorMessage(err.response?.data?.detail || 'Failed to save patient record.');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-12 text-center text-slate-500">
        <Users className="w-8 h-8 animate-spin mx-auto mb-2 text-indigo-600" />
        <p>Loading patient details...</p>
      </div>
    );
  }

  return (
    <div className="w-full space-y-3">
      {/* Top Header */}
      <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-slate-200">
        <div className="flex items-center gap-2.5">
          <Link
            to="/patients"
            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition"
            title="Back to Patients Directory"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg">
                <Users className="w-4 h-4" />
              </span>
              <h1 className="text-lg font-bold text-slate-900">
                {isEditMode ? 'Edit Patient Profile' : 'Add New Patient'}
              </h1>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Maintain patient demographics, contact details, and active status.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isEditMode && id && (
            <Link
              to={`/patients/${id}/history`}
              className="ui-btn-secondary border-rose-200 text-rose-700 hover:bg-rose-50"
            >
              <HeartPulse className="w-3.5 h-3.5" />
              <span>Visit History &amp; Vitals</span>
            </Link>
          )}
          <button
            type="button"
            onClick={() => navigate('/patients')}
            className="ui-btn-secondary"
          >
            Cancel
          </button>
        </div>
      </div>

      {/* Error Alert */}
      {errorMessage && (
        <div className="p-3 bg-rose-50 border border-rose-200 text-rose-800 rounded-lg text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Form */}
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="ui-card space-y-3.5">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2 pb-2 border-b border-slate-100">
            <User className="w-4 h-4 text-indigo-600" />
            Personal & Contact Information
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="ui-label">
                Full Name <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <User className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Enter patient full name"
                  value={formData.full_name}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, full_name: val });
                    setFormErrors((prev) => clearOrValidateField(patientSchema, 'full_name', val, prev));
                  }}
                  className={`ui-input pl-8 ${formErrors.full_name ? 'border-rose-400 bg-rose-50' : ''}`}
                />
              </div>
              {formErrors.full_name && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.full_name}</p>
              )}
            </div>

            <div>
              <label className="ui-label">
                Mobile Number <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Enter 10-digit mobile number"
                  value={formData.mobile_number}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, mobile_number: val });
                    setFormErrors((prev) => clearOrValidateField(patientSchema, 'mobile_number', val, prev));
                  }}
                  className={`ui-input pl-8 ${formErrors.mobile_number ? 'border-rose-400 bg-rose-50' : ''}`}
                />
              </div>
              {formErrors.mobile_number && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.mobile_number}</p>
              )}
            </div>

            <div>
              <label className="ui-label">
                Email Address <span className="text-slate-400 font-normal">(Optional)</span>
              </label>
              <div className="relative">
                <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  placeholder="Enter email address"
                  value={formData.email}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, email: val });
                    setFormErrors((prev) => clearOrValidateField(patientSchema, 'email', val || undefined, prev));
                  }}
                  className={`ui-input pl-8 ${formErrors.email ? 'border-rose-400 bg-rose-50' : ''}`}
                />
              </div>
              {formErrors.email && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.email}</p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="ui-label">Gender</label>
                <SearchableSelect
                  placeholder="Select"
                  value={formData.gender || ''}
                  onChange={(val) => setFormData({ ...formData, gender: (val || '') as any })}
                  searchable={false}
                  options={[
                    { value: '', label: 'Select' },
                    { value: 'MALE', label: 'Male' },
                    { value: 'FEMALE', label: 'Female' },
                    { value: 'OTHER', label: 'Other' },
                  ]}
                />
              </div>

              <div>
                <label className="ui-label">Age</label>
                <input
                  type="number"
                  min={1}
                  max={120}
                  placeholder="Years"
                  value={formData.age}
                  onChange={(e) => setFormData({ ...formData, age: e.target.value })}
                  className={`ui-input ${formErrors.age ? 'border-rose-400 bg-rose-50' : ''}`}
                />
                {formErrors.age && (
                  <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.age}</p>
                )}
              </div>
            </div>

            <div>
              <label className="ui-label">
                Height (cm) <span className="text-slate-400 font-normal">(Optional, numbers only)</span>
              </label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 170"
                value={formData.height_cm}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
                  const dotIdx = cleaned.indexOf('.');
                  const val = dotIdx !== -1 ? `${cleaned.slice(0, dotIdx + 1)}${cleaned.slice(dotIdx + 1, dotIdx + 3)}` : cleaned;
                  setFormData({ ...formData, height_cm: val });
                }}
                className={`ui-input font-mono ${formErrors.height_cm ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              {formErrors.height_cm && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.height_cm}</p>
              )}
            </div>

            <div>
              <label className="ui-label">
                Weight (kg) <span className="text-slate-400 font-normal">(Optional, numbers only)</span>
              </label>
              <input
                type="text"
                inputMode="decimal"
                placeholder="e.g. 68.5"
                value={formData.weight_kg}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
                  const dotIdx = cleaned.indexOf('.');
                  const val = dotIdx !== -1 ? `${cleaned.slice(0, dotIdx + 1)}${cleaned.slice(dotIdx + 1, dotIdx + 3)}` : cleaned;
                  setFormData({ ...formData, weight_kg: val });
                }}
                className={`ui-input font-mono ${formErrors.weight_kg ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              {formErrors.weight_kg && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.weight_kg}</p>
              )}
            </div>

            <div className="md:col-span-2">
              <label className="ui-label">
                Residential Address <span className="text-slate-400 font-normal">(Optional)</span>
              </label>
              <div className="relative">
                <MapPin className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  placeholder="Street, locality, city, pincode..."
                  value={formData.address}
                  onChange={(e) => setFormData({ ...formData, address: e.target.value })}
                  className="ui-input pl-8"
                />
              </div>
            </div>

            <div className="md:col-span-2 pt-2 border-t border-slate-100 flex items-center justify-between flex-wrap gap-2">
              <label className="ui-label mb-0">Patient Status</label>
              <div className="flex items-center gap-5">
                <label className="flex items-center gap-1.5 cursor-pointer text-xs font-medium text-slate-700">
                  <input
                    type="radio"
                    name="status"
                    checked={formData.status === 'ACTIVE'}
                    onChange={() => setFormData({ ...formData, status: 'ACTIVE' })}
                    className="text-indigo-600 focus:ring-indigo-500"
                  />
                  Active Patient
                </label>
                <label className="flex items-center gap-1.5 cursor-pointer text-xs font-medium text-slate-700">
                  <input
                    type="radio"
                    name="status"
                    checked={formData.status === 'INACTIVE'}
                    onChange={() => setFormData({ ...formData, status: 'INACTIVE' })}
                    className="text-indigo-600 focus:ring-indigo-500"
                  />
                  Inactive / Archived
                </label>
              </div>
            </div>
          </div>
        </div>

        {/* Form Actions */}
        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => navigate('/patients')}
            className="ui-btn-secondary"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="ui-btn-primary"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : isEditMode ? 'Update Patient' : 'Register Patient'}
          </button>
        </div>
      </form>
    </div>
  );
};
