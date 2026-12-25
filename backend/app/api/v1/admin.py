import logging
import json
from datetime import datetime, timedelta, timezone
from typing import List, Dict, Any, Optional
from fastapi import APIRouter, Depends, HTTPException, Query, status, Response
from fastapi.responses import StreamingResponse, FileResponse
from sqlalchemy import select, text, func, asc, desc, or_, and_
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.config import settings
from app.core.database import (
    get_db,
    sanitize_schema_name,
    provision_tenant_schema,
    provision_tenant_pg_url,
    provision_tenant_sqlite,
    resolve_tenant_sqlite_path,
    open_tenant_session,
    open_session_for_schema,
    get_tenant_db_meta,
    mask_pg_url,
    normalize_pg_url,
    is_postgres,
)
from app.core.security import get_password_hash
from app.models.domain import Tenant, Clinic, Doctor, Patient, PatientVisit, Appointment, AdminUser, Specialization, WebhookEvent, SubscriptionInvoice, AuditLog, SubscriptionPlanConfig, Enquiry, get_default_permissions
from app.models.schemas import (
    DoctorOut, DoctorCreate, DoctorUpdate, DoctorStatusUpdate,
    ClinicOut, ClinicCreate, ClinicUpdate,
    PatientOut, PatientCreate, PatientUpdate, PatientStatusUpdate,
    PatientVisitOut, PatientVisitCreate, PatientVisitUpdate,
    TenantOut, TenantCreate, TenantUpdate,
    SubscriptionOut, SubscriptionUpdate, SubscriptionRenewRequest,
    SubscriptionInvoiceOut, BillingUpgradeRequest, BillingSummaryOut, AuditLogOut,
    SubscriptionPlanConfigOut, SubscriptionPlanConfigUpdate, EnquiryOut,
    AdminUserOut, AdminUserCreate, AdminUserUpdate,
    SpecializationOut, SpecializationCreate, SpecializationUpdate, SpecializationStatusUpdate,
    WhatsAppConfigOut, WhatsAppConfigUpdate, WhatsAppTestRequest,
    WebhookEventOut
)
from app.api.v1.auth import get_current_admin, get_optional_admin, require_roles, require_permission, resolve_user_tenant_schema
from app.core.tenant_context import get_tenant_override
from app.services.database_service import db

router = APIRouter(prefix="/admin", tags=["Admin Management"])
logger = logging.getLogger("admin_api")

PLAN_DEFAULTS: Dict[str, Dict[str, Any]] = {
    "TRIAL": {"display_name": "Free Trial", "description": "14-day trial workspace", "days": 14, "max_doctors": 2, "max_staff": 3, "monthly_price": 0, "discount_3m_pct": 10, "discount_1y_pct": 10},
    "BASIC": {"display_name": "Basic", "description": "For single-specialty clinics", "days": 30, "max_doctors": 5, "max_staff": 10, "monthly_price": 999, "discount_3m_pct": 10, "discount_1y_pct": 10},
    "PRO": {"display_name": "Pro", "description": "For growing multi-doctor clinics", "days": 30, "max_doctors": 20, "max_staff": 50, "monthly_price": 2499, "discount_3m_pct": 10, "discount_1y_pct": 10},
    "ENTERPRISE": {"display_name": "Enterprise", "description": "For hospitals & clinic chains", "days": 30, "max_doctors": 100, "max_staff": 250, "monthly_price": 5999, "discount_3m_pct": 10, "discount_1y_pct": 10},
}


async def _ensure_default_plans(db_session: AsyncSession) -> List[SubscriptionPlanConfig]:
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    existing = (await db_session.execute(select(SubscriptionPlanConfig))).scalars().all()
    if not existing:
        for key, cfg in PLAN_DEFAULTS.items():
            db_session.add(SubscriptionPlanConfig(
                plan_key=key,
                display_name=cfg["display_name"],
                description=cfg["description"],
                monthly_price=cfg["monthly_price"],
                max_doctors=cfg["max_doctors"],
                max_staff=cfg["max_staff"],
                trial_days=cfg["days"],
                discount_3m_pct=cfg["discount_3m_pct"],
                discount_1y_pct=cfg["discount_1y_pct"],
                is_active=True,
            ))
        await db_session.commit()
        existing = (await db_session.execute(select(SubscriptionPlanConfig))).scalars().all()
    order = {"TRIAL": 0, "BASIC": 1, "PRO": 2, "ENTERPRISE": 3}
    return sorted(existing, key=lambda p: order.get(p.plan_key, 99))


async def _record_audit_log(
    actor: AdminUser,
    action: str,
    entity_type: str,
    entity_id: Optional[str] = None,
    details: Optional[str] = None,
    tenant_id: Optional[str] = None,
) -> None:
    try:
        from app.core.database import AsyncSessionLocal
        async with AsyncSessionLocal() as a_sess:
            if is_postgres():
                await a_sess.execute(text("SET search_path TO public;"))
            a_sess.add(AuditLog(
                actor_username=actor.username,
                actor_role=actor.role,
                tenant_id=tenant_id if tenant_id is not None else actor.tenant_id,
                action=action,
                entity_type=entity_type,
                entity_id=entity_id,
                details=details,
            ))
            await a_sess.commit()
    except Exception as e:
        logger.debug(f"Audit log skipped: {e}")


async def _get_selected_super_admin_tenant(db_session: AsyncSession) -> Optional[Tenant]:
    """Returns the Tenant selected by Super Admin via X-Tenant-ID/X-Tenant-Schema, or None for 'All Clinics'."""
    override = get_tenant_override()
    if not override:
        return None
    clean = str(override).strip()
    if not clean or clean.upper() == "ALL":
        return None
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    return (
        await db_session.execute(
            select(Tenant).where(or_(Tenant.id == clean, Tenant.schema_name == clean)).limit(1)
        )
    ).scalar_one_or_none()


async def _get_target_schemas(
    current_user: AdminUser,
    db_session: AsyncSession,
    clinic_id: Optional[str] = None,
) -> List[str]:
    """
    Returns [selected_schema] when Super Admin selected a specific tenant (or for non-Super Admin),
    or all active tenant schemas when Super Admin selected 'All Clinics'.
    """
    if current_user.role != "SUPER_ADMIN":
        ts = await resolve_user_tenant_schema(current_user, db_session)
        return [sanitize_schema_name(ts or "clinic_default")]

    if clinic_id:
        c_schema = await resolve_schema_for_clinic(clinic_id, db_session)
        if c_schema:
            return [sanitize_schema_name(c_schema)]

    selected_tenant = await _get_selected_super_admin_tenant(db_session)
    if selected_tenant is not None:
        return [sanitize_schema_name(selected_tenant.schema_name)]

    schemas: List[str] = []
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    res = await db_session.execute(
        select(Tenant.schema_name).where(Tenant.status == "ACTIVE").order_by(Tenant.created_at.asc())
    )
    for s_name in res.scalars().all():
        safe = sanitize_schema_name(s_name) if s_name else "clinic_default"
        if safe not in schemas:
            schemas.append(safe)
    return schemas or ["clinic_default"]


