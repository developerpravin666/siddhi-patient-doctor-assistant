import io
import os
import logging
from datetime import datetime, timedelta, timezone
from typing import Dict, Any, List, Optional, Sequence, Tuple
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import (
    AsyncSessionLocal,
    is_postgres,
    open_tenant_session,
    provision_tenant_schema,
    provision_tenant_pg_url,
    provision_tenant_sqlite,
    resolve_tenant_sqlite_path,
    sanitize_schema_name,
)
from app.models.domain import Tenant, Clinic, Doctor, Patient, Appointment, AdminUser

logger = logging.getLogger("backup_service")


def _serialize_val(val: Any) -> Any:
    if val is None:
        return ""
    if isinstance(val, datetime):
        return val.isoformat()
    if isinstance(val, (dict, list)):
        import json
        return json.dumps(val)
    return val


def get_tenant_backup_dir(schema_name: str) -> str:
    safe_schema = sanitize_schema_name(schema_name)
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "backups", safe_schema))
    os.makedirs(base_dir, exist_ok=True)
    return base_dir


def _write_sheet(wb: Workbook, title: str, headers: List[str], rows: List[List[Any]]) -> None:
    ws = wb.create_sheet(title=title)
    ws.append(headers)

    header_font = Font(bold=True, color="FFFFFF")
    header_fill = PatternFill(start_color="4F46E5", end_color="4F46E5", fill_type="solid")
    for cell in ws[1]:
        cell.font = header_font
        cell.fill = header_fill
        cell.alignment = Alignment(horizontal="left", vertical="center")

    for row in rows:
        ws.append([_serialize_val(v) for v in row])

    ws.freeze_panes = "A2"
    for col in ws.columns:
        col_letter = col[0].column_letter
        max_len = max((len(str(c.value or "")) for c in col), default=10)
        ws.column_dimensions[col_letter].width = min(max(max_len + 3, 12), 45)


async def export_tenant_excel_bytes(tenant: Tenant) -> Tuple[bytes, str]:
    """
    Exports all tenant tables (Clinics, Doctors, Patients, Appointments, Users)
    into a multi-sheet .xlsx Excel workbook from the tenant's active DB (PostgreSQL or SQLite).
    """
    safe_schema = sanitize_schema_name(tenant.schema_name)
    now_utc = datetime.now(timezone.utc)
    filename = f"{safe_schema}_backup_{now_utc.strftime('%Y%m%d_%H%M%S')}.xlsx"

    wb = Workbook()
    # Remove default empty sheet
    if wb.active is not None:
        wb.remove(wb.active)

    async with open_tenant_session(tenant.schema_name, tenant.db_type, tenant.sqlite_db_path) as t_sess:
        clinics = (await t_sess.execute(select(Clinic))).scalars().all()
        doctors = (await t_sess.execute(select(Doctor))).scalars().all()
        patients = (await t_sess.execute(select(Patient))).scalars().all()
        appointments = (await t_sess.execute(select(Appointment))).scalars().all()
        users = (await t_sess.execute(select(AdminUser))).scalars().all()

    _write_sheet(
        wb,
        "Clinics",
        ["id", "tenant_id", "name", "address", "phone", "timezone", "consultation_hours", "whatsapp_phone_number_id", "created_at"],
        [[c.id, c.tenant_id, c.name, c.address, c.phone, c.timezone, c.consultation_hours, c.whatsapp_phone_number_id, c.created_at] for c in clinics],
    )
    _write_sheet(
        wb,
        "Doctors",
        ["id", "clinic_id", "name", "specialty", "available_days", "leave_dates", "morning_slots", "evening_slots", "slot_duration_minutes", "is_active", "created_at"],
        [[d.id, d.clinic_id, d.name, d.specialty, d.available_days, d.leave_dates, d.morning_slots, d.evening_slots, d.slot_duration_minutes, d.is_active, d.created_at] for d in doctors],
    )
    _write_sheet(
        wb,
        "Patients",
        ["id", "tenant_id", "full_name", "mobile_number", "email", "gender", "age", "address", "status", "is_active", "created_at"],
        [[p.id, p.tenant_id, p.full_name, p.mobile_number, p.email, p.gender, p.age, p.address, p.status, p.is_active, p.created_at] for p in patients],
    )
    _write_sheet(
        wb,
        "Appointments",
        ["id", "clinic_id", "doctor_id", "patient_id", "patient_name", "mobile_number", "doctor_name", "clinic_name", "appointment_date", "time_slot", "status", "notes", "reminder_sent", "created_at"],
        [[a.id, a.clinic_id, a.doctor_id, a.patient_id, a.patient_name, a.mobile_number, a.doctor_name, a.clinic_name, a.appointment_date, a.time_slot, a.status, a.notes, a.reminder_sent, a.created_at] for a in appointments],
    )
    _write_sheet(
        wb,
        "Users",
        ["id", "username", "full_name", "role", "tenant_id", "clinic_id", "permissions", "is_active", "created_at"],
        [[u.id, u.username, u.full_name, u.role, u.tenant_id, u.clinic_id, u.permissions, u.is_active, u.created_at] for u in users],
    )

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf.getvalue(), filename


