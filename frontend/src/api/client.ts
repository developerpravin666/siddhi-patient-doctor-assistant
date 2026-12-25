import axios from 'axios';
import { Appointment, Doctor, Clinic, Patient, PatientVisit, MedicineItem, DashboardStats, AdminUser, Tenant, TenantBackupItem, ClinicSubscription, SubscriptionPlanConfig, BillingSummary, SubscriptionInvoice, AuditLog, Enquiry, WhatsAppConfig, Specialization, WebhookEvent } from '../types';
import { API_BASE_URL, getApiBaseUrl } from '../config';

export { API_BASE_URL, getApiBaseUrl };

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Attach Authorization Bearer token, active tenant override (for Super Admin context switching), and dynamic base URL
api.interceptors.request.use((config) => {
  const currentBase = getApiBaseUrl();
  if (currentBase) {
    config.baseURL = currentBase;
  }
  const token = localStorage.getItem('siddhi_auth_token');
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  // If Super Admin has selected a specific tenant clinic context, attach impersonation headers
  const activeTenantId = localStorage.getItem('siddhi_active_tenant_id');
  const activeTenantSchema = localStorage.getItem('siddhi_active_tenant_schema');
  if (activeTenantId && config.headers) {
    config.headers['X-Tenant-ID'] = activeTenantId;
  }
  if (activeTenantSchema && config.headers) {
    config.headers['X-Tenant-Schema'] = activeTenantSchema;
  }
  return config;
});

// Response interceptor to handle token expiry / 401 and subscription lockout / 403 errors
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error.response?.status;
    const url = error.config?.url || '';
    const detail = String(error.response?.data?.detail || '');

    if (status === 401 && !url.includes('/auth/login')) {
      localStorage.removeItem('siddhi_auth_token');
      localStorage.removeItem('siddhi_user');
      if (
        typeof window !== 'undefined' &&
        !['/login', '/forgot-password', '/reset-password'].includes(window.location.pathname)
      ) {
        window.location.href = '/login';
      }
    } else if (
      status === 403 &&
      !url.includes('/auth/login') &&
      detail.toLowerCase().includes('subscription') &&
      (detail.toLowerCase().includes('expired') || detail.toLowerCase().includes('inactive') || detail.toLowerCase().includes('suspended'))
    ) {
      localStorage.removeItem('siddhi_auth_token');
      localStorage.removeItem('siddhi_user');
      if (typeof window !== 'undefined' && window.location.pathname !== '/login') {
        window.location.href = `/login?sub_error=${encodeURIComponent(detail)}`;
      }
    }
    return Promise.reject(error);
  }
);

// -----------------------------------------------------------------------------
// Auth API
// -----------------------------------------------------------------------------
export const loginApi = async (username: string, password: string): Promise<{ access_token: string; user: AdminUser }> => {
  const res = await api.post('/api/v1/auth/login', { username, password });
  localStorage.setItem('siddhi_auth_token', res.data.access_token);
  localStorage.setItem('siddhi_user', JSON.stringify(res.data.user));
  return res.data;
};

export const getMe = async (): Promise<AdminUser> => {
  const res = await api.get('/api/v1/auth/me');
  return res.data;
};

export const updateMyProfileApi = async (data: { full_name?: string; password?: string }): Promise<AdminUser> => {
  const res = await api.put('/api/v1/auth/profile', data);
  if (res.data) {
    const existing = getStoredUser();
    if (existing) {
      const updated = { ...existing, full_name: res.data.full_name };
      localStorage.setItem('siddhi_user', JSON.stringify(updated));
    }
  }
  return res.data;
};

export const logoutApi = () => {
  localStorage.removeItem('siddhi_auth_token');
  localStorage.removeItem('siddhi_user');
  localStorage.removeItem('siddhi_active_tenant_id');
  localStorage.removeItem('siddhi_active_tenant_schema');
  localStorage.removeItem('siddhi_active_tenant_name');
};

export const forgotPasswordApi = async (username: string): Promise<{ status: string; message: string; reset_token?: string }> => {
  const res = await api.post('/api/v1/auth/forgot-password', { username });
  return res.data;
};

export const resetPasswordApi = async (token: string, new_password: string): Promise<{ status: string; message: string }> => {
  const res = await api.post('/api/v1/auth/reset-password', { token, new_password });
  return res.data;
};

