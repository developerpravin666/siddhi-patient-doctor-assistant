import sys
from pathlib import Path

# Ensure backend root is on sys.path if run directly as a script
backend_root = Path(__file__).resolve().parent.parent.parent.parent
if str(backend_root) not in sys.path:
    sys.path.insert(0, str(backend_root))

import logging
from typing import Optional, List, Callable, Dict, Any
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy import select, or_
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.database import get_db, sanitize_schema_name, is_postgres
from app.core.tenant_context import get_tenant_override
from app.core.security import verify_password, create_access_token, decode_access_token, get_password_hash
from app.core.rate_limiter import login_rate_limiter
from app.models.domain import AdminUser, Tenant, get_default_permissions
from datetime import datetime, timedelta, timezone
from app.core.config import settings
from app.models.schemas import (
    LoginRequest,
    TokenResponse,
    AdminUserOut,
    UserProfileUpdate,
    ForgotPasswordRequest,
    ResetPasswordRequest,
    ChangePasswordRequest,
    ClinicSignupRequest,
    SubscriptionPlanConfigOut,
    EnquiryCreate,
    EnquiryOut,
)

router = APIRouter(prefix="/auth", tags=["Authentication"])
logger = logging.getLogger("auth_api")

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login", auto_error=False)


async def get_current_admin(
    token: Optional[str] = Depends(oauth2_scheme),
    db_session: AsyncSession = Depends(get_db)
) -> AdminUser:
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token missing",
            headers={"WWW-Authenticate": "Bearer"},
        )

    payload = decode_access_token(token)
    if not payload:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )
    username: Optional[str] = payload.get("sub")
    if not username:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid token subject")

    stmt = select(AdminUser).where(AdminUser.username == username)
    result = await db_session.execute(stmt)
    user = result.scalar_one_or_none()

    if not user:
        # Check public schema fallback
        try:
            from sqlalchemy import text
            pub_res = await db_session.execute(
                text("SELECT id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active FROM public.admin_users WHERE username = :u"),
                {"u": username}
            )
            row = pub_res.mappings().first()
            if row:
                user = AdminUser(**dict(row))
        except Exception:
            pass

    if not user or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="User not found or inactive")

    await check_tenant_subscription(user, db_session)
    return user


async def check_tenant_subscription(
    user: AdminUser,
    db_session: AsyncSession
) -> Optional[Dict[str, Any]]:
    """
    Verifies that the user's clinic tenant has an active, non-expired subscription.
    Super Admins are never locked out by tenant subscription state.
    """
    if user.role == "SUPER_ADMIN" or not user.tenant_id:
        return None

    from sqlalchemy import text
    from app.core.database import AsyncSessionLocal

    async with AsyncSessionLocal() as sub_session:
        if is_postgres():
            await sub_session.execute(text("SET search_path TO public;"))

        t_res = await sub_session.execute(select(Tenant).where(Tenant.id == user.tenant_id))
        tenant = t_res.scalar_one_or_none()
        if not tenant:
            return None

        sub_status = (getattr(tenant, "subscription_status", None) or "ACTIVE").upper()
        tenant_status = (tenant.status or "ACTIVE").upper()
        end_date = getattr(tenant, "subscription_end_date", None)
        now_utc = datetime.now(timezone.utc)

        days_remaining: Optional[int] = None
        if end_date is not None:
            end_aware = end_date if end_date.tzinfo else end_date.replace(tzinfo=timezone.utc)
            delta_days = (end_aware - now_utc).days
            days_remaining = delta_days
            if end_aware < now_utc:
                if sub_status != "EXPIRED":
                    tenant.subscription_status = "EXPIRED"
                    await sub_session.commit()
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail=f"Your clinic subscription expired on {end_aware.strftime('%Y-%m-%d')}. Please contact support to renew."
                )

        if tenant_status != "ACTIVE" or sub_status in ("INACTIVE", "SUSPENDED", "EXPIRED"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Your clinic subscription is currently inactive or suspended. Please contact support to renew."
            )

        return {
            "plan": getattr(tenant, "subscription_plan", "TRIAL") or "TRIAL",
            "status": sub_status,
            "end_date": end_date.isoformat() if end_date else None,
            "days_remaining": days_remaining,
        }


async def get_optional_admin(
    token: Optional[str] = Depends(oauth2_scheme),
    db_session: AsyncSession = Depends(get_db)
) -> Optional[AdminUser]:
    """
    Returns the authenticated AdminUser if a valid token is provided, or None if unauthenticated.
    """
    if not token:
        return None
    try:
        return await get_current_admin(token=token, db_session=db_session)
    except Exception:
        return None


