import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { 
  Calendar, 
  ArrowLeft, 
  User, 
  Phone, 
  Stethoscope, 
  Clock, 
  CheckCircle, 
  AlertCircle, 
  Save,
  FileText,
  Lock,
  X,
  Link2
} from 'lucide-react';
import { z } from 'zod';
import { 
  getDoctors, 
  getAvailableSlots, 
  createAppointment, 
  updateAppointment, 
  getAppointment,
  getPatients
} from '../api/client';
import { Doctor, Patient } from '../types';
import { SearchableSelect } from '../components/SearchableSelect';
import { SendBookingLinkModal } from '../components/SendBookingLinkModal';
import { clearOrValidateField } from '../utils/validation';

const appointmentSchema = z.object({
  patient_name: z.string().trim().min(2, 'Patient name must be at least 2 characters').max(120, 'Name cannot exceed 120 characters'),
  mobile_number: z.string().trim()
    .min(10, 'Mobile number must be at least 10 digits')
    .max(15, 'Mobile number cannot exceed 15 digits')
    .regex(/^[0-9]+$/, 'Mobile number can only contain digits'),
  appointment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please choose a valid appointment date (YYYY-MM-DD)'),
  doctor_id: z.string().min(1, 'Please select a doctor'),
  time_slot: z.string().min(1, 'Please select an available time slot'),
  status: z.enum(['CONFIRMED', 'COMPLETED', 'CANCELLED', 'RESCHEDULED']).default('CONFIRMED'),
  notes: z.string().optional(),
});

type AppointmentFormData = z.infer<typeof appointmentSchema>;

const getLocalDateStr = (offsetDays = 0): string => {
  const dt = new Date();
  dt.setDate(dt.getDate() + offsetDays);
  const yyyy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const isDoctorWorkingDay = (
  availableDays: string | undefined,
  dateStr: string,
  leaveDates?: string | null
): boolean => {
  if (!dateStr) return true;
  if (leaveDates) {
    const blocked = leaveDates.split(',').map((d) => d.trim()).filter(Boolean);
    if (blocked.includes(dateStr)) return false;
  }
  const daysStr = (availableDays || 'Mon,Tue,Wed,Thu,Fri,Sat').toLowerCase();
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!y || !m || !d) return true;
  const dt = new Date(y, m - 1, d);
  const fullDay = dt.toLocaleDateString('en-US', { weekday: 'long' }).toLowerCase();
  const shortDay = fullDay.slice(0, 3);

  if (daysStr.includes('daily') || daysStr.includes('all') || daysStr.includes('everyday')) {
    return true;
  }
  if (daysStr.includes('mon-sat') || daysStr.includes('monday - saturday') || daysStr.includes('monday to saturday')) {
    return fullDay !== 'sunday';
  }
  if (daysStr.includes('mon-fri') || daysStr.includes('monday - friday') || daysStr.includes('monday to friday')) {
    return fullDay !== 'saturday' && fullDay !== 'sunday';
  }
  return daysStr.includes(shortDay) || daysStr.includes(fullDay);
};