export const changePasswordApi = async (current_password: string, new_password: string): Promise<{ status: string; message: string }> => {
  const res = await api.post('/api/v1/auth/change-password', { current_password, new_password });
  return res.data;
};

export const signupClinicApi = async (data: {
  clinic_name: string;
  owner_name: string;
  owner_email: string;
  owner_phone: string;
  password: string;
}): Promise<{ access_token: string; user: AdminUser }> => {
  const res = await api.post('/api/v1/auth/signup-clinic', data);
  localStorage.setItem('siddhi_auth_token', res.data.access_token);
  localStorage.setItem('siddhi_user', JSON.stringify(res.data.user));
  return res.data;
};

export const getActiveTenantId = (): string | null => {
  return localStorage.getItem('siddhi_active_tenant_id');
};

export const getActiveTenantSchema = (): string | null => {
  return localStorage.getItem('siddhi_active_tenant_schema');
};

export const getActiveTenantName = (): string | null => {
  return localStorage.getItem('siddhi_active_tenant_name');
};

export const setActiveTenant = (tenant: Tenant | null) => {
  if (tenant) {
    localStorage.setItem('siddhi_active_tenant_id', tenant.id);
    localStorage.setItem('siddhi_active_tenant_schema', tenant.schema_name);
    localStorage.setItem('siddhi_active_tenant_name', tenant.clinic_name || tenant.name);
  } else {
    localStorage.removeItem('siddhi_active_tenant_id');
    localStorage.removeItem('siddhi_active_tenant_schema');
    localStorage.removeItem('siddhi_active_tenant_name');
  }
};

export const getStoredUser = (): AdminUser | null => {
  const raw = localStorage.getItem('siddhi_user');
  if (raw) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  return null;
};

// -----------------------------------------------------------------------------
// Dashboard & Analytics
// -----------------------------------------------------------------------------
export const getDashboardStats = async (): Promise<DashboardStats> => {
  const res = await api.get('/api/v1/admin/stats');
  return res.data;
};

// Helper to wrap paginated response and attach server total from X-Total-Count header
export interface PaginatedList<T> extends Array<T> {
  total?: number;
}

const wrapPaginatedResponse = <T>(res: any): PaginatedList<T> => {
  const data = res.data;
  const headerTotal = res.headers?.['x-total-count'] || res.headers?.['X-Total-Count'];
  const total = headerTotal !== undefined ? parseInt(headerTotal, 10) : (Array.isArray(data) ? data.length : 0);
  if (Array.isArray(data)) {
    (data as any).total = isNaN(total) ? data.length : total;
  }
  return data;
};

