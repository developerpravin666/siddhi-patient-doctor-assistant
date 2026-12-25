import uuid
from datetime import datetime, timezone
from typing import Optional, List, Dict, Any
from sqlalchemy import String, Boolean, DateTime, ForeignKey, Integer, Float, Text, JSON
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.core.database import Base


def generate_uuid() -> str:
    return str(uuid.uuid4())


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def get_default_permissions(role: str = "RECEPTIONIST") -> Dict[str, Dict[str, bool]]:
    """
    Generates granular screen access and action permission matrix.
    Actions per screen: view, create, edit, delete.
    """
    if role in ["SUPER_ADMIN", "CLINIC_ADMIN"]:
        return {
            "appointments": {"view": True, "create": True, "edit": True, "delete": True},
            "patients": {"view": True, "create": True, "edit": True, "delete": True},
            "doctors": {"view": True, "create": True, "edit": True, "delete": True},
            "simulator": {"view": True, "create": True, "edit": True, "delete": True},
            "analytics": {"view": True, "create": True, "edit": True, "delete": True},
            "users": {"view": True, "create": True, "edit": True, "delete": True},
        }
    # Default granular permissions for Front Desk (Receptionist)
    return {
        "appointments": {"view": True, "create": True, "edit": True, "delete": False},
        "patients": {"view": True, "create": True, "edit": True, "delete": False},
        "doctors": {"view": True, "create": False, "edit": False, "delete": False},
        "simulator": {"view": True, "create": True, "edit": False, "delete": False},
        "analytics": {"view": False, "create": False, "edit": False, "delete": False},
        "users": {"view": False, "create": False, "edit": False, "delete": False},
    }


class Specialization(Base):
    """
    Master table for medical specializations (e.g., Cardiologist, Dentist, Pediatrician).
    Administered by Super Admin & Clinic Admins.
    """
    __tablename__ = "specializations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    name: Mapped[str] = mapped_column(String(100), unique=True, nullable=False, index=True)
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class Tenant(Base):
    """
    Tenant = Clinic in the multi-tenant architecture.
    Each Clinic Tenant has its own dedicated PostgreSQL schema (schema_name).
    """
    __tablename__ = "tenants"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Dedicated PostgreSQL schema for this clinic tenant
    schema_name: Mapped[str] = mapped_column(String(63), nullable=False)
    owner_name: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    owner_phone: Mapped[Optional[str]] = mapped_column(String(30), nullable=True)
    owner_email: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE")  # ACTIVE, SUSPENDED
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # Subscription fields
    subscription_plan: Mapped[str] = mapped_column(String(30), default="TRIAL")  # TRIAL, BASIC, PRO, ENTERPRISE
    subscription_status: Mapped[str] = mapped_column(String(20), default="ACTIVE")  # ACTIVE, INACTIVE, EXPIRED, SUSPENDED
    subscription_start_date: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), default=utc_now, nullable=True)
    subscription_end_date: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    max_doctors: Mapped[int] = mapped_column(Integer, default=5)
    max_staff: Mapped[int] = mapped_column(Integer, default=10)
    monthly_price: Mapped[int] = mapped_column(Integer, default=0)
    billing_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    # Per-tenant Database & Automated Excel Backup Settings
    db_type: Mapped[str] = mapped_column(String(20), default="SQLITE")  # SQLITE (default local), POSTGRESQL
    sqlite_db_path: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    pg_mode: Mapped[str] = mapped_column(String(20), default="LOCAL")  # LOCAL, CLOUD
    pg_connection_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    backup_frequency: Mapped[str] = mapped_column(String(20), default="NONE")  # NONE, DAILY, WEEKLY, MONTHLY
    last_backup_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_backup_file: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class Clinic(Base):
    __tablename__ = "clinics"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    tenant_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, default=None, index=True)
    name: Mapped[str] = mapped_column(String(150), nullable=False)
    address: Mapped[str] = mapped_column(String(255), nullable=False)
    phone: Mapped[Optional[str]] = mapped_column(String(30), nullable=True)
    timezone: Mapped[str] = mapped_column(String(50), default="Asia/Kolkata")
    consultation_hours: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    whatsapp_phone_number_id: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    whatsapp_business_account_id: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    whatsapp_access_token: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    whatsapp_verify_token: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    bot_config: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)

    doctors: Mapped[List["Doctor"]] = relationship("Doctor", back_populates="clinic", cascade="all, delete-orphan")
    appointments: Mapped[List["Appointment"]] = relationship("Appointment", back_populates="clinic")


