import React, { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft,
  Activity,
  HeartPulse,
  Pill,
  Plus,
  Trash2,
  Edit3,
  Save,
  Calendar,
  Stethoscope,
  AlertCircle,
  CheckCircle2,
  User,
  X,
} from 'lucide-react';
import {
  getPatient,
  getDoctors,
  getPatientVisits,
  createPatientVisit,
  updatePatientVisit,
  deletePatientVisit,
} from '../api/client';
import { Patient, Doctor, PatientVisit, MedicineItem } from '../types';
import { useConfirm } from '../context/ConfirmationContext';

const FREQUENCY_PRESETS = [
  '1-0-0 (Once Morning)',
  '0-0-1 (Once Night)',
  '1-0-1 (Twice Daily)',
  '1-1-1 (Thrice Daily)',
  '1-1-1-1 (Four Times Daily)',
  'SOS (As Needed)',
  'Once Weekly',
];

const TIMING_OPTIONS = ['After Food', 'Before Food', 'Empty Stomach', 'At Bedtime', 'With Water'];

const getTodayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const emptyMed = (): MedicineItem => ({
  medicine_name: '',
  dosage: '1 tablet',
  frequency: '1-0-1 (Twice Daily)',
  timing: 'After Food',
  duration_days: '5 days',
  instructions: '',
});

