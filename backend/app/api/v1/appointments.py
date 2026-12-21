import logging
from typing import List, Optional, Tuple, Dict, Any
from datetime import datetime
from fastapi import APIRouter, Depends, HTTPException, Query, status, Response
from sqlalchemy import select, and_, or_, desc, asc, text, func
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db, is_postgres, sanitize_schema_name, open_session_for_schema
from app.models.domain import Appointment, Doctor, Clinic, AdminUser
from app.models.schemas import AppointmentOut, AppointmentCreate, AppointmentUpdate, AppointmentStatusUpdate
from app.services.database_service import db
from app.tools.appointment_tools import get_available_slots
from app.api.v1.auth import get_current_admin, get_optional_admin, require_permission, resolve_user_tenant_schema
from app.core.tenant_context import get_tenant_override

router = APIRouter(prefix="/appointments", tags=["Appointments"])
logger = logging.getLogger("appointments_api")


async def find_appointment_and_schema(
    appointment_id: str,
    db_session: AsyncSession,
    preferred_schema: Optional[str] = None,
    allow_all_schemas: bool = False
) -> Tuple[Optional[Appointment], str]:
    """
    Locates an appointment by ID within the preferred tenant schema (or across all active
    tenant schemas when allow_all_schemas=True for Super Admin) using PostgreSQL savepoints.
    Leaves search_path set to the schema where the appointment was found.
    """
    schemas_to_try: List[str] = []
    if preferred_schema and preferred_schema != "public":
        schemas_to_try.append(sanitize_schema_name(preferred_schema))

    if allow_all_schemas and is_postgres():
        try:
            t_res = await db_session.execute(text("SELECT schema_name FROM public.tenants WHERE status='ACTIVE' ORDER BY created_at ASC;"))
            for (s_name,) in t_res.fetchall():
                safe = sanitize_schema_name(s_name)
                if safe not in schemas_to_try:
                    schemas_to_try.append(safe)
        except Exception:
            pass

    if not schemas_to_try:
        schemas_to_try = ["public"]

    stmt = select(Appointment).where(Appointment.id == appointment_id)

    for s_name in schemas_to_try:
        try:
            async with open_session_for_schema(s_name) as t_sess:
                res = await t_sess.execute(stmt)
                appt = res.scalar_one_or_none()
                if appt:
                    return appt, s_name
        except Exception:
            continue

    return None, schemas_to_try[0]


