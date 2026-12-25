from datetime import datetime
from typing import Optional, List, Any, Dict
from pydantic import BaseModel, Field


# -----------------------------------------------------------------------------
# Auth & User Schemas
# -----------------------------------------------------------------------------
class LoginRequest(BaseModel):
    username: str
    password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: Dict[str, Any]


class AdminUserCreate(BaseModel):
    username: str = Field(..., min_length=3, max_length=50)
    password: str = Field(..., min_length=6)
    full_name: str = Field(..., min_length=2, max_length=100)
    role: str = Field(..., description="SUPER_ADMIN, CLINIC_ADMIN, RECEPTIONIST")
    tenant_id: Optional[str] = None
    clinic_id: Optional[str] = None
    permissions: Optional[Dict[str, Dict[str, bool]]] = None


class AdminUserUpdate(BaseModel):
    full_name: Optional[str] = None
    role: Optional[str] = None
    tenant_id: Optional[str] = None
    clinic_id: Optional[str] = None
    permissions: Optional[Dict[str, Dict[str, bool]]] = None
    is_active: Optional[bool] = None
    password: Optional[str] = None


class UserProfileUpdate(BaseModel):
    full_name: Optional[str] = None
    password: Optional[str] = None


class ForgotPasswordRequest(BaseModel):
    username: str = Field(..., min_length=2, max_length=50)


class ResetPasswordRequest(BaseModel):
    token: str = Field(..., min_length=10)
    new_password: str = Field(..., min_length=6, max_length=128)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1)
    new_password: str = Field(..., min_length=6, max_length=128)


class ClinicSignupRequest(BaseModel):
    clinic_name: str = Field(..., min_length=2, max_length=100)
    owner_name: str = Field(..., min_length=2, max_length=100)
    owner_email: str = Field(..., min_length=5, max_length=100)
    owner_phone: str = Field(..., min_length=10, max_length=20)
    password: str = Field(..., min_length=6, max_length=128)


class AdminUserOut(BaseModel):
    id: str
    username: str
    full_name: str
    role: str
    tenant_id: Optional[str] = None
    clinic_id: Optional[str] = None
    permissions: Optional[Dict[str, Dict[str, bool]]] = None
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# Tenant Schemas (Clinic = Tenant)
# -----------------------------------------------------------------------------
class TenantCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=100, description="Clinic / Tenant Name")
    schema_name: Optional[str] = Field(None, description="PostgreSQL Schema Name (auto-generated if omitted)")
    owner_name: Optional[str] = Field(None, description="Doctor / Owner Full Name")
    owner_phone: Optional[str] = None
    owner_email: Optional[str] = None
    admin_password: Optional[str] = Field(None, description="Initial Clinic Admin password")
    status: str = "ACTIVE"
    subscription_plan: str = "TRIAL"
    subscription_days: int = 14
    db_type: str = Field("SQLITE", description="SQLITE (local default) or POSTGRESQL")
    sqlite_db_path: Optional[str] = None
    pg_mode: str = Field("LOCAL", description="LOCAL or CLOUD")
    pg_connection_url: Optional[str] = None
    backup_frequency: str = Field("NONE", description="NONE, DAILY, WEEKLY, MONTHLY")


class TenantUpdate(BaseModel):
    name: Optional[str] = None
    owner_name: Optional[str] = None
    owner_phone: Optional[str] = None
    owner_email: Optional[str] = None
    status: Optional[str] = None
    db_type: Optional[str] = Field(None, description="POSTGRESQL or SQLITE")
    sqlite_db_path: Optional[str] = None
    pg_mode: Optional[str] = Field(None, description="LOCAL or CLOUD")
    pg_connection_url: Optional[str] = None
    migrate_data: bool = Field(True, description="Copy existing tenant data when switching DB engine")
    backup_frequency: Optional[str] = Field(None, description="NONE, DAILY, WEEKLY, MONTHLY")