async def run_tenant_backup_to_disk(tenant: Tenant, db_session: Optional[AsyncSession] = None) -> Dict[str, Any]:
    """
    Generates an Excel (.xlsx) backup on disk for the tenant and updates last_backup_at/file.
    """
    xlsx_bytes, filename = await export_tenant_excel_bytes(tenant)
    backup_dir = get_tenant_backup_dir(tenant.schema_name)
    full_path = os.path.join(backup_dir, filename)
    with open(full_path, "wb") as f:
        f.write(xlsx_bytes)

    now_utc = datetime.now(timezone.utc)
    if db_session is not None:
        tenant.last_backup_at = now_utc
        tenant.last_backup_file = filename
        await db_session.commit()
    else:
        async with AsyncSessionLocal() as sess:
            if is_postgres():
                await sess.execute(text("SET search_path TO public;"))
            t_obj = (await sess.execute(select(Tenant).where(Tenant.id == tenant.id))).scalar_one_or_none()
            if t_obj:
                t_obj.last_backup_at = now_utc
                t_obj.last_backup_file = filename
                await sess.commit()

    logger.info(f"Saved Excel backup for tenant '{tenant.name}' ({tenant.schema_name}) -> {filename} ({len(xlsx_bytes)} bytes)")
    return {
        "filename": filename,
        "size_bytes": len(xlsx_bytes),
        "created_at": now_utc.isoformat(),
    }