// -----------------------------------------------------------------------------
// Tenant Management (SUPER_ADMIN)
// -----------------------------------------------------------------------------
export const getTenants = async (params?: {
  search?: string;
  status_filter?: string;
  sort_by?: string;
  sort_dir?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<Tenant>> => {
  const res = await api.get('/api/v1/admin/tenants', { params });
  return wrapPaginatedResponse<Tenant>(res);
};

export const getTenant = async (id: string): Promise<Tenant> => {
  const res = await api.get(`/api/v1/admin/tenants/${id}`);
  return res.data;
};

export const createTenant = async (data: {
  name: string;
  schema_name?: string;
  owner_name?: string;
  owner_phone?: string;
  owner_email?: string;
  admin_password?: string;
  status?: string;
  db_type?: 'POSTGRESQL' | 'SQLITE';
  pg_mode?: 'LOCAL' | 'CLOUD';
  pg_connection_url?: string;
  sqlite_db_path?: string;
  backup_frequency?: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
}): Promise<Tenant> => {
  const res = await api.post('/api/v1/admin/tenants', data);
  return res.data;
};

export interface TenantDbCompareTable {
  source_count: number;
  target_count: number;
  to_insert: number;
  to_update: number;
  unchanged: number;
  only_in_target: number;
}

export interface TenantDbCompareResult {
  source_db: string;
  target_db: string;
  target_location: string;
  target_exists: boolean;
  total_to_insert: number;
  total_to_update: number;
  total_changes: number;
  tables: Record<'clinics' | 'doctors' | 'patients' | 'appointments' | 'users', TenantDbCompareTable>;
  sample_changes: string[];
}

export const compareTenantDatabase = async (
  tenantId: string,
  targetDbType: 'POSTGRESQL' | 'SQLITE',
  sqliteDbPath?: string,
  pgConnectionUrl?: string
): Promise<TenantDbCompareResult> => {
  const res = await api.get(`/api/v1/admin/tenants/${tenantId}/db-compare`, {
    params: {
      target_db_type: targetDbType,
      sqlite_db_path: sqliteDbPath || undefined,
      pg_connection_url: pgConnectionUrl || undefined,
    },
  });
  return res.data;
};

export const testPgConnection = async (
  pgConnectionUrl: string
): Promise<{ ok: boolean; version?: string; message: string }> => {
  const res = await api.post('/api/v1/admin/tenants/test-pg-connection', {
    pg_connection_url: pgConnectionUrl,
  });
  return res.data;
};

export const updateTenant = async (
  id: string,
  data: {
    name?: string;
    owner_name?: string;
    owner_phone?: string;
    owner_email?: string;
    status?: string;
    db_type?: 'POSTGRESQL' | 'SQLITE';
    pg_mode?: 'LOCAL' | 'CLOUD';
    pg_connection_url?: string;
    sqlite_db_path?: string;
    migrate_data?: boolean;
    backup_frequency?: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  }
): Promise<Tenant> => {
  const res = await api.put(`/api/v1/admin/tenants/${id}`, data);
  return res.data;
};

export const downloadTenantExcelBackup = async (tenantId: string, fallbackName = 'backup'): Promise<void> => {
  const res = await api.get(`/api/v1/admin/tenants/${tenantId}/backup/download`, { responseType: 'blob' });
  const disposition = res.headers['content-disposition'] || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || `${fallbackName}_backup.xlsx`;
  const url = URL.createObjectURL(new Blob([res.data]));
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

export const runTenantBackup = async (tenantId: string): Promise<TenantBackupItem> => {
  const res = await api.post(`/api/v1/admin/tenants/${tenantId}/backup/run`);
  return res.data;
};

export const getTenantBackups = async (tenantId: string): Promise<TenantBackupItem[]> => {
  const res = await api.get(`/api/v1/admin/tenants/${tenantId}/backups`);
  return res.data;
};

export const downloadSavedTenantBackup = async (tenantId: string, filename: string): Promise<void> => {
  const res = await api.get(`/api/v1/admin/tenants/${tenantId}/backups/${encodeURIComponent(filename)}`, { responseType: 'blob' });
  const url = URL.createObjectURL(new Blob([res.data]));
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};

// -----------------------------------------------------------------------------
// User Management (SUPER_ADMIN & CLINIC_ADMIN)
// -----------------------------------------------------------------------------
export const getUsers = async (params?: {
  search?: string;
  role?: string;
  tenant_id?: string;
  sort_by?: string;
  sort_dir?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<AdminUser>> => {
  const res = await api.get('/api/v1/admin/users', { params });
  return wrapPaginatedResponse<AdminUser>(res);
};

export const getUser = async (id: string): Promise<AdminUser> => {
  const res = await api.get(`/api/v1/admin/users/${id}`);
  return res.data;
};

export const createUser = async (data: {
  username: string;
  password: string;
  full_name: string;
  role: string;
  tenant_id?: string;
  clinic_id?: string;
  permissions?: any;
}): Promise<AdminUser> => {
  const res = await api.post('/api/v1/admin/users', data);
  return res.data;
};

export const updateUser = async (id: string, data: Partial<AdminUser> & { password?: string; permissions?: any }): Promise<AdminUser> => {
  const res = await api.put(`/api/v1/admin/users/${id}`, data);
  return res.data;
};

export const deleteUser = async (id: string): Promise<void> => {
  await api.delete(`/api/v1/admin/users/${id}`);
};

// -----------------------------------------------------------------------------
// Appointments
// -----------------------------------------------------------------------------
export const getAppointments = async (params?: {
  date?: string;
  from_date?: string;
  to_date?: string;
  status?: string;
  search?: string;
  doctor_id?: string;
  sort_by?: string;
  sort_dir?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<Appointment>> => {
  const res = await api.get('/api/v1/appointments', { params });
  return wrapPaginatedResponse<Appointment>(res);
};

export const getAppointment = async (id: string): Promise<Appointment> => {
  const res = await api.get(`/api/v1/appointments/${id}`);
  return res.data;
};

export const getAvailableSlots = async (date: string, doctorId?: string): Promise<{ available_slots: string[]; date: string }> => {
  const params: Record<string, string> = { date };
  if (doctorId) params.doctor_id = doctorId;
  const res = await api.get('/api/v1/appointments/slots/available', { params });
  return res.data;
};

export const createAppointment = async (data: {
  patient_name: string;
  mobile_number: string;
  appointment_date: string;
  time_slot: string;
  clinic_id?: string;
  doctor_id?: string;
  notes?: string;
}): Promise<Appointment> => {
  const res = await api.post('/api/v1/appointments', data);
  return res.data;
};

export const updateAppointment = async (
  id: string,
  data: {
    patient_name?: string;
    mobile_number?: string;
    appointment_date?: string;
    time_slot?: string;
    doctor_id?: string;
    clinic_id?: string;
    status?: string;
    notes?: string;
  }
): Promise<Appointment> => {
  const res = await api.put(`/api/v1/appointments/${id}`, data);
  return res.data;
};

export const updateAppointmentStatus = async (
  id: string,
  data: { status: string; new_date?: string; new_time_slot?: string }
): Promise<Appointment> => {
  const res = await api.patch(`/api/v1/appointments/${id}/status`, data);
  return res.data;
};

// -----------------------------------------------------------------------------
// Doctors Management
// -----------------------------------------------------------------------------
export const getDoctors = async (params?: {
  search?: string;
  specialty?: string;
  is_active?: boolean;
  clinic_id?: string;
  sort_by?: string;
  sort_dir?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<Doctor>> => {
  const res = await api.get('/api/v1/admin/doctors', { params });
  return wrapPaginatedResponse<Doctor>(res);
};

export const getDoctor = async (id: string): Promise<Doctor> => {
  const res = await api.get(`/api/v1/admin/doctors/${id}`);
  return res.data;
};

export interface DoctorDuplicateMatch {
  id: string;
  name: string;
  specialty: string;
  clinic_id: string;
  is_active: boolean;
}

export const checkDoctorDuplicate = async (
  name: string,
  clinicId?: string,
  excludeId?: string
): Promise<{ exists: boolean; matches: DoctorDuplicateMatch[] }> => {
  const res = await api.get('/api/v1/admin/doctors/check-duplicate', {
    params: {
      name,
      clinic_id: clinicId || undefined,
      exclude_id: excludeId || undefined,
    },
  });
  return res.data;
};

export const createDoctor = async (data: {
  clinic_id?: string;
  name: string;
  specialty?: string;
  specialties?: string[];
  available_days?: string;
  morning_slots?: string;
  evening_slots?: string;
  slot_duration_minutes?: number;
  consultation_fee?: number | null;
  show_fee_to_patient?: boolean;
  is_active?: boolean;
  confirm_duplicate?: boolean;
}): Promise<Doctor> => {
  const res = await api.post('/api/v1/admin/doctors', data);
  return res.data;
};

export const updateDoctor = async (
  id: string,
  data: Partial<Doctor> & { specialties?: string[] }
): Promise<Doctor> => {
  const res = await api.put(`/api/v1/admin/doctors/${id}`, data);
  return res.data;
};

export const deleteDoctor = async (id: string): Promise<void> => {
  await api.delete(`/api/v1/admin/doctors/${id}`);
};

export const toggleDoctorStatus = async (id: string, is_active: boolean): Promise<Doctor> => {
  const res = await api.patch(`/api/v1/admin/doctors/${id}/status`, { is_active });
  return res.data;
};

// -----------------------------------------------------------------------------
// Clinics Management
// -----------------------------------------------------------------------------
export const getClinics = async (): Promise<Clinic[]> => {
  const res = await api.get('/api/v1/admin/clinics');
  return res.data;
};

export const updateClinic = async (id: string, data: Partial<Clinic>): Promise<Clinic> => {
  const res = await api.put(`/api/v1/admin/clinics/${id}`, data);
  return res.data;
};

// -----------------------------------------------------------------------------
// Patients Directory (Full CRUD & Status Toggle)
// -----------------------------------------------------------------------------
export const getPatients = async (params?: {
  search?: string;
  status_filter?: string;
  sort_by?: string;
  sort_dir?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<Patient>> => {
  const res = await api.get('/api/v1/admin/patients', { params });
  return wrapPaginatedResponse<Patient>(res);
};

export const getPatient = async (id: string): Promise<Patient> => {
  const res = await api.get(`/api/v1/admin/patients/${id}`);
  return res.data;
};

export const createPatient = async (data: Partial<Patient>): Promise<Patient> => {
  const res = await api.post('/api/v1/admin/patients', data);
  return res.data;
};

export const updatePatient = async (id: string, data: Partial<Patient>): Promise<Patient> => {
  const res = await api.put(`/api/v1/admin/patients/${id}`, data);
  return res.data;
};

export const togglePatientStatus = async (id: string, is_active: boolean): Promise<Patient> => {
  const res = await api.patch(`/api/v1/admin/patients/${id}/status`, { is_active });
  return res.data;
};

export const deletePatient = async (id: string): Promise<void> => {
  await api.delete(`/api/v1/admin/patients/${id}`);
};

export const getPatientVisits = async (patientId: string): Promise<PatientVisit[]> => {
  const res = await api.get(`/api/v1/admin/patients/${patientId}/visits`);
  return res.data;
};

export const createPatientVisit = async (
  patientId: string,
  data: {
    appointment_id?: string;
    doctor_id?: string;
    doctor_name?: string;
    visit_date: string;
    chief_complaint?: string;
    diagnosis?: string;
    bp?: string;
    spo2?: number;
    pulse_rate?: number;
    temperature?: number;
    respiratory_rate?: number;
    blood_sugar?: string;
    height_cm?: number;
    weight_kg?: number;
    medicines?: MedicineItem[];
    clinical_notes?: string;
    follow_up_date?: string;
  }
): Promise<PatientVisit> => {
  const res = await api.post(`/api/v1/admin/patients/${patientId}/visits`, data);
  return res.data;
};

export const updatePatientVisit = async (
  patientId: string,
  visitId: string,
  data: Partial<PatientVisit>
): Promise<PatientVisit> => {
  const res = await api.put(`/api/v1/admin/patients/${patientId}/visits/${visitId}`, data);
  return res.data;
};

export const deletePatientVisit = async (patientId: string, visitId: string): Promise<void> => {
  await api.delete(`/api/v1/admin/patients/${patientId}/visits/${visitId}`);
};

// -----------------------------------------------------------------------------
// Specializations Master Catalog
// -----------------------------------------------------------------------------
export const getSpecializations = async (params?: {
  search?: string;
  is_active?: boolean;
  sort_by?: string;
  sort_dir?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<Specialization>> => {
  const res = await api.get('/api/v1/admin/specializations', { params });
  return wrapPaginatedResponse<Specialization>(res);
};

export const getSpecialization = async (id: string): Promise<Specialization> => {
  const res = await api.get(`/api/v1/admin/specializations/${id}`);
  return res.data;
};

export const createSpecialization = async (data: {
  name: string;
  description?: string;
  is_active?: boolean;
}): Promise<Specialization> => {
  const res = await api.post('/api/v1/admin/specializations', data);
  return res.data;
};

export const updateSpecialization = async (
  id: string,
  data: { name?: string; description?: string; is_active?: boolean }
): Promise<Specialization> => {
  const res = await api.put(`/api/v1/admin/specializations/${id}`, data);
  return res.data;
};

export const toggleSpecializationStatus = async (id: string, is_active: boolean): Promise<Specialization> => {
  const res = await api.patch(`/api/v1/admin/specializations/${id}/status`, { is_active });
  return res.data;
};

export const deleteSpecialization = async (id: string): Promise<void> => {
  await api.delete(`/api/v1/admin/specializations/${id}`);
};

// -----------------------------------------------------------------------------
// WhatsApp API Configuration & Bot Settings
// -----------------------------------------------------------------------------
export const getWhatsAppConfig = async (tenantId?: string): Promise<WhatsAppConfig> => {
  const res = await api.get('/api/v1/admin/whatsapp/config', {
    params: tenantId ? { tenant_id: tenantId } : undefined,
  });
  return res.data;
};

export const updateWhatsAppConfig = async (data: Partial<WhatsAppConfig>): Promise<WhatsAppConfig> => {
  const res = await api.post('/api/v1/admin/whatsapp/config', data);
  return res.data;
};

export const testWhatsAppConnection = async (
  testMobileNumber: string,
  useTemplate: boolean = false,
  tenantId?: string
): Promise<{ status: string; message: string; is_live?: boolean }> => {
  const res = await api.post('/api/v1/admin/whatsapp/test', {
    test_mobile_number: testMobileNumber,
    use_template: useTemplate,
    tenant_id: tenantId || undefined,
  });
  return res.data;
};

export const subscribeWabaWebhook = async (tenantId?: string): Promise<{ success: boolean; error?: string; data?: any }> => {
  const res = await api.post('/api/v1/admin/whatsapp/subscribe-waba', null, {
    params: tenantId ? { tenant_id: tenantId } : undefined,
  });
  return res.data;
};

// -----------------------------------------------------------------------------
// WhatsApp Simulator
// -----------------------------------------------------------------------------
export const simulateWhatsAppMessage = async (data: {
  phone_number: string;
  message_text: string;
}): Promise<{ reply_text: string; session_state: any; tools_executed: string[] }> => {
  const res = await api.post('/webhook/simulate', data);
  return res.data;
};

export const resetWhatsAppSession = async (phoneNumber: string): Promise<void> => {
  await api.post('/webhook/reset-session', { phone_number: phoneNumber, message_text: '' });
};

// -----------------------------------------------------------------------------
// Webhook Events API (SUPER_ADMIN Only)
// -----------------------------------------------------------------------------
export const getWebhookEvents = async (params?: {
  search?: string;
  status?: string;
  event_type?: string;
  sort_by?: string;
  sort_dir?: 'asc' | 'desc';
  page?: number;
  page_size?: number;
}): Promise<{ events: WebhookEvent[]; total: number }> => {
  const res = await api.get('/api/v1/admin/webhook-events', { params });
  const rawTotal = res.headers['x-total-count'] || res.headers['X-Total-Count'];
  const total = rawTotal !== undefined && rawTotal !== null ? parseInt(rawTotal, 10) : res.data.length;
  return {
    events: res.data,
    total: isNaN(total) ? res.data.length : total,
  };
};

export const getWebhookEvent = async (id: string): Promise<WebhookEvent> => {
  const res = await api.get(`/api/v1/admin/webhook-events/${id}`);
  return res.data;
};

export const deleteWebhookEvent = async (id: string): Promise<void> => {
  await api.delete(`/api/v1/admin/webhook-events/${id}`);
};

export const purgeWebhookEvents = async (): Promise<void> => {
  await api.delete('/api/v1/admin/webhook-events');
};

export const retryWebhookEvent = async (
  id: string
): Promise<{ ok: boolean; id: string; message: string }> => {
  const res = await api.post(`/api/v1/admin/webhook-events/${id}/retry`);
  return res.data;
};

export const retryAllFailedWebhookEvents = async (): Promise<{
  total: number;
  succeeded: number;
  failed: number;
  results: { ok: boolean; id: string; message: string }[];
}> => {
  const res = await api.post('/api/v1/admin/webhook-events/retry-failed');
  return res.data;
};

// -----------------------------------------------------------------------------
// Subscriptions API (SUPER_ADMIN Only)
// -----------------------------------------------------------------------------
export const getSubscriptions = async (params?: {
  status_filter?: string;
  plan?: string;
  search?: string;
}): Promise<ClinicSubscription[]> => {
  const res = await api.get('/api/v1/admin/subscriptions', { params });
  return res.data;
};

export const updateSubscription = async (
  tenantId: string,
  data: {
    subscription_plan?: string;
    subscription_status?: string;
    subscription_start_date?: string;
    subscription_end_date?: string;
    max_doctors?: number;
    max_staff?: number;
    monthly_price?: number;
    billing_notes?: string;
  }
): Promise<Tenant> => {
  const res = await api.put(`/api/v1/admin/subscriptions/${tenantId}`, data);
  return res.data;
};

export const renewSubscription = async (
  tenantId: string,
  data: { days: number; subscription_plan?: string }
): Promise<Tenant> => {
  const res = await api.post(`/api/v1/admin/subscriptions/${tenantId}/renew`, data);
  return res.data;
};

export const getMyBilling = async (): Promise<BillingSummary> => {
  const res = await api.get('/api/v1/admin/billing/me');
  return res.data;
};

export const upgradeMySubscription = async (data: {
  subscription_plan: string;
  months: number;
  payment_method?: string;
  payment_reference?: string;
}): Promise<SubscriptionInvoice> => {
  const res = await api.post('/api/v1/admin/billing/upgrade', data);
  return res.data;
};

export const getAuditLogs = async (params?: {
  search?: string;
  action?: string;
  page?: number;
  page_size?: number;
}): Promise<PaginatedList<AuditLog>> => {
  const res = await api.get('/api/v1/admin/audit-logs', { params });
  return wrapPaginatedResponse<AuditLog>(res);
};

export const getSubscriptionPlans = async (): Promise<SubscriptionPlanConfig[]> => {
  const res = await api.get('/api/v1/admin/subscription-plans');
  return res.data;
};

export const updateSubscriptionPlan = async (
  planKey: string,
  data: {
    display_name?: string;
    description?: string;
    monthly_price?: number;
    max_doctors?: number;
    max_staff?: number;
    trial_days?: number;
    discount_3m_pct?: number;
    discount_1y_pct?: number;
    is_active?: boolean;
  }
): Promise<SubscriptionPlanConfig> => {
  const res = await api.put(`/api/v1/admin/subscription-plans/${planKey}`, data);
  return res.data;
};

export const getPublicPlansApi = async (): Promise<SubscriptionPlanConfig[]> => {
  const res = await api.get('/api/v1/auth/public-plans');
  return res.data;
};

export const submitEnquiryApi = async (data: {
  full_name: string;
  clinic_name?: string;
  email: string;
  phone: string;
  message: string;
}): Promise<Enquiry> => {
  const res = await api.post('/api/v1/auth/enquiries', data);
  return res.data;
};

export const getEnquiriesApi = async (status_filter?: string): Promise<Enquiry[]> => {
  const res = await api.get('/api/v1/admin/enquiries', { params: { status_filter } });
  return res.data;
};

export const updateEnquiryStatusApi = async (id: string, status: string): Promise<Enquiry> => {
  const res = await api.patch(`/api/v1/admin/enquiries/${id}`, null, { params: { status } });
  return res.data;
};

export interface PublicSlotItem {
  time_slot: string;
  period: 'MORNING' | 'EVENING';
  is_booked: boolean;
  is_past: boolean;
  is_available: boolean;
  status: 'AVAILABLE' | 'BOOKED' | 'UNAVAILABLE';
}

export const generatePatientBookingLink = async (data: {
  doctor_id?: string;
  appointment_date?: string;
  mobile_number?: string;
  patient_name?: string;
  send_whatsapp?: boolean;
  frontend_origin?: string;
}): Promise<{
  booking_url: string;
  whatsapp_share_url: string;
  whatsapp_sent: boolean;
  whatsapp_error?: string | null;
  clinic_name: string;
  tenant_schema: string;
}> => {
  const res = await api.post('/api/v1/appointments/booking-link', {
    ...data,
    frontend_origin: data.frontend_origin || window.location.origin,
  });
  return res.data;
};

export const getPublicBookingInfo = async (tenantSchema: string): Promise<{
  tenant_schema: string;
  clinic: {
    id: string;
    name: string;
    address: string;
    phone: string;
    timezone: string;
    consultation_hours: string;
    show_doctor_fee?: boolean;
  };
  doctors: Array<{
    id: string;
    name: string;
    specialty: string;
    available_days: string;
    leave_dates?: string | null;
    morning_slots?: string | null;
    evening_slots?: string | null;
    slot_duration_minutes?: number;
    consultation_fee?: number | null;
    show_fee_to_patient?: boolean;
  }>;
}> => {
  const res = await api.get(`/api/v1/public/booking/${tenantSchema}/info`);
  return res.data;
};

export interface ExistingBookingSummary {
  id: string;
  patient_name: string;
  mobile_number: string;
  doctor_name: string;
  clinic_name: string;
  appointment_date: string;
  time_slot: string;
  status: string;
}

export const lookupPublicPatient = async (
  tenantSchema: string,
  mobileNumber: string,
  date?: string
): Promise<{
  found: boolean;
  patient: {
    id: string;
    full_name: string;
    mobile_number: string;
    email: string;
    gender: string;
    age?: number | null;
    address: string;
  } | null;
  existing_appointments?: ExistingBookingSummary[];
}> => {
  const res = await api.get(`/api/v1/public/booking/${tenantSchema}/patient-lookup`, {
    params: { mobile_number: mobileNumber, date: date || undefined },
  });
  return res.data;
};

export const getPublicBookingSlots = async (
  tenantSchema: string,
  doctorId: string,
  date: string
): Promise<{
  date: string;
  doctor_id: string;
  doctor_name: string;
  is_working: boolean;
  message?: string | null;
  slots: PublicSlotItem[];
}> => {
  const res = await api.get(`/api/v1/public/booking/${tenantSchema}/slots`, {
    params: { doctor_id: doctorId, date },
  });
  return res.data;
};

export const createPublicBooking = async (
  tenantSchema: string,
  data: {
    doctor_id: string;
    appointment_date: string;
    time_slot: string;
    patient_name: string;
    mobile_number: string;
    email?: string;
    gender?: string;
    age?: number;
    address?: string;
    notes?: string;
  }
): Promise<{
  id: string;
  status: string;
  token_number?: number | null;
  booking_id?: string | null;
  patient_name: string;
  mobile_number: string;
  doctor_name: string;
  clinic_name: string;
  clinic_address: string;
  appointment_date: string;
  time_slot: string;
}> => {
  const res = await api.post(`/api/v1/public/booking/${tenantSchema}/book`, data);
  return res.data;
};

// -----------------------------------------------------------------------------
// PostgreSQL Database Backup & Restore / Sync (SUPER_ADMIN only)
// -----------------------------------------------------------------------------
export interface DbSyncTestResult {
  ok: boolean;
  message: string;
  version?: string;
  database?: string;
  masked_url?: string;
  schemas?: string[];
  tables_count?: number;
}

export interface DbSyncCompareTable {
  schema: string;
  table: string;
  source_count: number;
  target_count: number;
  exists_in_target: boolean;
  diff: number;
}

export interface DbSyncCompareResult {
  source_masked: string;
  target_masked: string;
  schemas: string[];
  tables: DbSyncCompareTable[];
  total_source_rows: number;
  total_target_rows: number;
}

export interface DbSyncExecuteTableResult {
  schema: string;
  table: string;
  source_count: number;
  synced_count: number;
  status: 'OK' | 'SKIPPED' | 'ERROR';
  error?: string;
}

export interface DbSyncExecuteResult {
  ok: boolean;
  mode: 'upsert' | 'replace';
  source_masked: string;
  target_masked: string;
  duration_seconds: number;
  total_tables: number;
  total_rows_copied: number;
  error_count: number;
  results: DbSyncExecuteTableResult[];
}

export const testDbSyncConnection = async (data: {
  use_default?: boolean;
  pg_url?: string;
}): Promise<DbSyncTestResult> => {
  const res = await api.post('/api/v1/admin/db-sync/test-connection', data);
  return res.data;
};

export const compareDbSync = async (data: {
  source_use_default: boolean;
  source_url?: string;
  target_url: string;
  schemas?: string[];
}): Promise<DbSyncCompareResult> => {
  const res = await api.post('/api/v1/admin/db-sync/compare', data);
  return res.data;
};

export const executeDbSync = async (data: {
  source_use_default: boolean;
  source_url?: string;
  target_url: string;
  mode: 'upsert' | 'replace';
  schemas?: string[];
}): Promise<DbSyncExecuteResult> => {
  const res = await api.post('/api/v1/admin/db-sync/execute', data);
  return res.data;
};

// -----------------------------------------------------------------------------
// Email Provider Settings (SUPER_ADMIN only — served from DB)
// -----------------------------------------------------------------------------
export interface EmailSettingsData {
  id: string;
  provider: 'NONE' | 'SMTP' | 'ETHEREAL';
  smtp_host?: string | null;
  smtp_port: number;
  smtp_user?: string | null;
  smtp_password?: string | null;
  has_password: boolean;
  smtp_from_email?: string | null;
  smtp_use_tls: boolean;
  frontend_base_url?: string | null;
  is_active: boolean;
  configured: boolean;
  updated_at?: string | null;
}

export interface EmailTestResponse {
  ok: boolean;
  provider: string;
  configured: boolean;
  to_email: string;
  message: string;
  ethereal_inbox_url?: string | null;
  ethereal_user?: string | null;
  ethereal_password?: string | null;
}

export const getEmailSettings = async (): Promise<EmailSettingsData> => {
  const res = await api.get('/api/v1/admin/email/settings');
  return res.data;
};

export const updateEmailSettings = async (
  data: Partial<EmailSettingsData>
): Promise<EmailSettingsData> => {
  const res = await api.put('/api/v1/admin/email/settings', data);
  return res.data;
};

export const sendTestEmail = async (data: {
  to_email: string;
  use_ethereal?: boolean;
}): Promise<EmailTestResponse> => {
  const res = await api.post('/api/v1/admin/email/test', data);
  return res.data;
};

export default api;