class Doctor(Base):
    __tablename__ = "doctors"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    clinic_id: Mapped[str] = mapped_column(String(36), ForeignKey("clinics.id"), nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    specialty: Mapped[str] = mapped_column(String(255), nullable=False)
    available_days: Mapped[str] = mapped_column(String(100), nullable=False)
    leave_dates: Mapped[Optional[str]] = mapped_column(Text, nullable=True)  # Comma-separated YYYY-MM-DD
    morning_slots: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    evening_slots: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    slot_duration_minutes: Mapped[int] = mapped_column(Integer, default=30)
    consultation_fee: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, default=None)
    show_fee_to_patient: Mapped[bool] = mapped_column(Boolean, default=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)

    clinic: Mapped["Clinic"] = relationship("Clinic", back_populates="doctors")
    appointments: Mapped[List["Appointment"]] = relationship("Appointment", back_populates="doctor")


class Patient(Base):
    __tablename__ = "patients"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    tenant_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, default=None, index=True)
    full_name: Mapped[str] = mapped_column(String(120), nullable=False)
    mobile_number: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    email: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    gender: Mapped[Optional[str]] = mapped_column(String(20), nullable=True)
    age: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    height_cm: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    weight_kg: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    address: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE")  # ACTIVE, INACTIVE
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class PatientVisit(Base):
    """
    Clinical visit history, vitals (BP, SpO2, Pulse, Temp, Sugar, Height, Weight),
    and prescribed medicines with frequency for a patient.
    """
    __tablename__ = "patient_visits"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    tenant_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, default=None, index=True)
    patient_id: Mapped[str] = mapped_column(String(36), ForeignKey("patients.id", ondelete="CASCADE"), nullable=False, index=True)
    appointment_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    doctor_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    doctor_name: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    visit_date: Mapped[str] = mapped_column(String(15), nullable=False, index=True)
    chief_complaint: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    diagnosis: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    bp: Mapped[Optional[str]] = mapped_column(String(30), nullable=True)
    spo2: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    pulse_rate: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    temperature: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    respiratory_rate: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    blood_sugar: Mapped[Optional[str]] = mapped_column(String(40), nullable=True)
    height_cm: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    weight_kg: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    medicines: Mapped[Optional[List[Dict[str, Any]]]] = mapped_column(JSON, nullable=True)
    clinical_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    follow_up_date: Mapped[Optional[str]] = mapped_column(String(15), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class Appointment(Base):
    __tablename__ = "appointments"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    tenant_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, default=None, index=True)
    clinic_id: Mapped[str] = mapped_column(String(36), ForeignKey("clinics.id"), nullable=False, index=True)
    doctor_id: Mapped[Optional[str]] = mapped_column(String(36), ForeignKey("doctors.id"), nullable=True)
    patient_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)

    patient_name: Mapped[str] = mapped_column(String(120), nullable=False)
    mobile_number: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    doctor_name: Mapped[str] = mapped_column(String(100), nullable=False)
    clinic_name: Mapped[str] = mapped_column(String(150), nullable=False)
    clinic_address: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)

    appointment_date: Mapped[str] = mapped_column(String(15), nullable=False, index=True)  # YYYY-MM-DD
    time_slot: Mapped[str] = mapped_column(String(20), nullable=False)                     # e.g. 10:30 AM
    appointment_datetime: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, index=True)

    status: Mapped[str] = mapped_column(String(25), default="CONFIRMED")  # CONFIRMED, COMPLETED, CANCELLED, RESCHEDULED
    token_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True, index=True)
    booking_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    reminder_sent: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    reminder_sent_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)

    clinic: Mapped["Clinic"] = relationship("Clinic", back_populates="appointments")
    doctor: Mapped[Optional["Doctor"]] = relationship("Doctor", back_populates="appointments")