def list_tenant_backups(schema_name: str) -> List[Dict[str, Any]]:
    backup_dir = get_tenant_backup_dir(schema_name)
    items: List[Dict[str, Any]] = []
    for fname in os.listdir(backup_dir):
        if fname.endswith(".xlsx"):
            fpath = os.path.join(backup_dir, fname)
            st = os.stat(fpath)
            items.append({
                "filename": fname,
                "size_bytes": st.st_size,
                "created_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            })
    items.sort(key=lambda x: x["created_at"], reverse=True)
    return items


async def check_and_run_scheduled_backups() -> None:
    """
    Periodic APScheduler job checking tenants with DAILY, WEEKLY, or MONTHLY backup schedules.
    """
    try:
        now_utc = datetime.now(timezone.utc)
        async with AsyncSessionLocal() as sess:
            if is_postgres():
                await sess.execute(text("SET search_path TO public;"))
            tenants = (await sess.execute(
                select(Tenant).where(
                    Tenant.status == "ACTIVE",
                    Tenant.backup_frequency.in_(["DAILY", "WEEKLY", "MONTHLY"]),
                )
            )).scalars().all()

        intervals = {
            "DAILY": timedelta(days=1),
            "WEEKLY": timedelta(days=7),
            "MONTHLY": timedelta(days=30),
        }

        for t in tenants:
            freq = (t.backup_frequency or "NONE").upper()
            delta = intervals.get(freq)
            if not delta:
                continue
            last_dt = t.last_backup_at
            if last_dt is not None and last_dt.tzinfo is None:
                last_dt = last_dt.replace(tzinfo=timezone.utc)
            if last_dt is None or (now_utc - last_dt) >= delta:
                try:
                    await run_tenant_backup_to_disk(t)
                except Exception as inner_err:
                    logger.error(f"Scheduled backup failed for tenant '{t.name}': {inner_err}")
    except Exception as e:
        logger.error(f"Error in check_and_run_scheduled_backups: {e}")


def _ensure_utc_dt(dt: Optional[datetime]) -> Optional[datetime]:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


async def _upsert_by_id(dst_sess: AsyncSession, model_cls, row_id: str, values: Dict[str, Any], alt_unique: Optional[Tuple[str, Any]] = None) -> None:
    """Explicitly updates an existing row by primary key (or unique key) or inserts a new one."""
    existing = await dst_sess.get(model_cls, row_id)
    if existing is None and alt_unique is not None:
        col_name, col_val = alt_unique
        stmt = select(model_cls).where(getattr(model_cls, col_name) == col_val)
        existing = (await dst_sess.execute(stmt)).scalar_one_or_none()
    if existing is not None:
        for k, v in values.items():
            if k != "id":
                setattr(existing, k, v)
    else:
        dst_sess.add(model_cls(id=row_id, **values))


async def migrate_tenant_database(
    tenant: Tenant,
    target_db_type: str,
    target_sqlite_path: Optional[str] = None,
    target_pg_url: Optional[str] = None,
) -> Tuple[str, Dict[str, int]]:
    """
    Migrates and upserts tenant clinical data (clinics, doctors, patients, appointments, admin_users)
    when Super Admin switches a tenant between POSTGRESQL (local/cloud) and local SQLITE.
    Returns (resolved_target, synced_counts).
    """
    src_type = (tenant.db_type or "POSTGRESQL").upper()
    dst_type = (target_db_type or "POSTGRESQL").upper()

    resolved_sqlite = (
        resolve_tenant_sqlite_path(tenant.schema_name, target_sqlite_path)
        if dst_type == "SQLITE"
        else None
    )
    resolved_pg_url = (target_pg_url or "").strip() or None if dst_type == "POSTGRESQL" else None

    if dst_type == "SQLITE":
        await provision_tenant_sqlite(resolved_sqlite)  # type: ignore[arg-type]
    elif resolved_pg_url:
        await provision_tenant_pg_url(tenant.schema_name, resolved_pg_url)
    else:
        await provision_tenant_schema(tenant.schema_name)

    if src_type == dst_type and (
        (dst_type == "SQLITE" and resolved_sqlite == tenant.sqlite_db_path)
        or (dst_type == "POSTGRESQL" and (resolved_pg_url or None) == (tenant.pg_connection_url or None))
    ):
        return (resolved_sqlite or tenant.schema_name), {"clinics": 0, "doctors": 0, "patients": 0, "appointments": 0, "users": 0}

    # Read from source DB
    async with open_tenant_session(
        tenant.schema_name,
        src_type,
        tenant.sqlite_db_path,
        pg_connection_url=tenant.pg_connection_url,
    ) as src_sess:
        clinics = (await src_sess.execute(select(Clinic))).scalars().all()
        doctors = (await src_sess.execute(select(Doctor))).scalars().all()
        patients = (await src_sess.execute(select(Patient))).scalars().all()
        appointments = (await src_sess.execute(select(Appointment))).scalars().all()
        users = (await src_sess.execute(select(AdminUser))).scalars().all()

    # Upsert (insert + update) into target DB so both databases stay in sync
    async with open_tenant_session(
        tenant.schema_name,
        dst_type,
        resolved_sqlite,
        pg_connection_url=resolved_pg_url,
    ) as dst_sess:
        for c in clinics:
            await _upsert_by_id(dst_sess, Clinic, c.id, {
                "tenant_id": c.tenant_id,
                "name": c.name,
                "address": c.address,
                "phone": c.phone,
                "timezone": c.timezone,
                "consultation_hours": c.consultation_hours,
                "whatsapp_phone_number_id": c.whatsapp_phone_number_id,
                "whatsapp_business_account_id": c.whatsapp_business_account_id,
                "whatsapp_access_token": c.whatsapp_access_token,
                "whatsapp_verify_token": c.whatsapp_verify_token,
                "bot_config": c.bot_config,
                "created_at": _ensure_utc_dt(c.created_at),
                "updated_at": _ensure_utc_dt(c.updated_at),
            })
        await dst_sess.flush()

        for d in doctors:
            await _upsert_by_id(dst_sess, Doctor, d.id, {
                "clinic_id": d.clinic_id,
                "name": d.name,
                "specialty": d.specialty,
                "available_days": d.available_days,
                "leave_dates": d.leave_dates,
                "morning_slots": d.morning_slots,
                "evening_slots": d.evening_slots,
                "slot_duration_minutes": d.slot_duration_minutes,
                "consultation_fee": d.consultation_fee,
                "show_fee_to_patient": d.show_fee_to_patient,
                "is_active": d.is_active,
                "created_at": _ensure_utc_dt(d.created_at),
                "updated_at": _ensure_utc_dt(d.updated_at),
            })
        await dst_sess.flush()

        for p in patients:
            await _upsert_by_id(dst_sess, Patient, p.id, {
                "tenant_id": p.tenant_id,
                "full_name": p.full_name,
                "mobile_number": p.mobile_number,
                "email": p.email,
                "gender": p.gender,
                "age": p.age,
                "height_cm": p.height_cm,
                "weight_kg": p.weight_kg,
                "address": p.address,
                "status": p.status,
                "is_active": p.is_active,
                "created_at": _ensure_utc_dt(p.created_at),
                "updated_at": _ensure_utc_dt(p.updated_at),
            })
        for a in appointments:
            await _upsert_by_id(dst_sess, Appointment, a.id, {
                "tenant_id": a.tenant_id,
                "clinic_id": a.clinic_id,
                "doctor_id": a.doctor_id,
                "patient_id": a.patient_id,
                "patient_name": a.patient_name,
                "mobile_number": a.mobile_number,
                "doctor_name": a.doctor_name,
                "clinic_name": a.clinic_name,
                "clinic_address": a.clinic_address,
                "appointment_date": a.appointment_date,
                "time_slot": a.time_slot,
                "appointment_datetime": _ensure_utc_dt(a.appointment_datetime),
                "status": a.status,
                "notes": a.notes,
                "reminder_sent": a.reminder_sent,
                "reminder_sent_at": _ensure_utc_dt(a.reminder_sent_at),
                "created_at": _ensure_utc_dt(a.created_at),
                "updated_at": _ensure_utc_dt(a.updated_at),
            })
        for u in users:
            await _upsert_by_id(dst_sess, AdminUser, u.id, {
                "username": u.username,
                "hashed_password": u.hashed_password,
                "full_name": u.full_name,
                "role": u.role,
                "tenant_id": u.tenant_id,
                "clinic_id": u.clinic_id,
                "permissions": u.permissions,
                "is_active": u.is_active,
                "created_at": _ensure_utc_dt(u.created_at),
                "updated_at": _ensure_utc_dt(u.updated_at),
            }, alt_unique=("username", u.username))
        await dst_sess.commit()

    counts = {
        "clinics": len(clinics),
        "doctors": len(doctors),
        "patients": len(patients),
        "appointments": len(appointments),
        "users": len(users),
    }
    logger.info(f"Migrated tenant '{tenant.name}' database from {src_type} to {dst_type}: {counts}")
    return (resolved_sqlite or tenant.schema_name), counts


def _norm_compare_val(val: Any) -> Any:
    if isinstance(val, datetime):
        return _ensure_utc_dt(val)
    return val


def _compare_table_rows(
    table_label: str,
    src_rows: Sequence[Any],
    dst_rows: Sequence[Any],
    compare_fields: List[str],
    name_fn,
    alt_key_attr: Optional[str] = None,
) -> Tuple[Dict[str, int], List[str]]:
    dst_by_id = {r.id: r for r in dst_rows}
    dst_by_alt = {getattr(r, alt_key_attr): r for r in dst_rows if getattr(r, alt_key_attr, None)} if alt_key_attr else {}

    to_insert = 0
    to_update = 0
    unchanged = 0
    matched_dst_ids = set()
    samples: List[str] = []

    for s in src_rows:
        d = dst_by_id.get(s.id)
        if d is None and alt_key_attr:
            d = dst_by_alt.get(getattr(s, alt_key_attr, None))
        if d is None:
            to_insert += 1
            if len(samples) < 5:
                samples.append(f"[{table_label}] New: {name_fn(s)}")
        else:
            matched_dst_ids.add(d.id)
            changed_cols = [
                f for f in compare_fields
                if _norm_compare_val(getattr(s, f, None)) != _norm_compare_val(getattr(d, f, None))
            ]
            if changed_cols:
                to_update += 1
                if len(samples) < 5:
                    diffs = []
                    for col in changed_cols[:2]:
                        sv = getattr(s, col, None)
                        dv = getattr(d, col, None)
                        if col == "hashed_password":
                            diffs.append("password changed")
                        else:
                            diffs.append(f"{col}: '{sv}' vs '{dv}'")
                    samples.append(f"[{table_label}] {name_fn(s)} — {', '.join(diffs)}")
            else:
                unchanged += 1

    only_in_target = sum(1 for d in dst_rows if d.id not in matched_dst_ids)
    summary = {
        "source_count": len(src_rows),
        "target_count": len(dst_rows),
        "to_insert": to_insert,
        "to_update": to_update,
        "unchanged": unchanged,
        "only_in_target": only_in_target,
    }
    return summary, samples


async def compare_tenant_databases(
    tenant: Tenant,
    target_db_type: str,
    target_sqlite_path: Optional[str] = None,
    target_pg_url: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Compares tenant data between current active DB and target DB without modifying either.
    Returns per-table counts (source, target, to_insert, to_update, unchanged, only_in_target)
    and sample change descriptions.
    """
    src_type = (tenant.db_type or "POSTGRESQL").upper()
    dst_type = (target_db_type or "POSTGRESQL").upper()
    resolved_sqlite = (
        resolve_tenant_sqlite_path(tenant.schema_name, target_sqlite_path)
        if dst_type == "SQLITE"
        else None
    )
    resolved_pg_url = (target_pg_url or "").strip() or None if dst_type == "POSTGRESQL" else None

    async with open_tenant_session(
        tenant.schema_name,
        src_type,
        tenant.sqlite_db_path,
        pg_connection_url=tenant.pg_connection_url,
    ) as src_sess:
        src_clinics = (await src_sess.execute(select(Clinic))).scalars().all()
        src_doctors = (await src_sess.execute(select(Doctor))).scalars().all()
        src_patients = (await src_sess.execute(select(Patient))).scalars().all()
        src_appts = (await src_sess.execute(select(Appointment))).scalars().all()
        src_users = (await src_sess.execute(select(AdminUser))).scalars().all()

    dst_clinics: Sequence[Clinic] = []
    dst_doctors: Sequence[Doctor] = []
    dst_patients: Sequence[Patient] = []
    dst_appts: Sequence[Appointment] = []
    dst_users: Sequence[AdminUser] = []

    target_exists = True
    if dst_type == "SQLITE" and resolved_sqlite and not os.path.exists(resolved_sqlite):
        target_exists = False

    if target_exists:
        try:
            async with open_tenant_session(
                tenant.schema_name,
                dst_type,
                resolved_sqlite,
                pg_connection_url=resolved_pg_url,
            ) as dst_sess:
                dst_clinics = (await dst_sess.execute(select(Clinic))).scalars().all()
                dst_doctors = (await dst_sess.execute(select(Doctor))).scalars().all()
                dst_patients = (await dst_sess.execute(select(Patient))).scalars().all()
                dst_appts = (await dst_sess.execute(select(Appointment))).scalars().all()
                dst_users = (await dst_sess.execute(select(AdminUser))).scalars().all()
        except Exception as e:
            logger.debug(f"Target DB compare read skipped (not provisioned yet): {e}")

    c_sum, c_samp = _compare_table_rows(
        "Clinic", src_clinics, dst_clinics,
        ["name", "address", "phone", "timezone", "consultation_hours", "whatsapp_phone_number_id", "bot_config"],
        lambda r: r.name,
    )
    d_sum, d_samp = _compare_table_rows(
        "Doctor", src_doctors, dst_doctors,
        ["name", "specialty", "available_days", "leave_dates", "morning_slots", "evening_slots", "slot_duration_minutes", "consultation_fee", "show_fee_to_patient", "is_active"],
        lambda r: r.name,
    )
    p_sum, p_samp = _compare_table_rows(
        "Patient", src_patients, dst_patients,
        ["full_name", "mobile_number", "email", "gender", "age", "height_cm", "weight_kg", "address", "status", "is_active"],
        lambda r: f"{r.full_name} ({r.mobile_number})",
    )
    a_sum, a_samp = _compare_table_rows(
        "Appointment", src_appts, dst_appts,
        ["patient_name", "mobile_number", "doctor_name", "appointment_date", "time_slot", "status", "notes"],
        lambda r: f"{r.patient_name} ({r.appointment_date} {r.time_slot})",
    )
    u_sum, u_samp = _compare_table_rows(
        "User", src_users, dst_users,
        ["username", "full_name", "role", "permissions", "is_active", "hashed_password"],
        lambda r: f"{r.username} ({r.role})",
        alt_key_attr="username",
    )

    tables = {
        "clinics": c_sum,
        "doctors": d_sum,
        "patients": p_sum,
        "appointments": a_sum,
        "users": u_sum,
    }
    total_to_insert = sum(t["to_insert"] for t in tables.values())
    total_to_update = sum(t["to_update"] for t in tables.values())
    sample_changes = (c_samp + d_samp + p_samp + a_samp + u_samp)[:12]

    return {
        "source_db": src_type,
        "target_db": dst_type,
        "target_location": resolved_sqlite or tenant.schema_name,
        "target_exists": target_exists,
        "total_to_insert": total_to_insert,
        "total_to_update": total_to_update,
        "total_changes": total_to_insert + total_to_update,
        "tables": tables,
        "sample_changes": sample_changes,
    }