class TenantOut(BaseModel):
    id: str
    name: str
    schema_name: str
    owner_name: Optional[str] = None
    owner_phone: Optional[str] = None
    owner_email: Optional[str] = None
    status: str
    db_type: str = "SQLITE"
    sqlite_db_path: Optional[str] = None
    pg_mode: str = "LOCAL"
    pg_connection_url: Optional[str] = None
    backup_frequency: str = "NONE"
    last_backup_at: Optional[datetime] = None
    last_backup_file: Optional[str] = None
    subscription_plan: str = "TRIAL"
    subscription_status: str = "ACTIVE"
    subscription_start_date: Optional[datetime] = None
    subscription_end_date: Optional[datetime] = None
    max_doctors: int = 5
    max_staff: int = 10
    monthly_price: int = 0
    billing_notes: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class SubscriptionPlanConfigOut(BaseModel):
    id: str
    plan_key: str
    display_name: str
    description: Optional[str] = None
    monthly_price: int
    max_doctors: int
    max_staff: int
    trial_days: int
    discount_3m_pct: int
    discount_1y_pct: int
    is_active: bool
    updated_at: datetime

    class Config:
        from_attributes = True


class SubscriptionPlanConfigUpdate(BaseModel):
    display_name: Optional[str] = Field(None, min_length=2, max_length=60)
    description: Optional[str] = Field(None, max_length=255)
    monthly_price: Optional[int] = Field(None, ge=0, le=1000000)
    max_doctors: Optional[int] = Field(None, ge=1, le=1000)
    max_staff: Optional[int] = Field(None, ge=1, le=5000)
    trial_days: Optional[int] = Field(None, ge=1, le=365)
    discount_3m_pct: Optional[int] = Field(None, ge=0, le=90)
    discount_1y_pct: Optional[int] = Field(None, ge=0, le=90)
    is_active: Optional[bool] = None


class EnquiryCreate(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=100)
    clinic_name: Optional[str] = Field(None, max_length=120)
    email: str = Field(..., min_length=5, max_length=120)
    phone: str = Field(..., min_length=10, max_length=30)
    message: str = Field(..., min_length=5, max_length=2000)


class EnquiryOut(BaseModel):
    id: str
    full_name: str
    clinic_name: Optional[str] = None
    email: str
    phone: str
    message: str
    status: str
    created_at: datetime

    class Config:
        from_attributes = True


class SubscriptionUpdate(BaseModel):
    subscription_plan: Optional[str] = Field(None, description="TRIAL, BASIC, PRO, ENTERPRISE")
    subscription_status: Optional[str] = Field(None, description="ACTIVE, INACTIVE, EXPIRED, SUSPENDED")
    subscription_start_date: Optional[datetime] = None
    subscription_end_date: Optional[datetime] = None
    max_doctors: Optional[int] = Field(None, ge=1, le=500)
    max_staff: Optional[int] = Field(None, ge=1, le=1000)
    monthly_price: Optional[int] = Field(None, ge=0)
    billing_notes: Optional[str] = None


class SubscriptionRenewRequest(BaseModel):
    days: int = Field(30, ge=1, le=3650)
    subscription_plan: Optional[str] = None


class SubscriptionOut(BaseModel):
    tenant_id: str
    clinic_name: str
    schema_name: str
    owner_name: Optional[str] = None
    owner_phone: Optional[str] = None
    owner_email: Optional[str] = None
    subscription_plan: str = "TRIAL"
    subscription_status: str = "ACTIVE"
    subscription_start_date: Optional[datetime] = None
    subscription_end_date: Optional[datetime] = None
    days_remaining: Optional[int] = None
    max_doctors: int = 5
    max_staff: int = 10
    active_doctors_count: int = 0
    active_staff_count: int = 0
    monthly_price: int = 0
    billing_notes: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class SubscriptionInvoiceOut(BaseModel):
    id: str
    tenant_id: str
    clinic_name: str
    invoice_number: str
    plan: str
    amount: int
    currency: str
    status: str
    payment_method: str
    payment_reference: Optional[str] = None
    period_start: datetime
    period_end: datetime
    created_at: datetime

    class Config:
        from_attributes = True


class BillingUpgradeRequest(BaseModel):
    subscription_plan: str = Field(..., description="BASIC, PRO, ENTERPRISE")
    months: int = Field(1, ge=1, le=24)
    payment_method: str = Field("ONLINE", max_length=30)
    payment_reference: Optional[str] = Field(None, max_length=100)


