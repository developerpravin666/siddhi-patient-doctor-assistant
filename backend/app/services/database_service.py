import logging
from datetime import datetime, timezone
from typing import List, Optional, Dict, Any
import pytz
from dateutil import parser
from sqlalchemy import select, and_, func, text
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import AsyncSessionLocal, provision_tenant_schema, is_postgres, sanitize_schema_name, open_session_for_schema, session_is_postgres
from app.core.config import settings
from app.core.security import get_password_hash
from app.models.domain import Tenant, Clinic, Doctor, Patient, Appointment, AdminUser, Specialization, get_default_permissions

logger = logging.getLogger("database_service")


class DatabaseService:
    @staticmethod
    def parse_slot_to_utc(date_str: str, time_str: str, tz_name: str = "Asia/Kolkata") -> datetime:
        """
        Converts appointment date ('YYYY-MM-DD') and time ('10:30 AM') in local timezone to UTC datetime.
        """
        try:
            local_tz = pytz.timezone(tz_name)
            # Combine date and time
            combined_str = f"{date_str} {time_str}"
            dt_naive = parser.parse(combined_str)
            dt_localized = local_tz.localize(dt_naive)
            return dt_localized.astimezone(pytz.UTC)
        except Exception as e:
            logger.error(f"Error parsing slot to UTC ({date_str} {time_str}): {e}")
            return datetime.now(timezone.utc)

    @staticmethod
    async def seed_defaults_if_empty():
        """
        Ensures ONLY the initial default Super Admin / Product Owner account exists in public.admin_users
        so they can log in for the very first time.
        No dummy clinic, doctor, patient, or staff seed data is added;
        the Super Admin onboards clinics (tenant admin), who then create their own doctors and frontend staff.
        """
        async with AsyncSessionLocal() as session:
            try:
                if is_postgres():
                    await session.execute(text('SET search_path TO public;'))

                res = await session.execute(select(AdminUser).where(AdminUser.username == "superadmin"))
                existing_sa = res.scalar_one_or_none()
                if not existing_sa:
                    sa_user = AdminUser(
                        username="superadmin",
                        hashed_password=get_password_hash(settings.SUPERADMIN_INITIAL_PASSWORD),
                        full_name="Super Admin (Product Owner)",
                        role="SUPER_ADMIN",
                        tenant_id=None,
                        clinic_id=None,
                        permissions=get_default_permissions("SUPER_ADMIN"),
                        is_active=True
                    )
                    session.add(sa_user)
                    await session.commit()
                    logger.info("Seeded initial Super Admin account (username: 'superadmin') for first-time login.")
                elif not existing_sa.permissions:
                    existing_sa.permissions = get_default_permissions("SUPER_ADMIN")
                    await session.commit()

                # Seed initial medical specializations into master table if empty
                spec_res = await session.execute(select(Specialization).limit(1))
                if not spec_res.scalar_one_or_none():
                    default_specs = [
                        "Cardiologist", "Dentist", "Dermatologist", "ENT Specialist",
                        "General Physician", "Gynecologist", "Neurologist", "Ophthalmologist",
                        "Orthopedic Surgeon", "Pediatrician", "Psychiatrist", "Urologist"
                    ]
                    for sp_name in default_specs:
                        session.add(Specialization(
                            name=sp_name,
                            description=f"{sp_name} consultations, diagnosis, and medical treatment",
                            is_active=True
                        ))
                    await session.commit()
                    logger.info("Seeded initial medical specializations into public master table.")
            except Exception as e:
                await session.rollback()
                logger.error(f"Error seeding initial super admin account: {e}")

    @staticmethod
    async def resolve_schema(tenant_schema: str = "public") -> str:
        """
        Resolves schema name safely. If 'public' is requested but active tenants exist,
        resolves to the primary active tenant schema to ensure multi-tenant clinical data is reached.
        """
        safe_schema = sanitize_schema_name(tenant_schema) if tenant_schema else "public"
        if safe_schema == "public" and is_postgres():
            try:
                async with AsyncSessionLocal() as session:
                    await session.execute(text('SET search_path TO public;'))
                    t_stmt = select(Tenant.schema_name).where(Tenant.status == "ACTIVE").limit(1)
                    t_res = await session.execute(t_stmt)
                    active_sch = t_res.scalar_one_or_none()
                    if active_sch:
                        return sanitize_schema_name(active_sch)
            except Exception:
                pass
        return safe_schema

    @staticmethod
    async def get_clinic_details(tenant_schema: str = "public") -> Dict[str, Any]:
        """
        Retrieves real-time clinic profile, consultation hours, and bot configuration from database.
        """
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            try:
                stmt = select(Clinic).limit(1)
                res = await session.execute(stmt)
                c = res.scalar_one_or_none()
                if c:
                    return {
                        "id": c.id,
                        "name": c.name or settings.DEFAULT_CLINIC_NAME,
                        "address": c.address or settings.DEFAULT_CLINIC_ADDRESS,
                        "phone": c.phone or settings.DEFAULT_CLINIC_PHONE,
                        "timezone": c.timezone or settings.DEFAULT_CLINIC_TIMEZONE,
                        "consultation_hours": c.consultation_hours or "Monday – Saturday: 9:00 AM – 1:00 PM and 4:00 PM – 7:30 PM",
                        "bot_config": c.bot_config or {}
                    }
            except Exception as e:
                logger.warning(f"Error fetching clinic details from schema '{safe_schema}': {e}")

        return {
            "id": "default",
            "name": settings.DEFAULT_CLINIC_NAME,
            "address": settings.DEFAULT_CLINIC_ADDRESS,
            "phone": settings.DEFAULT_CLINIC_PHONE,
            "timezone": settings.DEFAULT_CLINIC_TIMEZONE,
            "consultation_hours": "Monday – Saturday: 9:00 AM – 1:00 PM and 4:00 PM – 7:30 PM",
            "bot_config": {}
        }

    @staticmethod
    async def get_active_doctors(tenant_schema: str = "public") -> List[Dict[str, Any]]:
        """
        Retrieves all active doctors with specialties and schedule parameters from database.
        """
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            try:
                stmt = select(Doctor).where(Doctor.is_active == True).order_by(Doctor.name)
                res = await session.execute(stmt)
                doctors = res.scalars().all()
                return [
                    {
                        "id": d.id,
                        "name": d.name,
                        "specialty": d.specialty or "General Physician",
                        "available_days": d.available_days or "Monday - Saturday",
                        "leave_dates": getattr(d, "leave_dates", None),
                        "morning_slots": d.morning_slots,
                        "evening_slots": d.evening_slots,
                        "slot_duration_minutes": d.slot_duration_minutes or 30
                    }
                    for d in doctors
                ]
            except Exception as e:
                logger.warning(f"Error fetching doctors from schema '{safe_schema}': {e}")
                return []

    @staticmethod
    async def get_booked_slots_for_date(date: str, doctor_id: Optional[str] = None, tenant_schema: str = "public") -> List[str]:
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            stmt = select(Appointment.time_slot).where(
                and_(
                    Appointment.appointment_date == date,
                    Appointment.status.in_(["CONFIRMED", "COMPLETED"])
                )
            )
            if doctor_id:
                stmt = stmt.where(Appointment.doctor_id == doctor_id)
            result = await session.execute(stmt)
            return [row[0] for row in result.all()]

    @staticmethod
    def generate_booking_id(
        clinic_name: Optional[str],
        appointment_date: str,
        token_number: int,
    ) -> str:
        """Builds booking ID as '<FIRST_2_LETTERS_OF_CLINIC>-YYYY-MM-DD-<TOKEN>' with zero-padded month and day."""
        letters = "".join(ch for ch in (clinic_name or "") if ch.isalpha()).upper()
        prefix = (letters[:2] or "CL").ljust(2, "X")
        clean_date = (appointment_date or "").strip()
        parts = clean_date.split("-")
        if len(parts) == 3 and all(p.isdigit() for p in parts):
            clean_date = f"{int(parts[0]):04d}-{int(parts[1]):02d}-{int(parts[2]):02d}"
        else:
            try:
                clean_date = parser.parse(clean_date).strftime("%Y-%m-%d")
            except Exception:
                pass
        return f"{prefix}-{clean_date}-{token_number}"

    @staticmethod
    async def get_next_daily_token(
        session: AsyncSession,
        appointment_date: str,
        clinic_id: Optional[str] = None,
    ) -> int:
        """Returns the next sequential token number (1, 2, 3...) for the given day."""
        conditions = [Appointment.appointment_date == appointment_date]
        if clinic_id:
            conditions.append(Appointment.clinic_id == clinic_id)
        res = await session.execute(select(func.max(Appointment.token_number)).where(and_(*conditions)))
        max_tok = res.scalar_one_or_none() or 0
        return int(max_tok) + 1

    @staticmethod
    async def create_appointment(data: Dict[str, Any], tenant_schema: str = "public") -> Dict[str, Any]:
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            try:
                # 1. Retrieve clinic and doctor for this tenant schema
                clinic_id = data.get("clinic_id")
                clinic = None
                if clinic_id:
                    clinic_res = await session.execute(select(Clinic).where(Clinic.id == clinic_id))
                    clinic = clinic_res.scalar_one_or_none()
                if not clinic:
                    clinic_res = await session.execute(select(Clinic).limit(1))
                    clinic = clinic_res.scalar_one_or_none()
                    if clinic:
                        clinic_id = clinic.id

                tenant_id = data.get("tenant_id") or (clinic.tenant_id if clinic else None) or "tenant_default"
                clinic_name = clinic.name if clinic else settings.DEFAULT_CLINIC_NAME
                clinic_address = clinic.address if clinic else settings.DEFAULT_CLINIC_ADDRESS
                tz_name = clinic.timezone if clinic else settings.DEFAULT_CLINIC_TIMEZONE

                doctor_id = data.get("doctor_id")
                doctor = None
                if doctor_id:
                    doctor_res = await session.execute(select(Doctor).where(Doctor.id == doctor_id))
                    doctor = doctor_res.scalar_one_or_none()
                if not doctor:
                    doctor_res = await session.execute(select(Doctor).where(Doctor.is_active == True).limit(1))
                    doctor = doctor_res.scalar_one_or_none()
                    if doctor:
                        doctor_id = doctor.id

                doctor_name = doctor.name if doctor else settings.DEFAULT_DOCTOR_NAME

                # 2. Concurrency Race Condition Check (Prevent double-booking)
                clash_stmt = select(Appointment).where(
                    and_(
                        Appointment.doctor_id == doctor_id,
                        Appointment.appointment_date == data["date"],
                        Appointment.time_slot == data["time_slot"],
                        Appointment.status.in_(["CONFIRMED", "COMPLETED"])
                    )
                )
                existing_clash = (await session.execute(clash_stmt)).scalar_one_or_none()
                if existing_clash:
                    return {
                        "status": "SLOT_TAKEN",
                        "error": f"The slot {data['time_slot']} on {data['date']} was just booked by another patient. Please choose another slot."
                    }

                # 3. Parse UTC datetime
                utc_dt = DatabaseService.parse_slot_to_utc(
                    data["date"],
                    data["time_slot"],
                    tz_name=tz_name
                )

                # 4. Ensure patient record exists and address is updated within this tenant schema
                patient_stmt = select(Patient).where(
                    Patient.mobile_number == data["mobile_number"].strip()
                )
                patient_res = await session.execute(patient_stmt)
                patient = patient_res.scalar_one_or_none()

                address_val = data.get("address")
                clean_address = address_val.strip() if (address_val and address_val.lower() != "skip") else None

                if not patient:
                    patient = Patient(
                        full_name=data["patient_name"].strip(),
                        mobile_number=data["mobile_number"].strip(),
                        address=clean_address
                    )
                    session.add(patient)
                    await session.flush()
                else:
                    patient.full_name = data["patient_name"].strip()
                    if clean_address:
                        patient.address = clean_address

                # 5. Create new confirmed appointment with sequential daily token & booking ID
                token_no = await DatabaseService.get_next_daily_token(session, data["date"], clinic_id)
                booking_id = DatabaseService.generate_booking_id(clinic_name, data["date"], token_no)
                new_appointment = Appointment(
                    clinic_id=clinic_id,
                    doctor_id=doctor_id,
                    patient_id=patient.id,
                    patient_name=data["patient_name"].strip(),
                    mobile_number=data["mobile_number"].strip(),
                    doctor_name=doctor_name,
                    clinic_name=clinic_name,
                    clinic_address=clinic_address,
                    appointment_date=data["date"],
                    time_slot=data["time_slot"],
                    appointment_datetime=utc_dt,
                    status="CONFIRMED",
                    token_number=token_no,
                    booking_id=booking_id,
                    notes=data.get("notes").strip() if isinstance(data.get("notes"), str) and data.get("notes").strip() else None,
                    reminder_sent=False
                )
                session.add(new_appointment)
                await session.flush()
                await session.commit()

                if session_is_postgres(session):
                    await session.execute(text(f'SET search_path TO "{safe_schema}", public;'))
                try:
                    await session.refresh(new_appointment)
                except Exception:
                    pass

                return {
                    "status": "SUCCESS",
                    "id": new_appointment.id,
                    "patient_name": new_appointment.patient_name,
                    "mobile_number": new_appointment.mobile_number,
                    "doctor_name": new_appointment.doctor_name,
                    "clinic_name": new_appointment.clinic_name,
                    "clinic_address": new_appointment.clinic_address,
                    "date": new_appointment.appointment_date,
                    "time_slot": new_appointment.time_slot,
                    "status": new_appointment.status,
                    "token_number": new_appointment.token_number,
                    "booking_id": new_appointment.booking_id,
                    "appointment_datetime": new_appointment.appointment_datetime.isoformat()
                }
            except Exception as e:
                await session.rollback()
                logger.error(f"Failed to create appointment in schema '{safe_schema}': {e}")
                raise e

    @staticmethod
    async def get_active_appointment_for_phone(phone_number: str, tenant_schema: str = "public") -> Optional[Dict[str, Any]]:
        """
        Retrieves the earliest upcoming confirmed appointment for the patient identified by phone number.
        """
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        digits = "".join(filter(str.isdigit, str(phone_number or "")))
        if not digits:
            return None
        last10 = digits[-10:] if len(digits) >= 10 else digits
        today_str = datetime.now().strftime("%Y-%m-%d")

        async with open_session_for_schema(safe_schema) as session:
            try:

                stmt = select(Appointment).where(
                    and_(
                        Appointment.status == "CONFIRMED",
                        Appointment.mobile_number.like(f"%{last10}"),
                        Appointment.appointment_date >= today_str
                    )
                ).order_by(Appointment.appointment_datetime.asc()).limit(1)

                res = await session.execute(stmt)
                appt = res.scalar_one_or_none()
                if not appt:
                    return None

                return {
                    "id": appt.id,
                    "patient_name": appt.patient_name,
                    "mobile_number": appt.mobile_number,
                    "doctor_id": appt.doctor_id,
                    "doctor_name": appt.doctor_name,
                    "clinic_name": appt.clinic_name,
                    "clinic_address": appt.clinic_address,
                    "appointment_date": appt.appointment_date,
                    "time_slot": appt.time_slot,
                    "appointment_datetime": appt.appointment_datetime.isoformat() if hasattr(appt.appointment_datetime, "isoformat") else str(appt.appointment_datetime),
                    "status": appt.status
                }
            except Exception as e:
                logger.warning(f"Error fetching active appointment for {phone_number} in schema '{safe_schema}': {e}")
                return None

    @staticmethod
    async def get_active_appointment_by_query(query: str, tenant_schema: str = "public") -> Optional[Dict[str, Any]]:
        """
        Looks up an upcoming confirmed appointment by either:
        - 10-digit mobile number, or
        - Booking ID prefix / full ID (e.g. '081AB9A6')
        """
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        clean = (query or "").strip().replace("#", "").strip()
        if not clean:
            return None

        today_str = datetime.now().strftime("%Y-%m-%d")
        digits = "".join(filter(str.isdigit, clean))
        is_phone = len(digits) >= 7

        async with open_session_for_schema(safe_schema) as session:
            try:

                if is_phone:
                    last10 = digits[-10:] if len(digits) >= 10 else digits
                    condition = Appointment.mobile_number.like(f"%{last10}")
                else:
                    condition = Appointment.id.ilike(f"{clean}%")

                stmt = select(Appointment).where(
                    and_(
                        Appointment.status == "CONFIRMED",
                        condition,
                        Appointment.appointment_date >= today_str
                    )
                ).order_by(Appointment.appointment_datetime.asc()).limit(1)

                res = await session.execute(stmt)
                appt = res.scalar_one_or_none()
                if not appt:
                    return None

                return {
                    "id": appt.id,
                    "patient_name": appt.patient_name,
                    "mobile_number": appt.mobile_number,
                    "doctor_id": appt.doctor_id,
                    "doctor_name": appt.doctor_name,
                    "clinic_name": appt.clinic_name,
                    "clinic_address": appt.clinic_address,
                    "appointment_date": appt.appointment_date,
                    "time_slot": appt.time_slot,
                    "appointment_datetime": appt.appointment_datetime.isoformat() if hasattr(appt.appointment_datetime, "isoformat") else str(appt.appointment_datetime),
                    "status": appt.status
                }
            except Exception as e:
                logger.warning(f"Error querying active appointment for '{query}': {e}")
                return None

    @staticmethod
    async def cancel_appointment(appointment_id: str, tenant_schema: str = "public") -> Dict[str, Any]:
        """
        Cancels an appointment and frees up the slot for other patients.
        """
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            try:

                stmt = select(Appointment).where(Appointment.id == appointment_id)
                res = await session.execute(stmt)
                appt = res.scalar_one_or_none()
                if not appt:
                    return {"status": "NOT_FOUND", "error": "Appointment not found"}

                appt.status = "CANCELLED"
                await session.commit()
                return {
                    "status": "SUCCESS",
                    "id": appt.id,
                    "patient_name": appt.patient_name,
                    "doctor_name": appt.doctor_name,
                    "appointment_date": appt.appointment_date,
                    "time_slot": appt.time_slot
                }
            except Exception as e:
                await session.rollback()
                logger.error(f"Error cancelling appointment {appointment_id}: {e}")
                return {"status": "ERROR", "error": str(e)}

    @staticmethod
    async def reschedule_appointment(
        appointment_id: str,
        new_date: str,
        new_time_slot: str,
        tenant_schema: str = "public"
    ) -> Dict[str, Any]:
        """
        Reschedules an appointment to a new date and time slot with double-booking prevention.
        """
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            try:

                stmt = select(Appointment).where(Appointment.id == appointment_id)
                res = await session.execute(stmt)
                appt = res.scalar_one_or_none()
                if not appt:
                    return {"status": "NOT_FOUND", "error": "Appointment not found"}

                # Check if new slot has a clash with another appointment
                clash_stmt = select(Appointment).where(
                    and_(
                        Appointment.id != appointment_id,
                        Appointment.doctor_id == appt.doctor_id,
                        Appointment.appointment_date == new_date,
                        Appointment.time_slot == new_time_slot,
                        Appointment.status.in_(["CONFIRMED", "COMPLETED"])
                    )
                )
                existing_clash = (await session.execute(clash_stmt)).scalar_one_or_none()
                if existing_clash:
                    return {
                        "status": "SLOT_TAKEN",
                        "error": f"The slot {new_time_slot} on {new_date} was just booked by another patient."
                    }

                # Retrieve clinic for timezone
                clinic_res = await session.execute(select(Clinic).where(Clinic.id == appt.clinic_id))
                clinic = clinic_res.scalar_one_or_none()
                tz_name = clinic.timezone if clinic else settings.DEFAULT_CLINIC_TIMEZONE

                utc_dt = DatabaseService.parse_slot_to_utc(new_date, new_time_slot, tz_name=tz_name)

                old_date = appt.appointment_date
                old_time = appt.time_slot

                appt.appointment_date = new_date
                appt.time_slot = new_time_slot
                appt.appointment_datetime = utc_dt
                appt.status = "CONFIRMED"
                if new_date != old_date or appt.token_number is None:
                    appt.token_number = await DatabaseService.get_next_daily_token(session, new_date, appt.clinic_id)
                if new_date != old_date or not appt.booking_id:
                    appt.booking_id = DatabaseService.generate_booking_id(appt.clinic_name, new_date, appt.token_number)
                appt.reminder_sent = False
                appt.reminder_sent_at = None

                await session.commit()
                await session.refresh(appt)

                return {
                    "status": "SUCCESS",
                    "id": appt.id,
                    "patient_name": appt.patient_name,
                    "mobile_number": appt.mobile_number,
                    "doctor_name": appt.doctor_name,
                    "clinic_name": appt.clinic_name,
                    "clinic_address": appt.clinic_address,
                    "old_date": old_date,
                    "old_time": old_time,
                    "date": appt.appointment_date,
                    "time_slot": appt.time_slot,
                    "appointment_datetime": appt.appointment_datetime.isoformat() if hasattr(appt.appointment_datetime, "isoformat") else str(appt.appointment_datetime)
                }
            except Exception as e:
                await session.rollback()
                logger.error(f"Error rescheduling appointment {appointment_id}: {e}")
                return {"status": "ERROR", "error": str(e)}

    @staticmethod
    async def get_unreminded_appointments_between(window_start: datetime, window_end: datetime) -> List[Dict[str, Any]]:
        """
        Queries all active tenant schemas for confirmed, unreminded appointments
        falling within [window_start, window_end], along with each clinic's WhatsApp credentials.
        """
        results: List[Dict[str, Any]] = []
        schemas_to_check: List[str] = ["public"]

        async with AsyncSessionLocal() as session:
            if is_postgres():
                try:
                    await session.execute(text('SET search_path TO public;'))
                    t_res = await session.execute(
                        select(Tenant.schema_name).where(Tenant.status == "ACTIVE")
                    )
                    active_schemas = [sanitize_schema_name(r[0]) for r in t_res.fetchall() if r[0]]
                    if active_schemas:
                        schemas_to_check = active_schemas
                except Exception as e:
                    logger.warning(f"Error listing tenant schemas for reminders: {e}")

            for sch in schemas_to_check:
                try:
                    async with open_session_for_schema(sch) as t_sess:
                        stmt = select(Appointment).where(
                            and_(
                                Appointment.status == "CONFIRMED",
                                Appointment.reminder_sent == False,
                                Appointment.appointment_datetime >= window_start,
                                Appointment.appointment_datetime <= window_end
                            )
                        )
                        res = await t_sess.execute(stmt)
                        appointments = res.scalars().all()
                        if not appointments:
                            continue

                        clinic_res = await t_sess.execute(select(Clinic).limit(1))
                        clinic = clinic_res.scalar_one_or_none()
                        pid = clinic.whatsapp_phone_number_id if clinic else None
                        tok = clinic.whatsapp_access_token if clinic else None

                        for a in appointments:
                            results.append({
                                "id": a.id,
                                "tenant_schema": sch,
                                "patient_name": a.patient_name,
                                "mobile_number": a.mobile_number,
                                "doctor_name": a.doctor_name,
                                "clinic_name": a.clinic_name,
                                "clinic_address": a.clinic_address,
                                "date": a.appointment_date,
                                "time_slot": a.time_slot,
                                "appointment_datetime": a.appointment_datetime,
                                "phone_number_id": pid,
                                "access_token": tok,
                            })
                except Exception as e:
                    logger.warning(f"Error checking reminders in schema '{sch}': {e}")
                    continue

        return results

    @staticmethod
    async def mark_reminder_sent(appointment_id: str, tenant_schema: str = "public"):
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        async with open_session_for_schema(safe_schema) as session:
            if session_is_postgres(session):
                await session.execute(text(f'SET search_path TO "{safe_schema}", public;'))
            stmt = select(Appointment).where(Appointment.id == appointment_id)
            res = await session.execute(stmt)
            appt = res.scalar_one_or_none()
            if appt:
                appt.reminder_sent = True
                appt.reminder_sent_at = datetime.now(timezone.utc)
                await session.commit()

    @staticmethod
    async def get_stats(tenant_schema: str = "clinic_default") -> Dict[str, Any]:
        zero_stats = {
            "total_appointments": 0,
            "today_appointments": 0,
            "confirmed_appointments": 0,
            "cancelled_appointments": 0,
            "total_patients": 0,
            "total_doctors": 0,
            "pending_reminders": 0,
        }
        safe_schema = await DatabaseService.resolve_schema(tenant_schema)
        if not safe_schema or safe_schema == "public":
            return zero_stats

        try:
            async with open_session_for_schema(safe_schema) as session:
                today_str = datetime.now().strftime("%Y-%m-%d")

                total_appts = await session.scalar(select(func.count(Appointment.id)))
                today_appts = await session.scalar(
                    select(func.count(Appointment.id)).where(Appointment.appointment_date == today_str)
                )
                confirmed_appts = await session.scalar(
                    select(func.count(Appointment.id)).where(Appointment.status == "CONFIRMED")
                )
                cancelled_appts = await session.scalar(
                    select(func.count(Appointment.id)).where(Appointment.status == "CANCELLED")
                )
                total_patients = await session.scalar(select(func.count(Patient.id)))
                total_doctors = await session.scalar(select(func.count(Doctor.id)))
                pending_reminders = await session.scalar(
                    select(func.count(Appointment.id)).where(
                        and_(Appointment.status == "CONFIRMED", Appointment.reminder_sent == False)
                    )
                )

                return {
                    "total_appointments": total_appts or 0,
                    "today_appointments": today_appts or 0,
                    "confirmed_appointments": confirmed_appts or 0,
                    "cancelled_appointments": cancelled_appts or 0,
                    "total_patients": total_patients or 0,
                    "total_doctors": total_doctors or 0,
                    "pending_reminders": pending_reminders or 0,
                }
        except Exception as e:
            logger.debug(f"get_stats skipped for unprovisioned schema '{safe_schema}': {e}")
            return zero_stats


db = DatabaseService()