export const AppointmentForm: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const isEditMode = Boolean(id);
  const navigate = useNavigate();

  // Data states
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [patients, setPatients] = useState<Patient[]>([]);
  const [availableSlots, setAvailableSlots] = useState<string[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [selectedPatient, setSelectedPatient] = useState<Patient | null>(null);
  const [showNameSuggestions, setShowNameSuggestions] = useState(false);
  const [showMobileSuggestions, setShowMobileSuggestions] = useState(false);
  const nameBoxRef = useRef<HTMLDivElement>(null);
  const mobileBoxRef = useRef<HTMLDivElement>(null);

  // Default target date: today (local)
  const todayStr = getLocalDateStr(0);

  // Form states
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [formData, setFormData] = useState<AppointmentFormData>({
    patient_name: '',
    mobile_number: '',
    appointment_date: todayStr,
    doctor_id: '',
    time_slot: '',
    status: 'CONFIRMED',
    notes: '',
  });

  // Load initial doctors & patients & existing appointment if edit mode
  useEffect(() => {
    const initData = async () => {
      try {
        setLoadingInitial(true);
        const [docs, pts] = await Promise.all([
          getDoctors(),
          getPatients({ status_filter: 'ACTIVE' }),
        ]);
        setDoctors(docs);
        setPatients(pts);

        if (isEditMode && id) {
          const appt = await getAppointment(id);
          setFormData({
            patient_name: appt.patient_name,
            mobile_number: appt.mobile_number,
            appointment_date: appt.appointment_date,
            doctor_id: appt.doctor_id || (docs.length > 0 ? docs[0].id : ''),
            time_slot: appt.time_slot,
            status: appt.status,
            notes: appt.notes || '',
          });
        } else if (docs.length > 0) {
          // Select first active doctor by default
          setFormData((prev) => ({
            ...prev,
            doctor_id: docs.find((d) => d.is_active)?.id || docs[0].id,
          }));
        }
      } catch (err: any) {
        setErrorMessage(err.response?.data?.detail || 'Failed to load initial data.');
      } finally {
        setLoadingInitial(false);
      }
    };
    initData();
  }, [id, isEditMode]);

  // Whenever doctor_id or appointment_date changes, load available slots!
  useEffect(() => {
    if (!formData.appointment_date) return;

    const fetchSlots = async () => {
      try {
        setLoadingSlots(true);
        const res = await getAvailableSlots(formData.appointment_date, formData.doctor_id || undefined);
        let slots = res.available_slots || [];

        // If editing and the currently selected slot isn't in open list, keep it visible
        if (formData.time_slot && !slots.includes(formData.time_slot)) {
          slots = [formData.time_slot, ...slots];
        }

        setAvailableSlots(slots);
      } catch (err) {
        console.warn('Failed to load slots:', err);
      } finally {
        setLoadingSlots(false);
      }
    };

    fetchSlots();
  }, [formData.appointment_date, formData.doctor_id]);

  // Close patient autocomplete dropdowns on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (nameBoxRef.current && !nameBoxRef.current.contains(e.target as Node)) {
        setShowNameSuggestions(false);
      }
      if (mobileBoxRef.current && !mobileBoxRef.current.contains(e.target as Node)) {
        setShowMobileSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const nameSuggestions = useMemo(() => {
    const q = formData.patient_name.trim().toLowerCase();
    if (!q) return patients.slice(0, 8);
    return patients
      .filter(
        (p) =>
          p.full_name.toLowerCase().includes(q) ||
          p.mobile_number.toLowerCase().includes(q)
      )
      .slice(0, 8);
  }, [patients, formData.patient_name]);

  const mobileSuggestions = useMemo(() => {
    const raw = formData.mobile_number.trim().toLowerCase();
    const digits = raw.replace(/\D/g, '');
    if (!raw) return patients.slice(0, 8);
    return patients
      .filter((p) => {
        const pDigits = p.mobile_number.replace(/\D/g, '');
        return (
          (digits && pDigits.includes(digits)) ||
          p.mobile_number.toLowerCase().includes(raw) ||
          p.full_name.toLowerCase().includes(raw)
        );
      })
      .slice(0, 8);
  }, [patients, formData.mobile_number]);

  const exactMobileMatch = useMemo(() => {
    if (selectedPatient || isEditMode) return null;
    const digits = formData.mobile_number.replace(/\D/g, '');
    if (digits.length < 10) return null;
    const last10 = digits.slice(-10);
    return (
      patients.find((p) => {
        const pDigits = p.mobile_number.replace(/\D/g, '');
        return pDigits === digits || (pDigits.length >= 10 && pDigits.slice(-10) === last10);
      }) || null
    );
  }, [patients, formData.mobile_number, selectedPatient, isEditMode]);

  // When patient is selected from existing patient directory or autocomplete
  const handleSelectExistingPatient = (patientId: string) => {
    const pt = patients.find((p) => p.id === patientId);
    if (pt) {
      setSelectedPatient(pt);
      setShowNameSuggestions(false);
      setShowMobileSuggestions(false);
      setFormData((prev) => ({
        ...prev,
        patient_name: pt.full_name,
        mobile_number: pt.mobile_number,
      }));
      setFormErrors((prev) => ({
        ...prev,
        patient_name: '',
        mobile_number: '',
      }));
    }
  };

  const handleClearSelectedPatient = () => {
    setSelectedPatient(null);
    setFormData((prev) => ({
      ...prev,
      patient_name: '',
      mobile_number: '',
    }));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErrors({});
    setErrorMessage('');

    const validation = appointmentSchema.safeParse(formData);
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
      if (isEditMode && id) {
        await updateAppointment(id, {
          patient_name: formData.patient_name.trim(),
          mobile_number: formData.mobile_number.trim(),
          appointment_date: formData.appointment_date,
          time_slot: formData.time_slot,
          doctor_id: formData.doctor_id,
          status: formData.status,
          notes: formData.notes,
        });
      } else {
        await createAppointment({
          patient_name: formData.patient_name.trim(),
          mobile_number: formData.mobile_number.trim(),
          appointment_date: formData.appointment_date,
          time_slot: formData.time_slot,
          doctor_id: formData.doctor_id,
          notes: formData.notes,
        });
      }

      navigate('/appointments');
    } catch (err: any) {
      const detail = err.response?.data?.detail;
      if (detail && typeof detail === 'object') {
        const bk = detail.existing_booking;
        const extra = bk
          ? ` (Booking ${String(bk.id).slice(0, 8).toUpperCase()}: ${bk.patient_name} with ${bk.doctor_name} on ${bk.appointment_date} at ${bk.time_slot} [${bk.status}])`
          : '';
        setErrorMessage(`${detail.message || 'Patient already has an appointment for this day.'}${extra}`);
      } else {
        setErrorMessage(detail || 'Failed to save appointment. Please check inputs.');
      }
    } finally {
      setSaving(false);
    }
  };

  // Group available slots into Morning and Afternoon/Evening
  const morningSlots = availableSlots.filter((s) => s.includes('AM'));
  const eveningSlots = availableSlots.filter((s) => s.includes('PM'));

  const selectedDoctor = doctors.find((d) => d.id === formData.doctor_id);

  // Compute next 4 working days for the selected doctor (including Today if doctor works today)
  const upcomingWorkingDays = React.useMemo(() => {
    const result: { date: string; label: string }[] = [];
    for (let i = 0; i < 21 && result.length < 4; i++) {
      const dateStr = getLocalDateStr(i);
      if (!isDoctorWorkingDay(selectedDoctor?.available_days, dateStr, selectedDoctor?.leave_dates)) {
        continue;
      }
      const [y, m, d] = dateStr.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      const dayLabel =
        i === 0
          ? 'Today'
          : i === 1
          ? 'Tomorrow'
          : dt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
      result.push({ date: dateStr, label: dayLabel });
    }
    return result;
  }, [selectedDoctor]);

  const isSelectedDateWorkingDay = isDoctorWorkingDay(
    selectedDoctor?.available_days,
    formData.appointment_date,
    selectedDoctor?.leave_dates
  );

  if (loadingInitial) {
    return (
      <div className="p-12 text-center text-slate-500">
        <Calendar className="w-8 h-8 animate-spin mx-auto mb-2 text-indigo-600" />
        <p>Loading appointment booking form...</p>
      </div>
    );
  }

  return (
    <div className="w-full space-y-3.5">
      {/* Top Header */}
      <div className="flex items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div className="flex items-center gap-3">
          <Link
            to="/appointments"
            className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-xl transition"
            title="Back to Appointments"
          >
            <ArrowLeft className="w-5 h-5" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <span className="p-2 bg-indigo-50 text-indigo-600 rounded-xl">
                <Calendar className="w-5 h-5" />
              </span>
              <h1 className="text-2xl font-bold text-slate-900">
                {isEditMode ? 'Update Patient Appointment' : 'Book New Patient Appointment'}
              </h1>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Select doctor, choose consultation date, and reserve an available appointment slot.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setLinkModalOpen(true)}
            className="ui-btn-secondary border-emerald-300 text-emerald-700 hover:bg-emerald-50"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Generate Link</span>
          </button>
          <button
            type="button"
            onClick={() => navigate('/appointments')}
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

      {/* Booking Form */}
      <form onSubmit={handleSubmit} className="space-y-4">
        {/* Step 1: Patient Information */}
        <div className="ui-card space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-2.5 border-b border-slate-100">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <User className="w-4 h-4 text-indigo-600" />
              Patient Contact Information
            </h2>

            {/* Quick Existing Patient Picker */}
            {patients.length > 0 && !isEditMode && (
              <div className="flex items-center gap-2">
                {selectedPatient ? (
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
                    <CheckCircle className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Existing Patient: {selectedPatient.full_name}</span>
                    <button
                      type="button"
                      onClick={handleClearSelectedPatient}
                      className="p-0.5 rounded hover:bg-emerald-100 text-emerald-700"
                      title="Clear selection to enter a new patient"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <>
                    <span className="text-xs text-slate-500 font-medium shrink-0">Or pick existing:</span>
                    <div className="w-60">
                      <SearchableSelect
                        size="sm"
                        placeholder="-- Choose Patient --"
                        searchPlaceholder="Search name or mobile..."
                        value=""
                        onChange={(val) => {
                          if (val) handleSelectExistingPatient(val);
                        }}
                        options={patients.map((p) => ({
                          value: p.id,
                          label: p.full_name,
                          subLabel: p.mobile_number,
                        }))}
                      />
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div ref={nameBoxRef} className="relative">
              <label className="ui-label">
                Patient Full Name <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <User className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoComplete="off"
                  placeholder="Search or enter patient full name"
                  value={formData.patient_name}
                  onFocus={() => {
                    if (!isEditMode && patients.length > 0) setShowNameSuggestions(true);
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, patient_name: val });
                    setFormErrors((prev) => clearOrValidateField(appointmentSchema, 'patient_name', val, prev));
                    if (!isEditMode && patients.length > 0) setShowNameSuggestions(true);
                    if (selectedPatient && !val.trim()) {
                      setSelectedPatient(null);
                    }
                  }}
                  className={`ui-input pl-8 ${
                    formErrors.patient_name ? 'border-rose-400 bg-rose-50' : ''
                  }`}
                />
              </div>
              {showNameSuggestions && !isEditMode && nameSuggestions.length > 0 && (
                <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
                  {nameSuggestions.map((pt) => (
                    <button
                      key={pt.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectExistingPatient(pt.id);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-indigo-50/70 transition flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-slate-800 truncate">{pt.full_name}</p>
                        <p className="text-[11px] text-slate-500 font-mono">{pt.mobile_number}</p>
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold shrink-0">
                        Existing
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {formErrors.patient_name && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.patient_name}</p>
              )}
            </div>

            <div ref={mobileBoxRef} className="relative">
              <div className="flex items-center justify-between mb-1">
                <label className="ui-label mb-0">
                  Mobile Number <span className="text-rose-500">*</span>
                </label>
                {selectedPatient && !isEditMode && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-700">
                    <Lock className="w-3 h-3" />
                    Matched to existing patient
                  </span>
                )}
              </div>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoComplete="off"
                  readOnly={Boolean(selectedPatient && !isEditMode)}
                  placeholder="Search or enter 10-digit mobile number"
                  value={formData.mobile_number}
                  onFocus={() => {
                    if (!isEditMode && !selectedPatient && patients.length > 0) {
                      setShowMobileSuggestions(true);
                    }
                  }}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, mobile_number: val });
                    setFormErrors((prev) => clearOrValidateField(appointmentSchema, 'mobile_number', val, prev));
                    if (!isEditMode && patients.length > 0) setShowMobileSuggestions(true);
                  }}
                  className={`ui-input pl-8 ${
                    selectedPatient && !isEditMode
                      ? 'bg-slate-100 text-slate-700 cursor-not-allowed pr-8'
                      : formErrors.mobile_number
                      ? 'border-rose-400 bg-rose-50'
                      : ''
                  }`}
                />
                {selectedPatient && !isEditMode && (
                  <button
                    type="button"
                    onClick={handleClearSelectedPatient}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    title="Unlock and enter a different patient"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {showMobileSuggestions && !isEditMode && !selectedPatient && mobileSuggestions.length > 0 && (
                <div className="absolute z-30 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-lg max-h-56 overflow-y-auto divide-y divide-slate-100">
                  {mobileSuggestions.map((pt) => (
                    <button
                      key={pt.id}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectExistingPatient(pt.id);
                      }}
                      className="w-full px-3 py-2 text-left hover:bg-indigo-50/70 transition flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-mono font-semibold text-slate-800">{pt.mobile_number}</p>
                        <p className="text-[11px] text-slate-500 truncate">{pt.full_name}</p>
                      </div>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold shrink-0">
                        Select
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {exactMobileMatch && (
                <div className="mt-1.5 p-2 rounded-lg bg-amber-50 border border-amber-200 flex items-center justify-between gap-2 text-[11px] text-amber-900">
                  <span>
                    Existing patient found: <strong>{exactMobileMatch.full_name}</strong> ({exactMobileMatch.mobile_number})
                  </span>
                  <button
                    type="button"
                    onClick={() => handleSelectExistingPatient(exactMobileMatch.id)}
                    className="px-2 py-0.5 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold shrink-0"
                  >
                    Use Existing
                  </button>
                </div>
              )}
              {formErrors.mobile_number && (
                <p className="text-[11px] text-rose-600 mt-1 font-medium">{formErrors.mobile_number}</p>
              )}
              <p className="text-[11px] text-slate-400 mt-1">
                Used for automated WhatsApp appointment reminders and status updates.
              </p>
            </div>
          </div>
        </div>

        {/* Step 2: Doctor & Date Selection */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-5">
          <h2 className="text-base font-bold text-slate-800 flex items-center gap-2 pb-3 border-b border-slate-100">
            <Stethoscope className="w-4 h-4 text-indigo-600" />
            Doctor & Appointment Date
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Consulting Doctor <span className="text-rose-500">*</span>
              </label>
              <SearchableSelect
                placeholder="-- Choose Doctor --"
                searchPlaceholder="Search doctor or specialty..."
                value={formData.doctor_id}
                error={formErrors.doctor_id}
                onChange={(val) => setFormData({ ...formData, doctor_id: val, time_slot: '' })}
                options={doctors.map((doc) => ({
                  value: doc.id,
                  label: doc.name,
                  subLabel: `${doc.specialty} (${doc.slot_duration_minutes || 15} min interval)`,
                }))}
              />
              {selectedDoctor && (
                <div className="mt-2 p-2.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-600 flex items-center justify-between">
                  <span>
                    <strong>Specialization:</strong> {selectedDoctor.specialty}
                  </span>
                  <span>
                    <strong>Working Days:</strong> {selectedDoctor.available_days}
                  </span>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                Appointment Date <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="date"
                  min={todayStr}
                  value={formData.appointment_date}
                  onChange={(e) => {
                    const val = e.target.value;
                    setFormData({ ...formData, appointment_date: val, time_slot: '' });
                    setFormErrors((prev) => clearOrValidateField(appointmentSchema, 'appointment_date', val, prev));
                  }}
                  className={`ui-input pl-8 ${
                    formErrors.appointment_date ? 'border-rose-400 bg-rose-50' : ''
                  }`}
                />
              </div>
              {formErrors.appointment_date && (
                <p className="text-xs text-rose-600 mt-1 font-medium">{formErrors.appointment_date}</p>
              )}
              {selectedDoctor && (
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Doctor working days: <span className="font-semibold text-slate-700">{selectedDoctor.available_days || 'Mon,Tue,Wed,Thu,Fri,Sat'}</span>
                </p>
              )}
              {!isSelectedDateWorkingDay && formData.appointment_date && (
                <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1.5 font-medium">
                  {selectedDoctor?.name || 'Selected doctor'} is not scheduled to consult on this day. Please choose one of their working days below.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2 mt-2">
                {upcomingWorkingDays.map((d) => {
                  const isActive = formData.appointment_date === d.date;
                  return (
                    <button
                      key={d.date}
                      type="button"
                      onClick={() => setFormData({ ...formData, appointment_date: d.date, time_slot: '' })}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-lg transition border ${
                        isActive
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border-indigo-200'
                      }`}
                    >
                      {d.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Step 3: Dynamic Available Slots Selector */}
        <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div>
              <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
                <Clock className="w-4 h-4 text-indigo-600" />
                Select Available Consultation Time Slot <span className="text-rose-500">*</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Slots dynamically generated based on doctor interval ({selectedDoctor?.slot_duration_minutes || 15} mins) and existing booked appointments.
              </p>
            </div>
            {formData.time_slot && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1 bg-indigo-100 text-indigo-800 rounded-full text-xs font-bold">
                <CheckCircle className="w-3.5 h-3.5 text-indigo-600" />
                Selected: {formData.time_slot}
              </span>
            )}
          </div>

          {formErrors.time_slot && (
            <p className="text-xs text-rose-600 font-semibold">{formErrors.time_slot}</p>
          )}

          {loadingSlots ? (
            <div className="p-8 text-center text-slate-400 text-sm">
              <Clock className="w-6 h-6 animate-spin mx-auto mb-2 text-indigo-500" />
              Querying live slot availability for {formData.appointment_date}...
            </div>
          ) : availableSlots.length === 0 ? (
            <div className="p-8 text-center text-slate-500 bg-slate-50 rounded-xl border border-slate-200">
              <AlertCircle className="w-8 h-8 text-amber-500 mx-auto mb-2" />
              <p className="font-semibold text-slate-800">No open consultation slots available</p>
              <p className="text-xs text-slate-500 mt-1">
                All slots are booked or doctor is not on duty for {formData.appointment_date}. Please choose another date or doctor.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Morning Slots */}
              {morningSlots.length > 0 && (
                <div>
                  <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-amber-400"></span>
                    Morning Consultation Hours ({morningSlots.length} Open Slots)
                  </h3>
                  <div className="grid grid-cols-3 sm:grid-cols-6 md:grid-cols-8 gap-1.5">
                    {morningSlots.map((slot) => {
                      const isSelected = formData.time_slot === slot;
                      return (
                        <button
                          key={slot}
                          type="button"
                          onClick={() => {
                            setFormData({ ...formData, time_slot: slot });
                            setFormErrors((prev) => ({ ...prev, time_slot: '' }));
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition border text-center ${
                            isSelected
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm ring-2 ring-indigo-200'
                              : 'bg-white hover:bg-indigo-50/60 text-slate-700 border-slate-200 hover:border-indigo-300'
                          }`}
                        >
                          {slot}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Afternoon / Evening Slots */}
              {eveningSlots.length > 0 && (
                <div>
                  <h3 className="text-xs font-bold text-slate-500 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-indigo-500"></span>
                    Evening Consultation Hours ({eveningSlots.length} Open Slots)
                  </h3>
                  <div className="grid grid-cols-3 sm:grid-cols-6 md:grid-cols-8 gap-1.5">
                    {eveningSlots.map((slot) => {
                      const isSelected = formData.time_slot === slot;
                      return (
                        <button
                          key={slot}
                          type="button"
                          onClick={() => {
                            setFormData({ ...formData, time_slot: slot });
                            setFormErrors((prev) => ({ ...prev, time_slot: '' }));
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition border text-center ${
                            isSelected
                              ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm ring-2 ring-indigo-200'
                              : 'bg-white hover:bg-indigo-50/60 text-slate-700 border-slate-200 hover:border-indigo-300'
                          }`}
                        >
                          {slot}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Step 4: Status (for Edit) & Notes */}
        <div className="ui-card space-y-3">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2 pb-2 border-b border-slate-100">
            <FileText className="w-4 h-4 text-indigo-600" />
            Additional Details & Status
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {isEditMode && (
              <div>
                <label className="ui-label">Appointment Status</label>
                <SearchableSelect
                  value={formData.status}
                  onChange={(val) => setFormData({ ...formData, status: val as any })}
                  searchable={false}
                  options={[
                    { value: 'CONFIRMED', label: 'CONFIRMED (Scheduled)' },
                    { value: 'COMPLETED', label: 'COMPLETED (Consultation Done)' },
                    { value: 'RESCHEDULED', label: 'RESCHEDULED' },
                    { value: 'CANCELLED', label: 'CANCELLED' },
                  ]}
                />
              </div>
            )}

            <div className={isEditMode ? '' : 'md:col-span-2'}>
              <label className="ui-label">
                Consultation Reason / Clinical Notes <span className="text-slate-400 font-normal">(Optional)</span>
              </label>
              <textarea
                rows={2}
                placeholder="e.g. Routine blood pressure checkup, dental cleaning, or symptoms description..."
                value={formData.notes || ''}
                onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                className="ui-textarea"
              />
            </div>
          </div>
        </div>

        {/* Form Actions */}
        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => navigate('/appointments')}
            className="ui-btn-secondary"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !formData.time_slot}
            className="ui-btn-primary"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : isEditMode ? 'Update Appointment' : 'Confirm Booking'}
          </button>
        </div>
      </form>

      <SendBookingLinkModal
        isOpen={linkModalOpen}
        onClose={() => setLinkModalOpen(false)}
        doctors={doctors}
        initialDoctorId={formData.doctor_id}
        initialDate={formData.appointment_date}
        initialPhone={formData.mobile_number}
        initialPatientName={formData.patient_name}
      />
    </div>
  );
};