export const PatientHistoryPage: React.FC = () => {
  const { id: patientId = '' } = useParams<{ id: string }>();
  const confirm = useConfirm();

  const [patient, setPatient] = useState<Patient | null>(null);
  const [doctors, setDoctors] = useState<Doctor[]>([]);
  const [visits, setVisits] = useState<PatientVisit[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // Add / Edit Visit Form State
  const [showForm, setShowForm] = useState(true);
  const [editingVisitId, setEditingVisitId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const [visitDate, setVisitDate] = useState(getTodayStr());
  const [doctorId, setDoctorId] = useState('');
  const [chiefComplaint, setChiefComplaint] = useState('');
  const [diagnosis, setDiagnosis] = useState('');
  const [bp, setBp] = useState('');
  const [spo2, setSpo2] = useState('');
  const [pulseRate, setPulseRate] = useState('');
  const [temperature, setTemperature] = useState('');
  const [respiratoryRate, setRespiratoryRate] = useState('');
  const [bloodSugar, setBloodSugar] = useState('');
  const [heightCm, setHeightCm] = useState('');
  const [weightKg, setWeightKg] = useState('');
  const [clinicalNotes, setClinicalNotes] = useState('');
  const [followUpDate, setFollowUpDate] = useState('');
  const [medicines, setMedicines] = useState<MedicineItem[]>([emptyMed()]);

  const loadAll = useCallback(async () => {
    if (!patientId) return;
    setLoading(true);
    setError('');
    try {
      const [pt, docs, visitList] = await Promise.all([
        getPatient(patientId),
        getDoctors({ is_active: true }),
        getPatientVisits(patientId),
      ]);
      setPatient(pt);
      setDoctors(docs);
      setVisits(visitList);
      if (docs.length > 0 && !doctorId) setDoctorId(docs[0].id);
      if (pt.height_cm && !heightCm) setHeightCm(String(pt.height_cm));
      if (pt.weight_kg && !weightKg) setWeightKg(String(pt.weight_kg));
    } catch (err: any) {
      setError(err?.response?.data?.detail || 'Failed to load patient history.');
    } finally {
      setLoading(false);
    }
  }, [patientId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const resetForm = (pt?: Patient | null) => {
    setEditingVisitId(null);
    setVisitDate(getTodayStr());
    setChiefComplaint('');
    setDiagnosis('');
    setBp('');
    setSpo2('');
    setPulseRate('');
    setTemperature('');
    setRespiratoryRate('');
    setBloodSugar('');
    setHeightCm(pt?.height_cm !== null && pt?.height_cm !== undefined ? String(pt.height_cm) : '');
    setWeightKg(pt?.weight_kg !== null && pt?.weight_kg !== undefined ? String(pt.weight_kg) : '');
    setClinicalNotes('');
    setFollowUpDate('');
    setMedicines([emptyMed()]);
  };

  const handleEditVisit = (v: PatientVisit) => {
    setEditingVisitId(v.id);
    setVisitDate(v.visit_date);
    setDoctorId(v.doctor_id || '');
    setChiefComplaint(v.chief_complaint || '');
    setDiagnosis(v.diagnosis || '');
    setBp(v.bp || '');
    setSpo2(v.spo2 !== null && v.spo2 !== undefined ? String(v.spo2) : '');
    setPulseRate(v.pulse_rate !== null && v.pulse_rate !== undefined ? String(v.pulse_rate) : '');
    setTemperature(v.temperature !== null && v.temperature !== undefined ? String(v.temperature) : '');
    setRespiratoryRate(
      v.respiratory_rate !== null && v.respiratory_rate !== undefined ? String(v.respiratory_rate) : ''
    );
    setBloodSugar(v.blood_sugar || '');
    setHeightCm(v.height_cm !== null && v.height_cm !== undefined ? String(v.height_cm) : '');
    setWeightKg(v.weight_kg !== null && v.weight_kg !== undefined ? String(v.weight_kg) : '');
    setClinicalNotes(v.clinical_notes || '');
    setFollowUpDate(v.follow_up_date || '');
    setMedicines(v.medicines && v.medicines.length > 0 ? v.medicines : [emptyMed()]);
    setShowForm(true);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteVisit = async (visitId: string) => {
    const ok = await confirm({
      title: 'Delete Visit Record',
      message: 'Are you sure you want to delete this clinical visit record?',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      variant: 'danger',
    });
    if (!ok) return;
    try {
      await deletePatientVisit(patientId, visitId);
      setToast('Visit record deleted.');
      loadAll();
    } catch (err: any) {
      setError(err?.response?.data?.detail || 'Failed to delete visit.');
    }
  };

  const handleSaveVisit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setToast('');
    setSaving(true);

    const cleanMeds = medicines
      .filter((m) => m.medicine_name.trim().length > 0)
      .map((m) => ({
        medicine_name: m.medicine_name.trim(),
        dosage: m.dosage?.trim() || undefined,
        frequency: m.frequency.trim() || '1-0-1',
        timing: m.timing?.trim() || undefined,
        duration_days: m.duration_days?.trim() || undefined,
        instructions: m.instructions?.trim() || undefined,
      }));

    const selectedDoc = doctors.find((d) => d.id === doctorId);

    const payload = {
      doctor_id: doctorId || undefined,
      doctor_name: selectedDoc?.name || undefined,
      visit_date: visitDate,
      chief_complaint: chiefComplaint.trim() || undefined,
      diagnosis: diagnosis.trim() || undefined,
      bp: bp.trim() || undefined,
      spo2: spo2 ? parseInt(spo2, 10) : undefined,
      pulse_rate: pulseRate ? parseInt(pulseRate, 10) : undefined,
      temperature: temperature ? parseFloat(temperature) : undefined,
      respiratory_rate: respiratoryRate ? parseInt(respiratoryRate, 10) : undefined,
      blood_sugar: bloodSugar.trim() || undefined,
      height_cm: heightCm ? parseFloat(heightCm) : undefined,
      weight_kg: weightKg ? parseFloat(weightKg) : undefined,
      medicines: cleanMeds,
      clinical_notes: clinicalNotes.trim() || undefined,
      follow_up_date: followUpDate || undefined,
    };

    try {
      if (editingVisitId) {
        await updatePatientVisit(patientId, editingVisitId, payload);
        setToast('Visit record updated successfully.');
      } else {
        await createPatientVisit(patientId, payload);
        setToast('Visit record added to patient history.');
      }
      resetForm(patient);
      await loadAll();
    } catch (err: any) {
      setError(err?.response?.data?.detail || 'Failed to save visit record.');
    } finally {
      setSaving(false);
    }
  };

  const updateMedicineRow = (idx: number, field: keyof MedicineItem, val: string) => {
    setMedicines((prev) => prev.map((m, i) => (i === idx ? { ...m, [field]: val } : m)));
  };

  if (loading) {
    return (
      <div className="p-12 text-center text-slate-500 text-sm">
        <HeartPulse className="w-8 h-8 animate-pulse mx-auto mb-2 text-indigo-600" />
        Loading patient clinical history...
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200 shadow-xs">
        <div className="flex items-center gap-3">
          <Link to="/patients" className="p-2 rounded-xl hover:bg-slate-100 text-slate-600">
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <h1 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <HeartPulse className="w-4 h-4 text-rose-600" />
              <span>Patient Clinical History &amp; Prescriptions</span>
            </h1>
            {patient && (
              <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                <span className="font-bold text-slate-800 inline-flex items-center gap-1">
                  <User className="w-3 h-3" /> {patient.full_name}
                </span>
                <span>&bull; {patient.mobile_number}</span>
                {patient.age && <span>&bull; {patient.age} yrs</span>}
                {patient.gender && <span>&bull; {patient.gender}</span>}
                {patient.height_cm && <span>&bull; Ht: {patient.height_cm} cm</span>}
                {patient.weight_kg && <span>&bull; Wt: {patient.weight_kg} kg</span>}
              </p>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (showForm && editingVisitId) resetForm(patient);
            else setShowForm((v) => !v);
          }}
          className="ui-btn-primary"
        >
          {showForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          <span>{showForm ? 'Hide Visit Form' : 'Add Visit'}</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {toast && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {/* Add / Edit Visit Form */}
      {showForm && (
        <form onSubmit={handleSaveVisit} className="ui-card space-y-4">
          <div className="flex items-center justify-between pb-2 border-b border-slate-100">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <Activity className="w-4 h-4 text-indigo-600" />
              {editingVisitId ? 'Update Visit & Prescription' : 'Record New Visit, Vitals & Medicines'}
            </h2>
            {editingVisitId && (
              <button
                type="button"
                onClick={() => resetForm(patient)}
                className="text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Cancel Edit
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="ui-label">Visit Date *</label>
              <input
                type="date"
                required
                value={visitDate}
                onChange={(e) => setVisitDate(e.target.value)}
                className="ui-input"
              />
            </div>

            <div>
              <label className="ui-label">Consulting Doctor</label>
              <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)} className="ui-input">
                <option value="">Select Doctor</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.specialty})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="ui-label">Follow-up Date (Optional)</label>
              <input
                type="date"
                value={followUpDate}
                onChange={(e) => setFollowUpDate(e.target.value)}
                className="ui-input"
              />
            </div>
          </div>

          {/* Vitals Grid */}
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
              Patient Vitals
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div>
                <label className="ui-label">BP (mmHg)</label>
                <input
                  type="text"
                  placeholder="e.g. 120/80"
                  value={bp}
                  onChange={(e) => setBp(e.target.value)}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">SpO2 (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="e.g. 98"
                  value={spo2}
                  onChange={(e) => setSpo2(e.target.value)}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">Pulse (bpm)</label>
                <input
                  type="number"
                  min={0}
                  max={300}
                  placeholder="e.g. 74"
                  value={pulseRate}
                  onChange={(e) => setPulseRate(e.target.value)}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">Temp (°F)</label>
                <input
                  type="number"
                  step="0.1"
                  placeholder="e.g. 98.6"
                  value={temperature}
                  onChange={(e) => setTemperature(e.target.value)}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">Resp. Rate (/min)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  placeholder="e.g. 16"
                  value={respiratoryRate}
                  onChange={(e) => setRespiratoryRate(e.target.value)}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">Blood Sugar</label>
                <input
                  type="text"
                  placeholder="e.g. 110 mg/dL"
                  value={bloodSugar}
                  onChange={(e) => setBloodSugar(e.target.value)}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">Height (cm)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g. 170"
                  value={heightCm}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
                    const dotIdx = cleaned.indexOf('.');
                    setHeightCm(dotIdx !== -1 ? `${cleaned.slice(0, dotIdx + 1)}${cleaned.slice(dotIdx + 1, dotIdx + 3)}` : cleaned);
                  }}
                  className="ui-input font-mono"
                />
              </div>
              <div>
                <label className="ui-label">Weight (kg)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g. 68.5"
                  value={weightKg}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
                    const dotIdx = cleaned.indexOf('.');
                    setWeightKg(dotIdx !== -1 ? `${cleaned.slice(0, dotIdx + 1)}${cleaned.slice(dotIdx + 1, dotIdx + 3)}` : cleaned);
                  }}
                  className="ui-input font-mono"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="ui-label">Chief Complaint / Symptoms</label>
              <textarea
                rows={2}
                placeholder="e.g. Fever and cough since 2 days..."
                value={chiefComplaint}
                onChange={(e) => setChiefComplaint(e.target.value)}
                className="ui-textarea"
              />
            </div>
            <div>
              <label className="ui-label">Diagnosis / Assessment</label>
              <textarea
                rows={2}
                placeholder="e.g. Viral URTI..."
                value={diagnosis}
                onChange={(e) => setDiagnosis(e.target.value)}
                className="ui-textarea"
              />
            </div>
          </div>

          {/* Medicines & Frequency Builder */}
          <div className="p-3 rounded-xl bg-indigo-50/50 border border-indigo-200 space-y-2.5">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-900 flex items-center gap-1.5">
                <Pill className="w-3.5 h-3.5 text-indigo-600" />
                Prescribed Medicines &amp; Frequency
              </p>
              <button
                type="button"
                onClick={() => setMedicines((prev) => [...prev, emptyMed()])}
                className="px-2.5 py-1 rounded-lg bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 text-[11px] font-bold inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" /> Add Medicine
              </button>
            </div>

            <div className="space-y-2">
              {medicines.map((med, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 p-2.5 rounded-lg bg-white border border-indigo-100 items-end"
                >
                  <div className="sm:col-span-3">
                    <label className="ui-label">Medicine Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Paracetamol 500mg"
                      value={med.medicine_name}
                      onChange={(e) => updateMedicineRow(idx, 'medicine_name', e.target.value)}
                      className="ui-input"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="ui-label">Dosage</label>
                    <input
                      type="text"
                      placeholder="1 tab / 5 ml"
                      value={med.dosage || ''}
                      onChange={(e) => updateMedicineRow(idx, 'dosage', e.target.value)}
                      className="ui-input"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="ui-label">Frequency</label>
                    <select
                      value={med.frequency}
                      onChange={(e) => updateMedicineRow(idx, 'frequency', e.target.value)}
                      className="ui-input"
                    >
                      {FREQUENCY_PRESETS.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="ui-label">Timing</label>
                    <select
                      value={med.timing || 'After Food'}
                      onChange={(e) => updateMedicineRow(idx, 'timing', e.target.value)}
                      className="ui-input"
                    >
                      {TIMING_OPTIONS.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="sm:col-span-2 flex items-center gap-1.5">
                    <div className="flex-1">
                      <label className="ui-label">Duration</label>
                      <input
                        type="text"
                        placeholder="5 days"
                        value={med.duration_days || ''}
                        onChange={(e) => updateMedicineRow(idx, 'duration_days', e.target.value)}
                        className="ui-input"
                      />
                    </div>
                    {medicines.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setMedicines((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-2 rounded-lg text-rose-500 hover:bg-rose-50"
                        title="Remove medicine"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="ui-label">Doctor Clinical Notes / Advice</label>
            <textarea
              rows={2}
              placeholder="Rest, hydration, lab tests advised..."
              value={clinicalNotes}
              onChange={(e) => setClinicalNotes(e.target.value)}
              className="ui-textarea"
            />
          </div>

          <div className="flex justify-end">
            <button type="submit" disabled={saving} className="ui-btn-primary">
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : editingVisitId ? 'Update Visit Record' : 'Save Visit & Prescription'}</span>
            </button>
          </div>
        </form>
      )}

      {/* Visit History Timeline */}
      <div className="space-y-3">
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 px-1">
          Past Visits ({visits.length})
        </h2>

        {visits.length === 0 ? (
          <div className="ui-card text-center py-8 text-xs text-slate-400">
            No visit history recorded yet for this patient.
          </div>
        ) : (
          visits.map((v) => (
            <div key={v.id} className="ui-card space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-bold border border-indigo-200 inline-flex items-center gap-1">
                    <Calendar className="w-3 h-3" /> {v.visit_date}
                  </span>
                  {v.doctor_name && (
                    <span className="font-semibold text-slate-800 inline-flex items-center gap-1">
                      <Stethoscope className="w-3.5 h-3.5 text-emerald-600" /> {v.doctor_name}
                    </span>
                  )}
                  {v.follow_up_date && (
                    <span className="text-[11px] text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200">
                      Follow-up: {v.follow_up_date}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleEditVisit(v)}
                    className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50"
                    title="Edit visit"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteVisit(v.id)}
                    className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                    title="Delete visit"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Vitals Pills */}
              <div className="flex flex-wrap gap-1.5 text-[11px]">
                {v.bp && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">BP: <b>{v.bp}</b></span>}
                {v.spo2 !== null && v.spo2 !== undefined && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">SpO2: <b>{v.spo2}%</b></span>}
                {v.pulse_rate !== null && v.pulse_rate !== undefined && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">Pulse: <b>{v.pulse_rate} bpm</b></span>}
                {v.temperature !== null && v.temperature !== undefined && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">Temp: <b>{v.temperature}°F</b></span>}
                {v.respiratory_rate !== null && v.respiratory_rate !== undefined && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">RR: <b>{v.respiratory_rate}/min</b></span>}
                {v.blood_sugar && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">Sugar: <b>{v.blood_sugar}</b></span>}
                {v.height_cm !== null && v.height_cm !== undefined && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">Ht: <b>{v.height_cm} cm</b></span>}
                {v.weight_kg !== null && v.weight_kg !== undefined && <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono">Wt: <b>{v.weight_kg} kg</b></span>}
              </div>

              {(v.chief_complaint || v.diagnosis || v.clinical_notes) && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700">
                  {v.chief_complaint && (
                    <div>
                      <span className="font-bold text-slate-500">Complaint: </span>
                      {v.chief_complaint}
                    </div>
                  )}
                  {v.diagnosis && (
                    <div>
                      <span className="font-bold text-slate-500">Diagnosis: </span>
                      {v.diagnosis}
                    </div>
                  )}
                  {v.clinical_notes && (
                    <div className="sm:col-span-2">
                      <span className="font-bold text-slate-500">Notes: </span>
                      {v.clinical_notes}
                    </div>
                  )}
                </div>
              )}

              {v.medicines && v.medicines.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-1.5">Medicine</th>
                        <th className="px-3 py-1.5">Dosage</th>
                        <th className="px-3 py-1.5">Frequency</th>
                        <th className="px-3 py-1.5">Timing</th>
                        <th className="px-3 py-1.5">Duration</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {v.medicines.map((m, idx) => (
                        <tr key={idx}>
                          <td className="px-3 py-1.5 font-semibold text-slate-800">{m.medicine_name}</td>
                          <td className="px-3 py-1.5 text-slate-600">{m.dosage || '—'}</td>
                          <td className="px-3 py-1.5 text-indigo-700 font-semibold">{m.frequency}</td>
                          <td className="px-3 py-1.5 text-slate-600">{m.timing || '—'}</td>
                          <td className="px-3 py-1.5 text-slate-600">{m.duration_days || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
