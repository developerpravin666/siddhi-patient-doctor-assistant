import React, { useState, useEffect } from 'react';
import {
  Mail,
  Save,
  Send,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  EyeOff,
  ExternalLink,
  Copy,
  Check,
} from 'lucide-react';
import {
  getEmailSettings,
  updateEmailSettings,
  sendTestEmail,
  EmailTestResponse,
} from '../api/client';

export const EmailSettings: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [provider, setProvider] = useState<'NONE' | 'SMTP' | 'ETHEREAL'>('NONE');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState(587);
  const [smtpUser, setSmtpUser] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [smtpFromEmail, setSmtpFromEmail] = useState('');
  const [smtpUseTls, setSmtpUseTls] = useState(true);
  const [frontendBaseUrl, setFrontendBaseUrl] = useState('');
  const [configured, setConfigured] = useState(false);

  const [testEmail, setTestEmail] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<EmailTestResponse | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; type: 'success' | 'error' } | null>(null);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToast({ text, type });
    setTimeout(() => setToast(null), 4000);
  };

  const handleCopy = (val: string, field: string) => {
    navigator.clipboard.writeText(val);
    setCopiedField(field);
    setTimeout(() => setCopiedField(null), 2000);
  };

  useEffect(() => {
    const load = async () => {
      try {
        setLoading(true);
        const data = await getEmailSettings();
        setProvider((data.provider as 'NONE' | 'SMTP' | 'ETHEREAL') || 'NONE');
        setSmtpHost(data.smtp_host || '');
        setSmtpPort(data.smtp_port || 587);
        setSmtpUser(data.smtp_user || '');
        setSmtpPassword(data.smtp_password || '');
        setSmtpFromEmail(data.smtp_from_email || '');
        setSmtpUseTls(data.smtp_use_tls !== false);
        setFrontendBaseUrl(data.frontend_base_url || '');
        setConfigured(Boolean(data.configured));
      } catch (err: any) {
        showToast(err.response?.data?.detail || 'Failed to load email settings', 'error');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      const updated = await updateEmailSettings({
        provider,
        smtp_host: smtpHost.trim() || undefined,
        smtp_port: Number(smtpPort) || 587,
        smtp_user: smtpUser.trim() || undefined,
        smtp_password: smtpPassword,
        smtp_from_email: smtpFromEmail.trim() || undefined,
        smtp_use_tls: smtpUseTls,
        frontend_base_url: frontendBaseUrl.trim() || undefined,
        is_active: true,
      });
      setConfigured(Boolean(updated.configured));
      setSmtpPassword(updated.smtp_password || '');
      showToast('Email provider settings saved to database!');
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to save email settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async (useEthereal: boolean = false) => {
    if (!testEmail.trim() || !testEmail.includes('@')) {
      showToast('Enter a valid recipient email address to send a test email.', 'error');
      return;
    }
    try {
      setTesting(true);
      setTestResult(null);
      const res = await sendTestEmail({
        to_email: testEmail.trim(),
        use_ethereal: useEthereal,
      });
      setTestResult(res);
      showToast(res.message, res.ok ? 'success' : 'error');
    } catch (err: any) {
      showToast(err.response?.data?.detail || 'Failed to send test email', 'error');
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="bg-white rounded-2xl p-12 text-center border border-slate-200">
        <div className="animate-spin w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full mx-auto mb-3" />
        <p className="text-xs text-slate-500 font-semibold">Loading email settings...</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {toast && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="font-bold opacity-70 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 flex items-center gap-2">
            <Mail className="w-5 h-5 text-indigo-600" />
            Email Provider Settings
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Configure email delivery stored in the database for clinic onboarding, password resets, enquiries, and subscription updates.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border ${
            configured
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-amber-50 text-amber-800 border-amber-200'
          }`}
        >
          {configured ? <CheckCircle2 className="w-4 h-4 text-emerald-600" /> : <AlertCircle className="w-4 h-4 text-amber-600" />}
          <span>{configured ? `Active: ${provider}` : 'Not Configured'}</span>
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Settings Form */}
        <form onSubmit={handleSave} className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
          <div>
            <label className="ui-label">Active Email Provider</label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {[
                { key: 'SMTP', title: 'SMTP Server', desc: 'Gmail, Brevo, SES, custom' },
                { key: 'ETHEREAL', title: 'Ethereal (Free Test)', desc: 'Zero-signup test inbox' },
                { key: 'NONE', title: 'Disabled', desc: 'Log only (no send)' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setProvider(opt.key as 'NONE' | 'SMTP' | 'ETHEREAL')}
                  className={`p-3 rounded-xl border text-left transition ${
                    provider === opt.key
                      ? 'bg-indigo-50 border-indigo-400 text-indigo-900'
                      : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <p className="text-xs font-bold">{opt.title}</p>
                  <p className="text-[10px] text-slate-500 mt-0.5">{opt.desc}</p>
                </button>
              ))}
            </div>
          </div>

          {provider === 'SMTP' && (
            <div className="space-y-3 pt-2 border-t border-slate-100">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="ui-label">SMTP Host</label>
                  <input
                    type="text"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.gmail.com"
                    className="ui-input font-mono"
                  />
                </div>
                <div>
                  <label className="ui-label">SMTP Port</label>
                  <input
                    type="number"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(Number(e.target.value))}
                    placeholder="587"
                    className="ui-input font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="ui-label">SMTP Username</label>
                  <input
                    type="text"
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                    placeholder="your_email@gmail.com"
                    className="ui-input font-mono"
                  />
                </div>
                <div>
                  <label className="ui-label">SMTP Password / App Password</label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={smtpPassword}
                      onChange={(e) => setSmtpPassword(e.target.value)}
                      placeholder="16-char Gmail App Password"
                      className="ui-input font-mono pr-9"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="ui-label">From Email Address</label>
                  <input
                    type="email"
                    value={smtpFromEmail}
                    onChange={(e) => setSmtpFromEmail(e.target.value)}
                    placeholder="noreply@yourclinicapp.com"
                    className="ui-input font-mono"
                  />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={smtpUseTls}
                      onChange={(e) => setSmtpUseTls(e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <span>Use STARTTLS (Recommended for port 587)</span>
                  </label>
                </div>
              </div>
            </div>
          )}

          {provider === 'ETHEREAL' && (
            <div className="p-3.5 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-900">
              <p className="font-bold">Ethereal Free Testing Mode Active</p>
              <p className="mt-1 text-indigo-800">
                All onboarding, password reset, enquiry, and subscription emails will be sent to a free disposable SMTP inbox.
                Use the <strong>Test Email</strong> panel on the right to get the inbox link &amp; login credentials.
              </p>
            </div>
          )}

          <div className="pt-2 border-t border-slate-100">
            <label className="ui-label">Frontend Base URL (for login &amp; password reset links)</label>
            <input
              type="text"
              value={frontendBaseUrl}
              onChange={(e) => setFrontendBaseUrl(e.target.value)}
              placeholder="http://localhost:5173"
              className="ui-input font-mono"
            />
          </div>

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="h-9 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
              <span>{saving ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>
        </form>

        {/* Test Email Card */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3 h-fit">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <Send className="w-4 h-4 text-indigo-600" />
            Send Test Email
          </h2>
          <p className="text-[11px] text-slate-500">
            Verify your active database email settings, or run an instant free Ethereal test.
          </p>

          <div>
            <label className="ui-label">Recipient Email</label>
            <input
              type="email"
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder="you@example.com"
              className="ui-input text-xs"
            />
          </div>

          <button
            type="button"
            onClick={() => handleSendTest(false)}
            disabled={testing}
            className="w-full h-9 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
            <span>Test Active Provider</span>
          </button>

          <button
            type="button"
            onClick={() => handleSendTest(true)}
            disabled={testing}
            className="w-full h-9 px-3 rounded-xl border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <Mail className="w-3.5 h-3.5" />
            <span>Quick Test via Ethereal</span>
          </button>

          {testResult && (
            <div
              className={`p-3 rounded-xl border text-xs space-y-2 ${
                testResult.ok
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-700'
              }`}
            >
              <div className="flex items-start gap-1.5 font-bold">
                {testResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                )}
                <span>{testResult.message}</span>
              </div>

              {testResult.ethereal_inbox_url && (
                <div className="pt-2 border-t border-emerald-200 space-y-1.5 text-[11px]">
                  <a
                    href={testResult.ethereal_inbox_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-bold text-indigo-700 hover:underline"
                  >
                    Open Ethereal Inbox <ExternalLink className="w-3 h-3" />
                  </a>
                  {testResult.ethereal_user && (
                    <div className="flex items-center justify-between gap-2 bg-white/80 px-2 py-1 rounded border border-emerald-200">
                      <span className="font-mono truncate">{testResult.ethereal_user}</span>
                      <button type="button" onClick={() => handleCopy(testResult.ethereal_user || '', 'user')}>
                        {copiedField === 'user' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3 text-slate-500" />}
                      </button>
                    </div>
                  )}
                  {testResult.ethereal_password && (
                    <div className="flex items-center justify-between gap-2 bg-white/80 px-2 py-1 rounded border border-emerald-200">
                      <span className="font-mono truncate">{testResult.ethereal_password}</span>
                      <button type="button" onClick={() => handleCopy(testResult.ethereal_password || '', 'pass')}>
                        {copiedField === 'pass' ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3 text-slate-500" />}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
