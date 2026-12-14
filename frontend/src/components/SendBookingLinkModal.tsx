import React, { useState, useEffect } from 'react';
import { X, Link2, Copy, Check, MessageCircle, Send, ExternalLink } from 'lucide-react';
import { generatePatientBookingLink } from '../api/client';
import { Doctor } from '../types';

interface SendBookingLinkModalProps {
  isOpen: boolean;
  onClose: () => void;
  doctors?: Doctor[];
  initialDoctorId?: string;
  initialDate?: string;
  initialPhone?: string;
  initialPatientName?: string;
}

export const SendBookingLinkModal: React.FC<SendBookingLinkModalProps> = ({
  isOpen,
  onClose,
  doctors = [],
  initialDoctorId = '',
  initialDate = '',
  initialPhone = '',
  initialPatientName = '',
}) => {
  const [doctorId, setDoctorId] = useState(initialDoctorId);
  const [date, setDate] = useState(initialDate);
  const [phone, setPhone] = useState(initialPhone);
  const [patientName, setPatientName] = useState(initialPatientName);
  const [bookingUrl, setBookingUrl] = useState('');
  const [waShareUrl, setWaShareUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [sendingWa, setSendingWa] = useState(false);
  const [copied, setCopied] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (isOpen) {
      setDoctorId(initialDoctorId);
      setDate(initialDate);
      setPhone(initialPhone);
      setPatientName(initialPatientName);
      setBookingUrl('');
      setWaShareUrl('');
      setStatusMsg('');
      setErrorMsg('');
    }
  }, [isOpen, initialDoctorId, initialDate, initialPhone, initialPatientName]);

  const handleGenerate = async (sendWhatsapp = false) => {
    setErrorMsg('');
    setStatusMsg('');
    if (sendWhatsapp) setSendingWa(true);
    else setLoading(true);

    try {
      const res = await generatePatientBookingLink({
        doctor_id: doctorId || undefined,
        appointment_date: date || undefined,
        mobile_number: phone.trim() || undefined,
        patient_name: patientName.trim() || undefined,
        send_whatsapp: sendWhatsapp,
      });
      setBookingUrl(res.booking_url);
      setWaShareUrl(res.whatsapp_share_url);
      if (sendWhatsapp) {
        if (res.whatsapp_sent) {
          setStatusMsg('Booking link sent directly to patient on WhatsApp!');
        } else {
          setStatusMsg(
            res.whatsapp_error || 'Link generated! Click "Open in WhatsApp" below to send it.'
          );
        }
      } else {
        setStatusMsg('Booking link generated! Copy or send it to the patient on WhatsApp.');
      }
    } catch (err: any) {
      setErrorMsg(err?.response?.data?.detail || 'Failed to generate booking link.');
    } finally {
      setLoading(false);
      setSendingWa(false);
    }
  };

  useEffect(() => {
    if (isOpen && !bookingUrl) {
      handleGenerate(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full p-5 space-y-4">
        <div className="flex items-center justify-between pb-2 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <Link2 className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">Send Patient Self-Booking Link</h3>
              <p className="text-[11px] text-slate-500">
                Patient opens link, auto-prefills if registered, and picks a green slot.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="ui-label">Patient Mobile (for WhatsApp)</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="e.g. 9876543210"
              className="ui-input font-mono"
            />
          </div>
          <div>
            <label className="ui-label">Patient Name (Optional)</label>
            <input
              type="text"
              value={patientName}
              onChange={(e) => setPatientName(e.target.value)}
              placeholder="Optional greeting name"
              className="ui-input"
            />
          </div>
          {doctors.length > 0 && (
            <div>
              <label className="ui-label">Pre-select Doctor (Optional)</label>
              <select value={doctorId} onChange={(e) => setDoctorId(e.target.value)} className="ui-input">
                <option value="">Any Doctor</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          <div>
            <label className="ui-label">Pre-select Date (Optional)</label>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="ui-input" />
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => handleGenerate(false)}
            className="ui-btn-secondary"
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>{loading ? 'Generating...' : 'Refresh Link'}</span>
          </button>
          <button
            type="button"
            disabled={sendingWa || !phone.trim()}
            onClick={() => handleGenerate(true)}
            className="ui-btn-primary bg-emerald-600 hover:bg-emerald-700"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{sendingWa ? 'Sending...' : 'Send via WhatsApp API'}</span>
          </button>
        </div>

        {errorMsg && (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-700 font-medium">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium">
            {statusMsg}
          </div>
        )}

        {bookingUrl && (
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <label className="text-[11px] font-bold text-slate-600 block">Generated Patient Link</label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={bookingUrl}
                className="ui-input font-mono text-[11px] bg-white"
              />
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard.writeText(bookingUrl);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                }}
                className="ui-btn-secondary shrink-0"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
            </div>

            <div className="flex items-center gap-2 pt-1">
              {waShareUrl && (
                <a
                  href={waShareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ui-btn-secondary border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>Open in WhatsApp</span>
                </a>
              )}
              <a
                href={bookingUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ui-btn-secondary"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Preview Link</span>
              </a>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