def require_roles(allowed_roles: List[str]) -> Callable:
    """
    Role-Based Access Control (RBAC) dependency factory.
    Allowed roles: 'SUPER_ADMIN', 'CLINIC_ADMIN', 'RECEPTIONIST'.
    """
    async def role_checker(current_user: AdminUser = Depends(get_current_admin)) -> AdminUser:
        if current_user.role not in allowed_roles:
            logger.warning(
                f"Unauthorized access attempt by '{current_user.username}' (role: {current_user.role}) "
                f"requiring roles: {allowed_roles}"
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied: Role '{current_user.role}' lacks permission for this action."
            )
        return current_user
    return role_checker


def require_permission(screen: str, action: str = "view") -> Callable:
    """
    Granular screen access and action permission dependency factory.
    - Super Admin has global access to all features.
    - Clinic Admin (Doctor) has full control over their clinic tenant.
    - Receptionist (Front Desk) checks their assigned screen and action permissions (view, create, edit, delete).
    """
    async def permission_checker(current_user: AdminUser = Depends(get_current_admin)) -> AdminUser:
        if current_user.role in ["SUPER_ADMIN", "CLINIC_ADMIN"]:
            return current_user

        # Evaluate Front Desk granular permissions matrix
        user_perms = current_user.permissions or get_default_permissions(current_user.role)
        screen_perms = user_perms.get(screen, {})
        has_permission = screen_perms.get(action, False)

        if not has_permission:
            logger.warning(
                f"Permission denied for '{current_user.username}' (role: {current_user.role}) "
                f"attempting action '{action}' on screen '{screen}'"
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Access denied: You do not have permission to '{action}' on '{screen}'. Please contact your Clinic Doctor/Admin."
            )
        return current_user
    return permission_checker


async def resolve_user_tenant_schema(
    user: AdminUser,
    db_session: AsyncSession,
    override_tenant: Optional[str] = None
) -> str:
    """
    Resolves the PostgreSQL schema name for the given user's clinic tenant.
    For Super Admins (Product Owner):
      - If an override header (X-Tenant-ID / X-Tenant-Schema) is provided, resolves to that clinic's schema.
      - Otherwise, resolves the first active tenant schema, or falls back to 'public'.
    For Clinic Admins and Staff:
      - Strictly locked to their assigned tenant schema.
    """
    # 1. Super Admin Context Switching / Impersonation
    if user.role == "SUPER_ADMIN":
        target = override_tenant or get_tenant_override()
        if target:
            clean_target = str(target).strip()
            stmt = select(Tenant.schema_name).where(
                or_(Tenant.id == clean_target, Tenant.schema_name == clean_target)
            )
            res = await db_session.execute(stmt)
            target_schema = res.scalar_one_or_none()
            if target_schema:
                return sanitize_schema_name(target_schema)
            logger.warning(f"Super Admin requested unknown or invalid tenant override: '{clean_target}'")

    # 2. Clinic Admin / Staff assigned tenant
    if user.tenant_id:
        stmt = select(Tenant.schema_name).where(Tenant.id == user.tenant_id)
        res = await db_session.execute(stmt)
        assigned_schema = res.scalar_one_or_none()
        if assigned_schema:
            return sanitize_schema_name(assigned_schema)

    # 3. Fallback: First Active Tenant
    stmt = select(Tenant.schema_name).where(Tenant.status == "ACTIVE").limit(1)
    res = await db_session.execute(stmt)
    active_schema = res.scalar_one_or_none()
    if active_schema:
        return sanitize_schema_name(active_schema)

    # 4. Next fallback: any existing tenant in public.tenants
    any_tenant = await db_session.execute(select(Tenant.schema_name).limit(1))
    any_schema = any_tenant.scalar_one_or_none()
    if any_schema:
        return sanitize_schema_name(any_schema)

    return "public"


