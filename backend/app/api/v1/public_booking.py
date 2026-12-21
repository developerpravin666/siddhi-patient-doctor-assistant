import logging
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import quote, urlencode

import pytz
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.auth import require_permission, resolve_user_tenant_schema
from app.core.database import get_db, is_postgres, open_session_for_schema, sanitize_schema_name
from app.models.domain import AdminUser, Appointment, Clinic, Doctor, Patient, Tenant
from app.services.database_service import DatabaseService
from app.services.whatsapp_service import whatsapp_service

router = APIRouter(tags=["Patient Booking Link"])
logger = logging.getLogger("public_booking_api")


class GenerateBookingLinkRequest(BaseModel):
    doctor_id: Optional[str] = None
    appointment_date: Optional[str] = None
    mobile_number: Optional[str] = None
    patient_name: Optional[str] = None
    send_whatsapp: bool = False
    frontend_origin: Optional[str] = None


class PublicBookAppointmentRequest(BaseModel):
    doctor_id: str
    appointment_date: str
    time_slot: str
    patient_name: str
    mobile_number: str
    email: Optional[str] = None
    gender: Optional[str] = None
    age: Optional[int] = None
    address: Optional[str] = None
    notes: Optional[str] = None


def _normalize_phone_digits(raw: str) -> str:
    digits = re.sub(r"\D", "", raw or "")
    if len(digits) > 10:
        return digits[-10:]
    return digits


def _parse_slot_minutes(slot_str: str) -> Optional[int]:
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*(AM|PM)\s*$", slot_str or "", re.IGNORECASE)
    if not m:
        return None
    h = int(m.group(1))
    mins = int(m.group(2))
    mer = m.group(3).upper()
    if mer == "AM" and h == 12:
        h = 0
    elif mer == "PM" and h != 12:
        h += 12
    return h * 60 + mins


def _is_doctor_working(doctor: Doctor, date_str: str) -> tuple[bool, Optional[str]]:
    if doctor.leave_dates:
        blocked = [d.strip() for d in doctor.leave_dates.split(",") if d.strip()]
        if date_str in blocked:
            return False, f"Dr. {doctor.name} is on leave on {date_str}."
    try:
        dt = datetime.strptime(date_str, "%Y-%m-%d")
        day_short = dt.strftime("%a").lower()
        avail = (doctor.available_days or "Mon,Tue,Wed,Thu,Fri,Sat").lower()
        if day_short not in avail:
            return False, f"Dr. {doctor.name} is not available on {dt.strftime('%A')}s."
    except ValueError:
        return False, "Invalid date format. Use YYYY-MM-DD."
    return True, None


async def _validate_active_tenant(tenant_schema: str, db_session: AsyncSession) -> Tenant:
    safe_schema = sanitize_schema_name(tenant_schema)
    stmt = select(Tenant).where(Tenant.schema_name == safe_schema).limit(1)
    tenant = (await db_session.execute(stmt)).scalar_one_or_none()
    if not tenant or (tenant.status or "").upper() != "ACTIVE":
        raise HTTPException(status_code=404, detail="Clinic booking portal not found or inactive.")
    return tenant