@router.get("", response_model=List[AppointmentOut])
async def list_appointments(
    response: Response,
    date: Optional[str] = Query(None, description="Filter by exact YYYY-MM-DD"),
    from_date: Optional[str] = Query(None, description="Filter from date YYYY-MM-DD"),
    to_date: Optional[str] = Query(None, description="Filter to date YYYY-MM-DD"),
    status: Optional[str] = Query(None, description="CONFIRMED, COMPLETED, CANCELLED, RESCHEDULED"),
    doctor_id: Optional[str] = None,
    search: Optional[str] = Query(None, description="Search by patient name, mobile, or doctor"),
    sort_by: Optional[str] = Query(None, description="Field to sort by (appointment_date, patient_name, doctor_name, status)"),
    sort_dir: Optional[str] = Query("desc", description="asc or desc"),
    page: Optional[int] = Query(None, ge=1, description="Page number (1-based)"),
    page_size: Optional[int] = Query(None, ge=1, description="Items per page"),
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    current_user: AdminUser = Depends(require_permission("appointments", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    appointments: List[Appointment] = []
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    safe_schema = sanitize_schema_name(tenant_schema) if tenant_schema and tenant_schema != "public" else None

    # Determine schemas to check:
    # - Non-Super Admin: strictly their own tenant schema
    # - Super Admin with selected tenant (X-Tenant-ID/X-Tenant-Schema): ONLY that tenant schema
    # - Super Admin with "All Clinics" (no override): all active tenant schemas
    super_admin_override = get_tenant_override() if current_user.role == "SUPER_ADMIN" else None
    if current_user.role != "SUPER_ADMIN" and safe_schema:
        schemas_to_check = [safe_schema]
    elif current_user.role == "SUPER_ADMIN" and super_admin_override and safe_schema:
        schemas_to_check = [safe_schema]
    else:
        schemas_to_check = [safe_schema] if safe_schema else []
        if is_postgres():
            try:
                t_res = await db_session.execute(text("SELECT schema_name FROM public.tenants WHERE status='ACTIVE' ORDER BY created_at ASC;"))
                for (s_name,) in t_res.fetchall():
                    safe = sanitize_schema_name(s_name)
                    if safe not in schemas_to_check:
                        schemas_to_check.append(safe)
            except Exception:
                pass

    if not schemas_to_check:
        schemas_to_check = ["public"]

    # Build SQL Filter Conditions
    conditions = []
    if date:
        conditions.append(Appointment.appointment_date == date)
    if from_date:
        conditions.append(Appointment.appointment_date >= from_date)
    if to_date:
        conditions.append(Appointment.appointment_date <= to_date)
    if status and status != 'ALL':
        conditions.append(Appointment.status == status.upper())
    if doctor_id:
        conditions.append(Appointment.doctor_id == doctor_id)
    if search:
        search_filter = or_(
            Appointment.patient_name.ilike(f"%{search}%"),
            Appointment.mobile_number.ilike(f"%{search}%"),
            Appointment.doctor_name.ilike(f"%{search}%")
        )
        conditions.append(search_filter)

    # Sorting
    order_clause = desc(Appointment.appointment_datetime)
    is_asc = (sort_dir or "").lower() == "asc"

    if sort_by == "patient_name":
        order_clause = asc(Appointment.patient_name) if is_asc else desc(Appointment.patient_name)
    elif sort_by == "doctor_name":
        order_clause = asc(Appointment.doctor_name) if is_asc else desc(Appointment.doctor_name)
    elif sort_by == "appointment_date":
        order_clause = asc(Appointment.appointment_datetime) if is_asc else desc(Appointment.appointment_datetime)
    elif sort_by == "status":
        order_clause = asc(Appointment.status) if is_asc else desc(Appointment.status)
    elif sort_by == "created_at":
        order_clause = asc(Appointment.created_at) if is_asc else desc(Appointment.created_at)

    # Pagination calculation
    calc_limit: Optional[int] = None
    calc_offset: Optional[int] = None
    if page is not None and page_size is not None:
        calc_limit = page_size
        calc_offset = (page - 1) * page_size
    elif limit is not None:
        calc_limit = limit
        calc_offset = offset or 0

    total_count = 0

    for s_name in schemas_to_check:
        try:
            async with open_session_for_schema(s_name) as t_sess:
                count_stmt = select(func.count(Appointment.id))
                if conditions:
                    count_stmt = count_stmt.where(and_(*conditions))
                c_res = await t_sess.execute(count_stmt)
                schema_count = c_res.scalar_one_or_none() or 0
                total_count += schema_count

                data_stmt = select(Appointment)
                if conditions:
                    data_stmt = data_stmt.where(and_(*conditions))
                data_stmt = data_stmt.order_by(order_clause)
                if calc_limit is not None:
                    data_stmt = data_stmt.limit(calc_limit)
                if calc_offset is not None:
                    data_stmt = data_stmt.offset(calc_offset)

                res = await t_sess.execute(data_stmt)
                for a in res.scalars().all():
                    if not any(existing.id == a.id for existing in appointments):
                        appointments.append(a)
        except Exception as e:
            logger.warning(f"Error querying appointments in schema '{s_name}': {e}")
            continue

    response.headers["X-Total-Count"] = str(total_count)
    return appointments


@router.get("/slots/available")
async def check_available_slots(
    date: str = Query(..., description="Target date YYYY-MM-DD"),
    doctor_id: Optional[str] = None,
    current_user: AdminUser = Depends(get_current_admin),
    db_session: AsyncSession = Depends(get_db)
):
    """
    Returns dynamically computed available slots for the given date,
    filtering out slots that have already been booked.
    """
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    return await get_available_slots(date=date, doctor_id=doctor_id, tenant_schema=tenant_schema)


async def _send_appointment_whatsapp_update(
    appt: Appointment,
    action: str,
    db_session: AsyncSession,
    schema_name: str
) -> None:
    """
    Sends a non-blocking WhatsApp notification when an appointment is confirmed, rescheduled, or cancelled.
    """
    try:
        async with open_session_for_schema(schema_name) as t_sess:
            clinic = (await t_sess.execute(select(Clinic).where(Clinic.id == appt.clinic_id))).scalar_one_or_none()
        phone_id = (clinic.whatsapp_phone_number_id if clinic else None) or None
        token = (clinic.whatsapp_access_token if clinic else None) or None
        if not phone_id or not token:
            return
        from app.services.whatsapp_service import WhatsAppService
        wa_svc = WhatsAppService(phone_number_id=phone_id, access_token=token)
        if not wa_svc._is_configured():
            return
        booking_line = f"• Booking ID: {appt.booking_id}\n" if appt.booking_id else ""
        token_line = f"• Token No: #{appt.token_number}\n" if appt.token_number is not None else ""
        msg = (
            f"Hello *{appt.patient_name}*,\n\n"
            f"Your appointment at *{appt.clinic_name}* has been *{action}*.\n"
            f"{booking_line}"
            f"{token_line}"
            f"• Doctor: {appt.doctor_name}\n"
            f"• Date: {appt.appointment_date}\n"
            f"• Time: {appt.time_slot}"
        )
        await wa_svc.send_text_message(appt.mobile_number, msg)
    except Exception as e:
        logger.debug(f"WhatsApp appointment update skipped: {e}")


@router.post("", response_model=AppointmentOut, status_code=status.HTTP_201_CREATED)
async def create_manual_appointment(
    payload: AppointmentCreate,
    current_user: AdminUser = Depends(require_permission("appointments", "create")),
    db_session: AsyncSession = Depends(get_db)
):
    """
    Manually books an appointment from the Admin Portal into the user's clinic tenant schema.
    """
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    safe_schema = sanitize_schema_name(tenant_schema)

    clean_phone = (payload.mobile_number or "").strip()
    norm_phone = "".join(ch for ch in clean_phone if ch.isdigit())[-10:]
    if norm_phone:
        async with open_session_for_schema(safe_schema) as t_sess:
            same_day_appt = (
                await t_sess.execute(
                    select(Appointment).where(
                        and_(
                            Appointment.appointment_date == payload.appointment_date,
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
                            f"This patient already has an appointment booked on {payload.appointment_date} "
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

    res = await db.create_appointment({
        "patient_name": payload.patient_name,
        "mobile_number": payload.mobile_number,
        "date": payload.appointment_date,
        "time_slot": payload.time_slot,
        "doctor_id": payload.doctor_id,
        "clinic_id": payload.clinic_id,
        "notes": payload.notes,
        "status": "CONFIRMED"
    }, tenant_schema=safe_schema)

    if res.get("status") == "SLOT_TAKEN" or not res.get("id"):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=res.get("error", "This time slot is already booked for the selected doctor.")
        )

    appt, _ = await find_appointment_and_schema(res["id"], db_session, preferred_schema=safe_schema)
    if not appt:
        if is_postgres():
            await db_session.execute(text(f'SET search_path TO "{safe_schema}", public;'))
        stmt = select(Appointment).where(Appointment.id == res["id"])
        appt = (await db_session.execute(stmt)).scalar_one_or_none()
    if appt:
        await _send_appointment_whatsapp_update(appt, "CONFIRMED", db_session, safe_schema)
    return appt


@router.get("/{appointment_id}", response_model=AppointmentOut)
async def get_appointment(
    appointment_id: str,
    current_user: AdminUser = Depends(require_permission("appointments", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    appt, _ = await find_appointment_and_schema(
        appointment_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )
    if not appt:
        raise HTTPException(status_code=404, detail="Appointment not found")
    return appt


@router.patch("/{appointment_id}/status", response_model=AppointmentOut)
async def update_appointment_status(
    appointment_id: str,
    update_data: AppointmentStatusUpdate,
    current_user: AdminUser = Depends(get_current_admin),
    db_session: AsyncSession = Depends(get_db)
):
    # Action permission check: Cancelling requires "delete" permission; Check-In / Reschedule requires "edit"
    required_action = "delete" if update_data.status == "CANCELLED" else "edit"
    if current_user.role == "RECEPTIONIST":
        perms = current_user.permissions or {}
        has_perm = perms.get("appointments", {}).get(required_action, False)
        if not has_perm:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied: You do not have permission to '{required_action}' appointments."
            )

    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    found_appt, matched_schema = await find_appointment_and_schema(
        appointment_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )
    if not found_appt:
        raise HTTPException(status_code=404, detail="Appointment not found")

    async with open_session_for_schema(matched_schema) as t_sess:
        appt = (await t_sess.execute(select(Appointment).where(Appointment.id == appointment_id))).scalar_one_or_none()
        if not appt:
            raise HTTPException(status_code=404, detail="Appointment not found")

        appt.status = update_data.status
        if update_data.new_date and update_data.new_time_slot:
            clash = (await t_sess.execute(
                select(Appointment.id).where(
                    and_(
                        Appointment.doctor_id == appt.doctor_id,
                        Appointment.appointment_date == update_data.new_date,
                        Appointment.time_slot == update_data.new_time_slot,
                        Appointment.status.in_(["CONFIRMED", "COMPLETED", "RESCHEDULED"]),
                        Appointment.id != appt.id,
                    )
                )
            )).scalar_one_or_none()
            if clash:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"The slot {update_data.new_time_slot} on {update_data.new_date} is already booked."
                )
            old_date = appt.appointment_date
            appt.appointment_date = update_data.new_date
            appt.time_slot = update_data.new_time_slot
            appt.appointment_datetime = db.parse_slot_to_utc(update_data.new_date, update_data.new_time_slot)
            if update_data.new_date != old_date or appt.token_number is None:
                appt.token_number = await db.get_next_daily_token(t_sess, update_data.new_date, appt.clinic_id)
            if update_data.new_date != old_date or not appt.booking_id:
                appt.booking_id = db.generate_booking_id(appt.clinic_name, update_data.new_date, appt.token_number)
            appt.reminder_sent = False  # Reset reminder for rescheduled slot

        await t_sess.flush()
        await t_sess.refresh(appt)
        await t_sess.commit()
        if update_data.status in ("CANCELLED", "RESCHEDULED"):
            await _send_appointment_whatsapp_update(appt, update_data.status, db_session, matched_schema)
        return appt


@router.put("/{appointment_id}", response_model=AppointmentOut)
async def update_appointment(
    appointment_id: str,
    payload: AppointmentUpdate,
    current_user: AdminUser = Depends(require_permission("appointments", "edit")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    found_appt, matched_schema = await find_appointment_and_schema(
        appointment_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )
    if not found_appt:
        raise HTTPException(status_code=404, detail="Appointment not found")

    async with open_session_for_schema(matched_schema) as t_sess:
        appt = (await t_sess.execute(select(Appointment).where(Appointment.id == appointment_id))).scalar_one_or_none()
        if not appt:
            raise HTTPException(status_code=404, detail="Appointment not found")

        if payload.patient_name is not None:
            appt.patient_name = payload.patient_name.strip()
        if payload.mobile_number is not None:
            appt.mobile_number = payload.mobile_number.strip()
        if payload.status is not None:
            appt.status = payload.status
        if payload.notes is not None:
            appt.notes = payload.notes.strip() or None

        if payload.doctor_id is not None:
            appt.doctor_id = payload.doctor_id
            doc_stmt = select(Doctor).where(Doctor.id == payload.doctor_id)
            doc = (await t_sess.execute(doc_stmt)).scalar_one_or_none()
            if doc:
                appt.doctor_name = doc.name

        date_changed = payload.appointment_date is not None and payload.appointment_date != appt.appointment_date
        slot_changed = payload.time_slot is not None and payload.time_slot != appt.time_slot

        if payload.appointment_date is not None:
            appt.appointment_date = payload.appointment_date
        if payload.time_slot is not None:
            appt.time_slot = payload.time_slot

        if date_changed or slot_changed:
            if appt.status in ("CONFIRMED", "RESCHEDULED"):
                clash = (await t_sess.execute(
                    select(Appointment.id).where(
                        and_(
                            Appointment.doctor_id == appt.doctor_id,
                            Appointment.appointment_date == appt.appointment_date,
                            Appointment.time_slot == appt.time_slot,
                            Appointment.status.in_(["CONFIRMED", "COMPLETED", "RESCHEDULED"]),
                            Appointment.id != appt.id,
                        )
                    )
                )).scalar_one_or_none()
                if clash:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail=f"The slot {appt.time_slot} on {appt.appointment_date} is already booked."
                    )
            appt.appointment_datetime = db.parse_slot_to_utc(appt.appointment_date, appt.time_slot)
            if date_changed or appt.token_number is None:
                appt.token_number = await db.get_next_daily_token(t_sess, appt.appointment_date, appt.clinic_id)
            if date_changed or not appt.booking_id:
                appt.booking_id = db.generate_booking_id(appt.clinic_name, appt.appointment_date, appt.token_number)
            appt.reminder_sent = False

        await t_sess.flush()
        await t_sess.refresh(appt)
        await t_sess.commit()
        return appt