@router.post("/login", response_model=TokenResponse, dependencies=[Depends(login_rate_limiter)])
async def login(credentials: LoginRequest, db_session: AsyncSession = Depends(get_db)):
    stmt = select(AdminUser).where(AdminUser.username == credentials.username.strip())
    result = await db_session.execute(stmt)
    user = result.scalar_one_or_none()

    if not user:
        # Check public schema fallback
        try:
            from sqlalchemy import text
            pub_res = await db_session.execute(
                text("SELECT id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active FROM public.admin_users WHERE username = :u"),
                {"u": credentials.username.strip()}
            )
            row = pub_res.mappings().first()
            if row:
                user = AdminUser(**dict(row))
        except Exception:
            pass

    if not user or not verify_password(credentials.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password"
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="User account is inactive. Please contact your administrator."
        )

    sub_info = await check_tenant_subscription(user, db_session)

    # Resolve dedicated tenant schema
    tenant_schema = await resolve_user_tenant_schema(user, db_session)
    user_perms = user.permissions or get_default_permissions(user.role)

    access_token = create_access_token(data={
        "sub": user.username,
        "role": user.role,
        "tenant_id": user.tenant_id,
        "clinic_id": user.clinic_id,
        "schema_name": tenant_schema
    })
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "username": user.username,
            "full_name": user.full_name,
            "role": user.role,
            "tenant_id": user.tenant_id,
            "clinic_id": user.clinic_id,
            "schema_name": tenant_schema,
            "permissions": user_perms,
            "subscription": sub_info
        }
    }


@router.get("/me", response_model=AdminUserOut)
async def get_me(current_user: AdminUser = Depends(get_current_admin)):
    return current_user


@router.put("/profile", response_model=AdminUserOut)
async def update_my_profile(
    payload: UserProfileUpdate,
    current_user: AdminUser = Depends(get_current_admin),
    db_session: AsyncSession = Depends(get_db)
):
    """
    Allows any authenticated user (e.g. Clinic Admin / Doctor) to update their
    own personal profile (full name, password).
    """
    from sqlalchemy import text

    if payload.full_name is not None and payload.full_name.strip():
        current_user.full_name = payload.full_name.strip()
        await db_session.execute(
            text("UPDATE public.admin_users SET full_name = :fn, updated_at = CURRENT_TIMESTAMP WHERE id = :id"),
            {"fn": current_user.full_name, "id": current_user.id}
        )

    if payload.password is not None and payload.password.strip():
        new_hash = get_password_hash(payload.password.strip())
        current_user.hashed_password = new_hash
        await db_session.execute(
            text("UPDATE public.admin_users SET hashed_password = :hp, updated_at = CURRENT_TIMESTAMP WHERE id = :id"),
            {"hp": new_hash, "id": current_user.id}
        )

    # Sync to tenant schema if applicable
    if current_user.tenant_id:
        try:
            tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
            if tenant_schema and tenant_schema != "public":
                if payload.full_name is not None and payload.full_name.strip():
                    await db_session.execute(
                        text(f'UPDATE "{tenant_schema}".admin_users SET full_name = :fn, updated_at = CURRENT_TIMESTAMP WHERE username = :un'),
                        {"fn": current_user.full_name, "un": current_user.username}
                    )
                if payload.password is not None and payload.password.strip():
                    await db_session.execute(
                        text(f'UPDATE "{tenant_schema}".admin_users SET hashed_password = :hp, updated_at = CURRENT_TIMESTAMP WHERE username = :un'),
                        {"hp": current_user.hashed_password, "un": current_user.username}
                    )
        except Exception as e:
            logger.warning(f"Could not sync profile to tenant schema: {e}")

    await db_session.commit()
    return current_user


async def _update_user_password_everywhere(
    user: AdminUser,
    new_hash: str,
    db_session: AsyncSession
):
    from sqlalchemy import text

    user.hashed_password = new_hash
    await db_session.execute(
        text("UPDATE public.admin_users SET hashed_password = :hp, updated_at = CURRENT_TIMESTAMP WHERE username = :un"),
        {"hp": new_hash, "un": user.username}
    )
    if user.tenant_id:
        try:
            tenant_schema = await resolve_user_tenant_schema(user, db_session)
            if tenant_schema and tenant_schema != "public":
                await db_session.execute(
                    text(f'UPDATE "{tenant_schema}".admin_users SET hashed_password = :hp, updated_at = CURRENT_TIMESTAMP WHERE username = :un'),
                    {"hp": new_hash, "un": user.username}
                )
        except Exception as e:
            logger.warning(f"Could not sync password update to tenant schema: {e}")