@router.post("/appointments/booking-link")
async def generate_patient_booking_link(
    payload: GenerateBookingLinkRequest,
    request: Request,
    current_user: AdminUser = Depends(require_permission("appointments", "create")),
    db_session: AsyncSession = Depends(get_db),
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    safe_schema = sanitize_schema_name(tenant_schema)

    origin = (payload.frontend_origin or request.headers.get("origin") or "http://localhost:5173").rstrip("/")
    query_params: Dict[str, str] = {}
    if payload.doctor_id:
        query_params["doctor_id"] = payload.doctor_id
    if payload.appointment_date:
        query_params["date"] = payload.appointment_date
    if payload.mobile_number:
        query_params["phone"] = payload.mobile_number.strip()

    qs = f"?{urlencode(query_params)}" if query_params else ""
    booking_url = f"{origin}/book/{safe_schema}{qs}"

    clinic_name = "our clinic"
    custom_phone_id = None
    custom_token = None
    try:
        async with open_session_for_schema(safe_schema) as t_sess:
            clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
            if clinic:
                clinic_name = clinic.name
                custom_phone_id = clinic.whatsapp_phone_number_id
                custom_token = clinic.whatsapp_access_token
    except Exception:
        pass

    greeting = f"Hello {payload.patient_name.strip()}," if payload.patient_name else "Hello,"
    wa_text = (
        f"{greeting}\n"
        f"Please book your appointment at *{clinic_name}* using this link:\n"
        f"{booking_url}\n\n"
        f"Enter your mobile number to prefill your details (if registered) and choose a green available slot."
    )

    phone_digits = re.sub(r"\D", "", payload.mobile_number or "")
    if len(phone_digits) == 10:
        wa_target = f"91{phone_digits}"
    else:
        wa_target = phone_digits

    whatsapp_share_url = (
        f"https://wa.me/{wa_target}?text={quote(wa_text)}"
        if wa_target
        else f"https://wa.me/?text={quote(wa_text)}"
    )

    whatsapp_sent = False
    whatsapp_error = None
    if payload.send_whatsapp:
        if not phone_digits or len(phone_digits) < 10:
            raise HTTPException(status_code=400, detail="Valid patient mobile number is required to send via WhatsApp.")
        try:
            whatsapp_sent = await whatsapp_service.send_text_message(
                recipient_phone=wa_target,
                text=wa_text,
                custom_phone_number_id=custom_phone_id,
                custom_access_token=custom_token,
            )
            if not whatsapp_sent:
                whatsapp_error = "WhatsApp API did not deliver the message (check clinic WhatsApp API config). You can use the Share on WhatsApp link instead."
        except Exception as e:
            whatsapp_error = str(e)

    return {
        "booking_url": booking_url,
        "whatsapp_share_url": whatsapp_share_url,
        "whatsapp_sent": whatsapp_sent,
        "whatsapp_error": whatsapp_error,
        "clinic_name": clinic_name,
        "tenant_schema": safe_schema,
    }


@router.get("/public/booking/{tenant_schema}/info")
async def get_public_booking_info(
    tenant_schema: str,
    db_session: AsyncSession = Depends(get_db),
):
    tenant = await _validate_active_tenant(tenant_schema, db_session)
    safe_schema = sanitize_schema_name(tenant.schema_name)

    async with open_session_for_schema(safe_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
        doctors = (
            await t_sess.execute(select(Doctor).where(Doctor.is_active == True).order_by(Doctor.name))
        ).scalars().all()

    return {
        "tenant_schema": safe_schema,
        "clinic": {
            "id": clinic.id if clinic else f"clinic_{tenant.id[:8]}",
            "name": clinic.name if clinic else tenant.name,
            "address": clinic.address if clinic else "",
            "phone": clinic.phone if clinic else (tenant.owner_phone or ""),
            "timezone": clinic.timezone if clinic else "Asia/Kolkata",
            "consultation_hours": clinic.consultation_hours if clinic else "",
            "show_doctor_fee": bool((clinic.bot_config or {}).get("show_doctor_fee", False)) if clinic else False,
        },
        "doctors": [
            {
                "id": d.id,
                "name": d.name,
                "specialty": d.specialty,
                "available_days": d.available_days,
                "leave_dates": d.leave_dates,
                "morning_slots": d.morning_slots,
                "evening_slots": d.evening_slots,
                "slot_duration_minutes": d.slot_duration_minutes,
                "consultation_fee": d.consultation_fee if getattr(d, "show_fee_to_patient", True) else None,
                "show_fee_to_patient": bool(getattr(d, "show_fee_to_patient", True)),
            }
            for d in doctors
        ],
    }


@router.get("/public/booking/{tenant_schema}/patient-lookup")
async def lookup_public_patient(
    tenant_schema: str,
    mobile_number: str = Query(..., min_length=6),
    date: Optional[str] = Query(None),
    db_session: AsyncSession = Depends(get_db),
):
    tenant = await _validate_active_tenant(tenant_schema, db_session)
    safe_schema = sanitize_schema_name(tenant.schema_name)

    norm = _normalize_phone_digits(mobile_number)
    raw_clean = mobile_number.strip()
    if len(norm) < 6:
        return {"found": False, "patient": None, "existing_appointments": []}

    existing_appointments: List[Dict[str, Any]] = []
    async with open_session_for_schema(safe_schema) as t_sess:
        patient = (
            await t_sess.execute(
                select(Patient)
                .where(
                    or_(
                        Patient.mobile_number == raw_clean,
                        Patient.mobile_number == norm,
                        Patient.mobile_number.ilike(f"%{norm}"),
                    )
                )
                .limit(1)
            )
        ).scalar_one_or_none()

        if date and len(norm) >= 10:
            appts = (
                await t_sess.execute(
                    select(Appointment).where(
                        and_(
                            Appointment.appointment_date == date.strip(),
                            Appointment.status.in_(["CONFIRMED", "RESCHEDULED"]),
                            or_(
                                Appointment.mobile_number == raw_clean,
                                Appointment.mobile_number == norm,
                                Appointment.mobile_number.ilike(f"%{norm}"),
                            ),
                        )
                    )
                )
            ).scalars().all()
            existing_appointments = [
                {
                    "id": a.id,
                    "patient_name": a.patient_name,
                    "mobile_number": a.mobile_number,
                    "doctor_name": a.doctor_name,
                    "clinic_name": a.clinic_name,
                    "appointment_date": a.appointment_date,
                    "time_slot": a.time_slot,
                    "status": a.status,
                }
                for a in appts
            ]

    if not patient:
        return {"found": False, "patient": None, "existing_appointments": existing_appointments}

    return {
        "found": True,
        "patient": {
            "id": patient.id,
            "full_name": patient.full_name,
            "mobile_number": patient.mobile_number,
            "email": patient.email or "",
            "gender": patient.gender or "",
            "age": patient.age,
            "address": patient.address or "",
        },
        "existing_appointments": existing_appointments,
    }


@router.get("/public/booking/{tenant_schema}/slots")
async def get_public_booking_slots(
    tenant_schema: str,
    doctor_id: str = Query(...),
    date: str = Query(...),
    db_session: AsyncSession = Depends(get_db),
):
    tenant = await _validate_active_tenant(tenant_schema, db_session)
    safe_schema = sanitize_schema_name(tenant.schema_name)

    async with open_session_for_schema(safe_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
        doctor = (await t_sess.execute(select(Doctor).where(Doctor.id == doctor_id))).scalar_one_or_none()
        if not doctor:
            raise HTTPException(status_code=404, detail="Selected doctor not found.")

        is_working, reason = _is_doctor_working(doctor, date)

        booked_rows = (
            await t_sess.execute(
                select(Appointment.time_slot).where(
                    and_(
                        Appointment.doctor_id == doctor.id,
                        Appointment.appointment_date == date,
                        Appointment.status.in_(["CONFIRMED", "RESCHEDULED"]),
                    )
                )
            )
        ).scalars().all()

    booked_set = {s.strip().upper() for s in booked_rows if s}

    tz_name = (clinic.timezone if clinic and clinic.timezone else "Asia/Kolkata")
    try:
        tz = pytz.timezone(tz_name)
    except Exception:
        tz = pytz.timezone("Asia/Kolkata")
    now_local = datetime.now(tz)
    today_local = now_local.strftime("%Y-%m-%d")
    now_minutes = now_local.hour * 60 + now_local.minute

    morning_list = [s.strip() for s in (doctor.morning_slots or "").split(",") if s.strip()]
    evening_list = [s.strip() for s in (doctor.evening_slots or "").split(",") if s.strip()]

    slots: List[Dict[str, Any]] = []
    for period, raw_list in (("MORNING", morning_list), ("EVENING", evening_list)):
        for slot_label in raw_list:
            is_booked = slot_label.upper() in booked_set
            slot_mins = _parse_slot_minutes(slot_label)
            is_past = (date < today_local) or (
                date == today_local and slot_mins is not None and slot_mins <= now_minutes
            )
            is_available = is_working and (not is_booked) and (not is_past)
            slots.append(
                {
                    "time_slot": slot_label,
                    "period": period,
                    "is_booked": is_booked,
                    "is_past": is_past,
                    "is_available": is_available,
                    "status": "AVAILABLE" if is_available else ("BOOKED" if is_booked else "UNAVAILABLE"),
                }
            )

    return {
        "date": date,
        "doctor_id": doctor.id,
        "doctor_name": doctor.name,
        "is_working": is_working,
        "message": reason,
        "slots": slots,
    }


@router.post("/public/booking/{tenant_schema}/book", status_code=status.HTTP_201_CREATED)
async def create_public_booking(
    tenant_schema: str,
    payload: PublicBookAppointmentRequest,
    db_session: AsyncSession = Depends(get_db),
):
    tenant = await _validate_active_tenant(tenant_schema, db_session)
    safe_schema = sanitize_schema_name(tenant.schema_name)

    clean_name = payload.patient_name.strip()
    clean_phone = payload.mobile_number.strip()
    norm_phone = _normalize_phone_digits(clean_phone)
    clean_slot = payload.time_slot.strip()
    clean_date = payload.appointment_date.strip()

    if len(clean_name) < 2:
        raise HTTPException(status_code=400, detail="Patient name must be at least 2 characters.")
    if len(norm_phone) < 10:
        raise HTTPException(status_code=400, detail="Please enter a valid 10-digit mobile number.")

    async with open_session_for_schema(safe_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
        doctor = (await t_sess.execute(select(Doctor).where(Doctor.id == payload.doctor_id))).scalar_one_or_none()
        if not doctor:
            raise HTTPException(status_code=404, detail="Selected doctor not found.")

        is_working, reason = _is_doctor_working(doctor, clean_date)
        if not is_working:
            raise HTTPException(status_code=400, detail=reason or "Doctor is unavailable on this date.")

        # Prevent same patient from booking more than one active appointment on the same day
        same_day_appt = (
            await t_sess.execute(
                select(Appointment).where(
                    and_(
                        Appointment.appointment_date == clean_date,
                        Appointment.status.in_(["CONFIRMED", "RESCHEDULED"]),
                        or_(
                            Appointment.mobile_number == clean_phone,
                            Appointment.mobile_number == norm_phone,
                            Appointment.mobile_number.ilike(f"%{norm_phone}"),
                        ),
                    )
                ).limit(1)
            )
        ).scalar_one_or_none()
        if same_day_appt:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail={
                    "message": (
                        f"You already have an appointment booked for {clean_date} "
                        f"at {same_day_appt.time_slot} with {same_day_appt.doctor_name}."
                    ),
                    "existing_booking": {
                        "id": same_day_appt.id,
                        "patient_name": same_day_appt.patient_name,
                        "mobile_number": same_day_appt.mobile_number,
                        "doctor_name": same_day_appt.doctor_name,
                        "clinic_name": same_day_appt.clinic_name,
                        "appointment_date": same_day_appt.appointment_date,
                        "time_slot": same_day_appt.time_slot,
                        "status": same_day_appt.status,
                    },
                },
            )

        # Race-safe double-booking guard
        existing_appt = (
            await t_sess.execute(
                select(Appointment).where(
                    and_(
                        Appointment.doctor_id == doctor.id,
                        Appointment.appointment_date == clean_date,
                        Appointment.time_slot == clean_slot,
                        Appointment.status.in_(["CONFIRMED", "RESCHEDULED"]),
                    )
                )
            )
        ).scalar_one_or_none()
        if existing_appt:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail=f"Slot {clean_slot} on {clean_date} is already booked. Please choose another green slot.",
            )

        # Upsert patient record
        patient = (
            await t_sess.execute(
                select(Patient)
                .where(
                    or_(
                        Patient.mobile_number == clean_phone,
                        Patient.mobile_number == norm_phone,
                        Patient.mobile_number.ilike(f"%{norm_phone}"),
                    )
                )
                .limit(1)
            )
        ).scalar_one_or_none()

        if patient:
            patient.full_name = clean_name
            if payload.email is not None and payload.email.strip():
                patient.email = payload.email.strip()
            if payload.gender is not None and payload.gender.strip():
                patient.gender = payload.gender.strip()
            if payload.age is not None:
                patient.age = payload.age
            if payload.address is not None and payload.address.strip():
                patient.address = payload.address.strip()
        else:
            patient = Patient(
                tenant_id=tenant.id,
                full_name=clean_name,
                mobile_number=norm_phone,
                email=payload.email.strip() if payload.email else None,
                gender=payload.gender.strip() if payload.gender else None,
                age=payload.age,
                address=payload.address.strip() if payload.address else None,
                status="ACTIVE",
                is_active=True,
            )
            t_sess.add(patient)
        await t_sess.flush()

        # Build appointment_datetime
        tz_name = (clinic.timezone if clinic and clinic.timezone else "Asia/Kolkata")
        try:
            tz = pytz.timezone(tz_name)
        except Exception:
            tz = pytz.timezone("Asia/Kolkata")
        mins = _parse_slot_minutes(clean_slot) or 540
        dt_naive = datetime.strptime(clean_date, "%Y-%m-%d").replace(hour=mins // 60, minute=mins % 60)
        appt_dt = tz.localize(dt_naive).astimezone(timezone.utc)

        target_clinic_id = clinic.id if clinic else doctor.clinic_id
        clinic_name_val = clinic.name if clinic else tenant.name
        token_no = await DatabaseService.get_next_daily_token(t_sess, clean_date, target_clinic_id)
        booking_id = DatabaseService.generate_booking_id(clinic_name_val, clean_date, token_no)
        appt = Appointment(
            tenant_id=tenant.id,
            clinic_id=target_clinic_id,
            doctor_id=doctor.id,
            patient_id=patient.id,
            patient_name=clean_name,
            mobile_number=norm_phone,
            doctor_name=doctor.name,
            clinic_name=clinic_name_val,
            clinic_address=clinic.address if clinic else "",
            appointment_date=clean_date,
            time_slot=clean_slot,
            appointment_datetime=appt_dt,
            status="CONFIRMED",
            token_number=token_no,
            booking_id=booking_id,
            notes=payload.notes.strip() if payload.notes else "Booked via patient self-booking link",
        )
        t_sess.add(appt)
        await t_sess.flush()
        await t_sess.refresh(appt)
        await t_sess.commit()

        return {
            "id": appt.id,
            "status": appt.status,
            "token_number": appt.token_number,
            "booking_id": appt.booking_id,
            "patient_name": appt.patient_name,
            "mobile_number": appt.mobile_number,
            "doctor_name": appt.doctor_name,
            "clinic_name": appt.clinic_name,
            "clinic_address": appt.clinic_address,
            "appointment_date": appt.appointment_date,
            "time_slot": appt.time_slot,
        }