@router.get("/stats")
async def get_admin_dashboard_stats(
    current_user: AdminUser = Depends(require_permission("analytics", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    """
    Returns live KPIs: total appointments, today's appointments, confirmed,
    cancelled, active patients, doctors, and pending reminders.
    When Super Admin selects 'All Clinics', aggregates across all active tenants;
    otherwise filters to the selected tenant.
    """
    schemas = await _get_target_schemas(current_user, db_session)
    if len(schemas) == 1:
        return await db.get_stats(tenant_schema=schemas[0])

    agg = {
        "total_appointments": 0,
        "today_appointments": 0,
        "confirmed_appointments": 0,
        "cancelled_appointments": 0,
        "total_patients": 0,
        "total_doctors": 0,
        "pending_reminders": 0,
    }
    for s_name in schemas:
        try:
            st = await db.get_stats(tenant_schema=s_name)
            for k in agg:
                agg[k] += int(st.get(k, 0) or 0)
        except Exception:
            continue
    return agg


# -----------------------------------------------------------------------------
# Tenant Management (SUPER_ADMIN / Product Owner Only)
# Clinic = Tenant with Dedicated Isolated PostgreSQL Schema
# -----------------------------------------------------------------------------
@router.get("/tenants", response_model=List[TenantOut])
async def list_tenants(
    response: Response,
    search: Optional[str] = Query(None, description="Search clinic name, owner, phone, or email"),
    status_filter: Optional[str] = Query(None, description="ACTIVE, SUSPENDED, INACTIVE"),
    sort_by: Optional[str] = Query(None, description="Column to sort by"),
    sort_dir: Optional[str] = Query("desc", description="asc or desc"),
    page: Optional[int] = Query(None, ge=1),
    page_size: Optional[int] = Query(None, ge=1),
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    stmt = select(Tenant)
    conditions = []
    if search:
        s = f"%{search}%"
        conditions.append(or_(
            Tenant.name.ilike(s),
            Tenant.owner_name.ilike(s),
            Tenant.owner_email.ilike(s),
            Tenant.owner_phone.ilike(s),
            Tenant.schema_name.ilike(s)
        ))
    if status_filter and status_filter != 'ALL':
        conditions.append(Tenant.status == status_filter.upper())

    if conditions:
        stmt = stmt.where(and_(*conditions))

    # Count total
    count_stmt = select(func.count(Tenant.id))
    if conditions:
        count_stmt = count_stmt.where(and_(*conditions))
    c_res = await db_session.execute(count_stmt)
    total_count = c_res.scalar_one_or_none() or 0
    response.headers["X-Total-Count"] = str(total_count)

    # Sort
    is_asc = (sort_dir or "").lower() == "asc"
    if sort_by == "name":
        stmt = stmt.order_by(asc(Tenant.name) if is_asc else desc(Tenant.name))
    elif sort_by == "owner_name":
        stmt = stmt.order_by(asc(Tenant.owner_name) if is_asc else desc(Tenant.owner_name))
    elif sort_by == "status":
        stmt = stmt.order_by(asc(Tenant.status) if is_asc else desc(Tenant.status))
    else:
        stmt = stmt.order_by(asc(Tenant.created_at) if is_asc else desc(Tenant.created_at))

    # Pagination
    if page is not None and page_size is not None:
        stmt = stmt.limit(page_size).offset((page - 1) * page_size)
    elif limit is not None:
        stmt = stmt.limit(limit).offset(offset or 0)

    result = await db_session.execute(stmt)
    return [_safe_tenant_out(t) for t in result.scalars().all()]


def _safe_tenant_out(tenant: Tenant) -> TenantOut:
    out = TenantOut.model_validate(tenant)
    out.pg_connection_url = mask_pg_url(tenant.pg_connection_url)
    return out


@router.post("/tenants/test-pg-connection")
async def test_pg_connection(
    payload: Dict[str, Any],
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    raw_url = (payload.get("pg_connection_url") or "").strip()
    if not raw_url:
        raise HTTPException(status_code=400, detail="PostgreSQL connection string is required.")
    norm = normalize_pg_url(raw_url)
    from sqlalchemy.ext.asyncio import create_async_engine
    test_eng = create_async_engine(norm, pool_pre_ping=True, connect_args={"timeout": 5})
    try:
        async with test_eng.connect() as conn:
            ver = (await conn.execute(text("SELECT version();"))).scalar_one_or_none()
        return {"ok": True, "version": str(ver or "PostgreSQL"), "message": "Connection successful."}
    except Exception as e:
        return {"ok": False, "message": f"Connection failed: {str(e)}"}
    finally:
        await test_eng.dispose()


@router.post("/tenants", response_model=TenantOut, status_code=status.HTTP_201_CREATED)
async def create_tenant(
    payload: TenantCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    # Provision isolated PostgreSQL schema or local SQLite file for this clinic tenant
    schema_name = payload.schema_name or sanitize_schema_name(f"clinic_{payload.name}")
    db_type = (payload.db_type or "SQLITE").strip().upper()
    if db_type not in ("POSTGRESQL", "SQLITE"):
        raise HTTPException(status_code=400, detail="db_type must be POSTGRESQL or SQLITE")
    pg_mode = (payload.pg_mode or "LOCAL").strip().upper()
    if pg_mode not in ("LOCAL", "CLOUD"):
        raise HTTPException(status_code=400, detail="pg_mode must be LOCAL or CLOUD")
    pg_url = (payload.pg_connection_url or "").strip() or None
    backup_freq = (payload.backup_frequency or "NONE").strip().upper()
    if backup_freq not in ("NONE", "DAILY", "WEEKLY", "MONTHLY"):
        raise HTTPException(status_code=400, detail="backup_frequency must be NONE, DAILY, WEEKLY, or MONTHLY")

    sqlite_path: Optional[str] = None
    if db_type == "SQLITE":
        sqlite_path = resolve_tenant_sqlite_path(schema_name, payload.sqlite_db_path)
        await provision_tenant_sqlite(sqlite_path)
    elif pg_url:
        await provision_tenant_pg_url(schema_name, pg_url)
    else:
        await provision_tenant_schema(schema_name)

    plan_key = (payload.subscription_plan or "TRIAL").upper()
    plan_cfg = PLAN_DEFAULTS.get(plan_key, PLAN_DEFAULTS["TRIAL"])
    sub_days = payload.subscription_days or plan_cfg["days"]
    now_utc = datetime.now(timezone.utc)

    tenant = Tenant(
        name=payload.name,
        schema_name=schema_name,
        owner_name=payload.owner_name,
        owner_phone=payload.owner_phone,
        owner_email=payload.owner_email,
        status=payload.status,
        db_type=db_type,
        sqlite_db_path=sqlite_path,
        pg_mode=pg_mode,
        pg_connection_url=pg_url if db_type == "POSTGRESQL" else None,
        backup_frequency=backup_freq,
        subscription_plan=plan_key,
        subscription_status="ACTIVE" if payload.status == "ACTIVE" else "SUSPENDED",
        subscription_start_date=now_utc,
        subscription_end_date=now_utc + timedelta(days=sub_days),
        max_doctors=plan_cfg["max_doctors"],
        max_staff=plan_cfg["max_staff"],
        monthly_price=plan_cfg["monthly_price"],
    )
    db_session.add(tenant)
    await db_session.flush()
    await db_session.commit()
    try:
        await db_session.refresh(tenant)
    except Exception:
        pass

    # 1. Automatically provision initial clinic profile inside the new tenant DB
    clinic_id = f"clinic_{tenant.id[:8]}"
    clinic = Clinic(
        id=clinic_id,
        tenant_id=tenant.id,
        name=payload.name,
        address="Main Facility Address",
        phone=payload.owner_phone or "",
        timezone="Asia/Kolkata",
        consultation_hours="Monday - Saturday: 9:00 AM - 1:00 PM, 4:00 PM - 7:30 PM (Sundays Closed)"
    )

    # 2. Determine initial Clinic Admin credentials
    if payload.owner_email and "@" in payload.owner_email:
        base_username = payload.owner_email.split("@")[0].strip().lower()
    else:
        base_username = schema_name.replace("clinic_", "") + "_admin"

    raw_username = base_username
    existing_u = (await db_session.execute(
        select(AdminUser.id).where(AdminUser.username == raw_username)
    )).scalar_one_or_none()
    if existing_u:
        raw_username = f"{base_username}_{tenant.id[:4]}"

    raw_password = (payload.admin_password or "clinic123").strip()
    hashed_pwd = get_password_hash(raw_password)
    admin_fullname = payload.owner_name or f"{payload.name} Admin"

    if db_type == "SQLITE":
        import uuid
        clinic_admin_id = str(uuid.uuid4())
        clinic_perms = get_default_permissions("CLINIC_ADMIN")
        async with open_tenant_session(schema_name, "SQLITE", sqlite_path) as sq_sess:
            sq_sess.add(clinic)
            sq_sess.add(AdminUser(
                id=clinic_admin_id,
                username=raw_username,
                hashed_password=hashed_pwd,
                full_name=admin_fullname,
                role="CLINIC_ADMIN",
                tenant_id=tenant.id,
                clinic_id=clinic.id,
                permissions=clinic_perms,
                is_active=True,
            ))
            await sq_sess.commit()

        if is_postgres():
            await db_session.execute(text("SET search_path TO public;"))
            await db_session.execute(text("""
                INSERT INTO public.admin_users
                (id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active, created_at, updated_at)
                VALUES (:id, :u, :p, :fn, 'CLINIC_ADMIN', :tid, :cid, CAST(:perms AS json), TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT (username) DO NOTHING;
            """), {
                "id": clinic_admin_id,
                "u": raw_username,
                "p": hashed_pwd,
                "fn": admin_fullname,
                "tid": tenant.id,
                "cid": clinic.id,
                "perms": json.dumps(clinic_perms),
            })
        else:
            db_session.add(AdminUser(
                id=clinic_admin_id,
                username=raw_username,
                hashed_password=hashed_pwd,
                full_name=admin_fullname,
                role="CLINIC_ADMIN",
                tenant_id=tenant.id,
                clinic_id=clinic.id,
                permissions=clinic_perms,
                is_active=True,
            ))
        await db_session.commit()
    elif db_type == "POSTGRESQL" and pg_url:
        import uuid
        clinic_admin_id = str(uuid.uuid4())
        clinic_perms = get_default_permissions("CLINIC_ADMIN")
        async with open_tenant_session(schema_name, "POSTGRESQL", None, pg_connection_url=pg_url) as pg_sess:
            pg_sess.add(clinic)
            pg_sess.add(AdminUser(
                id=clinic_admin_id,
                username=raw_username,
                hashed_password=hashed_pwd,
                full_name=admin_fullname,
                role="CLINIC_ADMIN",
                tenant_id=tenant.id,
                clinic_id=clinic.id,
                permissions=clinic_perms,
                is_active=True,
            ))
            await pg_sess.commit()

        if is_postgres():
            await db_session.execute(text("SET search_path TO public;"))
            await db_session.execute(text("""
                INSERT INTO public.admin_users
                (id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active, created_at, updated_at)
                VALUES (:id, :u, :p, :fn, 'CLINIC_ADMIN', :tid, :cid, CAST(:perms AS json), TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                ON CONFLICT (username) DO NOTHING;
            """), {
                "id": clinic_admin_id,
                "u": raw_username,
                "p": hashed_pwd,
                "fn": admin_fullname,
                "tid": tenant.id,
                "cid": clinic.id,
                "perms": json.dumps(clinic_perms),
            })
        else:
            db_session.add(AdminUser(
                id=clinic_admin_id,
                username=raw_username,
                hashed_password=hashed_pwd,
                full_name=admin_fullname,
                role="CLINIC_ADMIN",
                tenant_id=tenant.id,
                clinic_id=clinic.id,
                permissions=clinic_perms,
                is_active=True,
            ))
        await db_session.commit()
    elif is_postgres():
        # Insert clinic into tenant schema
        await db_session.execute(text(f'SET search_path TO "{schema_name}", public;'))
        db_session.add(clinic)
        await db_session.flush()

        import uuid
        clinic_admin_id = str(uuid.uuid4())
        clinic_perms = json.dumps(get_default_permissions("CLINIC_ADMIN"))

        # Insert Clinic Admin in tenant schema admin_users
        await db_session.execute(text(f"""
            INSERT INTO "{schema_name}".admin_users 
            (id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active, created_at, updated_at)
            VALUES (:id, :u, :p, :fn, 'CLINIC_ADMIN', :tid, :cid, CAST(:perms AS json), TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT (id) DO NOTHING;
        """), {
            "id": clinic_admin_id,
            "u": raw_username,
            "p": hashed_pwd,
            "fn": admin_fullname,
            "tid": tenant.id,
            "cid": clinic.id,
            "perms": clinic_perms
        })

        # Also insert into public.admin_users for login resolution (never overwrite existing users)
        await db_session.execute(text("""
            INSERT INTO public.admin_users 
            (id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active, created_at, updated_at)
            VALUES (:id, :u, :p, :fn, 'CLINIC_ADMIN', :tid, :cid, CAST(:perms AS json), TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT (username) DO NOTHING;
        """), {
            "id": clinic_admin_id,
            "u": raw_username,
            "p": hashed_pwd,
            "fn": admin_fullname,
            "tid": tenant.id,
            "cid": clinic.id,
            "perms": clinic_perms
        })
        await db_session.commit()
    else:
        db_session.add(clinic)
        db_session.add(AdminUser(
            username=raw_username,
            hashed_password=hashed_pwd,
            full_name=admin_fullname,
            role="CLINIC_ADMIN",
            tenant_id=tenant.id,
            clinic_id=clinic.id,
            permissions=get_default_permissions("CLINIC_ADMIN"),
            is_active=True
        ))
        await db_session.commit()

    logger.info(f"Clinic Tenant '{tenant.name}' provisioned with schema '{schema_name}' and Clinic Admin '{raw_username}' by '{current_user.username}'")
    if payload.owner_email:
        try:
            from app.services.email_service import email_service
            await email_service.send_clinic_onboarding_email(
                to_email=payload.owner_email.strip().lower(),
                clinic_name=tenant.name,
                owner_name=admin_fullname,
                username=raw_username,
                temp_password=raw_password,
                plan_name=plan_key,
                trial_days=sub_days,
            )
        except Exception as mail_err:
            logger.warning(f"Onboarding email skipped for tenant '{tenant.name}': {mail_err}")
    return _safe_tenant_out(tenant)


@router.get("/tenants/{tenant_id}", response_model=TenantOut)
async def get_tenant(
    tenant_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    stmt = select(Tenant).where(Tenant.id == tenant_id)
    tenant = (await db_session.execute(stmt)).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return _safe_tenant_out(tenant)


@router.put("/tenants/{tenant_id}", response_model=TenantOut)
async def update_tenant(
    tenant_id: str,
    payload: TenantUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    stmt = select(Tenant).where(Tenant.id == tenant_id)
    tenant = (await db_session.execute(stmt)).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    if payload.name is not None:
        tenant.name = payload.name
    if payload.owner_name is not None:
        tenant.owner_name = payload.owner_name
    if payload.owner_phone is not None:
        tenant.owner_phone = payload.owner_phone
    if payload.owner_email is not None:
        tenant.owner_email = payload.owner_email
    if payload.status is not None:
        tenant.status = payload.status
    if payload.backup_frequency is not None:
        bf = payload.backup_frequency.strip().upper()
        if bf not in ("NONE", "DAILY", "WEEKLY", "MONTHLY"):
            raise HTTPException(status_code=400, detail="backup_frequency must be NONE, DAILY, WEEKLY, or MONTHLY")
        tenant.backup_frequency = bf

    async def _sync_tenant_clinic_profile(target_db_type: str, target_sqlite: Optional[str], target_pg_url: Optional[str]) -> None:
        if payload.name is None and payload.owner_phone is None:
            return
        try:
            async with open_tenant_session(
                tenant.schema_name,
                target_db_type,
                target_sqlite,
                pg_connection_url=target_pg_url,
            ) as t_sess:
                c_row = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
                if c_row:
                    if payload.name is not None:
                        c_row.name = payload.name
                    if payload.owner_phone is not None:
                        c_row.phone = payload.owner_phone
                    await t_sess.commit()
        except Exception as sync_err:
            logger.warning(f"Failed to sync clinic profile into {target_db_type} for '{tenant.schema_name}': {sync_err}")

    if payload.pg_mode is not None:
        pm = payload.pg_mode.strip().upper()
        if pm not in ("LOCAL", "CLOUD"):
            raise HTTPException(status_code=400, detail="pg_mode must be LOCAL or CLOUD")
        tenant.pg_mode = pm

    current_db = (tenant.db_type or "POSTGRESQL").upper()
    current_sqlite = tenant.sqlite_db_path
    current_pg_url = tenant.pg_connection_url

    next_pg_url = current_pg_url
    if payload.pg_connection_url is not None:
        raw_pg = payload.pg_connection_url.strip()
        if "******" not in raw_pg:
            next_pg_url = raw_pg or None

    db_is_changing = False
    target_db = current_db
    if payload.db_type is not None:
        target_db = payload.db_type.strip().upper()
        if target_db not in ("POSTGRESQL", "SQLITE"):
            raise HTTPException(status_code=400, detail="db_type must be POSTGRESQL or SQLITE")
        db_is_changing = (
            target_db != current_db
            or (target_db == "SQLITE" and bool(payload.sqlite_db_path) and payload.sqlite_db_path != current_sqlite)
            or (target_db == "POSTGRESQL" and (next_pg_url or None) != (current_pg_url or None))
        )

    if not db_is_changing or payload.migrate_data:
        await _sync_tenant_clinic_profile(current_db, current_sqlite, current_pg_url)

    sync_summary = ""
    if db_is_changing:
        if payload.migrate_data:
            from app.services.backup_service import migrate_tenant_database
            migrated_target, sync_counts = await migrate_tenant_database(
                tenant,
                target_db,
                payload.sqlite_db_path,
                target_pg_url=next_pg_url if target_db == "POSTGRESQL" else None,
            )
            logger.info(f"Tenant '{tenant.name}' DB switched with sync -> {target_db}: {sync_counts}")
            sync_summary = f", synced={sync_counts}"
        else:
            if target_db == "SQLITE":
                migrated_target = resolve_tenant_sqlite_path(tenant.schema_name, payload.sqlite_db_path)
                await provision_tenant_sqlite(migrated_target)
            elif next_pg_url:
                await provision_tenant_pg_url(tenant.schema_name, next_pg_url)
                migrated_target = tenant.schema_name
            else:
                await provision_tenant_schema(tenant.schema_name)
                migrated_target = tenant.schema_name
            sync_summary = ", sync=skipped"
        tenant.db_type = target_db
        tenant.sqlite_db_path = migrated_target if target_db == "SQLITE" else None
        tenant.pg_connection_url = next_pg_url if target_db == "POSTGRESQL" else None
        if not payload.migrate_data:
            await _sync_tenant_clinic_profile(target_db, tenant.sqlite_db_path, tenant.pg_connection_url)
    elif target_db == "POSTGRESQL":
        tenant.pg_connection_url = next_pg_url

    await db_session.flush()
    await db_session.commit()
    try:
        await db_session.refresh(tenant)
    except Exception:
        pass
    await _record_audit_log(
        current_user,
        "TENANT_UPDATED",
        "tenant",
        tenant.id,
        f"Updated clinic '{tenant.name}' (db={tenant.db_type}, pg_mode={tenant.pg_mode}, backup={tenant.backup_frequency}{sync_summary})",
        tenant_id=tenant.id,
    )
    return _safe_tenant_out(tenant)


@router.get("/tenants/{tenant_id}/db-compare")
async def compare_tenant_db_data(
    tenant_id: str,
    target_db_type: str,
    sqlite_db_path: Optional[str] = None,
    pg_connection_url: Optional[str] = None,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    target_db = (target_db_type or "").strip().upper()
    if target_db not in ("POSTGRESQL", "SQLITE"):
        raise HTTPException(status_code=400, detail="target_db_type must be POSTGRESQL or SQLITE")

    stmt = select(Tenant).where(Tenant.id == tenant_id)
    tenant = (await db_session.execute(stmt)).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    clean_pg = (pg_connection_url or "").strip() or None
    if clean_pg and "******" in clean_pg:
        clean_pg = tenant.pg_connection_url

    from app.services.backup_service import compare_tenant_databases
    return await compare_tenant_databases(tenant, target_db, sqlite_db_path, target_pg_url=clean_pg)


# -----------------------------------------------------------------------------
# Tenant Excel Backup Endpoints (SUPER_ADMIN only)
# -----------------------------------------------------------------------------
@router.get("/tenants/{tenant_id}/backup/download")
async def download_tenant_excel_backup(
    tenant_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    import io
    from app.services.backup_service import export_tenant_excel_bytes
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    xlsx_bytes, filename = await export_tenant_excel_bytes(tenant)
    tenant.last_backup_at = datetime.now(timezone.utc)
    tenant.last_backup_file = filename
    await db_session.commit()
    await _record_audit_log(current_user, "TENANT_BACKUP_DOWNLOADED", "tenant", tenant.id, f"Downloaded Excel backup {filename}", tenant_id=tenant.id)

    return StreamingResponse(
        io.BytesIO(xlsx_bytes),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/tenants/{tenant_id}/backup/run")
async def trigger_tenant_backup(
    tenant_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    from app.services.backup_service import run_tenant_backup_to_disk
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    meta = await run_tenant_backup_to_disk(tenant, db_session=db_session)
    await _record_audit_log(current_user, "TENANT_BACKUP_CREATED", "tenant", tenant.id, f"Saved Excel backup {meta['filename']}", tenant_id=tenant.id)
    return meta


@router.get("/tenants/{tenant_id}/backups")
async def get_tenant_backups(
    tenant_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    from app.services.backup_service import list_tenant_backups
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")
    return list_tenant_backups(tenant.schema_name)


@router.get("/tenants/{tenant_id}/backups/{filename}")
async def download_saved_tenant_backup(
    tenant_id: str,
    filename: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    import os
    from app.services.backup_service import get_tenant_backup_dir
    if "/" in filename or "\\" in filename or ".." in filename or not filename.endswith(".xlsx"):
        raise HTTPException(status_code=400, detail="Invalid backup filename")
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Tenant not found")

    full_path = os.path.join(get_tenant_backup_dir(tenant.schema_name), filename)
    if not os.path.isfile(full_path):
        raise HTTPException(status_code=404, detail="Backup file not found")
    return FileResponse(
        full_path,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename=filename,
    )


# -----------------------------------------------------------------------------
# Subscription Management (SUPER_ADMIN only)
# -----------------------------------------------------------------------------
@router.get("/subscriptions", response_model=List[SubscriptionOut])
async def list_subscriptions(
    status_filter: Optional[str] = Query(None, description="ACTIVE, INACTIVE, EXPIRED, SUSPENDED"),
    plan: Optional[str] = Query(None, description="TRIAL, BASIC, PRO, ENTERPRISE"),
    search: Optional[str] = Query(None),
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    selected_tenant = await _get_selected_super_admin_tenant(db_session)
    stmt = select(Tenant).order_by(Tenant.created_at.desc())
    if selected_tenant is not None:
        stmt = stmt.where(Tenant.id == selected_tenant.id)
    tenants = (await db_session.execute(stmt)).scalars().all()
    now_utc = datetime.now(timezone.utc)
    results: List[Dict[str, Any]] = []

    for t in tenants:
        sub_status = (getattr(t, "subscription_status", None) or ("ACTIVE" if t.status == "ACTIVE" else "SUSPENDED")).upper()
        end_dt = getattr(t, "subscription_end_date", None)
        days_remaining: Optional[int] = None
        if end_dt is not None:
            end_aware = end_dt if end_dt.tzinfo else end_dt.replace(tzinfo=timezone.utc)
            days_remaining = (end_aware - now_utc).days
            if end_aware < now_utc and sub_status == "ACTIVE":
                sub_status = "EXPIRED"

        sub_plan = (getattr(t, "subscription_plan", None) or "TRIAL").upper()
        if status_filter and status_filter != "ALL" and sub_status != status_filter.upper():
            continue
        if plan and plan != "ALL" and sub_plan != plan.upper():
            continue
        if search:
            q = search.lower().strip()
            if not any(q in (val or "").lower() for val in [t.name, t.owner_name, t.owner_email, t.schema_name]):
                continue

        # Count active staff in public.admin_users
        staff_count = await db_session.scalar(
            select(func.count(AdminUser.id)).where(
                and_(AdminUser.tenant_id == t.id, AdminUser.is_active == True)
            )
        ) or 0

        # Count active doctors in tenant schema
        doctors_count = 0
        try:
            safe_sch = sanitize_schema_name(t.schema_name)
            if is_postgres():
                await db_session.execute(text(f'SET search_path TO "{safe_sch}", public;'))
            doctors_count = await db_session.scalar(
                select(func.count(Doctor.id)).where(Doctor.is_active == True)
            ) or 0
        except Exception:
            doctors_count = 0

        results.append({
            "tenant_id": t.id,
            "clinic_name": t.name,
            "schema_name": t.schema_name,
            "owner_name": t.owner_name,
            "owner_phone": t.owner_phone,
            "owner_email": t.owner_email,
            "subscription_plan": sub_plan,
            "subscription_status": sub_status,
            "subscription_start_date": getattr(t, "subscription_start_date", None),
            "subscription_end_date": end_dt,
            "days_remaining": days_remaining,
            "max_doctors": getattr(t, "max_doctors", 5) or 5,
            "max_staff": getattr(t, "max_staff", 10) or 10,
            "active_doctors_count": doctors_count,
            "active_staff_count": staff_count,
            "monthly_price": getattr(t, "monthly_price", 0) or 0,
            "billing_notes": getattr(t, "billing_notes", None),
            "created_at": t.created_at,
            "updated_at": t.updated_at,
        })

    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    return results


@router.put("/subscriptions/{tenant_id}", response_model=TenantOut)
async def update_subscription(
    tenant_id: str,
    payload: SubscriptionUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Clinic tenant not found")

    if payload.subscription_plan is not None:
        tenant.subscription_plan = payload.subscription_plan.upper()
    if payload.subscription_status is not None:
        new_sub_status = payload.subscription_status.upper()
        tenant.subscription_status = new_sub_status
        tenant.status = "ACTIVE" if new_sub_status == "ACTIVE" else "SUSPENDED"
        tenant.is_active = new_sub_status == "ACTIVE"
    if payload.subscription_start_date is not None:
        tenant.subscription_start_date = payload.subscription_start_date
    if payload.subscription_end_date is not None:
        tenant.subscription_end_date = payload.subscription_end_date
    if payload.max_doctors is not None:
        tenant.max_doctors = payload.max_doctors
    if payload.max_staff is not None:
        tenant.max_staff = payload.max_staff
    if payload.monthly_price is not None:
        tenant.monthly_price = payload.monthly_price
    if payload.billing_notes is not None:
        tenant.billing_notes = payload.billing_notes

    await db_session.commit()
    await db_session.refresh(tenant)
    if tenant.owner_email:
        try:
            from app.services.email_service import email_service
            await email_service.send_subscription_updated_email(
                to_email=tenant.owner_email,
                clinic_name=tenant.name,
                plan=tenant.subscription_plan,
                status=tenant.subscription_status,
                end_date=tenant.subscription_end_date.strftime("%Y-%m-%d") if tenant.subscription_end_date else None,
                amount=tenant.monthly_price,
            )
        except Exception as mail_err:
            logger.warning(f"Subscription update email skipped: {mail_err}")
    logger.info(f"Subscription updated for clinic '{tenant.name}' ({tenant.subscription_plan}/{tenant.subscription_status}) by '{current_user.username}'")
    return tenant


@router.post("/subscriptions/{tenant_id}/renew", response_model=TenantOut)
async def renew_subscription(
    tenant_id: str,
    payload: SubscriptionRenewRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Clinic tenant not found")

    now_utc = datetime.now(timezone.utc)
    base_dt = now_utc
    if tenant.subscription_end_date:
        existing_end = tenant.subscription_end_date if tenant.subscription_end_date.tzinfo else tenant.subscription_end_date.replace(tzinfo=timezone.utc)
        if existing_end > now_utc:
            base_dt = existing_end

    if payload.subscription_plan:
        plan_key = payload.subscription_plan.upper()
        tenant.subscription_plan = plan_key
        plans_list = await _ensure_default_plans(db_session)
        matched_plan = next((p for p in plans_list if p.plan_key == plan_key), None)
        if matched_plan:
            tenant.max_doctors = matched_plan.max_doctors
            tenant.max_staff = matched_plan.max_staff
            tenant.monthly_price = matched_plan.monthly_price
        elif plan_key in PLAN_DEFAULTS:
            tenant.max_doctors = PLAN_DEFAULTS[plan_key]["max_doctors"]
            tenant.max_staff = PLAN_DEFAULTS[plan_key]["max_staff"]
            tenant.monthly_price = PLAN_DEFAULTS[plan_key]["monthly_price"]

    if not tenant.subscription_start_date:
        tenant.subscription_start_date = now_utc
    tenant.subscription_end_date = base_dt + timedelta(days=payload.days)
    tenant.subscription_status = "ACTIVE"
    tenant.status = "ACTIVE"
    tenant.is_active = True

    await db_session.commit()
    await db_session.refresh(tenant)
    await _record_audit_log(
        current_user,
        "SUBSCRIPTION_RENEWED",
        "tenant",
        tenant.id,
        f"Renewed +{payload.days}d ({tenant.subscription_plan}) until {tenant.subscription_end_date.date()}",
        tenant_id=tenant.id,
    )
    logger.info(f"Subscription renewed +{payload.days}d for clinic '{tenant.name}' until {tenant.subscription_end_date.date()} by '{current_user.username}'")
    if tenant.owner_email:
        try:
            from app.services.email_service import email_service
            await email_service.send_subscription_updated_email(
                to_email=tenant.owner_email,
                clinic_name=tenant.name,
                plan=tenant.subscription_plan,
                status=tenant.subscription_status,
                end_date=tenant.subscription_end_date.strftime("%Y-%m-%d") if tenant.subscription_end_date else None,
                amount=tenant.monthly_price,
            )
        except Exception as mail_err:
            logger.warning(f"Subscription renewal email skipped: {mail_err}")
    return tenant


# -----------------------------------------------------------------------------
# Clinic Self-Service Billing & Invoices (CLINIC_ADMIN)
# -----------------------------------------------------------------------------
@router.get("/billing/me", response_model=BillingSummaryOut)
async def get_my_billing(
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    tenant = None
    if current_user.tenant_id:
        tenant = (await db_session.execute(select(Tenant).where(Tenant.id == current_user.tenant_id))).scalar_one_or_none()
    if not tenant and current_user.role == "SUPER_ADMIN":
        tenant = (await db_session.execute(select(Tenant).order_by(Tenant.created_at.asc()).limit(1))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="No clinic subscription found for this account.")

    now_utc = datetime.now(timezone.utc)
    days_remaining: Optional[int] = None
    sub_status = (tenant.subscription_status or "ACTIVE").upper()
    if tenant.subscription_end_date:
        end_aware = tenant.subscription_end_date if tenant.subscription_end_date.tzinfo else tenant.subscription_end_date.replace(tzinfo=timezone.utc)
        days_remaining = (end_aware - now_utc).days
        if end_aware < now_utc and sub_status == "ACTIVE":
            sub_status = "EXPIRED"

    staff_count = await db_session.scalar(
        select(func.count(AdminUser.id)).where(and_(AdminUser.tenant_id == tenant.id, AdminUser.is_active == True))
    ) or 0

    doctors_count = 0
    try:
        safe_sch = sanitize_schema_name(tenant.schema_name)
        if is_postgres():
            await db_session.execute(text(f'SET search_path TO "{safe_sch}", public;'))
        doctors_count = await db_session.scalar(select(func.count(Doctor.id)).where(Doctor.is_active == True)) or 0
    except Exception:
        doctors_count = 0

    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    invoices = (await db_session.execute(
        select(SubscriptionInvoice)
        .where(SubscriptionInvoice.tenant_id == tenant.id)
        .order_by(SubscriptionInvoice.created_at.desc())
        .limit(50)
    )).scalars().all()

    return {
        "tenant_id": tenant.id,
        "clinic_name": tenant.name,
        "subscription_plan": (tenant.subscription_plan or "TRIAL").upper(),
        "subscription_status": sub_status,
        "subscription_start_date": tenant.subscription_start_date,
        "subscription_end_date": tenant.subscription_end_date,
        "days_remaining": days_remaining,
        "max_doctors": tenant.max_doctors or 5,
        "max_staff": tenant.max_staff or 10,
        "active_doctors_count": doctors_count,
        "active_staff_count": staff_count,
        "monthly_price": tenant.monthly_price or 0,
        "invoices": invoices,
    }


@router.post("/billing/upgrade", response_model=SubscriptionInvoiceOut, status_code=status.HTTP_201_CREATED)
async def upgrade_my_subscription(
    payload: BillingUpgradeRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    import uuid
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    tenant = None
    if current_user.tenant_id:
        tenant = (await db_session.execute(select(Tenant).where(Tenant.id == current_user.tenant_id))).scalar_one_or_none()
    if not tenant:
        raise HTTPException(status_code=404, detail="Clinic tenant not found")

    plan_key = payload.subscription_plan.strip().upper()
    if plan_key not in ("BASIC", "PRO", "ENTERPRISE"):
        raise HTTPException(status_code=400, detail="Invalid plan. Choose BASIC, PRO, or ENTERPRISE.")

    plans_list = await _ensure_default_plans(db_session)
    plan_obj = next((p for p in plans_list if p.plan_key == plan_key), None)
    if not plan_obj or not plan_obj.is_active:
        raise HTTPException(status_code=400, detail="Selected plan is not available.")

    now_utc = datetime.now(timezone.utc)
    base_dt = now_utc
    if tenant.subscription_end_date:
        existing_end = tenant.subscription_end_date if tenant.subscription_end_date.tzinfo else tenant.subscription_end_date.replace(tzinfo=timezone.utc)
        if existing_end > now_utc:
            base_dt = existing_end

    duration_days = 365 if payload.months == 12 else (90 if payload.months == 3 else 30 * payload.months)
    period_end = base_dt + timedelta(days=duration_days)
    base_amount = plan_obj.monthly_price * payload.months
    discount_pct = plan_obj.discount_3m_pct if payload.months == 3 else (plan_obj.discount_1y_pct if payload.months == 12 else 0)
    total_amount = round(base_amount * (100 - max(0, min(90, discount_pct))) / 100)

    tenant.subscription_plan = plan_key
    tenant.subscription_status = "ACTIVE"
    tenant.status = "ACTIVE"
    tenant.is_active = True
    if not tenant.subscription_start_date:
        tenant.subscription_start_date = now_utc
    tenant.subscription_end_date = period_end
    tenant.max_doctors = plan_obj.max_doctors
    tenant.max_staff = plan_obj.max_staff
    tenant.monthly_price = plan_obj.monthly_price

    inv_num = f"INV-{now_utc.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    invoice = SubscriptionInvoice(
        tenant_id=tenant.id,
        clinic_name=tenant.name,
        invoice_number=inv_num,
        plan=plan_key,
        amount=total_amount,
        currency="INR",
        status="PAID",
        payment_method=payload.payment_method,
        payment_reference=payload.payment_reference or f"TXN-{uuid.uuid4().hex[:8].upper()}",
        period_start=base_dt,
        period_end=period_end,
    )
    db_session.add(invoice)
    await db_session.commit()
    await db_session.refresh(invoice)

    await _record_audit_log(
        current_user,
        "BILLING_PLAN_UPGRADED",
        "subscription_invoice",
        invoice.id,
        f"Upgraded to {plan_key} for {payload.months} month(s), amount INR {total_amount} ({inv_num})",
        tenant_id=tenant.id,
    )
    return invoice


# -----------------------------------------------------------------------------
# Subscription Plans & Pricing Configuration (SUPER_ADMIN configures, CLINIC_ADMIN reads)
# -----------------------------------------------------------------------------
@router.get("/subscription-plans", response_model=List[SubscriptionPlanConfigOut])
async def list_subscription_plans(
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    plans = await _ensure_default_plans(db_session)
    if current_user.role != "SUPER_ADMIN":
        return [p for p in plans if p.is_active]
    return plans


@router.put("/subscription-plans/{plan_key}", response_model=SubscriptionPlanConfigOut)
async def update_subscription_plan(
    plan_key: str,
    payload: SubscriptionPlanConfigUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    await _ensure_default_plans(db_session)
    key_upper = plan_key.strip().upper()
    plan = (await db_session.execute(
        select(SubscriptionPlanConfig).where(SubscriptionPlanConfig.plan_key == key_upper)
    )).scalar_one_or_none()
    if not plan:
        raise HTTPException(status_code=404, detail=f"Subscription plan '{key_upper}' not found")

    if payload.display_name is not None:
        plan.display_name = payload.display_name.strip()
    if payload.description is not None:
        plan.description = payload.description.strip() or None
    if payload.monthly_price is not None:
        plan.monthly_price = payload.monthly_price
    if payload.max_doctors is not None:
        plan.max_doctors = payload.max_doctors
    if payload.max_staff is not None:
        plan.max_staff = payload.max_staff
    if payload.trial_days is not None:
        plan.trial_days = payload.trial_days
    if payload.discount_3m_pct is not None:
        plan.discount_3m_pct = payload.discount_3m_pct
    if payload.discount_1y_pct is not None:
        plan.discount_1y_pct = payload.discount_1y_pct
    if payload.is_active is not None:
        plan.is_active = payload.is_active

    await db_session.commit()
    await db_session.refresh(plan)
    await _record_audit_log(
        current_user,
        "PLAN_CONFIG_UPDATED",
        "subscription_plan",
        plan.id,
        f"Updated {plan.plan_key}: ₹{plan.monthly_price}/mo, 3M={plan.discount_3m_pct}% off, 1Y={plan.discount_1y_pct}% off, max_docs={plan.max_doctors}, max_staff={plan.max_staff}",
    )
    return plan


# -----------------------------------------------------------------------------
# Audit Logs (SUPER_ADMIN only)
# -----------------------------------------------------------------------------
@router.get("/audit-logs", response_model=List[AuditLogOut])
async def list_audit_logs(
    response: Response,
    search: Optional[str] = Query(None),
    action: Optional[str] = Query(None),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    selected_tenant = await _get_selected_super_admin_tenant(db_session)
    stmt = select(AuditLog)
    conditions = []
    if selected_tenant is not None:
        conditions.append(AuditLog.tenant_id == selected_tenant.id)
    if search and search.strip():
        q = f"%{search.strip()}%"
        conditions.append(or_(
            AuditLog.actor_username.ilike(q),
            AuditLog.action.ilike(q),
            AuditLog.entity_type.ilike(q),
            AuditLog.details.ilike(q),
        ))
    if action and action != "ALL":
        conditions.append(AuditLog.action == action.strip().upper())

    if conditions:
        stmt = stmt.where(and_(*conditions))

    total_count = await db_session.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    response.headers["X-Total-Count"] = str(total_count)

    stmt = stmt.order_by(desc(AuditLog.created_at)).offset((page - 1) * page_size).limit(page_size)
    return (await db_session.execute(stmt)).scalars().all()


# -----------------------------------------------------------------------------
# Public Enquiries Management (SUPER_ADMIN only)
# -----------------------------------------------------------------------------
@router.get("/enquiries", response_model=List[EnquiryOut])
async def list_enquiries(
    status_filter: Optional[str] = Query(None),
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    stmt = select(Enquiry)
    if status_filter and status_filter != "ALL":
        stmt = stmt.where(Enquiry.status == status_filter.strip().upper())
    stmt = stmt.order_by(desc(Enquiry.created_at))
    return (await db_session.execute(stmt)).scalars().all()


@router.patch("/enquiries/{enquiry_id}", response_model=EnquiryOut)
async def update_enquiry_status(
    enquiry_id: str,
    status_val: str = Query(..., alias="status"),
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    enq = (await db_session.execute(select(Enquiry).where(Enquiry.id == enquiry_id))).scalar_one_or_none()
    if not enq:
        raise HTTPException(status_code=404, detail="Enquiry not found")
    enq.status = status_val.strip().upper()
    await db_session.commit()
    await db_session.refresh(enq)
    return enq


# -----------------------------------------------------------------------------
# User Management (SUPER_ADMIN for all, CLINIC_ADMIN for Front Desk staff)
# Clinic Admin manages Front Desk users and assigns Screen & Action Permissions
# -----------------------------------------------------------------------------
@router.get("/users", response_model=List[AdminUserOut])
async def list_users(
    response: Response,
    tenant_id: Optional[str] = None,
    search: Optional[str] = Query(None, description="Search by full name or username"),
    role: Optional[str] = Query(None, description="SUPER_ADMIN, CLINIC_ADMIN, RECEPTIONIST"),
    sort_by: Optional[str] = Query(None, description="Column to sort by"),
    sort_dir: Optional[str] = Query("asc", description="asc or desc"),
    page: Optional[int] = Query(None, ge=1),
    page_size: Optional[int] = Query(None, ge=1),
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    stmt = select(AdminUser)
    conditions = []

    if current_user.role == "CLINIC_ADMIN":
        conditions.append(AdminUser.tenant_id == current_user.tenant_id)
    elif tenant_id:
        conditions.append(AdminUser.tenant_id == tenant_id)
    else:
        selected_tenant = await _get_selected_super_admin_tenant(db_session)
        if selected_tenant is not None:
            conditions.append(AdminUser.tenant_id == selected_tenant.id)

    if role and role != 'ALL':
        conditions.append(AdminUser.role == role.upper())

    if search:
        s = f"%{search}%"
        conditions.append(or_(AdminUser.full_name.ilike(s), AdminUser.username.ilike(s)))

    if conditions:
        stmt = stmt.where(and_(*conditions))

    # Count total
    count_stmt = select(func.count(AdminUser.id))
    if conditions:
        count_stmt = count_stmt.where(and_(*conditions))
    c_res = await db_session.execute(count_stmt)
    total_count = c_res.scalar_one_or_none() or 0
    response.headers["X-Total-Count"] = str(total_count)

    # Sorting
    is_asc = (sort_dir or "").lower() == "asc"
    if sort_by == "username":
        stmt = stmt.order_by(asc(AdminUser.username) if is_asc else desc(AdminUser.username))
    elif sort_by == "role":
        stmt = stmt.order_by(asc(AdminUser.role) if is_asc else desc(AdminUser.role))
    elif sort_by == "is_active":
        stmt = stmt.order_by(asc(AdminUser.is_active) if is_asc else desc(AdminUser.is_active))
    elif sort_by == "created_at":
        stmt = stmt.order_by(asc(AdminUser.created_at) if is_asc else desc(AdminUser.created_at))
    else:
        stmt = stmt.order_by(asc(AdminUser.full_name) if is_asc else desc(AdminUser.full_name))

    # Pagination
    if page is not None and page_size is not None:
        stmt = stmt.limit(page_size).offset((page - 1) * page_size)
    elif limit is not None:
        stmt = stmt.limit(limit).offset(offset or 0)

    result = await db_session.execute(stmt)
    return result.scalars().all()


@router.get("/users/{user_id}", response_model=AdminUserOut)
async def get_user(
    user_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    stmt = select(AdminUser).where(AdminUser.id == user_id)
    user = (await db_session.execute(stmt)).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    if current_user.role == "CLINIC_ADMIN" and user.tenant_id != current_user.tenant_id:
        raise HTTPException(status_code=403, detail="Cannot access user from another tenant")
    return user


@router.post("/users", response_model=AdminUserOut, status_code=status.HTTP_201_CREATED)
async def create_user(
    payload: AdminUserCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    # Only Super Admin can create Super Admins or Clinic Admins
    if current_user.role == "CLINIC_ADMIN" and payload.role in ["SUPER_ADMIN", "CLINIC_ADMIN"]:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Clinic Admin can only create Receptionist / Front Desk staff."
        )

    # Check for duplicate username
    stmt = select(AdminUser).where(AdminUser.username == payload.username.strip())
    existing = (await db_session.execute(stmt)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=400, detail="Username already exists")

    # Enforce tenant subscription max_staff limit
    target_tenant_id = payload.tenant_id or current_user.tenant_id
    if target_tenant_id and current_user.role != "SUPER_ADMIN":
        t_row = (await db_session.execute(select(Tenant).where(Tenant.id == target_tenant_id))).scalar_one_or_none()
        if t_row and getattr(t_row, "max_staff", None):
            curr_staff = await db_session.scalar(
                select(func.count(AdminUser.id)).where(and_(AdminUser.tenant_id == target_tenant_id, AdminUser.is_active == True))
            ) or 0
            if curr_staff >= t_row.max_staff:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Subscription limit reached: your {t_row.subscription_plan} plan allows up to {t_row.max_staff} active staff accounts."
                )

    # Use custom screen permissions if provided, or role default
    assigned_permissions = payload.permissions or get_default_permissions(payload.role)

    import uuid
    new_user_id = str(uuid.uuid4())
    new_user = AdminUser(
        id=new_user_id,
        username=payload.username.strip(),
        hashed_password=get_password_hash(payload.password),
        full_name=payload.full_name.strip(),
        role=payload.role,
        tenant_id=payload.tenant_id or current_user.tenant_id,
        clinic_id=payload.clinic_id or current_user.clinic_id,
        permissions=assigned_permissions,
        is_active=True
    )
    db_session.add(new_user)
    await db_session.commit()

    # Persist user in the target user's dedicated tenant schema (not current_user's)
    tenant_schema = None
    if new_user.tenant_id:
        t_schema_row = (await db_session.execute(
            select(Tenant.schema_name).where(Tenant.id == new_user.tenant_id)
        )).scalar_one_or_none()
        if t_schema_row:
            tenant_schema = sanitize_schema_name(t_schema_row)
    if not tenant_schema:
        tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    if tenant_schema and tenant_schema != "public":
        try:
            async with open_session_for_schema(tenant_schema) as t_sess:
                existing_tu = await t_sess.get(AdminUser, new_user.id)
                if existing_tu:
                    existing_tu.full_name = new_user.full_name
                    existing_tu.role = new_user.role
                    existing_tu.permissions = new_user.permissions
                    existing_tu.is_active = new_user.is_active
                else:
                    t_sess.add(AdminUser(
                        id=new_user.id,
                        username=new_user.username,
                        hashed_password=new_user.hashed_password,
                        full_name=new_user.full_name,
                        role=new_user.role,
                        tenant_id=new_user.tenant_id,
                        clinic_id=new_user.clinic_id,
                        permissions=new_user.permissions,
                        is_active=new_user.is_active,
                    ))
                await t_sess.commit()
        except Exception as e:
            logger.warning(f"Failed to persist user in tenant DB '{tenant_schema}': {e}")

    logger.info(f"User '{new_user.username}' (role: {new_user.role}) created and stored in tenant schema '{tenant_schema}'.")
    return new_user


@router.put("/users/{user_id}", response_model=AdminUserOut)
async def update_user(
    user_id: str,
    payload: AdminUserUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    stmt = select(AdminUser).where(AdminUser.id == user_id)
    user = (await db_session.execute(stmt)).scalar_one_or_none()
    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    if current_user.role == "CLINIC_ADMIN" and user.tenant_id != current_user.tenant_id:
        raise HTTPException(status_code=403, detail="Cannot edit user from another tenant")

    if payload.full_name is not None:
        user.full_name = payload.full_name
    if payload.role is not None:
        if current_user.role != "SUPER_ADMIN" and payload.role != user.role:
            raise HTTPException(status_code=403, detail="Only Super Admin can change user roles")
        user.role = payload.role
    if payload.permissions is not None:
        user.permissions = payload.permissions
    if payload.is_active is not None:
        user.is_active = payload.is_active
    if payload.password is not None and payload.password.strip():
        if len(payload.password.strip()) < 6:
            raise HTTPException(status_code=400, detail="Password must be at least 6 characters")
        user.hashed_password = get_password_hash(payload.password.strip())

    await db_session.flush()
    await db_session.commit()
    try:
        await db_session.refresh(user)
    except Exception:
        pass

    # Sync updates (including password) to the target user's tenant schema
    tenant_schema = None
    if user.tenant_id:
        t_schema_row = (await db_session.execute(
            select(Tenant.schema_name).where(Tenant.id == user.tenant_id)
        )).scalar_one_or_none()
        if t_schema_row:
            tenant_schema = sanitize_schema_name(t_schema_row)
    if not tenant_schema:
        tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    if tenant_schema and tenant_schema != "public":
        try:
            async with open_session_for_schema(tenant_schema) as t_sess:
                tu = await t_sess.get(AdminUser, user.id)
                if tu:
                    tu.full_name = user.full_name
                    tu.role = user.role
                    tu.permissions = user.permissions
                    tu.is_active = user.is_active
                    tu.hashed_password = user.hashed_password
                    await t_sess.commit()
        except Exception:
            pass

    return user


@router.delete("/users/{user_id}", status_code=status.HTTP_200_OK)
async def delete_user(
    user_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    # Prevent self-deletion
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot delete your own user account")

    # 1. Search in public.admin_users
    stmt = select(AdminUser).where(AdminUser.id == user_id)
    user = (await db_session.execute(stmt)).scalar_one_or_none()

    # 2. If not found in public and postgres, search active tenant schemas
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    if not user and is_postgres():
        try:
            t_res = await db_session.execute(text("SELECT schema_name FROM public.tenants WHERE status='ACTIVE';"))
            for (s_name,) in t_res.fetchall():
                safe_s = sanitize_schema_name(s_name)
                await db_session.execute(text(f'SET search_path TO "{safe_s}", public;'))
                cand = (await db_session.execute(stmt)).scalar_one_or_none()
                if cand:
                    user = cand
                    tenant_schema = safe_s
                    break
        except Exception:
            pass

    if not user:
        raise HTTPException(status_code=404, detail="User not found")

    # Guard: default superadmin cannot be deleted
    if user.username == "superadmin":
        raise HTTPException(status_code=400, detail="Cannot delete the default Super Admin account")

    # Guard: Clinic Admin can only delete users belonging to their own tenant
    if current_user.role == "CLINIC_ADMIN" and user.tenant_id != current_user.tenant_id:
        raise HTTPException(status_code=403, detail="Cannot delete staff from another clinic tenant")

    # Guard: Non-Super Admin cannot delete Super Admin
    if user.role == "SUPER_ADMIN" and current_user.role != "SUPER_ADMIN":
        raise HTTPException(status_code=403, detail="Cannot delete a Super Admin account")

    # Delete from tenant schemas if postgres
    if is_postgres():
        schemas_to_clean = set()
        if tenant_schema:
            schemas_to_clean.add(tenant_schema)
        if user.tenant_id:
            try:
                res_t = await db_session.execute(text("SELECT schema_name FROM public.tenants WHERE id = :tid;"), {"tid": user.tenant_id})
                u_schema = res_t.scalar_one_or_none()
                if u_schema:
                    schemas_to_clean.add(sanitize_schema_name(u_schema))
            except Exception:
                pass

        for s_clean in schemas_to_clean:
            try:
                await db_session.execute(text(f'DELETE FROM "{s_clean}".admin_users WHERE id = :id;'), {"id": user_id})
            except Exception:
                pass

    try:
        await db_session.delete(user)
    except Exception:
        if is_postgres():
            await db_session.execute(text('DELETE FROM public.admin_users WHERE id = :id;'), {"id": user_id})

    await db_session.commit()
    logger.info(f"User account '{user.username}' (id: {user_id}) deleted successfully by '{current_user.username}'.")
    return {"message": "User deleted successfully", "id": user_id}


# -----------------------------------------------------------------------------
# Clinic Management
# -----------------------------------------------------------------------------
@router.get("/clinics", response_model=List[ClinicOut])
async def list_clinics(
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(get_current_admin)
):
    clinics: List[Clinic] = []
    schemas_to_check = await _get_target_schemas(current_user, db_session)
    for s_name in schemas_to_check:
        try:
            async with open_session_for_schema(s_name) as t_sess:
                for c in (await t_sess.execute(select(Clinic))).scalars().all():
                    if not any(existing.id == c.id for existing in clinics):
                        clinics.append(c)
        except Exception:
            pass

    if current_user.role == "SUPER_ADMIN" and not is_postgres() and not await _get_selected_super_admin_tenant(db_session):
        try:
            for c in (await db_session.execute(select(Clinic))).scalars().all():
                if not any(existing.id == c.id for existing in clinics):
                    clinics.append(c)
        except Exception:
            pass

    return clinics


@router.get("/clinics/{clinic_id}", response_model=ClinicOut)
async def get_clinic(
    clinic_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(get_current_admin)
):
    clinic = None
    if current_user.tenant_id or current_user.role != "SUPER_ADMIN":
        tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
        try:
            async with open_session_for_schema(tenant_schema) as t_sess:
                clinic = (await t_sess.execute(select(Clinic).where(Clinic.id == clinic_id))).scalar_one_or_none()
        except Exception:
            clinic = None

    if not clinic and current_user.role == "SUPER_ADMIN":
        try:
            if is_postgres():
                await db_session.execute(text("SET search_path TO public;"))
            res = await db_session.execute(select(Tenant.schema_name).where(Tenant.status == "ACTIVE").order_by(Tenant.created_at.asc()))
            for s_name in res.scalars().all():
                try:
                    async with open_session_for_schema(s_name) as t_sess:
                        clinic = (await t_sess.execute(select(Clinic).where(Clinic.id == clinic_id))).scalar_one_or_none()
                        if clinic:
                            break
                except Exception:
                    pass
        except Exception:
            pass

    if not clinic:
        raise HTTPException(status_code=404, detail="Clinic not found")
    return clinic


@router.post("/clinics", response_model=ClinicOut, status_code=status.HTTP_201_CREATED)
async def create_clinic(
    payload: ClinicCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    stmt_t = select(Tenant).where(Tenant.id == payload.tenant_id)
    tenant = (await db_session.execute(stmt_t)).scalar_one_or_none()
    tenant_schema = tenant.schema_name if tenant and getattr(tenant, "schema_name", None) else "public"

    async with open_session_for_schema(tenant_schema) as t_sess:
        clinic = Clinic(
            tenant_id=payload.tenant_id,
            name=payload.name,
            address=payload.address,
            phone=payload.phone,
            timezone=payload.timezone,
            consultation_hours=payload.consultation_hours
        )
        t_sess.add(clinic)
        await t_sess.flush()
        await t_sess.refresh(clinic)
        await t_sess.commit()
        return clinic


@router.put("/clinics/{clinic_id}", response_model=ClinicOut)
async def update_clinic(
    clinic_id: str,
    payload: ClinicUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).where(Clinic.id == clinic_id))).scalar_one_or_none()
        if not clinic:
            raise HTTPException(status_code=404, detail="Clinic not found")
        if current_user.role != "SUPER_ADMIN" and current_user.tenant_id and clinic.tenant_id and clinic.tenant_id != current_user.tenant_id:
            raise HTTPException(status_code=403, detail="Cannot edit clinic from another tenant")

        if payload.name is not None:
            clinic.name = payload.name
        if payload.address is not None:
            clinic.address = payload.address
        if payload.phone is not None:
            clinic.phone = payload.phone
        if payload.timezone is not None:
            clinic.timezone = payload.timezone
        if payload.consultation_hours is not None:
            clinic.consultation_hours = payload.consultation_hours
        if payload.whatsapp_phone_number_id is not None:
            clinic.whatsapp_phone_number_id = payload.whatsapp_phone_number_id
        if payload.bot_config is not None:
            merged_cfg = dict(clinic.bot_config or {})
            merged_cfg.update(payload.bot_config)
            clinic.bot_config = merged_cfg

        await t_sess.flush()
        await t_sess.refresh(clinic)
        await t_sess.commit()
        return clinic


# -----------------------------------------------------------------------------
# Doctor Schema & Multi-Tenant Helpers
# -----------------------------------------------------------------------------
async def resolve_schema_for_clinic(clinic_id: str, db_session: AsyncSession) -> Optional[str]:
    """
    Finds the PostgreSQL schema for a given clinic_id.
    """
    if not clinic_id or not is_postgres():
        return None
    try:
        t_res = await db_session.execute(text("SELECT id, schema_name FROM public.tenants WHERE status='ACTIVE';"))
        tenants = t_res.fetchall()
        for t_id, s_name in tenants:
            if clinic_id == f"clinic_{t_id[:8]}" or clinic_id.startswith(f"clinic_{t_id[:8]}"):
                return sanitize_schema_name(s_name)
        for t_id, s_name in tenants:
            safe = sanitize_schema_name(s_name)
            try:
                async with db_session.begin_nested():
                    await db_session.execute(text(f'SET search_path TO "{safe}", public;'))
                    c_res = await db_session.execute(select(Clinic.id).where(Clinic.id == clinic_id))
                    if c_res.scalar_one_or_none():
                        return safe
            except Exception:
                continue
    except Exception:
        pass
    return None


async def find_doctor_and_schema(
    doctor_id: str,
    db_session: AsyncSession,
    preferred_schema: Optional[str] = None,
    allow_all_schemas: bool = False
) -> Tuple[Optional[Doctor], str]:
    """
    Locates a doctor by ID within the preferred tenant schema (or across all active
    tenant schemas when allow_all_schemas=True for Super Admin) using PostgreSQL savepoints.
    Leaves search_path set to the schema where the doctor was found.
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

    stmt = select(Doctor).where(Doctor.id == doctor_id)

    for s_name in schemas_to_try:
        try:
            async with open_session_for_schema(s_name) as t_sess:
                res = await t_sess.execute(stmt)
                doc = res.scalar_one_or_none()
                if doc:
                    return doc, s_name
        except Exception:
            continue

    return None, schemas_to_try[0]


# -----------------------------------------------------------------------------
# Doctors Endpoints (Controlled by Granular Permissions: view, create, edit)
# -----------------------------------------------------------------------------
@router.get("/doctors", response_model=List[DoctorOut])
async def list_doctors(
    response: Response,
    clinic_id: Optional[str] = None,
    search: Optional[str] = Query(None, description="Search by doctor name or specialty"),
    specialty: Optional[str] = Query(None, description="Filter by specialty"),
    is_active: Optional[bool] = Query(None, description="Filter by active status"),
    sort_by: Optional[str] = Query(None, description="Column to sort by"),
    sort_dir: Optional[str] = Query("asc", description="asc or desc"),
    page: Optional[int] = Query(None, ge=1),
    page_size: Optional[int] = Query(None, ge=1),
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    current_user: AdminUser = Depends(require_permission("doctors", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    doctors: List[Doctor] = []
    schemas_to_check = await _get_target_schemas(current_user, db_session, clinic_id=clinic_id)

    conditions = []
    if clinic_id:
        conditions.append(Doctor.clinic_id == clinic_id)
    if search:
        s = f"%{search}%"
        conditions.append(or_(Doctor.name.ilike(s), Doctor.specialty.ilike(s)))
    if specialty and specialty != 'ALL':
        conditions.append(Doctor.specialty.ilike(f"%{specialty}%"))
    if is_active is not None:
        conditions.append(Doctor.is_active == is_active)

    # Sorting
    is_asc = (sort_dir or "").lower() == "asc"
    if sort_by == "specialty":
        order_clause = asc(Doctor.specialty) if is_asc else desc(Doctor.specialty)
    elif sort_by == "is_active":
        order_clause = asc(Doctor.is_active) if is_asc else desc(Doctor.is_active)
    elif sort_by == "created_at":
        order_clause = asc(Doctor.created_at) if is_asc else desc(Doctor.created_at)
    else:
        order_clause = asc(Doctor.name) if is_asc else desc(Doctor.name)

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
                count_stmt = select(func.count(Doctor.id))
                if conditions:
                    count_stmt = count_stmt.where(and_(*conditions))
                c_res = await t_sess.execute(count_stmt)
                schema_count = c_res.scalar_one_or_none() or 0
                total_count += schema_count

                data_stmt = select(Doctor)
                if conditions:
                    data_stmt = data_stmt.where(and_(*conditions))
                data_stmt = data_stmt.order_by(order_clause)
                if calc_limit is not None:
                    data_stmt = data_stmt.limit(calc_limit)
                if calc_offset is not None:
                    data_stmt = data_stmt.offset(calc_offset)

                res = await t_sess.execute(data_stmt)
                for d in res.scalars().all():
                    if not any(existing.id == d.id for existing in doctors):
                        doctors.append(d)
        except Exception:
            continue

    response.headers["X-Total-Count"] = str(total_count)
    return doctors


def _normalize_doctor_name(name: str) -> str:
    cleaned = " ".join((name or "").strip().lower().split())
    if cleaned.startswith("dr. "):
        cleaned = cleaned[4:].strip()
    elif cleaned.startswith("dr "):
        cleaned = cleaned[3:].strip()
    return cleaned


@router.get("/doctors/check-duplicate")
async def check_doctor_duplicate(
    name: str,
    clinic_id: Optional[str] = None,
    exclude_id: Optional[str] = None,
    current_user: AdminUser = Depends(require_permission("doctors", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    norm_target = _normalize_doctor_name(name)
    if not norm_target:
        return {"exists": False, "matches": []}

    target_schema = None
    if clinic_id:
        target_schema = await resolve_schema_for_clinic(clinic_id, db_session)
    if not target_schema:
        target_schema = await resolve_user_tenant_schema(current_user, db_session)

    safe_target = sanitize_schema_name(target_schema)
    matches = []
    try:
        async with open_session_for_schema(safe_target) as t_sess:
            stmt = select(Doctor)
            if clinic_id:
                stmt = stmt.where(Doctor.clinic_id == clinic_id)
            rows = (await t_sess.execute(stmt)).scalars().all()
            for d in rows:
                if exclude_id and d.id == exclude_id:
                    continue
                if _normalize_doctor_name(d.name) == norm_target:
                    matches.append({
                        "id": d.id,
                        "name": d.name,
                        "specialty": d.specialty,
                        "clinic_id": d.clinic_id,
                        "is_active": d.is_active,
                    })
    except Exception:
        pass

    return {"exists": len(matches) > 0, "matches": matches}


@router.get("/doctors/{doctor_id}", response_model=DoctorOut)
async def get_doctor(
    doctor_id: str,
    current_user: AdminUser = Depends(require_permission("doctors", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    doctor, matched_schema = await find_doctor_and_schema(
        doctor_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )
    if not doctor:
        raise HTTPException(status_code=404, detail="Doctor not found")
    return doctor


@router.post("/doctors", response_model=DoctorOut, status_code=status.HTTP_201_CREATED)
async def create_doctor(
    payload: DoctorCreate,
    current_user: AdminUser = Depends(require_permission("doctors", "create")),
    db_session: AsyncSession = Depends(get_db)
):
    target_schema = None
    if payload.clinic_id:
        target_schema = await resolve_schema_for_clinic(payload.clinic_id, db_session)
    if not target_schema:
        target_schema = await resolve_user_tenant_schema(current_user, db_session)

    safe_target = sanitize_schema_name(target_schema)
    target_db_type, target_sqlite_path = await get_tenant_db_meta(safe_target)
    if target_db_type == "SQLITE":
        await provision_tenant_sqlite(resolve_tenant_sqlite_path(safe_target, target_sqlite_path))
    else:
        await provision_tenant_schema(safe_target)

    # Enforce tenant subscription max_doctors limit
    if current_user.role != "SUPER_ADMIN":
        if is_postgres():
            await db_session.execute(text("SET search_path TO public;"))
        t_stmt = select(Tenant).where(Tenant.id == current_user.tenant_id) if current_user.tenant_id else select(Tenant).where(Tenant.schema_name == safe_target)
        t_row = (await db_session.execute(t_stmt)).scalar_one_or_none()
        if t_row and getattr(t_row, "max_doctors", None):
            async with open_session_for_schema(safe_target) as t_sess:
                curr_docs = await t_sess.scalar(
                    select(func.count(Doctor.id)).where(Doctor.is_active == True)
                ) or 0
            if curr_docs >= t_row.max_doctors:
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Subscription limit reached: your {t_row.subscription_plan} plan allows up to {t_row.max_doctors} active doctors."
                )

    async with open_session_for_schema(safe_target) as t_sess:
        clinic_id = payload.clinic_id or current_user.clinic_id
        if not clinic_id:
            c_res = await t_sess.execute(select(Clinic.id).limit(1))
            clinic_id = c_res.scalar_one_or_none() or f"clinic_{safe_target}"

        norm_target = _normalize_doctor_name(payload.name)
        if norm_target and not payload.confirm_duplicate:
            existing_docs = (await t_sess.execute(
                select(Doctor).where(Doctor.clinic_id == clinic_id)
            )).scalars().all()
            dup = next((d for d in existing_docs if _normalize_doctor_name(d.name) == norm_target), None)
            if dup:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=f"You are trying to create a doctor with the same name ('{dup.name}' already exists). Please confirm to create anyway."
                )

        specialty_val = payload.specialty
        if payload.specialties:
            specialty_val = ", ".join([s.strip() for s in payload.specialties if s.strip()])
        if not specialty_val:
            specialty_val = "General Physician"

        doctor = Doctor(
            clinic_id=clinic_id,
            name=payload.name,
            specialty=specialty_val,
            available_days=payload.available_days or "Mon,Tue,Wed,Thu,Fri,Sat",
            leave_dates=payload.leave_dates.strip() if payload.leave_dates else None,
            morning_slots=payload.morning_slots.strip() if payload.morning_slots and payload.morning_slots.strip() else "09:00 AM,09:30 AM,10:00 AM,10:30 AM,11:00 AM,11:30 AM,12:00 PM,12:30 PM",
            evening_slots=payload.evening_slots.strip() if payload.evening_slots and payload.evening_slots.strip() else "04:00 PM,04:30 PM,05:00 PM,05:30 PM,06:00 PM,06:30 PM,07:00 PM",
            slot_duration_minutes=payload.slot_duration_minutes or 15,
            consultation_fee=payload.consultation_fee,
            show_fee_to_patient=payload.show_fee_to_patient if payload.show_fee_to_patient is not None else True,
            is_active=payload.is_active if payload.is_active is not None else True
        )
        t_sess.add(doctor)
        await t_sess.flush()
        await t_sess.refresh(doctor)
        await t_sess.commit()
        return doctor


@router.put("/doctors/{doctor_id}", response_model=DoctorOut)
async def update_doctor(
    doctor_id: str,
    payload: DoctorUpdate,
    current_user: AdminUser = Depends(require_permission("doctors", "edit")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    found_doc, matched_schema = await find_doctor_and_schema(
        doctor_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )

    if not found_doc:
        raise HTTPException(status_code=404, detail="Doctor not found")

    async with open_session_for_schema(matched_schema) as t_sess:
        doctor = (await t_sess.execute(select(Doctor).where(Doctor.id == doctor_id))).scalar_one_or_none()
        if not doctor:
            raise HTTPException(status_code=404, detail="Doctor not found")

        if payload.name is not None:
            doctor.name = payload.name
        if payload.specialties is not None:
            doctor.specialty = ", ".join([s.strip() for s in payload.specialties if s.strip()])
        elif payload.specialty is not None:
            doctor.specialty = payload.specialty
        if payload.available_days is not None:
            doctor.available_days = payload.available_days
        if payload.leave_dates is not None:
            doctor.leave_dates = payload.leave_dates.strip() or None
        if payload.morning_slots is not None:
            doctor.morning_slots = payload.morning_slots
        if payload.evening_slots is not None:
            doctor.evening_slots = payload.evening_slots
        if payload.slot_duration_minutes is not None:
            doctor.slot_duration_minutes = payload.slot_duration_minutes
        if payload.consultation_fee is not None:
            doctor.consultation_fee = payload.consultation_fee
        if payload.show_fee_to_patient is not None:
            doctor.show_fee_to_patient = payload.show_fee_to_patient
        if payload.is_active is not None:
            doctor.is_active = payload.is_active

        await t_sess.flush()
        await t_sess.refresh(doctor)
        await t_sess.commit()
        return doctor


@router.patch("/doctors/{doctor_id}/status", response_model=DoctorOut)
async def toggle_doctor_status(
    doctor_id: str,
    payload: DoctorStatusUpdate,
    current_user: AdminUser = Depends(require_permission("doctors", "edit")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    found_doc, matched_schema = await find_doctor_and_schema(
        doctor_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )

    if not found_doc:
        raise HTTPException(status_code=404, detail="Doctor not found")

    async with open_session_for_schema(matched_schema) as t_sess:
        doctor = (await t_sess.execute(select(Doctor).where(Doctor.id == doctor_id))).scalar_one_or_none()
        if not doctor:
            raise HTTPException(status_code=404, detail="Doctor not found")

        doctor.is_active = payload.is_active
        await t_sess.flush()
        await t_sess.refresh(doctor)
        await t_sess.commit()
        return doctor


@router.delete("/doctors/{doctor_id}", status_code=status.HTTP_200_OK)
async def delete_doctor(
    doctor_id: str,
    current_user: AdminUser = Depends(require_permission("doctors", "delete")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    found_doc, matched_schema = await find_doctor_and_schema(
        doctor_id,
        db_session,
        preferred_schema=tenant_schema,
        allow_all_schemas=(current_user.role == "SUPER_ADMIN")
    )

    if not found_doc:
        raise HTTPException(status_code=404, detail="Doctor not found")

    async with open_session_for_schema(matched_schema) as t_sess:
        doctor = (await t_sess.execute(select(Doctor).where(Doctor.id == doctor_id))).scalar_one_or_none()
        if not doctor:
            raise HTTPException(status_code=404, detail="Doctor not found")
        await t_sess.delete(doctor)
        await t_sess.commit()
    return {"message": "Doctor deleted successfully", "id": doctor_id}


# -----------------------------------------------------------------------------
# Patients Endpoints (Controlled by Granular Permissions: view, create, edit, delete)
# -----------------------------------------------------------------------------
@router.get("/patients", response_model=List[PatientOut])
async def list_patients(
    response: Response,
    search: Optional[str] = Query(None, description="Search by patient name, phone, or email"),
    status_filter: Optional[str] = Query(None, description="ACTIVE, INACTIVE, ALL"),
    sort_by: Optional[str] = Query(None, description="Column to sort by"),
    sort_dir: Optional[str] = Query("asc", description="asc or desc"),
    page: Optional[int] = Query(None, ge=1),
    page_size: Optional[int] = Query(None, ge=1),
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    current_user: AdminUser = Depends(require_permission("patients", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    schemas_to_check = await _get_target_schemas(current_user, db_session)

    conditions = []
    if not is_postgres() and current_user.role != "SUPER_ADMIN" and current_user.tenant_id:
        conditions.append(Patient.tenant_id == current_user.tenant_id)
    if search:
        s = f"%{search}%"
        conditions.append(or_(Patient.full_name.ilike(s), Patient.mobile_number.ilike(s), Patient.email.ilike(s)))
    if status_filter and status_filter != 'ALL':
        conditions.append(Patient.status == status_filter.upper())

    # Sorting
    is_asc = (sort_dir or "").lower() == "asc"
    if sort_by == "mobile_number":
        order_clause = asc(Patient.mobile_number) if is_asc else desc(Patient.mobile_number)
    elif sort_by == "status":
        order_clause = asc(Patient.status) if is_asc else desc(Patient.status)
    elif sort_by == "created_at":
        order_clause = asc(Patient.created_at) if is_asc else desc(Patient.created_at)
    else:
        order_clause = asc(Patient.full_name) if is_asc else desc(Patient.full_name)

    # Pagination calculation
    calc_limit: Optional[int] = None
    calc_offset: Optional[int] = None
    if page is not None and page_size is not None:
        calc_limit = page_size
        calc_offset = (page - 1) * page_size
    elif limit is not None:
        calc_limit = limit
        calc_offset = offset or 0

    patients: List[Patient] = []
    total_count = 0
    for s_name in schemas_to_check:
        try:
            async with open_session_for_schema(s_name) as t_sess:
                count_stmt = select(func.count(Patient.id))
                if conditions:
                    count_stmt = count_stmt.where(and_(*conditions))
                c_res = await t_sess.execute(count_stmt)
                total_count += c_res.scalar_one_or_none() or 0

                stmt = select(Patient)
                if conditions:
                    stmt = stmt.where(and_(*conditions))
                stmt = stmt.order_by(order_clause)
                if calc_limit is not None and len(schemas_to_check) == 1:
                    stmt = stmt.limit(calc_limit)
                if calc_offset is not None and len(schemas_to_check) == 1:
                    stmt = stmt.offset(calc_offset)

                result = await t_sess.execute(stmt)
                for p in result.scalars().all():
                    if not any(existing.id == p.id for existing in patients):
                        patients.append(p)
        except Exception:
            continue

    if len(schemas_to_check) > 1 and calc_limit is not None:
        start_idx = calc_offset or 0
        patients = patients[start_idx : start_idx + calc_limit]

    response.headers["X-Total-Count"] = str(total_count)
    return patients


@router.get("/patients/{patient_id}", response_model=PatientOut)
async def get_patient(
    patient_id: str,
    current_user: AdminUser = Depends(require_permission("patients", "view")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Patient).where(Patient.id == patient_id)
        if not is_postgres() and current_user.role != "SUPER_ADMIN" and current_user.tenant_id:
            stmt = stmt.where(Patient.tenant_id == current_user.tenant_id)
        patient = (await t_sess.execute(stmt)).scalar_one_or_none()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")
        return patient


@router.post("/patients", response_model=PatientOut, status_code=status.HTTP_201_CREATED)
async def create_patient(
    payload: PatientCreate,
    current_user: AdminUser = Depends(require_permission("patients", "create")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        patient = Patient(
            tenant_id=current_user.tenant_id,
            full_name=payload.full_name.strip(),
            mobile_number=payload.mobile_number.strip(),
            email=payload.email.strip() if payload.email else None,
            gender=payload.gender,
            age=payload.age,
            height_cm=payload.height_cm,
            weight_kg=payload.weight_kg,
            address=payload.address.strip() if payload.address else None,
            status=payload.status,
            is_active=payload.is_active
        )
        t_sess.add(patient)
        await t_sess.flush()
        await t_sess.refresh(patient)
        await t_sess.commit()
        return patient


@router.put("/patients/{patient_id}", response_model=PatientOut)
async def update_patient(
    patient_id: str,
    payload: PatientUpdate,
    current_user: AdminUser = Depends(require_permission("patients", "edit")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Patient).where(Patient.id == patient_id)
        if not is_postgres() and current_user.role != "SUPER_ADMIN" and current_user.tenant_id:
            stmt = stmt.where(Patient.tenant_id == current_user.tenant_id)
        patient = (await t_sess.execute(stmt)).scalar_one_or_none()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")

        if payload.full_name is not None:
            patient.full_name = payload.full_name.strip()
        if payload.mobile_number is not None:
            patient.mobile_number = payload.mobile_number.strip()
        if payload.email is not None:
            patient.email = payload.email.strip() if payload.email else None
        if payload.gender is not None:
            patient.gender = payload.gender
        if payload.age is not None:
            patient.age = payload.age
        if payload.height_cm is not None:
            patient.height_cm = payload.height_cm
        if payload.weight_kg is not None:
            patient.weight_kg = payload.weight_kg
        if payload.address is not None:
            patient.address = payload.address.strip() if payload.address else None
        if payload.status is not None:
            patient.status = payload.status
        if payload.is_active is not None:
            patient.is_active = payload.is_active

        await t_sess.flush()
        await t_sess.refresh(patient)
        await t_sess.commit()
        return patient


@router.patch("/patients/{patient_id}/status", response_model=PatientOut)
async def toggle_patient_status(
    patient_id: str,
    payload: PatientStatusUpdate,
    current_user: AdminUser = Depends(require_permission("patients", "edit")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Patient).where(Patient.id == patient_id)
        if not is_postgres() and current_user.role != "SUPER_ADMIN" and current_user.tenant_id:
            stmt = stmt.where(Patient.tenant_id == current_user.tenant_id)
        patient = (await t_sess.execute(stmt)).scalar_one_or_none()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")

        patient.is_active = payload.is_active
        patient.status = "ACTIVE" if payload.is_active else "INACTIVE"
        await t_sess.flush()
        await t_sess.refresh(patient)
        await t_sess.commit()
        return patient


@router.get("/patients/{patient_id}/visits", response_model=List[PatientVisitOut])
async def list_patient_visits(
    patient_id: str,
    current_user: AdminUser = Depends(require_permission("patients", "view")),
    db_session: AsyncSession = Depends(get_db),
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        patient = (await t_sess.execute(select(Patient).where(Patient.id == patient_id))).scalar_one_or_none()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")
        rows = (
            await t_sess.execute(
                select(PatientVisit)
                .where(PatientVisit.patient_id == patient_id)
                .order_by(desc(PatientVisit.visit_date), desc(PatientVisit.created_at))
            )
        ).scalars().all()
        return rows


@router.post("/patients/{patient_id}/visits", response_model=PatientVisitOut, status_code=status.HTTP_201_CREATED)
async def create_patient_visit(
    patient_id: str,
    payload: PatientVisitCreate,
    current_user: AdminUser = Depends(require_permission("patients", "edit")),
    db_session: AsyncSession = Depends(get_db),
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        patient = (await t_sess.execute(select(Patient).where(Patient.id == patient_id))).scalar_one_or_none()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")

        doc_name = payload.doctor_name
        if payload.doctor_id and not doc_name:
            doc = (await t_sess.execute(select(Doctor).where(Doctor.id == payload.doctor_id))).scalar_one_or_none()
            if doc:
                doc_name = doc.name

        if payload.height_cm is not None:
            patient.height_cm = payload.height_cm
        if payload.weight_kg is not None:
            patient.weight_kg = payload.weight_kg

        visit = PatientVisit(
            tenant_id=current_user.tenant_id or patient.tenant_id,
            patient_id=patient_id,
            appointment_id=payload.appointment_id,
            doctor_id=payload.doctor_id,
            doctor_name=doc_name or current_user.full_name,
            visit_date=payload.visit_date.strip(),
            chief_complaint=payload.chief_complaint.strip() if payload.chief_complaint else None,
            diagnosis=payload.diagnosis.strip() if payload.diagnosis else None,
            bp=payload.bp.strip() if payload.bp else None,
            spo2=payload.spo2,
            pulse_rate=payload.pulse_rate,
            temperature=payload.temperature,
            respiratory_rate=payload.respiratory_rate,
            blood_sugar=payload.blood_sugar.strip() if payload.blood_sugar else None,
            height_cm=payload.height_cm,
            weight_kg=payload.weight_kg,
            medicines=[m.model_dump() for m in payload.medicines] if payload.medicines else None,
            clinical_notes=payload.clinical_notes.strip() if payload.clinical_notes else None,
            follow_up_date=payload.follow_up_date.strip() if payload.follow_up_date else None,
        )
        t_sess.add(visit)
        await t_sess.flush()
        await t_sess.refresh(visit)
        await t_sess.commit()
        return visit


@router.put("/patients/{patient_id}/visits/{visit_id}", response_model=PatientVisitOut)
async def update_patient_visit(
    patient_id: str,
    visit_id: str,
    payload: PatientVisitUpdate,
    current_user: AdminUser = Depends(require_permission("patients", "edit")),
    db_session: AsyncSession = Depends(get_db),
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        visit = (
            await t_sess.execute(
                select(PatientVisit).where(and_(PatientVisit.id == visit_id, PatientVisit.patient_id == patient_id))
            )
        ).scalar_one_or_none()
        if not visit:
            raise HTTPException(status_code=404, detail="Visit record not found")

        if payload.doctor_id is not None:
            visit.doctor_id = payload.doctor_id
            if not payload.doctor_name:
                doc = (await t_sess.execute(select(Doctor).where(Doctor.id == payload.doctor_id))).scalar_one_or_none()
                if doc:
                    visit.doctor_name = doc.name
        if payload.doctor_name is not None:
            visit.doctor_name = payload.doctor_name
        if payload.visit_date is not None:
            visit.visit_date = payload.visit_date.strip()
        if payload.chief_complaint is not None:
            visit.chief_complaint = payload.chief_complaint.strip() or None
        if payload.diagnosis is not None:
            visit.diagnosis = payload.diagnosis.strip() or None
        if payload.bp is not None:
            visit.bp = payload.bp.strip() or None
        if payload.spo2 is not None:
            visit.spo2 = payload.spo2
        if payload.pulse_rate is not None:
            visit.pulse_rate = payload.pulse_rate
        if payload.temperature is not None:
            visit.temperature = payload.temperature
        if payload.respiratory_rate is not None:
            visit.respiratory_rate = payload.respiratory_rate
        if payload.blood_sugar is not None:
            visit.blood_sugar = payload.blood_sugar.strip() or None
        if payload.height_cm is not None:
            visit.height_cm = payload.height_cm
        if payload.weight_kg is not None:
            visit.weight_kg = payload.weight_kg
        if payload.medicines is not None:
            visit.medicines = [m.model_dump() for m in payload.medicines]
        if payload.clinical_notes is not None:
            visit.clinical_notes = payload.clinical_notes.strip() or None
        if payload.follow_up_date is not None:
            visit.follow_up_date = payload.follow_up_date.strip() or None

        await t_sess.flush()
        await t_sess.refresh(visit)
        await t_sess.commit()
        return visit


@router.delete("/patients/{patient_id}/visits/{visit_id}", status_code=status.HTTP_200_OK)
async def delete_patient_visit(
    patient_id: str,
    visit_id: str,
    current_user: AdminUser = Depends(require_permission("patients", "delete")),
    db_session: AsyncSession = Depends(get_db),
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        visit = (
            await t_sess.execute(
                select(PatientVisit).where(and_(PatientVisit.id == visit_id, PatientVisit.patient_id == patient_id))
            )
        ).scalar_one_or_none()
        if not visit:
            raise HTTPException(status_code=404, detail="Visit record not found")
        await t_sess.delete(visit)
        await t_sess.commit()
        return {"message": "Visit record deleted successfully"}


@router.delete("/patients/{patient_id}", status_code=status.HTTP_200_OK)
async def delete_patient(
    patient_id: str,
    current_user: AdminUser = Depends(require_permission("patients", "delete")),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Patient).where(Patient.id == patient_id)
        if not is_postgres() and current_user.role != "SUPER_ADMIN" and current_user.tenant_id:
            stmt = stmt.where(Patient.tenant_id == current_user.tenant_id)
        patient = (await t_sess.execute(stmt)).scalar_one_or_none()
        if not patient:
            raise HTTPException(status_code=404, detail="Patient not found")

        await t_sess.delete(patient)
        await t_sess.commit()
    return {"message": "Patient deleted successfully", "id": patient_id}


# -----------------------------------------------------------------------------
# WhatsApp API Configuration Endpoints
# -----------------------------------------------------------------------------
async def _resolve_wa_target_tenant(
    current_user: AdminUser,
    db_session: AsyncSession,
    tenant_id: Optional[str] = None,
) -> tuple[str, Optional[Tenant]]:
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    if current_user.role == "SUPER_ADMIN" and tenant_id:
        tenant = (await db_session.execute(select(Tenant).where(Tenant.id == tenant_id))).scalar_one_or_none()
        if not tenant:
            raise HTTPException(status_code=404, detail="Selected clinic tenant not found")
        return sanitize_schema_name(tenant.schema_name or "clinic_default"), tenant

    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    safe_schema = sanitize_schema_name(tenant_schema or "clinic_default")
    tenant = (
        await db_session.execute(select(Tenant).where(Tenant.schema_name == safe_schema))
    ).scalar_one_or_none()
    return safe_schema, tenant


@router.get("/whatsapp/config", response_model=WhatsAppConfigOut)
async def get_whatsapp_config(
    tenant_id: Optional[str] = Query(None, description="Target tenant ID (SUPER_ADMIN only)"),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"])),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema, target_tenant = await _resolve_wa_target_tenant(current_user, db_session, tenant_id)
    async with open_session_for_schema(tenant_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
        if not clinic:
            raise HTTPException(status_code=404, detail="Clinic profile not found")

        default_bot_config = {
            "enable_doctor_selection": True,
            "default_doctor_id": None,
            "welcome_message": f"Hello! 👋 Welcome to *{clinic.name}*. Please let us know which doctor or specialization you wish to consult.",
            "reminder_lead_time_minutes": 60,
            "enable_ai_bot": True
        }

        own_phone_id = (clinic.whatsapp_phone_number_id or "").strip()
        own_waba_id = (clinic.whatsapp_business_account_id or "").strip()
        own_token = (clinic.whatsapp_access_token or "").strip()
        own_verify = (clinic.whatsapp_verify_token or "").strip()
        using_custom = bool(own_phone_id and own_token)

        # Strictly isolated per-tenant storage: only return credentials saved inside this tenant's clinics table.
        out_phone_id = own_phone_id
        out_waba_id = own_waba_id
        out_token = own_token
        out_verify = own_verify or (settings.WHATSAPP_VERIFY_TOKEN or "siddhi_patient_assistant_verify_token_secure_2026").strip()

        is_live = bool(out_phone_id and out_token and not out_phone_id.startswith("12345"))

        return WhatsAppConfigOut(
            tenant_id=target_tenant.id if target_tenant else clinic.tenant_id,
            schema_name=tenant_schema,
            clinic_id=clinic.id,
            clinic_name=clinic.name,
            whatsapp_phone_number_id=out_phone_id or None,
            whatsapp_business_account_id=out_waba_id or None,
            whatsapp_access_token=out_token or None,
            whatsapp_verify_token=out_verify or None,
            bot_config=clinic.bot_config or default_bot_config,
            is_live=is_live,
            using_custom_credentials=using_custom,
        )


@router.post("/whatsapp/config", response_model=WhatsAppConfigOut)
async def update_whatsapp_config(
    payload: WhatsAppConfigUpdate,
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema, target_tenant = await _resolve_wa_target_tenant(current_user, db_session, payload.tenant_id)

    # Prevent duplicate whatsapp_phone_number_id across clinics (webhook routing collision)
    clean_phone_id = payload.whatsapp_phone_number_id.strip() if payload.whatsapp_phone_number_id is not None else None
    if clean_phone_id:
        if is_postgres():
            await db_session.execute(text("SET search_path TO public;"))
        other_tenants = (
            await db_session.execute(select(Tenant).where(Tenant.status == "ACTIVE"))
        ).scalars().all()
        for ot in other_tenants:
            ot_schema = sanitize_schema_name(ot.schema_name or "clinic_default")
            if ot_schema == tenant_schema:
                continue
            try:
                async with open_session_for_schema(ot_schema) as ot_sess:
                    dup = (
                        await ot_sess.execute(
                            select(Clinic.name).where(Clinic.whatsapp_phone_number_id == clean_phone_id).limit(1)
                        )
                    ).scalar_one_or_none()
                    if dup:
                        raise HTTPException(
                            status_code=409,
                            detail=f"Phone Number ID '{clean_phone_id}' is already assigned to clinic '{dup}'. Each clinic must use its own unique WhatsApp Phone Number ID.",
                        )
            except HTTPException:
                raise
            except Exception:
                continue

    async with open_session_for_schema(tenant_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
        if not clinic:
            raise HTTPException(status_code=404, detail="Clinic profile not found")

        if payload.whatsapp_phone_number_id is not None:
            clinic.whatsapp_phone_number_id = clean_phone_id or None
        if payload.whatsapp_business_account_id is not None:
            clinic.whatsapp_business_account_id = payload.whatsapp_business_account_id.strip() or None
        if payload.whatsapp_access_token is not None:
            clinic.whatsapp_access_token = payload.whatsapp_access_token.strip() or None
        if payload.whatsapp_verify_token is not None:
            clinic.whatsapp_verify_token = payload.whatsapp_verify_token.strip() or None
        if payload.bot_config is not None:
            merged_cfg = dict(clinic.bot_config or {})
            merged_cfg.update(payload.bot_config)
            clinic.bot_config = merged_cfg

        await t_sess.flush()
        await t_sess.refresh(clinic)
        await t_sess.commit()

        own_phone_id = (clinic.whatsapp_phone_number_id or "").strip()
        own_waba_id = (clinic.whatsapp_business_account_id or "").strip()
        own_token = (clinic.whatsapp_access_token or "").strip()
        own_verify = (clinic.whatsapp_verify_token or "").strip()
        using_custom = bool(own_phone_id and own_token)
        is_live = bool(own_phone_id and own_token and not own_phone_id.startswith("12345"))

        try:
            await _record_audit_log(
                current_user,
                "WHATSAPP_CONFIG_UPDATED",
                "clinic",
                clinic.id,
                f"Updated WhatsApp settings for clinic '{clinic.name}' (phone_id={own_phone_id or 'cleared'})",
                tenant_id=target_tenant.id if target_tenant else clinic.tenant_id,
            )
        except Exception:
            pass

        return WhatsAppConfigOut(
            tenant_id=target_tenant.id if target_tenant else clinic.tenant_id,
            schema_name=tenant_schema,
            clinic_id=clinic.id,
            clinic_name=clinic.name,
            whatsapp_phone_number_id=own_phone_id or None,
            whatsapp_business_account_id=own_waba_id or None,
            whatsapp_access_token=own_token or None,
            whatsapp_verify_token=own_verify or (settings.WHATSAPP_VERIFY_TOKEN or "siddhi_patient_assistant_verify_token_secure_2026").strip(),
            bot_config=clinic.bot_config,
            is_live=is_live,
            using_custom_credentials=using_custom,
        )


@router.post("/whatsapp/test")
async def test_whatsapp_connection(
    payload: WhatsAppTestRequest,
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
    db_session: AsyncSession = Depends(get_db)
):
    tenant_schema, _ = await _resolve_wa_target_tenant(current_user, db_session, payload.tenant_id)
    async with open_session_for_schema(tenant_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()

    own_phone_id = (clinic.whatsapp_phone_number_id or "").strip() if clinic else ""
    own_token = (clinic.whatsapp_access_token or "").strip() if clinic else ""
    if not own_phone_id or not own_token:
        return {
            "status": "FAILED",
            "mobile_number": payload.test_mobile_number,
            "is_live": False,
            "message": "This clinic does not have its own WhatsApp Phone Number ID and Access Token configured yet. Save the clinic's credentials first.",
        }

    from app.services.whatsapp_service import WhatsAppService
    wa_svc = WhatsAppService(phone_number_id=own_phone_id, access_token=own_token)

    now_str = datetime.now().strftime("%Y-%m-%d %I:%M %p")
    clinic_name = clinic.name if clinic else "Clinic"
    test_msg = (
        f"✅ *WhatsApp API Test Successful!*\n\n"
        f"Connected to *DPS Software Solutions* for *{clinic_name}*.\n"
        f"• *Authorized Staff:* {current_user.full_name}\n"
        f"• *Timestamp:* {now_str}\n\n"
        f"Your Meta WhatsApp Cloud API credentials are live and ready for patient booking interactions."
    )

    if payload.use_template:
        success = await wa_svc.send_hello_world_template(
            payload.test_mobile_number.strip()
        )
        dispatch_type = "Pre-approved Template ('hello_world')"
    else:
        success = await wa_svc.send_text_message(
            payload.test_mobile_number.strip(),
            test_msg
        )
        dispatch_type = "Standard Text Message"

    if success:
        is_simulated = not wa_svc._is_configured()
        msg_text = (
            f"Live test {dispatch_type} dispatched successfully via Meta WhatsApp Cloud API!"
            if not is_simulated else
            f"Message processed successfully in Simulated/Sandbox mode."
        )
        if not is_simulated and not payload.use_template:
            msg_text += (
                " NOTE: Free-form text messages require the patient to have messaged the business within the last 24 hours. "
                "If not received on WhatsApp, send 'Hi' from your mobile phone to the clinic's WhatsApp number to open the 24-hour window, or select the 'hello_world' template option."
            )
        return {
            "status": "SUCCESS",
            "mobile_number": payload.test_mobile_number,
            "is_live": not is_simulated,
            "message": msg_text
        }
    else:
        err_detail = wa_svc.last_error or "Could not dispatch message. Verify Phone Number ID, Access Token, and recipient phone number."
        return {
            "status": "FAILED",
            "mobile_number": payload.test_mobile_number,
            "is_live": False,
            "message": f"Message delivery failed: {err_detail}"
        }


@router.post("/whatsapp/subscribe-waba")
async def subscribe_waba_endpoint(
    tenant_id: Optional[str] = Query(None, description="Target tenant ID (SUPER_ADMIN only)"),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"])),
    db_session: AsyncSession = Depends(get_db)
):
    """
    Subscribes the WhatsApp Business Account (WABA) to the app's webhooks.
    Required by Meta to receive live inbound messages from patients and delivery status updates.
    """
    tenant_schema, _ = await _resolve_wa_target_tenant(current_user, db_session, tenant_id)
    async with open_session_for_schema(tenant_schema) as t_sess:
        clinic = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()

    own_waba_id = (clinic.whatsapp_business_account_id or "").strip() if clinic else ""
    own_token = (clinic.whatsapp_access_token or "").strip() if clinic else ""
    if not own_waba_id or not own_token:
        return {
            "success": False,
            "error": "This clinic does not have its own WhatsApp Business Account ID (WABA) and Access Token configured yet.",
        }

    from app.services.whatsapp_service import WhatsAppService
    wa_svc = WhatsAppService(access_token=own_token)
    res = await wa_svc.subscribe_waba(waba_id=own_waba_id, access_token=own_token)
    return res


# -----------------------------------------------------------------------------
# Specializations Master Endpoints (Global Master Catalog for Clinics & Doctors)
# -----------------------------------------------------------------------------
@router.get("/specializations", response_model=List[SpecializationOut])
async def list_specializations(
    response: Response,
    search: Optional[str] = Query(None, description="Search by specialization name or description"),
    is_active: Optional[bool] = Query(None, description="Filter active status"),
    sort_by: Optional[str] = Query(None, description="Column to sort by"),
    sort_dir: Optional[str] = Query("asc", description="asc or desc"),
    page: Optional[int] = Query(None, ge=1),
    page_size: Optional[int] = Query(None, ge=1),
    limit: Optional[int] = None,
    offset: Optional[int] = None,
    db_session: AsyncSession = Depends(get_db),
    current_user: Optional[AdminUser] = Depends(get_optional_admin)
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(Specialization)
    conditions = []
    if search:
        s = f"%{search}%"
        conditions.append(or_(Specialization.name.ilike(s), Specialization.description.ilike(s)))
    if is_active is not None:
        conditions.append(Specialization.is_active == is_active)

    if conditions:
        stmt = stmt.where(and_(*conditions))

    # Count total
    count_stmt = select(func.count(Specialization.id))
    if conditions:
        count_stmt = count_stmt.where(and_(*conditions))
    c_res = await db_session.execute(count_stmt)
    total_count = c_res.scalar_one_or_none() or 0
    response.headers["X-Total-Count"] = str(total_count)

    # Sorting
    is_asc = (sort_dir or "").lower() == "asc"
    if sort_by == "is_active":
        stmt = stmt.order_by(asc(Specialization.is_active) if is_asc else desc(Specialization.is_active))
    elif sort_by == "created_at":
        stmt = stmt.order_by(asc(Specialization.created_at) if is_asc else desc(Specialization.created_at))
    else:
        stmt = stmt.order_by(asc(Specialization.name) if is_asc else desc(Specialization.name))

    # Pagination
    if page is not None and page_size is not None:
        stmt = stmt.limit(page_size).offset((page - 1) * page_size)
    elif limit is not None:
        stmt = stmt.limit(limit).offset(offset or 0)

    result = await db_session.execute(stmt)
    return result.scalars().all()


@router.get("/specializations/{spec_id}", response_model=SpecializationOut)
async def get_specialization(
    spec_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: Optional[AdminUser] = Depends(get_optional_admin)
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(Specialization).where(Specialization.id == spec_id)
    spec = (await db_session.execute(stmt)).scalar_one_or_none()
    if not spec:
        raise HTTPException(status_code=404, detail="Specialization not found")
    return spec


@router.post("/specializations", response_model=SpecializationOut, status_code=status.HTTP_201_CREATED)
async def create_specialization(
    payload: SpecializationCreate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(Specialization).where(Specialization.name.ilike(payload.name.strip()))
    existing = (await db_session.execute(stmt)).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=400, detail="Specialization with this name already exists")

    spec = Specialization(
        name=payload.name.strip(),
        description=payload.description.strip() if payload.description else None,
        is_active=payload.is_active
    )
    db_session.add(spec)
    await db_session.flush()
    await db_session.commit()
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))
    try:
        await db_session.refresh(spec)
    except Exception:
        pass
    return spec


@router.put("/specializations/{spec_id}", response_model=SpecializationOut)
async def update_specialization(
    spec_id: str,
    payload: SpecializationUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(Specialization).where(Specialization.id == spec_id)
    spec = (await db_session.execute(stmt)).scalar_one_or_none()
    if not spec:
        raise HTTPException(status_code=404, detail="Specialization not found")

    if payload.name is not None and payload.name.strip():
        # Check duplicate
        stmt_dup = select(Specialization).where(
            Specialization.name.ilike(payload.name.strip()),
            Specialization.id != spec_id
        )
        dup = (await db_session.execute(stmt_dup)).scalar_one_or_none()
        if dup:
            raise HTTPException(status_code=400, detail="Specialization with this name already exists")
        spec.name = payload.name.strip()

    if payload.description is not None:
        spec.description = payload.description.strip() if payload.description else None
    if payload.is_active is not None:
        spec.is_active = payload.is_active

    await db_session.flush()
    await db_session.commit()
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))
    try:
        await db_session.refresh(spec)
    except Exception:
        pass
    return spec


@router.patch("/specializations/{spec_id}/status", response_model=SpecializationOut)
async def toggle_specialization_status(
    spec_id: str,
    payload: SpecializationStatusUpdate,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(Specialization).where(Specialization.id == spec_id)
    spec = (await db_session.execute(stmt)).scalar_one_or_none()
    if not spec:
        raise HTTPException(status_code=404, detail="Specialization not found")

    spec.is_active = payload.is_active
    await db_session.flush()
    await db_session.commit()
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))
    try:
        await db_session.refresh(spec)
    except Exception:
        pass
    return spec


@router.delete("/specializations/{spec_id}", status_code=status.HTTP_200_OK)
async def delete_specialization(
    spec_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(Specialization).where(Specialization.id == spec_id)
    spec = (await db_session.execute(stmt)).scalar_one_or_none()
    if not spec:
        raise HTTPException(status_code=404, detail="Specialization not found")

    await db_session.delete(spec)
    await db_session.commit()
    return {"message": "Specialization deleted successfully", "id": spec_id}


# -----------------------------------------------------------------------------
# Webhook Events Auditing & Debugging Endpoints (SUPER_ADMIN Only)
# -----------------------------------------------------------------------------
@router.get("/webhook-events", response_model=List[WebhookEventOut])
async def list_webhook_events(
    response: Response,
    search: Optional[str] = Query(None, description="Search by sender phone, message body, or message id"),
    status: Optional[str] = Query(None, description="Filter by event status"),
    event_type: Optional[str] = Query(None, description="Filter by event type"),
    sort_by: Optional[str] = Query("created_at", description="Field to sort by"),
    sort_dir: Optional[str] = Query("desc", description="Sort direction (asc or desc)"),
    page: Optional[int] = Query(1, ge=1),
    page_size: Optional[int] = Query(10, ge=1, le=100),
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"]))
):
    """
    Returns server-side paginated, sorted, and filtered webhook events.
    SUPER_ADMIN sees all events; CLINIC_ADMIN strictly sees only their own clinic's FAILED reminder_1hr events.
    """
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(WebhookEvent)

    if current_user.role == "CLINIC_ADMIN":
        my_schema = sanitize_schema_name(await resolve_user_tenant_schema(current_user, db_session))
        stmt = stmt.where(
            and_(
                WebhookEvent.status == "FAILED",
                WebhookEvent.event_type == "reminder_1hr",
            )
        )
        if search and search.strip():
            term = f"%{search.strip()}%"
            stmt = stmt.where(
                or_(
                    WebhookEvent.sender_phone.ilike(term),
                    WebhookEvent.message_body.ilike(term),
                    WebhookEvent.message_id.ilike(term),
                    WebhookEvent.error_message.ilike(term),
                )
            )
        sort_column = getattr(WebhookEvent, sort_by, WebhookEvent.created_at)
        stmt = stmt.order_by(asc(sort_column) if (sort_dir and sort_dir.lower() == "asc") else desc(sort_column))
        all_rows = (await db_session.execute(stmt)).scalars().all()
        scoped = [
            ev for ev in all_rows
            if sanitize_schema_name((ev.raw_payload or {}).get("tenant_schema") or "") == my_schema
        ]
        response.headers["X-Total-Count"] = str(len(scoped))
        response.headers["Access-Control-Expose-Headers"] = "X-Total-Count, x-total-count"
        eff_page = page or 1
        eff_size = page_size or 10
        offset = (eff_page - 1) * eff_size
        return scoped[offset : offset + eff_size]

    # 1. Search filter
    if search and search.strip():
        term = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                WebhookEvent.sender_phone.ilike(term),
                WebhookEvent.message_body.ilike(term),
                WebhookEvent.message_id.ilike(term),
                WebhookEvent.event_type.ilike(term),
                WebhookEvent.status.ilike(term),
            )
        )

    # 2. Status filter
    if status and status.strip():
        stmt = stmt.where(WebhookEvent.status == status.strip())

    # 3. Event Type filter
    if event_type and event_type.strip():
        stmt = stmt.where(WebhookEvent.event_type.ilike(f"%{event_type.strip()}%"))

    # 4. Total Count
    count_stmt = select(func.count()).select_from(stmt.subquery())
    total_count = (await db_session.execute(count_stmt)).scalar() or 0
    response.headers["X-Total-Count"] = str(total_count)
    response.headers["Access-Control-Expose-Headers"] = "X-Total-Count, x-total-count"

    # 5. Sorting
    sort_column = getattr(WebhookEvent, sort_by, WebhookEvent.created_at)
    if sort_dir and sort_dir.lower() == "asc":
        stmt = stmt.order_by(asc(sort_column))
    else:
        stmt = stmt.order_by(desc(sort_column))

    # 6. Pagination
    eff_page = page or 1
    eff_size = page_size or 10
    offset = (eff_page - 1) * eff_size
    stmt = stmt.offset(offset).limit(eff_size)

    result = await db_session.execute(stmt)
    events = result.scalars().all()
    return events


@router.get("/webhook-events/{event_id}", response_model=WebhookEventOut)
async def get_webhook_event(
    event_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(WebhookEvent).where(WebhookEvent.id == event_id)
    event = (await db_session.execute(stmt)).scalar_one_or_none()
    if not event:
        raise HTTPException(status_code=404, detail="Webhook event not found")
    return event


@router.delete("/webhook-events/{event_id}", status_code=status.HTTP_200_OK)
async def delete_webhook_event(
    event_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    stmt = select(WebhookEvent).where(WebhookEvent.id == event_id)
    event = (await db_session.execute(stmt)).scalar_one_or_none()
    if not event:
        raise HTTPException(status_code=404, detail="Webhook event not found")

    await db_session.delete(event)
    await db_session.commit()
    return {"message": "Webhook event deleted successfully", "id": event_id}


@router.delete("/webhook-events", status_code=status.HTTP_200_OK)
async def purge_webhook_events(
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"]))
):
    if is_postgres():
        await db_session.execute(text('SET search_path TO public;'))

    await db_session.execute(text("DELETE FROM public.webhook_events;"))
    await db_session.commit()
    return {"message": "All webhook events purged successfully"}


async def _retry_single_webhook_event(event: WebhookEvent, db_session: AsyncSession) -> Dict[str, Any]:
    """Retries a single failed webhook event (1-hr reminders or inbound message events)."""
    payload = event.raw_payload or {}
    if event.event_type == "reminder_1hr" or (payload.get("appointment_id") and payload.get("tenant_schema")):
        appt_id = payload.get("appointment_id") or event.message_id
        tenant_schema = payload.get("tenant_schema") or "public"
        mobile = payload.get("mobile_number") or event.sender_phone or ""
        patient_name = payload.get("patient_name") or "Patient"
        doctor_name = payload.get("doctor_name") or "Doctor"
        time_slot = payload.get("time_slot") or ""
        clinic_address = payload.get("clinic_address") or ""

        if not mobile:
            event.error_message = "Missing recipient mobile number in event payload."
            await db_session.commit()
            return {"ok": False, "id": event.id, "message": event.error_message}

        own_phone_id = None
        own_token = None
        try:
            async with open_session_for_schema(tenant_schema) as t_sess:
                c_obj = (await t_sess.execute(select(Clinic).limit(1))).scalar_one_or_none()
                if c_obj:
                    own_phone_id = (c_obj.whatsapp_phone_number_id or "").strip() or None
                    own_token = (c_obj.whatsapp_access_token or "").strip() or None
        except Exception as ex:
            logger.warning(f"Could not load clinic credentials for retry ({tenant_schema}): {ex}")

        if not own_phone_id or not own_token:
            event.error_message = f"Clinic schema '{tenant_schema}' is missing its own WhatsApp Phone Number ID or Access Token."
            await db_session.commit()
            return {"ok": False, "id": event.id, "message": event.error_message}

        from app.services.whatsapp_service import WhatsAppService
        wa_svc = WhatsAppService(phone_number_id=own_phone_id, access_token=own_token)
        ok = await wa_svc.send_template_reminder(
            recipient_phone=mobile,
            patient_name=patient_name,
            doctor_name=doctor_name,
            time_slot=time_slot,
            clinic_address=clinic_address,
            custom_phone_number_id=own_phone_id,
            custom_access_token=own_token,
        )
        if ok:
            event.status = "PROCESSED"
            event.error_message = None
            await db_session.commit()
            if appt_id:
                try:
                    from app.services.database_service import db as db_svc
                    await db_svc.mark_reminder_sent(appt_id, tenant_schema=tenant_schema)
                except Exception:
                    pass
            return {"ok": True, "id": event.id, "message": "1-hour reminder resent successfully!"}

        event.status = "FAILED"
        event.error_message = wa_svc.last_error or "Failed to resend 1-hour reminder."
        await db_session.commit()
        return {"ok": False, "id": event.id, "message": event.error_message}

    # Fallback: retry inbound text/interactive webhook event via orchestration pipeline
    if event.sender_phone and event.message_body:
        try:
            from app.api.v1.webhook import resolve_webhook_tenant_schema
            from app.services.orchestration_service import orchestration_pipeline
            sch = await resolve_webhook_tenant_schema(event.recipient_phone_id)
            await orchestration_pipeline.process_user_message(
                phone_number=event.sender_phone,
                message_text=event.message_body,
                send_whatsapp_reply=True,
                recipient_phone_number_id=event.recipient_phone_id,
                tenant_schema=sch,
            )
            event.status = "PROCESSED"
            event.error_message = None
            await db_session.commit()
            return {"ok": True, "id": event.id, "message": "Webhook event reprocessed successfully."}
        except Exception as ex:
            event.error_message = str(ex)
            await db_session.commit()
            return {"ok": False, "id": event.id, "message": str(ex)}

    return {"ok": False, "id": event.id, "message": "Event does not contain retryable reminder or message data."}


@router.post("/webhook-events/retry-failed")
async def retry_all_failed_webhook_events(
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"])),
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    stmt = select(WebhookEvent).where(WebhookEvent.status == "FAILED").order_by(WebhookEvent.created_at.asc())
    if current_user.role == "CLINIC_ADMIN":
        my_schema = sanitize_schema_name(await resolve_user_tenant_schema(current_user, db_session))
        stmt = stmt.where(WebhookEvent.event_type == "reminder_1hr")
        events = [
            ev for ev in (await db_session.execute(stmt)).scalars().all()
            if sanitize_schema_name((ev.raw_payload or {}).get("tenant_schema") or "") == my_schema
        ]
    else:
        events = (await db_session.execute(stmt)).scalars().all()
    results = []
    succeeded = 0
    failed = 0
    for ev in events:
        res = await _retry_single_webhook_event(ev, db_session)
        results.append(res)
        if res["ok"]:
            succeeded += 1
        else:
            failed += 1
    return {"total": len(events), "succeeded": succeeded, "failed": failed, "results": results}


@router.post("/webhook-events/{event_id}/retry")
async def retry_webhook_event(
    event_id: str,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN", "CLINIC_ADMIN"])),
):
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    event = (await db_session.execute(select(WebhookEvent).where(WebhookEvent.id == event_id))).scalar_one_or_none()
    if not event:
        raise HTTPException(status_code=404, detail="Webhook event not found")
    if current_user.role == "CLINIC_ADMIN":
        my_schema = sanitize_schema_name(await resolve_user_tenant_schema(current_user, db_session))
        ev_schema = sanitize_schema_name((event.raw_payload or {}).get("tenant_schema") or "")
        if event.status != "FAILED" or event.event_type != "reminder_1hr" or ev_schema != my_schema:
            raise HTTPException(status_code=403, detail="You can only retry your own clinic's failed reminder messages.")
    return await _retry_single_webhook_event(event, db_session)


# -----------------------------------------------------------------------------
# Email / SMTP Configuration Status & Test Endpoints (SUPER_ADMIN Only)
# -----------------------------------------------------------------------------
def _mask_email_settings_out(row) -> Dict[str, Any]:
    provider = (row.provider or "NONE").strip().upper()
    has_pwd = bool((row.smtp_password or "").strip())
    configured = (provider == "ETHEREAL") or (provider == "SMTP" and bool((row.smtp_host or "").strip()))
    return {
        "id": row.id,
        "provider": provider,
        "smtp_host": row.smtp_host,
        "smtp_port": int(row.smtp_port or 587),
        "smtp_user": row.smtp_user,
        "smtp_password": "******" if has_pwd else "",
        "has_password": has_pwd,
        "smtp_from_email": row.smtp_from_email,
        "smtp_use_tls": bool(row.smtp_use_tls),
        "frontend_base_url": row.frontend_base_url,
        "is_active": bool(row.is_active),
        "configured": configured,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


@router.get("/email/settings")
async def get_email_settings(
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    from app.models.domain import EmailSettings
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    row = (await db_session.execute(select(EmailSettings).where(EmailSettings.id == "default"))).scalar_one_or_none()
    if not row:
        default_provider = "SMTP" if (settings.SMTP_HOST or "").strip() else ("ETHEREAL" if settings.SMTP_USE_ETHEREAL else "NONE")
        return {
            "id": "default",
            "provider": default_provider,
            "smtp_host": (settings.SMTP_HOST or "").strip() or None,
            "smtp_port": int(settings.SMTP_PORT or 587),
            "smtp_user": (settings.SMTP_USER or "").strip() or None,
            "smtp_password": "******" if (settings.SMTP_PASSWORD or "").strip() else "",
            "has_password": bool((settings.SMTP_PASSWORD or "").strip()),
            "smtp_from_email": (settings.SMTP_FROM_EMAIL or "").strip() or None,
            "smtp_use_tls": bool(settings.SMTP_USE_TLS),
            "frontend_base_url": settings.FRONTEND_BASE_URL,
            "is_active": True,
            "configured": default_provider in ("SMTP", "ETHEREAL"),
            "updated_at": None,
        }
    return _mask_email_settings_out(row)


@router.put("/email/settings")
async def update_email_settings(
    payload: Dict[str, Any],
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    from app.models.domain import EmailSettings
    provider = (payload.get("provider") or "NONE").strip().upper()
    if provider not in ("NONE", "SMTP", "ETHEREAL"):
        raise HTTPException(status_code=400, detail="provider must be NONE, SMTP, or ETHEREAL")

    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))
    row = (await db_session.execute(select(EmailSettings).where(EmailSettings.id == "default"))).scalar_one_or_none()
    if not row:
        row = EmailSettings(id="default")
        db_session.add(row)

    row.provider = provider
    if "smtp_host" in payload:
        row.smtp_host = (payload.get("smtp_host") or "").strip() or None
    if "smtp_port" in payload and payload.get("smtp_port") is not None:
        row.smtp_port = int(payload["smtp_port"])
    if "smtp_user" in payload:
        row.smtp_user = (payload.get("smtp_user") or "").strip() or None
    if "smtp_password" in payload and payload.get("smtp_password") is not None:
        raw_pwd = str(payload.get("smtp_password") or "").strip()
        if raw_pwd and "******" not in raw_pwd:
            row.smtp_password = raw_pwd
        elif raw_pwd == "":
            row.smtp_password = None
    if "smtp_from_email" in payload:
        row.smtp_from_email = (payload.get("smtp_from_email") or "").strip() or None
    if "smtp_use_tls" in payload:
        row.smtp_use_tls = bool(payload["smtp_use_tls"])
    if "frontend_base_url" in payload:
        row.frontend_base_url = (payload.get("frontend_base_url") or "").strip() or None
    if "is_active" in payload:
        row.is_active = bool(payload["is_active"])

    await db_session.flush()
    await db_session.commit()
    await db_session.refresh(row)

    try:
        await _record_audit_log(
            current_user,
            "EMAIL_SETTINGS_UPDATED",
            "email_settings",
            "default",
            f"Updated email provider settings (provider={row.provider}, host={row.smtp_host or '-'})",
        )
    except Exception:
        pass
    return _mask_email_settings_out(row)


@router.get("/email/status")
async def get_email_status(
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    from app.services.email_service import email_service
    cfg = await email_service._load_runtime_config()
    return {
        "configured": str(cfg.get("provider")) in ("SMTP", "ETHEREAL"),
        "provider": cfg.get("provider"),
        "source": cfg.get("source"),
        "smtp_host": cfg.get("smtp_host") or None,
        "smtp_port": cfg.get("smtp_port"),
        "smtp_use_tls": cfg.get("smtp_use_tls"),
        "from_email": cfg.get("smtp_from_email"),
        "ethereal_user": email_service._ethereal_account.get("user") if email_service._ethereal_account else None,
        "ethereal_web_url": "https://ethereal.email/messages" if (email_service._ethereal_account or cfg.get("provider") == "ETHEREAL") else None,
    }


@router.post("/email/test")
async def send_test_email_endpoint(
    payload: Dict[str, Any],
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    to_email = (payload.get("to_email") or "").strip()
    use_ethereal = bool(payload.get("use_ethereal", False))
    if not to_email or "@" not in to_email:
        raise HTTPException(status_code=400, detail="A valid recipient email address ('to_email') is required.")
    from app.services.email_service import email_service
    cfg = await email_service._load_runtime_config()
    effective_ethereal = use_ethereal or str(cfg.get("provider")).upper() == "ETHEREAL"
    ok, err = await email_service.send_test_email(to_email, use_ethereal=use_ethereal)
    acct = email_service._ethereal_account if effective_ethereal else None
    return {
        "ok": ok,
        "provider": "ethereal" if acct else str(cfg.get("provider")).lower(),
        "configured": str(cfg.get("provider")) in ("SMTP", "ETHEREAL") or effective_ethereal,
        "to_email": to_email,
        "message": "Test email sent successfully!" if ok else (err or "Failed to send test email."),
        "ethereal_inbox_url": acct.get("web") if acct else None,
        "ethereal_user": acct.get("user") if acct else None,
        "ethereal_password": acct.get("pass") if acct else None,
    }


# -----------------------------------------------------------------------------
# PostgreSQL Database Backup & Restore / Sync (SUPER_ADMIN Only)
# -----------------------------------------------------------------------------
@router.post("/db-sync/test-connection")
async def db_sync_test_connection(
    payload: Dict[str, Any],
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    from app.services.pg_sync_service import test_pg_connection
    use_default = bool(payload.get("use_default", False))
    pg_url = (payload.get("pg_url") or "").strip() or None
    return await test_pg_connection(raw_url=pg_url, use_default=use_default)


@router.post("/db-sync/compare")
async def db_sync_compare(
    payload: Dict[str, Any],
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    from app.services.pg_sync_service import compare_pg_databases
    source_use_default = bool(payload.get("source_use_default", True))
    source_url = (payload.get("source_url") or "").strip() or None
    target_url = (payload.get("target_url") or "").strip()
    schemas = payload.get("schemas") or None
    if not target_url:
        raise HTTPException(status_code=400, detail="Target PostgreSQL connection string is required.")
    try:
        return await compare_pg_databases(
            source_url=source_url,
            target_url=target_url,
            source_use_default=source_use_default,
            schemas=schemas,
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/db-sync/execute")
async def db_sync_execute(
    payload: Dict[str, Any],
    current_user: AdminUser = Depends(require_roles(["SUPER_ADMIN"])),
):
    from app.services.pg_sync_service import sync_pg_databases
    source_use_default = bool(payload.get("source_use_default", True))
    source_url = (payload.get("source_url") or "").strip() or None
    target_url = (payload.get("target_url") or "").strip()
    mode = (payload.get("mode") or "upsert").strip().lower()
    schemas = payload.get("schemas") or None
    if not target_url:
        raise HTTPException(status_code=400, detail="Target PostgreSQL connection string is required.")
    try:
        result = await sync_pg_databases(
            source_url=source_url,
            target_url=target_url,
            source_use_default=source_use_default,
            mode=mode,
            schemas=schemas,
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))

    try:
        await _record_audit_log(
            current_user,
            "DB_SYNC_EXECUTED",
            "database",
            None,
            (
                f"PostgreSQL sync ({result['mode']}): {result['source_masked']} -> {result['target_masked']} "
                f"| tables={result['total_tables']}, rows={result['total_rows_copied']}, errors={result['error_count']}"
            ),
        )
    except Exception:
        pass
    return result