async def _deliver_password_reset(user: AdminUser, reset_token: str, db_session: AsyncSession) -> str:
    """
    Attempts to deliver a password reset link via configured SMTP or WhatsApp channel.
    Returns delivery channel name ('smtp', 'whatsapp', or 'none').
    """
    reset_url = f"{settings.FRONTEND_BASE_URL.rstrip('/')}/reset-password?token={reset_token}"
    recipient_email: Optional[str] = None
    recipient_phone: Optional[str] = None

    if user.tenant_id:
        try:
            tenant_row = (await db_session.execute(
                select(Tenant).where(Tenant.id == user.tenant_id)
            )).scalar_one_or_none()
            if tenant_row:
                recipient_email = tenant_row.owner_email
                recipient_phone = tenant_row.owner_phone
        except Exception:
            pass

    if recipient_email:
        from app.services.email_service import email_service
        sent, _ = await email_service.send_password_reset_email(
            to_email=recipient_email,
            full_name=user.full_name,
            reset_url=reset_url,
        )
        if sent:
            return "smtp"

    if recipient_phone and settings.WHATSAPP_PHONE_NUMBER_ID and settings.WHATSAPP_ACCESS_TOKEN:
        try:
            from app.services.whatsapp_service import WhatsAppService
            wa_svc = WhatsAppService()
            sent = await wa_svc.send_text_message(
                recipient_phone,
                f"Password reset link for *{user.username}* (valid 15 min):\n{reset_url}"
            )
            if sent:
                return "whatsapp"
        except Exception as e:
            logger.warning(f"WhatsApp password reset delivery failed: {e}")

    return "none"


@router.post("/forgot-password", dependencies=[Depends(login_rate_limiter)])
async def forgot_password(
    payload: ForgotPasswordRequest,
    db_session: AsyncSession = Depends(get_db)
):
    """
    Issues a short-lived (15 min) single-use signed password-reset token for the given username.
    In production, dispatches via SMTP email or WhatsApp when configured.
    """
    from sqlalchemy import text

    uname = payload.username.strip()
    user = (await db_session.execute(select(AdminUser).where(AdminUser.username == uname))).scalar_one_or_none()
    if not user:
        try:
            pub_res = await db_session.execute(
                text("SELECT id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active FROM public.admin_users WHERE username = :u"),
                {"u": uname}
            )
            row = pub_res.mappings().first()
            if row:
                user = AdminUser(**dict(row))
        except Exception:
            pass

    if not user:
        return {
            "status": "OK",
            "message": "If an account with that username exists, a password reset link/token has been generated.",
        }

    reset_token = create_access_token(
        data={
            "sub": user.username,
            "purpose": "password_reset",
            "fp": (user.hashed_password or "")[:16],
        },
        expires_delta=timedelta(minutes=15),
    )
    delivery_channel = await _deliver_password_reset(user, reset_token, db_session)
    logger.info(f"Password reset token generated for user '{user.username}' (delivery={delivery_channel})")

    resp = {
        "status": "OK",
        "message": "If an account with that username exists, a password reset link/token has been generated.",
        "delivery": delivery_channel,
    }
    if settings.ENV.lower() != "production":
        resp["reset_token"] = reset_token
    return resp


@router.post("/reset-password", dependencies=[Depends(login_rate_limiter)])
async def reset_password(
    payload: ResetPasswordRequest,
    db_session: AsyncSession = Depends(get_db)
):
    """
    Resets a user's password using a valid 15-minute password_reset JWT token.
    """
    from sqlalchemy import text

    decoded = decode_access_token(payload.token.strip())
    if not decoded or decoded.get("purpose") != "password_reset" or not decoded.get("sub"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid or expired password reset token."
        )

    uname = decoded["sub"]
    user = (await db_session.execute(select(AdminUser).where(AdminUser.username == uname))).scalar_one_or_none()
    if not user:
        try:
            pub_res = await db_session.execute(
                text("SELECT id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active FROM public.admin_users WHERE username = :u"),
                {"u": uname}
            )
            row = pub_res.mappings().first()
            if row:
                user = AdminUser(**dict(row))
        except Exception:
            pass

    if not user:
        raise HTTPException(status_code=404, detail="User account not found.")

    if decoded.get("fp") != (user.hashed_password or "")[:16]:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This password reset token has already been used or invalidated."
        )

    new_hash = get_password_hash(payload.new_password.strip())
    await _update_user_password_everywhere(user, new_hash, db_session)
    await db_session.commit()
    if user.tenant_id:
        try:
            t_row = (await db_session.execute(select(Tenant).where(Tenant.id == user.tenant_id))).scalar_one_or_none()
            if t_row and t_row.owner_email:
                from app.services.email_service import email_service
                await email_service.send_password_changed_email(t_row.owner_email, user.full_name)
        except Exception as mail_err:
            logger.warning(f"Password changed confirmation email skipped: {mail_err}")
    logger.info(f"Password successfully reset for user '{user.username}'")
    return {"status": "OK", "message": "Password has been reset successfully. You can now sign in."}


