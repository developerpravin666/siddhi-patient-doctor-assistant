export type UserRole = 'SUPER_ADMIN' | 'CLINIC_ADMIN' | 'RECEPTIONIST';

export interface ActionPermissions {
  view: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
}

export type ScreenPermissions = Record<string, ActionPermissions>;

export interface AdminUser {
  id: string;
  username: string;
  full_name: string;
  role: UserRole;
  tenant_id?: string;
  clinic_id?: string;
  permissions?: ScreenPermissions;
  is_active: boolean;
  created_at: string;
  subscription?: {
    plan: string;
    status: string;
    end_date?: string | null;
    days_remaining?: number | null;
  } | null;
}

export interface ClinicSubscription {
  tenant_id: string;
  clinic_name: string;
  schema_name: string;
  owner_name?: string | null;
  owner_phone?: string | null;
  owner_email?: string | null;
  subscription_plan: 'TRIAL' | 'BASIC' | 'PRO' | 'ENTERPRISE' | string;
  subscription_status: 'ACTIVE' | 'INACTIVE' | 'EXPIRED' | 'SUSPENDED' | string;
  subscription_start_date?: string | null;
  subscription_end_date?: string | null;
  days_remaining?: number | null;
  max_doctors: number;
  max_staff: number;
  active_doctors_count: number;
  active_staff_count: number;
  monthly_price: number;
  billing_notes?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionInvoice {
  id: string;
  tenant_id: string;
  clinic_name: string;
  invoice_number: string;
  plan: string;
  amount: number;
  currency: string;
  status: string;
  payment_method: string;
  payment_reference?: string | null;
  period_start: string;
  period_end: string;
  created_at: string;
}

export interface BillingSummary {
  tenant_id: string;
  clinic_name: string;
  subscription_plan: string;
  subscription_status: string;
  subscription_start_date?: string | null;
  subscription_end_date?: string | null;
  days_remaining?: number | null;
  max_doctors: number;
  max_staff: number;
  active_doctors_count: number;
  active_staff_count: number;
  monthly_price: number;
  invoices: SubscriptionInvoice[];
}

export interface AuditLog {
  id: string;
  actor_username: string;
  actor_role: string;
  tenant_id?: string | null;
  action: string;
  entity_type: string;
  entity_id?: string | null;
  details?: string | null;
  created_at: string;
}

export interface SubscriptionPlanConfig {
  id: string;
  plan_key: string;
  display_name: string;
  description?: string | null;
  monthly_price: number;
  max_doctors: number;
  max_staff: number;
  trial_days: number;
  discount_3m_pct: number;
  discount_1y_pct: number;
  is_active: boolean;
  updated_at: string;
}

export interface Enquiry {
  id: string;
  full_name: string;
  clinic_name?: string | null;
  email: string;
  phone: string;
  message: string;
  status: 'NEW' | 'CONTACTED' | 'CLOSED' | string;
  created_at: string;
}

export interface Tenant {
  id: string;
  name: string;
  schema_name: string;
  clinic_name?: string;
  owner_name?: string;
  owner_phone?: string;
  owner_email?: string;
  status: 'ACTIVE' | 'SUSPENDED';
  db_type?: 'POSTGRESQL' | 'SQLITE';
  pg_mode?: 'LOCAL' | 'CLOUD';
  pg_connection_url?: string | null;
  sqlite_db_path?: string | null;
  backup_frequency?: 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';
  last_backup_at?: string | null;
  last_backup_file?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TenantBackupItem {
  filename: string;
  size_bytes: number;
  created_at: string;
}

export interface Appointment {
  id: string;
  tenant_id?: string;
  clinic_id: string;
  doctor_id?: string;
  patient_name: string;
  mobile_number: string;
  doctor_name: string;
  clinic_name: string;
  clinic_address: string;
  appointment_date: string;
  time_slot: string;
  appointment_datetime: string;
  status: 'CONFIRMED' | 'COMPLETED' | 'CANCELLED' | 'RESCHEDULED';
  token_number?: number | null;
  booking_id?: string | null;
  notes?: string | null;
  reminder_sent: boolean;
  reminder_sent_at?: string;
  created_at: string;
}

export interface Doctor {
  id: string;
  clinic_id: string;
  name: string;
  specialty: string;
  available_days: string;
  leave_dates?: string | null;
  morning_slots?: string | null;
  evening_slots?: string | null;
  slot_duration_minutes: number;
  consultation_fee?: number | null;
  show_fee_to_patient?: boolean;
  is_active: boolean;
}

export interface Clinic {
  id: string;
  tenant_id?: string;
  name: string;
  address: string;
  phone?: string | null;
  timezone: string;
  consultation_hours?: string | null;
  whatsapp_phone_number_id?: string | null;
  whatsapp_business_account_id?: string | null;
  whatsapp_access_token?: string | null;
  whatsapp_verify_token?: string | null;
  bot_config?: {
    enable_doctor_selection?: boolean;
    default_doctor_id?: string | null;
    welcome_message?: string;
    reminder_lead_time_minutes?: number;
    enable_ai_bot?: boolean;
    show_doctor_fee?: boolean;
  } | null;
}

export interface Patient {
  id: string;
  tenant_id?: string;
  full_name: string;
  mobile_number: string;
  email?: string | null;
  gender?: string | null;
  age?: number | null;
  height_cm?: number | null;
  weight_kg?: number | null;
  address?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
  is_active?: boolean;
  created_at: string;
  updated_at?: string;
}

export interface MedicineItem {
  medicine_name: string;
  dosage?: string;
  frequency: string;
  timing?: string;
  duration_days?: string;
  instructions?: string;
}

export interface PatientVisit {
  id: string;
  tenant_id?: string;
  patient_id: string;
  appointment_id?: string | null;
  doctor_id?: string | null;
  doctor_name?: string | null;
  visit_date: string;
  chief_complaint?: string | null;
  diagnosis?: string | null;
  bp?: string | null;
  spo2?: number | null;
  pulse_rate?: number | null;
  temperature?: number | null;
  respiratory_rate?: number | null;
  blood_sugar?: string | null;
  height_cm?: number | null;
  weight_kg?: number | null;
  medicines?: MedicineItem[] | null;
  clinical_notes?: string | null;
  follow_up_date?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Specialization {
  id: string;
  name: string;
  description?: string | null;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface WhatsAppConfig {
  tenant_id?: string | null;
  schema_name?: string | null;
  clinic_id: string;
  clinic_name: string;
  whatsapp_phone_number_id?: string | null;
  whatsapp_business_account_id?: string | null;
  whatsapp_access_token?: string | null;
  whatsapp_verify_token?: string | null;
  bot_config?: {
    enable_doctor_selection?: boolean;
    default_doctor_id?: string | null;
    welcome_message?: string;
    reminder_lead_time_minutes?: number;
    enable_ai_bot?: boolean;
  } | null;
  is_live: boolean;
  using_custom_credentials?: boolean;
}

export interface DashboardStats {
  total_appointments: number;
  today_appointments: number;
  confirmed_appointments: number;
  cancelled_appointments: number;
  total_patients: number;
  total_doctors: number;
  pending_reminders: number;
}

export interface ChatMessage {
  id: string;
  sender: 'user' | 'bot';
  text: string;
  timestamp: string;
  toolsExecuted?: string[];
}

export interface WebhookEvent {
  id: string;
  event_type: string;
  sender_phone?: string | null;
  recipient_phone_id?: string | null;
  message_id?: string | null;
  message_body?: string | null;
  status: string;
  error_message?: string | null;
  raw_payload?: Record<string, any> | null;
  headers?: Record<string, any> | null;
  created_at: string;
}

export interface AppContextType {
  currentUser: AdminUser | null;
  userRole: UserRole;
  stats?: DashboardStats;
  appointments?: Appointment[];
  doctors?: Doctor[];
  clinics?: Clinic[];
  patients?: Patient[];
  loadData?: () => Promise<void>;
  handleLogout: () => void;
}