class BillingSummaryOut(BaseModel):
    tenant_id: str
    clinic_name: str
    subscription_plan: str
    subscription_status: str
    subscription_start_date: Optional[datetime] = None
    subscription_end_date: Optional[datetime] = None
    days_remaining: Optional[int] = None
    max_doctors: int
    max_staff: int
    active_doctors_count: int
    active_staff_count: int
    monthly_price: int
    invoices: List[SubscriptionInvoiceOut] = []


class AuditLogOut(BaseModel):
    id: str
    actor_username: str
    actor_role: str
    tenant_id: Optional[str] = None
    action: str
    entity_type: str
    entity_id: Optional[str] = None
    details: Optional[str] = None
    created_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# Appointment Schemas
# -----------------------------------------------------------------------------
class AppointmentCreate(BaseModel):
    patient_name: str = Field(..., min_length=2, max_length=120)
    mobile_number: str = Field(..., min_length=10, max_length=15)
    appointment_date: str = Field(..., description="YYYY-MM-DD")
    time_slot: str = Field(..., description="e.g. 10:30 AM")
    doctor_id: Optional[str] = None
    clinic_id: Optional[str] = None
    notes: Optional[str] = None


class AppointmentStatusUpdate(BaseModel):
    status: str = Field(..., description="CONFIRMED, COMPLETED, CANCELLED, RESCHEDULED")
    new_date: Optional[str] = None
    new_time_slot: Optional[str] = None


class AppointmentUpdate(BaseModel):
    patient_name: Optional[str] = None
    mobile_number: Optional[str] = None
    appointment_date: Optional[str] = None
    time_slot: Optional[str] = None
    doctor_id: Optional[str] = None
    clinic_id: Optional[str] = None
    status: Optional[str] = None
    notes: Optional[str] = None


class AppointmentOut(BaseModel):
    id: str
    tenant_id: Optional[str] = None
    clinic_id: str
    doctor_id: Optional[str] = None
    patient_name: str
    mobile_number: str
    doctor_name: str
    clinic_name: str
    clinic_address: Optional[str] = None
    appointment_date: str
    time_slot: str
    appointment_datetime: datetime
    status: str
    token_number: Optional[int] = None
    booking_id: Optional[str] = None
    notes: Optional[str] = None
    reminder_sent: bool
    reminder_sent_at: Optional[datetime] = None
    created_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# Specialization Master Schemas
# -----------------------------------------------------------------------------
class SpecializationCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=100, description="Specialization title, e.g. Cardiologist")
    description: Optional[str] = None
    is_active: bool = True


