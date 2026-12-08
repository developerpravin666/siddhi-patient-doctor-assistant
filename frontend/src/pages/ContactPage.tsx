import React, { useState } from 'react';
import { Mail, Phone, Building2, User, MessageSquare, CheckCircle2, AlertCircle, Send } from 'lucide-react';
import { z } from 'zod';
import { MarketingLayout } from '../components/MarketingLayout';
import { submitEnquiryApi } from '../api/client';
import { clearOrValidateField } from '../utils/validation';

const enquirySchema = z.object({
  full_name: z.string().trim().min(2, 'Please enter your name').max(100),
  clinic_name: z.string().trim().max(120).optional().or(z.literal('')),
  email: z.string().trim().email('Please enter a valid email address').max(120),
  phone: z.string().trim().min(10, 'Phone number must be at least 10 digits').max(30),
  message: z.string().trim().min(5, 'Please enter your enquiry message').max(2000),
});

export const ContactPage: React.FC = () => {
  const [fullName, setFullName] = useState('');
  const [clinicName, setClinicName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErrors({});
    setErrorMessage('');

    const validation = enquirySchema.safeParse({
      full_name: fullName,
      clinic_name: clinicName,
      email,
      phone,
      message,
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
      await submitEnquiryApi({
        full_name: fullName.trim(),
        clinic_name: clinicName.trim() || undefined,
        email: email.trim(),
        phone: phone.trim(),
        message: message.trim(),
      });
      setSubmitted(true);
      setFullName('');
      setClinicName('');
      setEmail('');
      setPhone('');
      setMessage('');
    } catch (err: any) {
      setErrorMessage(err.response?.data?.detail || 'Could not submit enquiry. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <MarketingLayout>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-12 grid grid-cols-1 md:grid-cols-5 gap-6">
        <div className="md:col-span-2 space-y-4">
          <span className="text-xs font-bold uppercase tracking-wider text-indigo-600">Contact Us</span>
          <h1 className="text-2xl font-extrabold text-slate-900">Get in Touch with DPS Software Solutions</h1>
          <p className="text-xs text-slate-600 leading-relaxed">
            Have questions about pricing, custom clinic integrations, or WhatsApp Business API onboarding? Send us an enquiry and our team will reach out promptly.
          </p>

          <div className="ui-card p-4 space-y-3 text-xs">
            <div className="flex items-center gap-2.5 text-slate-700">
              <Building2 className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>DPS Software Solutions</span>
            </div>
            <div className="flex items-center gap-2.5 text-slate-700">
              <Mail className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>support@dpssoftwaresolutions.com</span>
            </div>
            <div className="flex items-center gap-2.5 text-slate-700">
              <Phone className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Mon–Sat, 9:30 AM – 6:30 PM IST</span>
            </div>
          </div>
        </div>

        <div className="md:col-span-3 ui-card p-5 space-y-4">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-indigo-600" />
            Send an Enquiry
          </h2>

          {submitted && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Thank you! Your enquiry has been received. Our team will contact you shortly.</span>
            </div>
          )}

          {errorMessage && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="ui-label">Your Name <span className="text-rose-500">*</span></label>
                <div className="relative">
                  <User className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={fullName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFullName(val);
                      setFormErrors((prev) => clearOrValidateField(enquirySchema, 'full_name', val, prev));
                    }}
                    placeholder="Enter your name"
                    className={`ui-input pl-8 ${formErrors.full_name ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {formErrors.full_name && <p className="text-[11px] text-rose-600 mt-1">{formErrors.full_name}</p>}
              </div>

              <div>
                <label className="ui-label">Clinic / Organization</label>
                <div className="relative">
                  <Building2 className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={clinicName}
                    onChange={(e) => setClinicName(e.target.value)}
                    placeholder="Enter clinic name (optional)"
                    className="ui-input pl-8"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="ui-label">Email <span className="text-rose-500">*</span></label>
                <div className="relative">
                  <Mail className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => {
                      const val = e.target.value;
                      setEmail(val);
                      setFormErrors((prev) => clearOrValidateField(enquirySchema, 'email', val, prev));
                    }}
                    placeholder="Enter email address"
                    className={`ui-input pl-8 ${formErrors.email ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {formErrors.email && <p className="text-[11px] text-rose-600 mt-1">{formErrors.email}</p>}
              </div>

              <div>
                <label className="ui-label">Phone Number <span className="text-rose-500">*</span></label>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPhone(val);
                      setFormErrors((prev) => clearOrValidateField(enquirySchema, 'phone', val, prev));
                    }}
                    placeholder="Enter phone number"
                    className={`ui-input pl-8 ${formErrors.phone ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {formErrors.phone && <p className="text-[11px] text-rose-600 mt-1">{formErrors.phone}</p>}
              </div>
            </div>

            <div>
              <label className="ui-label">Enquiry Details <span className="text-rose-500">*</span></label>
              <textarea
                rows={4}
                value={message}
                onChange={(e) => {
                  const val = e.target.value;
                  setMessage(val);
                  setFormErrors((prev) => clearOrValidateField(enquirySchema, 'message', val, prev));
                }}
                placeholder="Tell us about your clinic requirements or questions..."
                className={`ui-textarea ${formErrors.message ? 'border-rose-400 bg-rose-50' : ''}`}
              />
              {formErrors.message && <p className="text-[11px] text-rose-600 mt-1">{formErrors.message}</p>}
            </div>

            <div className="flex justify-end">
              <button type="submit" disabled={loading} className="ui-btn-primary">
                <Send className="w-3.5 h-3.5" />
                <span>{loading ? 'Submitting...' : 'Submit Enquiry'}</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    </MarketingLayout>
  );
};