@router.post("/change-password")
async def change_password(
    payload: ChangePasswordRequest,
    current_user: AdminUser = Depends(get_current_admin),
    db_session: AsyncSession = Depends(get_db)
):
    """
    Allows any authenticated user to change their own password by verifying current_password.
    """
    if not verify_password(payload.current_password, current_user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Current password is incorrect."
        )
    if payload.new_password.strip() == payload.current_password:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="New password must be different from your current password."
        )

    new_hash = get_password_hash(payload.new_password.strip())
    await _update_user_password_everywhere(current_user, new_hash, db_session)
    await db_session.commit()
    logger.info(f"Password changed by user '{current_user.username}'")
    return {"status": "OK", "message": "Password changed successfully."}


@router.post("/signup-clinic", response_model=TokenResponse, status_code=status.HTTP_201_CREATED, dependencies=[Depends(login_rate_limiter)])
async def signup_clinic(
    payload: ClinicSignupRequest,
    db_session: AsyncSession = Depends(get_db)
):
    """
    Public self-serve 14-day Free Trial clinic registration.
    Provisions an isolated tenant workspace, clinic profile, and CLINIC_ADMIN account.
    """
    import json
    import uuid
    from sqlalchemy import text
    from app.core.database import provision_tenant_schema
    from app.models.domain import Clinic

    base_schema = sanitize_schema_name(f"clinic_{payload.clinic_name}")
    existing_schema = (await db_session.execute(
        select(Tenant.id).where(Tenant.schema_name == base_schema)
    )).scalar_one_or_none()
    schema_name = f"{base_schema[:54]}_{uuid.uuid4().hex[:6]}" if existing_schema else base_schema

    await provision_tenant_schema(schema_name)

    now_utc = datetime.now(timezone.utc)
    end_utc = now_utc + timedelta(days=14)
    tenant = Tenant(
        name=payload.clinic_name.strip(),
        schema_name=schema_name,
        owner_name=payload.owner_name.strip(),
        owner_phone=payload.owner_phone.strip(),
        owner_email=payload.owner_email.strip().lower(),
        status="ACTIVE",
        is_active=True,
        subscription_plan="TRIAL",
        subscription_status="ACTIVE",
        subscription_start_date=now_utc,
        subscription_end_date=end_utc,
        max_doctors=2,
        max_staff=3,
        monthly_price=0,
    )
    db_session.add(tenant)
    await db_session.flush()

    clinic_id = f"clinic_{tenant.id[:8]}"
    clinic = Clinic(
        id=clinic_id,
        tenant_id=tenant.id,
        name=payload.clinic_name.strip(),
        address="Main Clinic Address",
        phone=payload.owner_phone.strip(),
        timezone="Asia/Kolkata",
        consultation_hours="Mon - Sat: 9:00 AM - 7:00 PM",
    )

    email_local = payload.owner_email.split("@")[0].strip().lower()
    base_uname = "".join(ch for ch in email_local if ch.isalnum() or ch in ("_", "-"))[:30] or f"admin_{tenant.id[:6]}"
    username = base_uname
    if (await db_session.execute(select(AdminUser.id).where(AdminUser.username == username))).scalar_one_or_none():
        username = f"{base_uname}_{tenant.id[:4]}"

    hashed_pwd = get_password_hash(payload.password.strip())
    perms = get_default_permissions("CLINIC_ADMIN")
    admin_id = str(uuid.uuid4())

    if is_postgres():
        await db_session.execute(text(f'SET search_path TO "{schema_name}", public;'))
        db_session.add(clinic)
        await db_session.flush()
        await db_session.execute(text(f"""
            INSERT INTO "{schema_name}".admin_users
            (id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active, created_at, updated_at)
            VALUES (:id, :u, :p, :fn, 'CLINIC_ADMIN', :tid, :cid, CAST(:perms AS json), TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT (id) DO NOTHING;
        """), {
            "id": admin_id,
            "u": username,
            "p": hashed_pwd,
            "fn": payload.owner_name.strip(),
            "tid": tenant.id,
            "cid": clinic.id,
            "perms": json.dumps(perms),
        })
        await db_session.execute(text("""
            INSERT INTO public.admin_users
            (id, username, hashed_password, full_name, role, tenant_id, clinic_id, permissions, is_active, created_at, updated_at)
            VALUES (:id, :u, :p, :fn, 'CLINIC_ADMIN', :tid, :cid, CAST(:perms AS json), TRUE, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ON CONFLICT (username) DO NOTHING;
        """), {
            "id": admin_id,
            "u": username,
            "p": hashed_pwd,
            "fn": payload.owner_name.strip(),
            "tid": tenant.id,
            "cid": clinic.id,
            "perms": json.dumps(perms),
        })
    else:
        db_session.add(clinic)
        db_session.add(AdminUser(
            id=admin_id,
            username=username,
            hashed_password=hashed_pwd,
            full_name=payload.owner_name.strip(),
            role="CLINIC_ADMIN",
            tenant_id=tenant.id,
            clinic_id=clinic.id,
            permissions=perms,
            is_active=True,
        ))

    await db_session.commit()
    logger.info(f"Self-serve trial clinic '{tenant.name}' registered (username={username}, schema={schema_name})")

    try:
        from app.services.email_service import email_service
        if payload.owner_email:
            await email_service.send_clinic_onboarding_email(
                to_email=payload.owner_email.strip().lower(),
                clinic_name=tenant.name,
                owner_name=payload.owner_name.strip(),
                username=username,
                temp_password=None,
                plan_name="TRIAL",
                trial_days=14,
            )
    except Exception as mail_err:
        logger.warning(f"Onboarding email skipped for trial signup '{tenant.name}': {mail_err}")

    access_token = create_access_token(data={
        "sub": username,
        "role": "CLINIC_ADMIN",
        "tenant_id": tenant.id,
        "clinic_id": clinic.id,
        "schema_name": schema_name,
    })
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user": {
            "id": admin_id,
            "username": username,
            "full_name": payload.owner_name.strip(),
            "role": "CLINIC_ADMIN",
            "tenant_id": tenant.id,
            "clinic_id": clinic.id,
            "schema_name": schema_name,
            "permissions": perms,
            "subscription": {
                "plan": "TRIAL",
                "status": "ACTIVE",
                "end_date": end_utc.isoformat(),
                "days_remaining": 14,
            },
        },
    }