class SpecializationUpdate(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    is_active: Optional[bool] = None


class SpecializationStatusUpdate(BaseModel):
    is_active: bool


class SpecializationOut(BaseModel):
    id: str
    name: str
    description: Optional[str] = None
    is_active: bool
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# Doctor Schemas
# -----------------------------------------------------------------------------
class DoctorCreate(BaseModel):
    clinic_id: Optional[str] = None
    name: str
    specialty: Optional[str] = None
    specialties: Optional[List[str]] = None
    available_days: str = "Mon,Tue,Wed,Thu,Fri,Sat"
    leave_dates: Optional[str] = None
    morning_slots: Optional[str] = None
    evening_slots: Optional[str] = None
    slot_duration_minutes: int = 15
    consultation_fee: Optional[int] = None
    show_fee_to_patient: bool = True
    is_active: bool = True
    confirm_duplicate: bool = False


class DoctorUpdate(BaseModel):
    name: Optional[str] = None
    specialty: Optional[str] = None
    specialties: Optional[List[str]] = None
    available_days: Optional[str] = None
    leave_dates: Optional[str] = None
    morning_slots: Optional[str] = None
    evening_slots: Optional[str] = None
    slot_duration_minutes: Optional[int] = None
    consultation_fee: Optional[int] = None
    show_fee_to_patient: Optional[bool] = None
    is_active: Optional[bool] = None


class DoctorStatusUpdate(BaseModel):
    is_active: bool


class DoctorOut(BaseModel):
    id: str
    clinic_id: str
    name: str
    specialty: str
    available_days: str
    leave_dates: Optional[str] = None
    morning_slots: Optional[str] = None
    evening_slots: Optional[str] = None
    slot_duration_minutes: int
    consultation_fee: Optional[int] = None
    show_fee_to_patient: bool = True
    is_active: bool
    created_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# Clinic Schemas
# -----------------------------------------------------------------------------
class ClinicCreate(BaseModel):
    tenant_id: Optional[str] = None
    name: str
    address: str
    phone: Optional[str] = None
    timezone: str = "Asia/Kolkata"
    consultation_hours: Optional[str] = None


class ClinicUpdate(BaseModel):
    name: Optional[str] = None
    address: Optional[str] = None
    phone: Optional[str] = None
    timezone: Optional[str] = None
    consultation_hours: Optional[str] = None
    whatsapp_phone_number_id: Optional[str] = None
    bot_config: Optional[Dict[str, Any]] = None


class ClinicOut(BaseModel):
    id: str
    tenant_id: Optional[str] = None
    name: str
    address: str
    phone: Optional[str] = None
    timezone: str
    consultation_hours: Optional[str] = None
    whatsapp_phone_number_id: Optional[str] = None
    bot_config: Optional[Dict[str, Any]] = None
    whatsapp_business_account_id: Optional[str] = None
    whatsapp_access_token: Optional[str] = None
    whatsapp_verify_token: Optional[str] = None
    bot_config: Optional[Dict[str, Any]] = None
    created_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# Patient Schemas
# -----------------------------------------------------------------------------
class PatientCreate(BaseModel):
    full_name: str = Field(..., min_length=2, max_length=120)
    mobile_number: str = Field(..., min_length=10, max_length=20)
    email: Optional[str] = None
    gender: Optional[str] = None
    age: Optional[int] = None
    height_cm: Optional[float] = Field(None, ge=0, le=300)
    weight_kg: Optional[float] = Field(None, ge=0, le=500)
    address: Optional[str] = None
    status: str = "ACTIVE"
    is_active: bool = True


class PatientUpdate(BaseModel):
    full_name: Optional[str] = None
    mobile_number: Optional[str] = None
    email: Optional[str] = None
    gender: Optional[str] = None
    age: Optional[int] = None
    height_cm: Optional[float] = Field(None, ge=0, le=300)
    weight_kg: Optional[float] = Field(None, ge=0, le=500)
    address: Optional[str] = None
    status: Optional[str] = None
    is_active: Optional[bool] = None


class PatientStatusUpdate(BaseModel):
    is_active: bool


class PatientOut(BaseModel):
    id: str
    tenant_id: Optional[str] = None
    full_name: str
    mobile_number: str
    email: Optional[str] = None
    gender: Optional[str] = None
    age: Optional[int] = None
    height_cm: Optional[float] = None
    weight_kg: Optional[float] = None
    address: Optional[str] = None
    status: str = "ACTIVE"
    is_active: bool = True
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


class MedicineItem(BaseModel):
    medicine_name: str = Field(..., min_length=1, max_length=150)
    dosage: Optional[str] = None
    frequency: str = Field(..., min_length=1, max_length=80)
    timing: Optional[str] = None
    duration_days: Optional[str] = None
    instructions: Optional[str] = None


class PatientVisitCreate(BaseModel):
    appointment_id: Optional[str] = None
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    visit_date: str
    chief_complaint: Optional[str] = None
    diagnosis: Optional[str] = None
    bp: Optional[str] = None
    spo2: Optional[int] = Field(None, ge=0, le=100)
    pulse_rate: Optional[int] = Field(None, ge=0, le=300)
    temperature: Optional[float] = Field(None, ge=80, le=115)
    respiratory_rate: Optional[int] = Field(None, ge=0, le=100)
    blood_sugar: Optional[str] = None
    height_cm: Optional[float] = Field(None, ge=0, le=300)
    weight_kg: Optional[float] = Field(None, ge=0, le=500)
    medicines: Optional[List[MedicineItem]] = None
    clinical_notes: Optional[str] = None
    follow_up_date: Optional[str] = None


class PatientVisitUpdate(BaseModel):
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    visit_date: Optional[str] = None
    chief_complaint: Optional[str] = None
    diagnosis: Optional[str] = None
    bp: Optional[str] = None
    spo2: Optional[int] = Field(None, ge=0, le=100)
    pulse_rate: Optional[int] = Field(None, ge=0, le=300)
    temperature: Optional[float] = Field(None, ge=80, le=115)
    respiratory_rate: Optional[int] = Field(None, ge=0, le=100)
    blood_sugar: Optional[str] = None
    height_cm: Optional[float] = Field(None, ge=0, le=300)
    weight_kg: Optional[float] = Field(None, ge=0, le=500)
    medicines: Optional[List[MedicineItem]] = None
    clinical_notes: Optional[str] = None
    follow_up_date: Optional[str] = None


class PatientVisitOut(BaseModel):
    id: str
    tenant_id: Optional[str] = None
    patient_id: str
    appointment_id: Optional[str] = None
    doctor_id: Optional[str] = None
    doctor_name: Optional[str] = None
    visit_date: str
    chief_complaint: Optional[str] = None
    diagnosis: Optional[str] = None
    bp: Optional[str] = None
    spo2: Optional[int] = None
    pulse_rate: Optional[int] = None
    temperature: Optional[float] = None
    respiratory_rate: Optional[int] = None
    blood_sugar: Optional[str] = None
    height_cm: Optional[float] = None
    weight_kg: Optional[float] = None
    medicines: Optional[List[MedicineItem]] = None
    clinical_notes: Optional[str] = None
    follow_up_date: Optional[str] = None
    created_at: datetime
    updated_at: datetime

    class Config:
        from_attributes = True


# -----------------------------------------------------------------------------
# WhatsApp API Configuration Schemas
# -----------------------------------------------------------------------------
class WhatsAppConfigUpdate(BaseModel):
    tenant_id: Optional[str] = None
    whatsapp_phone_number_id: Optional[str] = None
    whatsapp_business_account_id: Optional[str] = None
    whatsapp_access_token: Optional[str] = None
    whatsapp_verify_token: Optional[str] = None
    bot_config: Optional[Dict[str, Any]] = None


class WhatsAppConfigOut(BaseModel):
    tenant_id: Optional[str] = None
    schema_name: Optional[str] = None
    clinic_id: str
    clinic_name: str
    whatsapp_phone_number_id: Optional[str] = None
    whatsapp_business_account_id: Optional[str] = None
    whatsapp_access_token: Optional[str] = None
    whatsapp_verify_token: Optional[str] = None
    bot_config: Optional[Dict[str, Any]] = None
    is_live: bool = False
    using_custom_credentials: bool = False


class WhatsAppTestRequest(BaseModel):
    tenant_id: Optional[str] = None
    test_mobile_number: str
    message: Optional[str] = "Hello from Siddhi Appointment Assistant! This is a test message to confirm your WhatsApp Business API configuration."
    use_template: bool = Field(False, description="Whether to dispatch pre-approved hello_world template to bypass 24h window")


class EmailSettingsUpdate(BaseModel):
    provider: str = Field("NONE", description="NONE, SMTP, or ETHEREAL")
    smtp_host: Optional[str] = None
    smtp_port: int = 587
    smtp_user: Optional[str] = None
    smtp_password: Optional[str] = None
    smtp_from_email: Optional[str] = None
    smtp_use_tls: bool = True
    frontend_base_url: Optional[str] = None
    is_active: bool = True


class EmailSettingsOut(BaseModel):
    id: str = "default"
    provider: str = "NONE"
    smtp_host: Optional[str] = None
    smtp_port: int = 587
    smtp_user: Optional[str] = None
    smtp_password: Optional[str] = None
    has_password: bool = False
    smtp_from_email: Optional[str] = None
    smtp_use_tls: bool = True
    frontend_base_url: Optional[str] = None
    is_active: bool = True
    configured: bool = False
    updated_at: Optional[datetime] = None


# -----------------------------------------------------------------------------
# WhatsApp Webhook & Simulator Schemas
# -----------------------------------------------------------------------------
class SimulatorChatRequest(BaseModel):
    phone_number: str = "919009368666"
    message_text: str
    clinic_id: Optional[str] = None


class SimulatorChatResponse(BaseModel):
    reply_text: str
    session_state: Dict[str, Any]
    detected_intent: Optional[str] = None
    tools_executed: List[str] = []


class WebhookEventOut(BaseModel):
    id: str
    event_type: str
    sender_phone: Optional[str] = None
    recipient_phone_id: Optional[str] = None
    message_id: Optional[str] = None
    message_body: Optional[str] = None
    status: str
    error_message: Optional[str] = None
    raw_payload: Optional[Dict[str, Any]] = None
    headers: Optional[Dict[str, Any]] = None
    created_at: datetime

    class Config:
        from_attributes = True
