import React, { useState, useEffect } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import {
  Building2,
  ArrowLeft,
  Database,
  Stethoscope,
  Phone,
  Mail,
  KeyRound,
  User,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  Copy,
  Check,
  Save,
  RotateCcw,
  Loader2
} from 'lucide-react';
import { z } from 'zod';
import { getTenant, createTenant, updateTenant, compareTenantDatabase, testPgConnection, TenantDbCompareResult } from '../api/client';
import { clearOrValidateField } from '../utils/validation';

const tenantCreateSchema = z.object({
  name: z.string().trim()
    .min(2, 'Clinic name must be at least 2 characters')
    .max(100, 'Clinic name cannot exceed 100 characters'),
  schema_name: z.string().trim()
    .min(3, 'Schema name must be at least 3 characters')
    .max(63, 'PostgreSQL schema name cannot exceed 63 characters')
    .regex(/^[a-z0-9_]+$/, 'Schema name can only contain lowercase letters, numbers, and underscores')
    .refine((val) => val.startsWith('clinic_') || val.startsWith('tenant_'), {
      message: 'Schema name must start with "clinic_" or "tenant_"',
    }),
  owner_name: z.string().trim()
    .min(2, 'Owner / Chief Doctor name must be at least 2 characters')
    .max(100, 'Owner name cannot exceed 100 characters')
    .optional()
    .or(z.literal('')),
  owner_phone: z.string().trim()
    .min(10, 'Contact phone must be at least 10 digits')
    .max(20, 'Contact phone cannot exceed 20 characters')
    .regex(/^[0-9+\s()-]+$/, 'Contact phone contains invalid characters')
    .optional()
    .or(z.literal('')),
  owner_email: z.string().trim()
    .email('Please enter a valid email address')
    .max(100, 'Email cannot exceed 100 characters')
    .optional()
    .or(z.literal('')),
  admin_password: z.string().trim()
    .min(6, 'Admin password must be at least 6 characters'),
  status: z.enum(['ACTIVE', 'SUSPENDED']).default('ACTIVE'),
});

const tenantEditSchema = z.object({
  name: z.string().trim()
    .min(2, 'Clinic name must be at least 2 characters')
    .max(100, 'Clinic name cannot exceed 100 characters'),
  owner_name: z.string().trim()
    .min(2, 'Owner / Chief Doctor name must be at least 2 characters')
    .max(100, 'Owner name cannot exceed 100 characters')
    .optional()
    .or(z.literal('')),
  owner_phone: z.string().trim()
    .min(10, 'Contact phone must be at least 10 digits')
    .max(20, 'Contact phone cannot exceed 20 characters')
    .regex(/^[0-9+\s()-]+$/, 'Contact phone contains invalid characters')
    .optional()
    .or(z.literal('')),
  owner_email: z.string().trim()
    .email('Please enter a valid email address')
    .max(100, 'Email cannot exceed 100 characters')
    .optional()
    .or(z.literal('')),
  status: z.enum(['ACTIVE', 'SUSPENDED']).default('ACTIVE'),
});