@router.get("/public-plans", response_model=List[SubscriptionPlanConfigOut])
async def get_public_plans(db_session: AsyncSession = Depends(get_db)):
    """
    Public endpoint returning active subscription plans, pricing, and discounts for the marketing website.
    """
    from app.api.v1.admin import _ensure_default_plans
    plans = await _ensure_default_plans(db_session)
    return [p for p in plans if p.is_active]


@router.post("/enquiries", response_model=EnquiryOut, status_code=status.HTTP_201_CREATED, dependencies=[Depends(login_rate_limiter)])
async def submit_public_enquiry(
    payload: EnquiryCreate,
    db_session: AsyncSession = Depends(get_db)
):
    """
    Public contact/sales enquiry submission endpoint.
    """
    from sqlalchemy import text
    from app.models.domain import Enquiry
    if is_postgres():
        await db_session.execute(text("SET search_path TO public;"))

    enquiry = Enquiry(
        full_name=payload.full_name.strip(),
        clinic_name=payload.clinic_name.strip() if payload.clinic_name else None,
        email=payload.email.strip().lower(),
        phone=payload.phone.strip(),
        message=payload.message.strip(),
        status="NEW",
    )
    db_session.add(enquiry)
    await db_session.commit()
    await db_session.refresh(enquiry)
    logger.info(f"New public enquiry submitted by '{enquiry.full_name}' ({enquiry.email})")

    try:
        from app.services.email_service import email_service
        await email_service.send_enquiry_acknowledgement_email(
            to_email=enquiry.email,
            full_name=enquiry.full_name,
            clinic_name=enquiry.clinic_name,
        )
        admin_alert_to = (settings.SMTP_FROM_EMAIL or settings.SMTP_USER or "").strip()
        if admin_alert_to and "@" in admin_alert_to:
            await email_service.send_enquiry_admin_alert_email(
                admin_email=admin_alert_to,
                full_name=enquiry.full_name,
                clinic_name=enquiry.clinic_name,
                email=enquiry.email,
                phone=enquiry.phone,
                message=enquiry.message,
            )
    except Exception as mail_err:
        logger.warning(f"Enquiry notification email skipped: {mail_err}")
    return enquiry


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("app.main:app", host="0.0.0.0", port=8000, reload=True)