class AdminUser(Base):
    __tablename__ = "admin_users"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    username: Mapped[str] = mapped_column(String(50), unique=True, nullable=False, index=True)
    hashed_password: Mapped[str] = mapped_column(String(255), nullable=False)
    full_name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Role: 'SUPER_ADMIN' (Product Owner), 'CLINIC_ADMIN' (Doctor), 'RECEPTIONIST' (Front Desk)
    role: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    tenant_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    clinic_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True)
    # Granular screen access and action permission matrix (view, create, edit, delete)
    permissions: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class WebhookEvent(Base):
    """
    Stores every incoming Meta WhatsApp Cloud API webhook event (messages, delivery/read statuses, errors)
    for auditing, analytics, and debugging by Super Admin.
    Stored globally in the public schema.
    """
    __tablename__ = "webhook_events"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    event_type: Mapped[str] = mapped_column(String(50), default="message", index=True)  # message, status, delivery, failed, etc.
    sender_phone: Mapped[Optional[str]] = mapped_column(String(30), nullable=True, index=True)
    recipient_phone_id: Mapped[Optional[str]] = mapped_column(String(50), nullable=True, index=True)
    message_id: Mapped[Optional[str]] = mapped_column(String(100), nullable=True, index=True)
    message_body: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(30), default="PROCESSED", index=True)  # PROCESSED, IGNORED, DUPLICATE, FAILED, STATUS_UPDATE
    error_message: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    raw_payload: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    headers: Mapped[Optional[Dict[str, Any]]] = mapped_column(JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True)


class SubscriptionInvoice(Base):
    """
    Stores subscription billing invoices & payment references in the public schema.
    """
    __tablename__ = "subscription_invoices"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    tenant_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    clinic_name: Mapped[str] = mapped_column(String(150), nullable=False)
    invoice_number: Mapped[str] = mapped_column(String(40), unique=True, nullable=False, index=True)
    plan: Mapped[str] = mapped_column(String(30), nullable=False)
    amount: Mapped[int] = mapped_column(Integer, default=0)
    currency: Mapped[str] = mapped_column(String(10), default="INR")
    status: Mapped[str] = mapped_column(String(20), default="PAID")  # PAID, PENDING, FAILED
    payment_method: Mapped[str] = mapped_column(String(30), default="ONLINE")
    payment_reference: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    period_start: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    period_end: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True)


class AuditLog(Base):
    """
    Tracks administrative and clinical security events in the public schema.
    """
    __tablename__ = "audit_logs"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    actor_username: Mapped[str] = mapped_column(String(50), nullable=False, index=True)
    actor_role: Mapped[str] = mapped_column(String(30), nullable=False)
    tenant_id: Mapped[Optional[str]] = mapped_column(String(36), nullable=True, index=True)
    action: Mapped[str] = mapped_column(String(80), nullable=False, index=True)
    entity_type: Mapped[str] = mapped_column(String(50), nullable=False)
    entity_id: Mapped[Optional[str]] = mapped_column(String(60), nullable=True)
    details: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True)


class SubscriptionPlanConfig(Base):
    """
    Super Admin configurable subscription plans, limits, pricing, and multi-month discounts.
    Stored in public schema.
    """
    __tablename__ = "subscription_plans"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    plan_key: Mapped[str] = mapped_column(String(30), unique=True, nullable=False, index=True)
    display_name: Mapped[str] = mapped_column(String(60), nullable=False)
    description: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    monthly_price: Mapped[int] = mapped_column(Integer, default=0)
    max_doctors: Mapped[int] = mapped_column(Integer, default=5)
    max_staff: Mapped[int] = mapped_column(Integer, default=10)
    trial_days: Mapped[int] = mapped_column(Integer, default=30)
    discount_3m_pct: Mapped[int] = mapped_column(Integer, default=10)
    discount_1y_pct: Mapped[int] = mapped_column(Integer, default=10)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)


class Enquiry(Base):
    """
    Stores public website contact/sales enquiries in the public schema.
    """
    __tablename__ = "enquiries"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=generate_uuid)
    full_name: Mapped[str] = mapped_column(String(100), nullable=False)
    clinic_name: Mapped[Optional[str]] = mapped_column(String(120), nullable=True)
    email: Mapped[str] = mapped_column(String(120), nullable=False)
    phone: Mapped[str] = mapped_column(String(30), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="NEW", index=True)  # NEW, CONTACTED, CLOSED
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, index=True)


class EmailSettings(Base):
    """
    Platform-wide email provider settings configured by Super Admin in the public schema.
    """
    __tablename__ = "email_settings"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default="default")
    provider: Mapped[str] = mapped_column(String(20), default="NONE")  # NONE, SMTP, ETHEREAL
    smtp_host: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_port: Mapped[int] = mapped_column(Integer, default=587)
    smtp_user: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_password: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    smtp_from_email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    smtp_use_tls: Mapped[bool] = mapped_column(Boolean, default=True)
    frontend_base_url: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utc_now, onupdate=utc_now)