export const TenantForm: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const isEditMode = Boolean(id);
  const navigate = useNavigate();
  const [showSwitchModal, setShowSwitchModal] = useState(false);
  const [pendingFormData, setPendingFormData] = useState<any>(null);
  const [comparingDb, setComparingDb] = useState(false);
  const [compareResult, setCompareResult] = useState<TenantDbCompareResult | null>(null);
  const [compareError, setCompareError] = useState('');

  // Form Fields
  const [clinicName, setClinicName] = useState('');
  const [schemaName, setSchemaName] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [adminPassword, setAdminPassword] = useState('clinic123');
  const [status, setStatus] = useState<'ACTIVE' | 'SUSPENDED'>('ACTIVE');
  const [dbType, setDbType] = useState<'POSTGRESQL' | 'SQLITE'>('SQLITE');
  const [originalDbType, setOriginalDbType] = useState<'POSTGRESQL' | 'SQLITE'>('SQLITE');
  const [pgMode, setPgMode] = useState<'LOCAL' | 'CLOUD'>('LOCAL');
  const [pgConnectionUrl, setPgConnectionUrl] = useState('');
  const [originalPgConnectionUrl, setOriginalPgConnectionUrl] = useState('');
  const [testingPg, setTestingPg] = useState(false);
  const [pgTestResult, setPgTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [sqliteDbPath, setSqliteDbPath] = useState('');
  const [backupFrequency, setBackupFrequency] = useState<'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY'>('NONE');

  // UI States
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(isEditMode);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Success reveal card after onboarding
  const [onboardedResult, setOnboardedResult] = useState<{
    name: string;
    schema: string;
    username: string;
    password: string;
  } | null>(null);

  // Fetch existing tenant if editing
  useEffect(() => {
    if (isEditMode && id) {
      const fetchTenant = async () => {
        try {
          setLoading(true);
          const data = await getTenant(id);
          setClinicName(data.name);
          setSchemaName(data.schema_name);
          setOwnerName(data.owner_name || '');
          setOwnerPhone(data.owner_phone || '');
          setOwnerEmail(data.owner_email || '');
          setStatus((data.status as 'ACTIVE' | 'SUSPENDED') || 'ACTIVE');
          const loadedDb = (data.db_type as 'POSTGRESQL' | 'SQLITE') || 'SQLITE';
          setDbType(loadedDb);
          setOriginalDbType(loadedDb);
          setPgMode((data.pg_mode as 'LOCAL' | 'CLOUD') || 'LOCAL');
          setPgConnectionUrl(data.pg_connection_url || '');
          setOriginalPgConnectionUrl(data.pg_connection_url || '');
          setSqliteDbPath(data.sqlite_db_path || '');
          setBackupFrequency((data.backup_frequency as 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY') || 'NONE');
        } catch (err: any) {
          setErrorMessage(err.response?.data?.detail || 'Failed to load clinic tenant');
        } finally {
          setLoading(false);
        }
      };
      fetchTenant();
    }
  }, [isEditMode, id]);

  // Handle auto-slug for schema name and admin username on create mode
  const handleClinicNameChange = (name: string) => {
    setClinicName(name);
    if (fieldErrors.name) {
      setFieldErrors((prev) => ({ ...prev, name: '' }));
    }

    if (!isEditMode) {
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '_')
        .replace(/_+/g, '_')
        .slice(0, 50);

      const generatedSchema = slug ? `clinic_${slug}` : '';
      setSchemaName(generatedSchema);
    }
  };

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage('');
    setFieldErrors({});

    const formData = {
      name: clinicName.trim(),
      schema_name: schemaName.trim(),
      owner_name: ownerName.trim() || undefined,
      owner_phone: ownerPhone.trim() || undefined,
      owner_email: ownerEmail.trim() || undefined,
      admin_password: adminPassword.trim(),
      status,
    };

    // Zod validation
    const schema = isEditMode ? tenantEditSchema : tenantCreateSchema;
    const result = schema.safeParse(formData);

    if (!result.success) {
      const errors: Record<string, string> = {};
      result.error.issues.forEach((err) => {
        const field = err.path[0] as string;
        if (!errors[field]) {
          errors[field] = err.message;
        }
      });
      setFieldErrors(errors);
      return;
    }

    const pgUrlChanged =
      dbType === 'POSTGRESQL' &&
      pgConnectionUrl.trim() !== originalPgConnectionUrl &&
      !pgConnectionUrl.includes('******');

    if (isEditMode && id && (dbType !== originalDbType || pgUrlChanged)) {
      setPendingFormData(formData);
      setCompareResult(null);
      setCompareError('');
      setComparingDb(true);
      setShowSwitchModal(true);
      try {
        const cmp = await compareTenantDatabase(
          id,
          dbType,
          dbType === 'SQLITE' ? (sqliteDbPath.trim() || undefined) : undefined,
          dbType === 'POSTGRESQL' ? (pgConnectionUrl.trim() || undefined) : undefined
        );
        setCompareResult(cmp);
      } catch (err: any) {
        setCompareError(err.response?.data?.detail || 'Could not compare databases before switching.');
      } finally {
        setComparingDb(false);
      }
      return;
    }

    await executeSave(formData, false);
  };

  const handleTestPgConnection = async () => {
    const trimmed = pgConnectionUrl.trim();
    if (!trimmed) {
      setPgTestResult({ ok: false, message: 'Enter a PostgreSQL connection string to test.' });
      return;
    }
    if (trimmed.includes('******')) {
      setPgTestResult({ ok: false, message: 'Re-enter the full connection string (with password) to test.' });
      return;
    }
    setTestingPg(true);
    setPgTestResult(null);
    try {
      const res = await testPgConnection(trimmed);
      setPgTestResult({ ok: res.ok, message: res.message });
    } catch (err: any) {
      setPgTestResult({
        ok: false,
        message: err.response?.data?.detail || 'Connection test failed.',
      });
    } finally {
      setTestingPg(false);
    }
  };

  const executeSave = async (formData: any, shouldMigrateData: boolean) => {
    setShowSwitchModal(false);
    setPendingFormData(null);
    try {
      if (isEditMode && id) {
        setSaving(true);
        await updateTenant(id, {
          name: formData.name,
          owner_name: formData.owner_name,
          owner_phone: formData.owner_phone,
          owner_email: formData.owner_email,
          status: formData.status,
          db_type: dbType,
          pg_mode: dbType === 'POSTGRESQL' ? pgMode : undefined,
          pg_connection_url: dbType === 'POSTGRESQL' ? pgConnectionUrl.trim() : undefined,
          sqlite_db_path: dbType === 'SQLITE' ? (sqliteDbPath.trim() || undefined) : undefined,
          migrate_data: shouldMigrateData,
          backup_frequency: backupFrequency,
        });
        navigate('/tenants');
      } else {
        setSaving(true);
        const created = await createTenant({
          name: formData.name,
          schema_name: formData.schema_name || undefined,
          owner_name: formData.owner_name,
          owner_phone: formData.owner_phone,
          owner_email: formData.owner_email,
          admin_password: formData.admin_password,
          status: formData.status,
          db_type: dbType,
          pg_mode: dbType === 'POSTGRESQL' ? pgMode : undefined,
          pg_connection_url: dbType === 'POSTGRESQL' ? (pgConnectionUrl.trim() || undefined) : undefined,
          sqlite_db_path: dbType === 'SQLITE' ? (sqliteDbPath.trim() || undefined) : undefined,
          backup_frequency: backupFrequency,
        });

        const derivedUsername = formData.owner_email && formData.owner_email.includes('@')
          ? formData.owner_email.split('@')[0].toLowerCase()
          : `${created.schema_name.replace(/^clinic_/, '')}_admin`;

        // Reveal provisioned credentials card
        setOnboardedResult({
          name: created.name,
          schema: created.schema_name,
          username: derivedUsername,
          password: formData.admin_password,
        });
      }
    } catch (err: any) {
      setErrorMessage(err.response?.data?.detail || 'Failed to provision clinic tenant schema');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[300px]">
        <div className="text-slate-400 text-sm font-semibold flex items-center gap-2">
          <div className="w-5 h-5 border-2 border-purple-600 border-t-transparent rounded-full animate-spin" />
          <span>Loading clinic tenant profile...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full space-y-3.5">
      {/* Header Bar */}
      <div className="flex items-center justify-between gap-3 pb-2.5 border-b border-slate-200">
        <div className="flex items-center gap-2.5">
          <Link
            to="/tenants"
            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg transition"
            title="Back to Clinics"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <span className="p-1.5 bg-purple-50 text-purple-600 rounded-lg">
                <Building2 className="w-4 h-4" />
              </span>
              <h1 className="text-lg font-bold text-slate-900">
                {isEditMode ? 'Edit Clinic Profile' : 'Add New Clinic'}
              </h1>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {isEditMode
                ? 'Update clinic contact, owner details, and account status.'
                : 'Create a new clinic account with its own isolated workspace.'}
            </p>
          </div>
        </div>

        <Link to="/tenants" className="ui-btn-secondary">
          Cancel
        </Link>
      </div>

      {/* Success Reveal Card (Post-Onboarding) */}
      {onboardedResult ? (
        <div className="ui-card border-emerald-200 space-y-4 animate-in fade-in">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-emerald-100 flex items-center justify-center text-emerald-600 shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 uppercase tracking-wider">
                Setup Complete
              </span>
              <h2 className="text-base font-bold text-slate-900 mt-0.5">
                Clinic Created Successfully
              </h2>
              <p className="text-xs text-slate-500">
                The clinic workspace is ready for use.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs">
            <div>
              <span className="text-slate-400 font-semibold block text-[11px]">Clinic Name</span>
              <span className="text-slate-900 font-bold">{onboardedResult.name}</span>
            </div>
            <div>
              <span className="text-slate-400 font-semibold block text-[11px]">Workspace ID</span>
              <span className="font-mono text-purple-700 bg-purple-50 px-2 py-0.5 rounded border border-purple-200 font-bold">
                {onboardedResult.schema}
              </span>
            </div>
          </div>

          {/* Credentials Box */}
          <div className="p-3.5 rounded-lg bg-purple-50/70 border border-purple-200 space-y-2.5">
            <div className="flex items-center gap-2 text-purple-900 font-bold text-xs">
              <KeyRound className="w-4 h-4 text-purple-600" />
              <span>Initial Clinic Admin Login Credentials:</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-white border border-purple-100">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Username</span>
                  <span className="font-mono font-bold text-slate-900">{onboardedResult.username}</span>
                </div>
                <button
                  onClick={() => copyToClipboard(onboardedResult.username, 'uname')}
                  className="p-1 rounded-md text-slate-400 hover:text-purple-600 hover:bg-purple-50 transition"
                  title="Copy username"
                >
                  {copiedKey === 'uname' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>

              <div className="flex items-center justify-between px-3 py-2 rounded-lg bg-white border border-purple-100">
                <div>
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider block">Password</span>
                  <span className="font-mono font-bold text-slate-900">{onboardedResult.password}</span>
                </div>
                <button
                  onClick={() => copyToClipboard(onboardedResult.password, 'pwd')}
                  className="p-1 rounded-md text-slate-400 hover:text-purple-600 hover:bg-purple-50 transition"
                  title="Copy password"
                >
                  {copiedKey === 'pwd' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>

            <p className="text-[11px] text-purple-700">
              Share these credentials securely with the Clinic Doctor or Front Desk Admin.
            </p>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              onClick={() => {
                setOnboardedResult(null);
                setClinicName('');
                setSchemaName('');
                setOwnerName('');
                setOwnerPhone('');
                setOwnerEmail('');
                setAdminPassword('clinic123');
              }}
              className="ui-btn-secondary"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Add Another Clinic</span>
            </button>

            <button
              onClick={() => navigate('/tenants')}
              className="ui-btn-primary bg-purple-600 hover:bg-purple-700"
            >
              Back to Clinics
            </button>
          </div>
        </div>
      ) : (
        /* Form Card */
        <form onSubmit={handleSubmit} className="space-y-3.5">
          {errorMessage && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2 font-semibold">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {/* Section 1: Clinic & Schema Identity */}
          <div className="ui-card space-y-3">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <Building2 className="w-4 h-4 text-purple-600" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                Clinic Details
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="ui-label">
                  Clinic / Hospital Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  value={clinicName}
                  onChange={(e) => handleClinicNameChange(e.target.value)}
                  placeholder="Enter clinic or hospital name"
                  className={`ui-input ${fieldErrors.name ? 'border-rose-400 bg-rose-50' : ''}`}
                />
                {fieldErrors.name && (
                  <p className="text-[11px] text-rose-600 font-medium mt-1">{fieldErrors.name}</p>
                )}
              </div>

              <div>
                <label className="ui-label">
                  Workspace Slug <span className="text-rose-500">*</span>
                </label>
                <div className="relative">
                  <Database className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    disabled={isEditMode}
                    value={schemaName}
                    onChange={(e) => {
                      const val = e.target.value.toLowerCase();
                      setSchemaName(val);
                      setFieldErrors((prev) => clearOrValidateField(tenantCreateSchema, 'schema_name', val.trim(), prev));
                    }}
                    placeholder="clinic_your_clinic_name"
                    className={`ui-input pl-8 font-mono ${isEditMode ? 'bg-slate-100 text-slate-500 cursor-not-allowed' : fieldErrors.schema_name ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {fieldErrors.schema_name ? (
                  <p className="text-[11px] text-rose-600 font-medium mt-1">{fieldErrors.schema_name}</p>
                ) : (
                  <p className="text-[10px] text-slate-400 mt-1">
                    Must start with <code className="text-purple-600 font-bold">clinic_</code> or <code className="text-purple-600 font-bold">tenant_</code>
                  </p>
                )}
              </div>

              <div>
                <label className="ui-label">Account Status</label>
                <div className="flex items-center gap-2 h-8">
                  <button
                    type="button"
                    onClick={() => setStatus('ACTIVE')}
                    className={`h-8 px-3 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 border ${status === 'ACTIVE'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                  >
                    <CheckCircle2 className={`w-3.5 h-3.5 ${status === 'ACTIVE' ? 'text-emerald-600' : 'text-slate-400'}`} />
                    <span>ACTIVE</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatus('SUSPENDED')}
                    className={`h-8 px-3 rounded-lg text-xs font-semibold transition flex items-center gap-1.5 border ${status === 'SUSPENDED'
                        ? 'bg-rose-50 border-rose-300 text-rose-800'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                  >
                    <AlertCircle className={`w-3.5 h-3.5 ${status === 'SUSPENDED' ? 'text-rose-600' : 'text-slate-400'}`} />
                    <span>SUSPENDED</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Database Engine & Automated Excel Backup */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
              <div>
                <label className="ui-label">Database Engine</label>
                <select
                  value={dbType}
                  onChange={(e) => setDbType(e.target.value as 'POSTGRESQL' | 'SQLITE')}
                  className="ui-input"
                >
                  <option value="SQLITE">Local Database (SQLite - Default)</option>
                  <option value="POSTGRESQL">PostgreSQL (Local / Cloud)</option>
                </select>
              </div>

              {dbType === 'POSTGRESQL' && (
                <div>
                  <label className="ui-label">PostgreSQL Hosting</label>
                  <select
                    value={pgMode}
                    onChange={(e) => setPgMode(e.target.value as 'LOCAL' | 'CLOUD')}
                    className="ui-input"
                  >
                    <option value="LOCAL">Local PostgreSQL</option>
                    <option value="CLOUD">Cloud PostgreSQL (Neon / RDS / etc.)</option>
                  </select>
                </div>
              )}

              {dbType === 'SQLITE' && (
                <div>
                  <label className="ui-label">Local SQLite File Path (Optional)</label>
                  <input
                    type="text"
                    value={sqliteDbPath}
                    onChange={(e) => setSqliteDbPath(e.target.value)}
                    placeholder={`data/tenants/${schemaName || 'clinic_name'}.db`}
                    className="ui-input font-mono"
                  />
                </div>
              )}

              <div>
                <label className="ui-label">Excel Backup Schedule (.xlsx)</label>
                <select
                  value={backupFrequency}
                  onChange={(e) => setBackupFrequency(e.target.value as 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY')}
                  className="ui-input"
                >
                  <option value="NONE">Manual Only (Off)</option>
                  <option value="DAILY">Daily Backup</option>
                  <option value="WEEKLY">Weekly Backup</option>
                  <option value="MONTHLY">Monthly Backup</option>
                </select>
              </div>
            </div>

            {dbType === 'POSTGRESQL' && (
              <div className="space-y-1.5">
                <label className="ui-label">
                  PostgreSQL Connection String (Optional — leave blank to use default server `.env`)
                </label>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={pgConnectionUrl}
                    onChange={(e) => {
                      setPgConnectionUrl(e.target.value);
                      setPgTestResult(null);
                    }}
                    placeholder={
                      pgMode === 'CLOUD'
                        ? 'postgresql://user:password@ep-xxx.neon.tech/neondb?sslmode=require'
                        : 'postgresql://postgres:password@localhost:5432/clinic_db'
                    }
                    className="ui-input font-mono text-xs flex-1"
                  />
                  <button
                    type="button"
                    onClick={handleTestPgConnection}
                    disabled={testingPg}
                    className="h-9 px-3 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
                  >
                    {testingPg ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Testing...</span>
                      </>
                    ) : (
                      <>
                        <Database className="w-3.5 h-3.5" />
                        <span>Test Connection</span>
                      </>
                    )}
                  </button>
                </div>
                {pgTestResult && (
                  <p
                    className={`text-xs font-medium flex items-center gap-1.5 ${
                      pgTestResult.ok ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {pgTestResult.ok ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span>{pgTestResult.message}</span>
                  </p>
                )}
              </div>
            )}

            {isEditMode &&
              (dbType !== originalDbType ||
                (dbType === 'POSTGRESQL' &&
                  pgConnectionUrl.trim() !== originalPgConnectionUrl &&
                  !pgConnectionUrl.includes('******'))) && (
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
                <Database className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                <div>
                  <span className="font-bold block">
                    Database change pending ({originalDbType} &rarr; {dbType}
                    {dbType === 'POSTGRESQL' ? ` • ${pgMode}` : ''})
                  </span>
                  <span className="text-[11px] text-amber-800">
                    When you click Save Changes, you can choose to either <strong>Switch &amp; Sync Data</strong> (copy &amp; update all Clinics, Doctors, Patients, Appointments, and Users) or <strong>Switch Without Sync</strong>.
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Section 2: Owner & Chief Doctor Details */}
          <div className="ui-card space-y-3">
            <div className="flex items-center gap-2 pb-2 border-b border-slate-100">
              <Stethoscope className="w-4 h-4 text-emerald-600" />
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                2. Owner & Chief Doctor Details
              </h3>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="ui-label">Owner / Chief Doctor</label>
                <div className="relative">
                  <User className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={ownerName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setOwnerName(val);
                      setFieldErrors((prev) => clearOrValidateField(isEditMode ? tenantEditSchema : tenantCreateSchema, 'owner_name', val.trim() || undefined, prev));
                    }}
                    placeholder="Enter owner or chief doctor name"
                    className={`ui-input pl-8 ${fieldErrors.owner_name ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {fieldErrors.owner_name && (
                  <p className="text-[11px] text-rose-600 font-medium mt-1">{fieldErrors.owner_name}</p>
                )}
              </div>

              <div>
                <label className="ui-label">Contact Phone</label>
                <div className="relative">
                  <Phone className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={ownerPhone}
                    onChange={(e) => {
                      const val = e.target.value;
                      setOwnerPhone(val);
                      setFieldErrors((prev) => clearOrValidateField(isEditMode ? tenantEditSchema : tenantCreateSchema, 'owner_phone', val.trim() || undefined, prev));
                    }}
                    placeholder="Enter contact phone number"
                    className={`ui-input pl-8 ${fieldErrors.owner_phone ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {fieldErrors.owner_phone && (
                  <p className="text-[11px] text-rose-600 font-medium mt-1">{fieldErrors.owner_phone}</p>
                )}
              </div>

              <div>
                <label className="ui-label">Owner Email</label>
                <div className="relative">
                  <Mail className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input
                    type="email"
                    value={ownerEmail}
                    onChange={(e) => {
                      const val = e.target.value;
                      setOwnerEmail(val);
                      setFieldErrors((prev) => clearOrValidateField(isEditMode ? tenantEditSchema : tenantCreateSchema, 'owner_email', val.trim() || undefined, prev));
                    }}
                    placeholder="Enter owner email address"
                    className={`ui-input pl-8 ${fieldErrors.owner_email ? 'border-rose-400 bg-rose-50' : ''}`}
                  />
                </div>
                {fieldErrors.owner_email && (
                  <p className="text-[11px] text-rose-600 font-medium mt-1">{fieldErrors.owner_email}</p>
                )}
              </div>
            </div>
          </div>

          {/* Section 3: Initial Clinic Admin Account (Create mode only) */}
          {!isEditMode && (
            <div className="ui-card space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-purple-600" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                    3. Initial Clinic Admin Account
                  </h3>
                </div>
                <span className="text-[11px] text-slate-400">Receives full CLINIC_ADMIN rights</span>
              </div>

              <div className="grid grid-cols-1 gap-3">
                <div>
                  <label className="ui-label">
                    Admin Password <span className="text-rose-500">*</span>
                  </label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={adminPassword}
                      onChange={(e) => {
                        const val = e.target.value;
                        setAdminPassword(val);
                        setFieldErrors((prev) => clearOrValidateField(tenantCreateSchema, 'admin_password', val.trim(), prev));
                      }}
                      placeholder="Default: clinic123"
                      className={`ui-input pr-9 font-mono ${fieldErrors.admin_password ? 'border-rose-400 bg-rose-50' : ''}`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    >
                      {showPassword ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  {fieldErrors.admin_password && (
                    <p className="text-[11px] text-rose-600 font-medium mt-1">{fieldErrors.admin_password}</p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Form Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-1">
            <Link to="/tenants" className="ui-btn-secondary">
              Cancel
            </Link>

            <button
              type="submit"
              disabled={saving}
              className="ui-btn-primary bg-purple-600 hover:bg-purple-700"
            >
              {saving ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>Provisioning Schema...</span>
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5" />
                  <span>{isEditMode ? 'Save Changes' : 'Create Clinic'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {showSwitchModal && pendingFormData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl max-w-2xl w-full p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <Database className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Compare &amp; Switch Database ({originalDbType} → {dbType})
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Review the data differences between <span className="font-semibold">{originalDbType}</span> and{' '}
                  <span className="font-semibold">{dbType}</span> before choosing whether to sync or skip.
                </p>
              </div>
            </div>

            {comparingDb ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-slate-500 font-medium">
                <div className="w-4 h-4 border-2 border-purple-600 border-t-transparent rounded-full animate-spin" />
                <span>Comparing {originalDbType} and {dbType} tables...</span>
              </div>
            ) : compareError ? (
              <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-xs text-rose-800">
                {compareError}
              </div>
            ) : compareResult ? (
              <div className="space-y-3">
                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Table</th>
                        <th className="px-3 py-2 text-right">{compareResult.source_db}</th>
                        <th className="px-3 py-2 text-right">{compareResult.target_db}</th>
                        <th className="px-3 py-2 text-right text-emerald-700">New</th>
                        <th className="px-3 py-2 text-right text-amber-700">Updated</th>
                        <th className="px-3 py-2 text-right text-slate-500">Same</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(
                        [
                          ['clinics', 'Clinics'],
                          ['doctors', 'Doctors'],
                          ['patients', 'Patients'],
                          ['appointments', 'Appointments'],
                          ['users', 'Users'],
                        ] as const
                      ).map(([key, label]) => {
                        const row = compareResult.tables[key];
                        return (
                          <tr key={key} className="hover:bg-slate-50/70">
                            <td className="px-3 py-1.5 font-medium text-slate-800">{label}</td>
                            <td className="px-3 py-1.5 text-right font-mono">{row.source_count}</td>
                            <td className="px-3 py-1.5 text-right font-mono">{row.target_count}</td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold text-emerald-700">
                              {row.to_insert > 0 ? `+${row.to_insert}` : '0'}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono font-semibold text-amber-700">
                              {row.to_update}
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono text-slate-500">{row.unchanged}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {compareResult.sample_changes.length > 0 ? (
                  <div className="p-2.5 rounded-lg bg-amber-50/70 border border-amber-200 space-y-1">
                    <div className="text-[11px] font-bold text-amber-900">
                      Detected Changes ({compareResult.total_to_insert} new, {compareResult.total_to_update} updated):
                    </div>
                    <ul className="text-[11px] text-amber-800 space-y-0.5 max-h-28 overflow-y-auto list-disc list-inside">
                      {compareResult.sample_changes.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : (
                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-800 font-medium">
                    Both databases already have identical records (0 new, 0 updated).
                  </div>
                )}
              </div>
            ) : null}

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setShowSwitchModal(false);
                  setPendingFormData(null);
                  setCompareResult(null);
                }}
                className="ui-btn-secondary"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={comparingDb}
                onClick={() => executeSave(pendingFormData, false)}
                className="ui-btn-secondary border-amber-300 text-amber-800 hover:bg-amber-50 disabled:opacity-50"
              >
                Skip Sync &amp; Switch
              </button>
              <button
                type="button"
                disabled={comparingDb}
                onClick={() => executeSave(pendingFormData, true)}
                className="ui-btn-primary bg-purple-600 hover:bg-purple-700 disabled:opacity-50"
              >
                {compareResult && compareResult.total_changes > 0
                  ? `Sync ${compareResult.total_changes} Change${compareResult.total_changes === 1 ? '' : 's'} & Switch`
                  : 'Sync & Switch'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
