import React, { useState, useEffect, useCallback } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import {
  Stethoscope,
  Calendar,
  Clock,
  User,
  Phone,
  Mail,
  MapPin,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Sun,
  Moon,
} from 'lucide-react';
import {
  getPublicBookingInfo,
  lookupPublicPatient,
  getPublicBookingSlots,
  createPublicBooking,
  PublicSlotItem,
  ExistingBookingSummary,
} from '../api/client';

const getTodayLocal = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export const PublicBookingPage: React.FC = () => {
  const { tenantSchema = '' } = useParams<{ tenantSchema: string }>();
  const [searchParams] = useSearchParams();

  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState('');
  const [clinic, setClinic] = useState<{
    id: string;
    name: string;
    address: string;
    phone: string;
    consultation_hours: string;
    show_doctor_fee?: boolean;
  } | null>(null);
  const [doctors, setDoctors] = useState<
    Array<{ id: string; name: string; specialty: string; available_days: string; consultation_fee?: number | null; show_fee_to_patient?: boolean }>
  >([]);

  // Patient Details
  const [mobileNumber, setMobileNumber] = useState(searchParams.get('phone') || '');
  const [patientName, setPatientName] = useState('');
  const [email, setEmail] = useState('');
  const [gender, setGender] = useState('');
  const [age, setAge] = useState('');
  const [address, setAddress] = useState('');
  const [notes, setNotes] = useState('');
  const [lookingUp, setLookingUp] = useState(false);
  const [existingFound, setExistingFound] = useState(false);
  const [existingDayBookings, setExistingDayBookings] = useState<ExistingBookingSummary[]>([]);

  // Appointment Selection
  const [selectedDoctorId, setSelectedDoctorId] = useState(searchParams.get('doctor_id') || '');
  const [selectedDate, setSelectedDate] = useState(searchParams.get('date') || getTodayLocal());
  const [slots, setSlots] = useState<PublicSlotItem[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [slotsMessage, setSlotsMessage] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState('');

  // Submit / Confirmation
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [bookedTicket, setBookedTicket] = useState<{
    id: string;
    token_number?: number | null;
    booking_id?: string | null;
    patient_name: string;
    mobile_number: string;
    doctor_name: string;
    clinic_name: string;
    clinic_address: string;
    appointment_date: string;
    time_slot: string;
    status: string;
  } | null>(null);

  useEffect(() => {
    if (!tenantSchema) return;
    setLoading(true);
    getPublicBookingInfo(tenantSchema)
      .then((res) => {
        setClinic(res.clinic);
        setDoctors(res.doctors || []);
        const preDoc = searchParams.get('doctor_id');
        if (preDoc && res.doctors?.some((d) => d.id === preDoc)) {
          setSelectedDoctorId(preDoc);
        } else if (res.doctors && res.doctors.length > 0) {
          setSelectedDoctorId(res.doctors[0].id);
        }
      })
      .catch((err) => {
        setPageError(err?.response?.data?.detail || 'Booking link is invalid or clinic is inactive.');
      })
      .finally(() => setLoading(false));
  }, [tenantSchema, searchParams]);

  // Auto-lookup existing patient when 10+ digits entered (also checks same-day appointments)
  const runPatientLookup = useCallback(
    async (phone: string, dateForCheck: string) => {
      const digits = phone.replace(/\D/g, '');
      if (!tenantSchema || digits.length < 10) {
        setExistingFound(false);
        setExistingDayBookings([]);
        return;
      }
      setLookingUp(true);
      try {
        const res = await lookupPublicPatient(tenantSchema, digits, dateForCheck);
        if (res.found && res.patient) {
          setExistingFound(true);
          setPatientName(res.patient.full_name || '');
          setEmail(res.patient.email || '');
          setGender(res.patient.gender || '');
          setAge(res.patient.age !== null && res.patient.age !== undefined ? String(res.patient.age) : '');
          setAddress(res.patient.address || '');
        } else {
          setExistingFound(false);
        }
        setExistingDayBookings(res.existing_appointments || []);
      } catch {
        setExistingFound(false);
        setExistingDayBookings([]);
      } finally {
        setLookingUp(false);
      }
    },
    [tenantSchema]
  );

  useEffect(() => {
    const digits = mobileNumber.replace(/\D/g, '');
    if (digits.length >= 10) {
      const t = setTimeout(() => runPatientLookup(digits, selectedDate), 300);
      return () => clearTimeout(t);
    } else {
      setPatientName('');
      setEmail('');
      setGender('');
      setAge('');
      setAddress('');
      setExistingFound(false);
      setExistingDayBookings([]);
    }
  }, [mobileNumber, selectedDate, runPatientLookup]);

  // Fetch District-style slot availability
  const loadSlots = useCallback(async () => {
    if (!tenantSchema || !selectedDoctorId || !selectedDate) return;
    setSlotsLoading(true);
    setSlotsMessage(null);
    setSelectedSlot('');
    try {
      const res = await getPublicBookingSlots(tenantSchema, selectedDoctorId, selectedDate);
      setSlots(res.slots || []);
      if (!res.is_working && res.message) {
        setSlotsMessage(res.message);
      }
    } catch (err: any) {
      setSlots([]);
      setSlotsMessage(err?.response?.data?.detail || 'Could not load slots.');
    } finally {
      setSlotsLoading(false);
    }
  }, [tenantSchema, selectedDoctorId, selectedDate]);

  useEffect(() => {
    loadSlots();
  }, [loadSlots]);

  const handleBook = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');

    const digits = mobileNumber.replace(/\D/g, '');
    if (digits.length < 10) {
      setSubmitError('Please enter a valid 10-digit mobile number.');
      return;
    }
    if (patientName.trim().length < 2) {
      setSubmitError('Please enter your full name.');
      return;
    }
    if (!selectedDoctorId) {
      setSubmitError('Please select a doctor.');
      return;
    }
    if (!selectedSlot) {
      setSubmitError('Please select a green available time slot.');
      return;
    }

    setSubmitting(true);
    try {
      const ticket = await createPublicBooking(tenantSchema, {
        doctor_id: selectedDoctorId,
        appointment_date: selectedDate,
        time_slot: selectedSlot,
        patient_name: patientName.trim(),
        mobile_number: digits,
        email: email.trim() || undefined,
        gender: gender || undefined,
        age: age ? parseInt(age, 10) : undefined,
        address: address.trim() || undefined,
        notes: notes.trim() || undefined,
      });
      setBookedTicket(ticket);
    } catch (err: any) {
      const detail = err?.response?.data?.detail;
      if (detail && typeof detail === 'object') {
        setSubmitError(detail.message || 'Appointment already booked for this date.');
        if (detail.existing_booking) {
          setExistingDayBookings([detail.existing_booking]);
        }
      } else {
        setSubmitError(detail || 'Failed to confirm booking. Please try another slot.');
      }
      loadSlots();
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="text-center space-y-2 text-slate-500 text-sm">
          <Stethoscope className="w-8 h-8 animate-spin mx-auto text-emerald-600" />
          <p>Loading clinic booking portal...</p>
        </div>
      </div>
    );
  }

  if (pageError || !clinic) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 p-6 text-center space-y-3 shadow-sm">
          <AlertCircle className="w-10 h-10 text-rose-500 mx-auto" />
          <h1 className="text-base font-bold text-slate-900">Booking Link Unavailable</h1>
          <p className="text-xs text-slate-500">{pageError || 'Unable to load clinic details.'}</p>
        </div>
      </div>
    );
  }

  if (bookedTicket) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-emerald-50 via-white to-indigo-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl border border-emerald-200 shadow-xl p-6 space-y-4">
          <div className="text-center space-y-2">
            <div className="w-14 h-14 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8" />
            </div>
            <h1 className="text-lg font-extrabold text-slate-900">Appointment Confirmed!</h1>
            <p className="text-xs text-slate-500">
              Your slot has been reserved at <strong>{bookedTicket.clinic_name}</strong>.
            </p>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2 text-xs">
            {bookedTicket.token_number != null && (
              <div className="flex items-center justify-between pb-2 mb-1 border-b border-slate-200">
                <span className="text-slate-600 font-semibold">Token Number (For the Day)</span>
                <span className="px-2.5 py-0.5 rounded-full bg-indigo-600 text-white font-extrabold text-sm">
                  #{bookedTicket.token_number}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-500">Booking ID</span>
              <span className="font-mono font-bold text-slate-800">{bookedTicket.booking_id || bookedTicket.id.slice(0, 8).toUpperCase()}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Patient</span>
              <span className="font-bold text-slate-900">{bookedTicket.patient_name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Doctor</span>
              <span className="font-bold text-slate-900">{bookedTicket.doctor_name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Date &amp; Time</span>
              <span className="font-bold text-emerald-700">
                {bookedTicket.appointment_date} &bull; {bookedTicket.time_slot}
              </span>
            </div>
            {bookedTicket.clinic_address && (
              <div className="pt-1 border-t border-slate-200 text-[11px] text-slate-500 flex items-start gap-1.5">
                <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{bookedTicket.clinic_address}</span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setBookedTicket(null);
              setSelectedSlot('');
              loadSlots();
            }}
            className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
          >
            Book Another Appointment
          </button>
        </div>
      </div>
    );
  }

  const morningSlots = slots.filter((s) => s.period === 'MORNING');
  const eveningSlots = slots.filter((s) => s.period === 'EVENING');

  return (
    <div className="min-h-screen bg-slate-50 py-6 px-3 sm:px-6">
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Clinic Banner */}
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white flex items-center justify-center shrink-0 shadow-sm">
              <Stethoscope className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-base sm:text-lg font-extrabold text-slate-900">{clinic.name}</h1>
              {clinic.address && (
                <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                  <MapPin className="w-3.5 h-3.5 shrink-0" /> {clinic.address}
                </p>
              )}
              {clinic.phone && (
                <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                  <Phone className="w-3.5 h-3.5 shrink-0" /> {clinic.phone}
                </p>
              )}
            </div>
          </div>
          <span className="self-start sm:self-center px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 inline-flex items-center gap-1">
            <Sparkles className="w-3 h-3" /> Self-Booking Portal
          </span>
        </div>

        <form onSubmit={handleBook} className="space-y-4">
          {submitError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{submitError}</span>
            </div>
          )}

          {existingDayBookings.length > 0 && (
            <div className="p-4 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 space-y-2.5 shadow-xs">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <p className="text-xs font-bold text-amber-900">
                    Appointment already booked for {selectedDate}
                  </p>
                  <p className="text-[11px] text-amber-800">
                    Only one active appointment per patient is allowed on the same day. Existing booking details:
                  </p>
                </div>
              </div>
              {existingDayBookings.map((bk) => (
                <div
                  key={bk.id}
                  className="rounded-xl bg-white border border-amber-200 p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs"
                >
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 font-semibold block">Patient</span>
                    <span className="font-bold text-slate-800">{bk.patient_name}</span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 font-semibold block">Doctor</span>
                    <span className="font-bold text-slate-800">{bk.doctor_name}</span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 font-semibold block">Date &amp; Slot</span>
                    <span className="font-bold text-emerald-700">
                      {bk.appointment_date} &bull; {bk.time_slot}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-slate-400 font-semibold block">Booking ID / Status</span>
                    <span className="font-mono font-bold text-slate-700">
                      {bk.id.slice(0, 8).toUpperCase()} ({bk.status})
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Step 1: Patient Details with Auto-Prefill */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <User className="w-4 h-4 text-emerald-600" />
                1. Patient Details
              </h2>
              {lookingUp && <span className="text-[11px] text-slate-400">Checking existing record...</span>}
              {!lookingUp && existingFound && (
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Existing patient found — details prefilled
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="ui-label">
                  Mobile Number <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="tel"
                    value={mobileNumber}
                    onChange={(e) => setMobileNumber(e.target.value)}
                    placeholder="Enter 10-digit mobile number"
                    className="ui-input pl-8 font-mono"
                    required
                  />
                </div>
                <p className="text-[10px] text-slate-400 mt-1">
                  If you have visited before, your details will auto-fill automatically.
                </p>
              </div>

              <div>
                <label className="ui-label">
                  Full Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={patientName}
                  onChange={(e) => setPatientName(e.target.value)}
                  placeholder="Enter patient full name"
                  className="ui-input"
                  required
                />
              </div>

              <div>
                <label className="ui-label">Gender</label>
                <select value={gender} onChange={(e) => setGender(e.target.value)} className="ui-input">
                  <option value="">Select gender</option>
                  <option value="MALE">Male</option>
                  <option value="FEMALE">Female</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>

              <div>
                <label className="ui-label">Age</label>
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={age}
                  onChange={(e) => setAge(e.target.value)}
                  placeholder="Age in years"
                  className="ui-input"
                />
              </div>

              <div>
                <label className="ui-label">Email (Optional)</label>
                <div className="relative">
                  <Mail className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="patient@example.com"
                    className="ui-input pl-8"
                  />
                </div>
              </div>

              <div>
                <label className="ui-label">Address (Optional)</label>
                <input
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="City / Area"
                  className="ui-input"
                />
              </div>
            </div>
          </div>

          {/* Step 2: Doctor, Date & District-App Style Slot Grid */}
          <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <Calendar className="w-4 h-4 text-emerald-600" />
                2. Choose Doctor, Date &amp; Time Slot
              </h2>
              <div className="flex items-center gap-3 text-[11px] font-semibold">
                <span className="inline-flex items-center gap-1.5 text-emerald-700">
                  <span className="w-3 h-3 rounded bg-emerald-500 inline-block" /> Available
                </span>
                <span className="inline-flex items-center gap-1.5 text-slate-400">
                  <span className="w-3 h-3 rounded bg-slate-200 border border-slate-300 inline-block" /> Booked
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="ui-label">Select Doctor</label>
                <select
                  value={selectedDoctorId}
                  onChange={(e) => setSelectedDoctorId(e.target.value)}
                  className="ui-input"
                >
                  {doctors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({d.specialty})
                      {clinic?.show_doctor_fee &&
                      d.show_fee_to_patient !== false &&
                      d.consultation_fee !== null &&
                      d.consultation_fee !== undefined
                        ? ` — ₹${d.consultation_fee}`
                        : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="ui-label">Appointment Date</label>
                <input
                  type="date"
                  min={getTodayLocal()}
                  value={selectedDate}
                  onChange={(e) => setSelectedDate(e.target.value)}
                  className="ui-input"
                />
              </div>
            </div>

            {slotsLoading ? (
              <div className="py-6 text-center text-xs text-slate-400">Loading time slots...</div>
            ) : slotsMessage ? (
              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 font-medium">
                {slotsMessage}
              </div>
            ) : (
              <div className="space-y-4">
                {morningSlots.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Sun className="w-3.5 h-3.5 text-amber-500" /> Morning Slots
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                      {morningSlots.map((slot) => {
                        const isSelected = selectedSlot === slot.time_slot;
                        return (
                          <button
                            key={slot.time_slot}
                            type="button"
                            disabled={!slot.is_available}
                            onClick={() => setSelectedSlot(slot.time_slot)}
                            title={
                              slot.is_booked
                                ? 'Already booked'
                                : !slot.is_available
                                  ? 'Unavailable'
                                  : 'Click to select'
                            }
                            className={`py-2 px-1.5 rounded-lg text-[11px] font-bold border transition ${!slot.is_available
                              ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed line-through'
                              : isSelected
                                ? 'bg-emerald-600 border-emerald-700 text-white shadow-sm ring-2 ring-emerald-400/50'
                                : 'bg-emerald-50 border-emerald-400 text-emerald-800 hover:bg-emerald-100 cursor-pointer'
                              }`}
                          >
                            {slot.time_slot}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {eveningSlots.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                      <Moon className="w-3.5 h-3.5 text-indigo-500" /> Evening Slots
                    </div>
                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2">
                      {eveningSlots.map((slot) => {
                        const isSelected = selectedSlot === slot.time_slot;
                        return (
                          <button
                            key={slot.time_slot}
                            type="button"
                            disabled={!slot.is_available}
                            onClick={() => setSelectedSlot(slot.time_slot)}
                            title={
                              slot.is_booked
                                ? 'Already booked'
                                : !slot.is_available
                                  ? 'Unavailable'
                                  : 'Click to select'
                            }
                            className={`py-2 px-1.5 rounded-lg text-[11px] font-bold border transition ${!slot.is_available
                              ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed line-through'
                              : isSelected
                                ? 'bg-emerald-600 border-emerald-700 text-white shadow-sm ring-2 ring-emerald-400/50'
                                : 'bg-emerald-50 border-emerald-400 text-emerald-800 hover:bg-emerald-100 cursor-pointer'
                              }`}
                          >
                            {slot.time_slot}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="ui-label">Reason / Notes (Optional)</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Briefly describe visit reason"
                className="ui-input"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || !selectedSlot || existingDayBookings.length > 0}
            className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-sm shadow-md transition flex items-center justify-center gap-2"
          >
            <Clock className="w-4 h-4" />
            <span>
              {existingDayBookings.length > 0
                ? 'Already Booked for Selected Date'
                : submitting
                  ? 'Confirming Appointment...'
                  : selectedSlot
                    ? `Confirm Appointment (${selectedSlot})`
                    : 'Select a Green Slot to Confirm'}
            </span>
          </button>
        </form>
      </div>
    </div>
  );
};
