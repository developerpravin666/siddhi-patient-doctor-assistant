import logging
import os
import re
from contextlib import asynccontextmanager
from typing import AsyncGenerator, Dict, Any, Optional
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker, AsyncSession
from sqlalchemy.orm import DeclarativeBase
from app.core.config import settings

logger = logging.getLogger("database")
_sqlite_engines: Dict[str, Any] = {}
_sqlite_session_makers: Dict[str, async_sessionmaker] = {}
_pg_engines: Dict[str, Any] = {}
_pg_session_makers: Dict[str, async_sessionmaker] = {}


def normalize_pg_url(raw_url: str) -> str:
    """Normalizes a PostgreSQL connection string for SQLAlchemy + asyncpg."""
    url = (raw_url or "").strip()
    if url.startswith("postgres://"):
        url = "postgresql+asyncpg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+asyncpg://" + url[len("postgresql://"):]
    if "sslmode=" in url:
        url = re.sub(r"sslmode=([a-zA-Z0-9_-]+)", r"ssl=\1", url)
    if "channel_binding=" in url:
        url = re.sub(r"([?&])channel_binding=[^&]*&?", r"\1", url).rstrip("?&")
    return url


def mask_pg_url(raw_url: Optional[str]) -> Optional[str]:
    if not raw_url:
        return raw_url
    return re.sub(r":([^/@]+)@", r":******@", raw_url)


def get_pg_session_maker(pg_url: str) -> async_sessionmaker:
    norm_url = normalize_pg_url(pg_url)
    if norm_url not in _pg_session_makers:
        eng = create_engine_instance(norm_url)
        _pg_engines[norm_url] = eng
        _pg_session_makers[norm_url] = async_sessionmaker(
            bind=eng,
            class_=AsyncSession,
            expire_on_commit=False,
            autocommit=False,
            autoflush=False,
        )
    return _pg_session_makers[norm_url]


async def provision_tenant_pg_url(schema_name: str, pg_url: str) -> str:
    norm_url = normalize_pg_url(pg_url)
    get_pg_session_maker(norm_url)
    eng = _pg_engines[norm_url]
    return await provision_tenant_schema(schema_name, eng=eng)


def create_engine_instance(db_url: str):
    """
    Creates an async SQLAlchemy engine configured with production pool settings.
    """
    is_pg = "postgresql" in db_url
    engine_kwargs: Dict[str, Any] = {
        "echo": settings.DB_ECHO,
        "future": True,
    }

    if is_pg:
        engine_kwargs.update({
            "pool_size": settings.DB_POOL_SIZE,
            "max_overflow": settings.DB_MAX_OVERFLOW,
            "pool_timeout": settings.DB_POOL_TIMEOUT,
            "pool_recycle": settings.DB_POOL_RECYCLE,
            "pool_pre_ping": True,  # Auto-reconnect broken/stale connections
            "connect_args": {"timeout": 3},
        })

    return create_async_engine(db_url, **engine_kwargs)


def is_postgres() -> bool:
    """
    Returns True if the active database dialect is PostgreSQL.
    """
    if engine is not None and getattr(engine, "dialect", None) is not None:
        return engine.dialect.name == "postgresql"
    return "postgresql" in settings.get_database_url().lower()


# Initialize primary engine using resolved dynamic connection URL
resolved_url = settings.get_database_url()
engine = create_engine_instance(resolved_url)

AsyncSessionLocal = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False
)


class Base(DeclarativeBase):
    pass


def sanitize_schema_name(name: str) -> str:
    """
    Sanitizes schema name to a safe PostgreSQL identifier (lowercase, alphanumeric + underscore).
    """
    cleaned = re.sub(r'[^a-zA-Z0-9_]', '_', (name or "public").strip().lower())
    if cleaned == "public":
        return "public"
    if not (cleaned.startswith("clinic_") or cleaned.startswith("tenant_")):
        cleaned = f"clinic_{cleaned}"
    # PostgreSQL schema identifier limit is 63 characters
    return cleaned[:63]


async def provision_tenant_schema(schema_name: str, eng=None) -> str:
    """
    Provisions an isolated PostgreSQL schema for a Clinic Tenant with all required clinical tables:
    - clinics (clinic profile)
    - doctors
    - patients
    - appointments
    """
    target_engine = eng or engine
    safe_schema = sanitize_schema_name(schema_name)
    is_postgres = "postgresql" in str(target_engine.url)

    if not is_postgres:
        # SQLite fallback: single database table space
        async with target_engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        return safe_schema

    async with target_engine.begin() as conn:
        logger.info(f"Provisioning dedicated PostgreSQL schema: '{safe_schema}'...")
        await conn.execute(text(f'CREATE SCHEMA IF NOT EXISTS "{safe_schema}";'))

        # DDL for isolated tenant tables within safe_schema
        ddl = f"""
        CREATE TABLE IF NOT EXISTS "{safe_schema}".admin_users (
            id VARCHAR(36) PRIMARY KEY,
            username VARCHAR(50) UNIQUE NOT NULL,
            hashed_password VARCHAR(255) NOT NULL,
            full_name VARCHAR(100) NOT NULL,
            role VARCHAR(30) NOT NULL,
            tenant_id VARCHAR(36),
            clinic_id VARCHAR(36),
            permissions JSON,
            is_active BOOLEAN DEFAULT TRUE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS "{safe_schema}".clinics (
            id VARCHAR(36) PRIMARY KEY,
            tenant_id VARCHAR(36),
            name VARCHAR(150) NOT NULL,
            address VARCHAR(255) NOT NULL,
            phone VARCHAR(30),
            timezone VARCHAR(50) DEFAULT 'Asia/Kolkata',
            consultation_hours TEXT,
            whatsapp_phone_number_id VARCHAR(50),
            whatsapp_business_account_id VARCHAR(50),
            whatsapp_access_token TEXT,
            whatsapp_verify_token VARCHAR(100),
            bot_config JSON,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS "{safe_schema}".doctors (
            id VARCHAR(36) PRIMARY KEY,
            clinic_id VARCHAR(36) NOT NULL REFERENCES "{safe_schema}".clinics(id) ON DELETE CASCADE,
            name VARCHAR(100) NOT NULL,
            specialty TEXT NOT NULL,
            available_days VARCHAR(100) NOT NULL,
            leave_dates TEXT,
            morning_slots TEXT,
            evening_slots TEXT,
            slot_duration_minutes INTEGER DEFAULT 30,
            consultation_fee INTEGER,
            show_fee_to_patient BOOLEAN DEFAULT TRUE,
            is_active BOOLEAN DEFAULT TRUE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS "{safe_schema}".patients (
            id VARCHAR(36) PRIMARY KEY,
            tenant_id VARCHAR(36),
            full_name VARCHAR(120) NOT NULL,
            mobile_number VARCHAR(20) NOT NULL,
            email VARCHAR(100),
            gender VARCHAR(20),
            age INTEGER,
            height_cm DOUBLE PRECISION,
            weight_kg DOUBLE PRECISION,
            address VARCHAR(255),
            status VARCHAR(20) DEFAULT 'ACTIVE',
            is_active BOOLEAN DEFAULT TRUE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS "{safe_schema}".appointments (
            id VARCHAR(36) PRIMARY KEY,
            tenant_id VARCHAR(36),
            clinic_id VARCHAR(36) NOT NULL REFERENCES "{safe_schema}".clinics(id) ON DELETE CASCADE,
            doctor_id VARCHAR(36) REFERENCES "{safe_schema}".doctors(id) ON DELETE SET NULL,
            patient_id VARCHAR(36),
            patient_name VARCHAR(120) NOT NULL,
            mobile_number VARCHAR(20) NOT NULL,
            doctor_name VARCHAR(100) NOT NULL,
            clinic_name VARCHAR(150) NOT NULL,
            clinic_address VARCHAR(255),
            appointment_date VARCHAR(15) NOT NULL,
            time_slot VARCHAR(20) NOT NULL,
            appointment_datetime TIMESTAMP WITH TIME ZONE NOT NULL,
            status VARCHAR(25) DEFAULT 'CONFIRMED',
            token_number INTEGER,
            booking_id VARCHAR(64),
            notes TEXT,
            reminder_sent BOOLEAN DEFAULT FALSE,
            reminder_sent_at TIMESTAMP WITH TIME ZONE,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );

        CREATE INDEX IF NOT EXISTS "idx_{safe_schema}_appt_date" ON "{safe_schema}".appointments (appointment_date);
        CREATE INDEX IF NOT EXISTS "idx_{safe_schema}_appt_mobile" ON "{safe_schema}".appointments (mobile_number);
        CREATE INDEX IF NOT EXISTS "idx_{safe_schema}_patient_mobile" ON "{safe_schema}".patients (mobile_number);

        CREATE TABLE IF NOT EXISTS "{safe_schema}".patient_visits (
            id VARCHAR(36) PRIMARY KEY,
            tenant_id VARCHAR(36),
            patient_id VARCHAR(36) NOT NULL REFERENCES "{safe_schema}".patients(id) ON DELETE CASCADE,
            appointment_id VARCHAR(36),
            doctor_id VARCHAR(36),
            doctor_name VARCHAR(120),
            visit_date VARCHAR(15) NOT NULL,
            chief_complaint TEXT,
            diagnosis TEXT,
            bp VARCHAR(30),
            spo2 INTEGER,
            pulse_rate INTEGER,
            temperature DOUBLE PRECISION,
            respiratory_rate INTEGER,
            blood_sugar VARCHAR(40),
            height_cm DOUBLE PRECISION,
            weight_kg DOUBLE PRECISION,
            medicines JSON,
            clinical_notes TEXT,
            follow_up_date VARCHAR(15),
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
        CREATE INDEX IF NOT EXISTS "idx_{safe_schema}_visit_patient" ON "{safe_schema}".patient_visits (patient_id);
        """
        for stmt in ddl.split(";"):
            cleaned_stmt = stmt.strip()
            if cleaned_stmt:
                await conn.execute(text(cleaned_stmt))

        # Migrations & column drops for existing schemas
        schema_migrations = [
            f'CREATE TABLE IF NOT EXISTS "{safe_schema}".admin_users (id VARCHAR(36) PRIMARY KEY, username VARCHAR(50) UNIQUE NOT NULL, hashed_password VARCHAR(255) NOT NULL, full_name VARCHAR(100) NOT NULL, role VARCHAR(30) NOT NULL, tenant_id VARCHAR(36), clinic_id VARCHAR(36), permissions JSON, is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);',
            f'ALTER TABLE "{safe_schema}".clinics ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(36);',
            f'ALTER TABLE "{safe_schema}".clinics ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id VARCHAR(50);',
            f'ALTER TABLE "{safe_schema}".clinics ADD COLUMN IF NOT EXISTS whatsapp_business_account_id VARCHAR(50);',
            f'ALTER TABLE "{safe_schema}".clinics ADD COLUMN IF NOT EXISTS whatsapp_access_token TEXT;',
            f'ALTER TABLE "{safe_schema}".clinics ADD COLUMN IF NOT EXISTS whatsapp_verify_token VARCHAR(100);',
            f'ALTER TABLE "{safe_schema}".clinics ADD COLUMN IF NOT EXISTS bot_config JSON;',
            f'ALTER TABLE "{safe_schema}".doctors ALTER COLUMN specialty TYPE TEXT;',
            f'ALTER TABLE "{safe_schema}".doctors ALTER COLUMN morning_slots TYPE TEXT;',
            f'ALTER TABLE "{safe_schema}".doctors ALTER COLUMN evening_slots TYPE TEXT;',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(36);',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS email VARCHAR(100);',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS gender VARCHAR(20);',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS age INTEGER;',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS height_cm DOUBLE PRECISION;',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS weight_kg DOUBLE PRECISION;',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS address VARCHAR(255);',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT \'ACTIVE\';',
            f'ALTER TABLE "{safe_schema}".patients ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;',
            f'ALTER TABLE "{safe_schema}".appointments ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(36);',
            f'ALTER TABLE "{safe_schema}".appointments ADD COLUMN IF NOT EXISTS notes TEXT;',
            f'ALTER TABLE "{safe_schema}".appointments ADD COLUMN IF NOT EXISTS token_number INTEGER;',
            f'ALTER TABLE "{safe_schema}".appointments ADD COLUMN IF NOT EXISTS booking_id VARCHAR(64);',
            f'ALTER TABLE "{safe_schema}".doctors ADD COLUMN IF NOT EXISTS leave_dates TEXT;',
            f'ALTER TABLE "{safe_schema}".doctors ADD COLUMN IF NOT EXISTS consultation_fee INTEGER;',
            f'ALTER TABLE "{safe_schema}".doctors ADD COLUMN IF NOT EXISTS show_fee_to_patient BOOLEAN DEFAULT TRUE;',
        ]
        for m_stmt in schema_migrations:
            try:
                async with conn.begin_nested():
                    await conn.execute(text(m_stmt))
            except Exception as e:
                logger.debug(f"Optional migration skipped for {safe_schema}: {e}")

        logger.info(f"Tenant schema '{safe_schema}' provisioned successfully with isolated tables.")

    return safe_schema


def resolve_tenant_sqlite_path(schema_name: str, custom_path: Optional[str] = None) -> str:
    """
    Resolves a safe local SQLite file path for a tenant.
    """
    safe_schema = sanitize_schema_name(schema_name)
    if custom_path and custom_path.strip():
        raw = custom_path.strip()
        if not raw.endswith(".db"):
            raw = f"{raw}.db"
        return os.path.abspath(raw)
    base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "data", "tenants"))
    os.makedirs(base_dir, exist_ok=True)
    return os.path.join(base_dir, f"{safe_schema}.db")


def get_sqlite_session_maker(sqlite_path: str) -> async_sessionmaker:
    abs_path = os.path.abspath(sqlite_path)
    os.makedirs(os.path.dirname(abs_path), exist_ok=True)
    if abs_path not in _sqlite_session_makers:
        url = f"sqlite+aiosqlite:///{abs_path.replace(chr(92), '/')}"
        eng = create_async_engine(url, echo=settings.DB_ECHO, future=True)
        _sqlite_engines[abs_path] = eng
        _sqlite_session_makers[abs_path] = async_sessionmaker(
            bind=eng,
            class_=AsyncSession,
            expire_on_commit=False,
            autocommit=False,
            autoflush=False,
        )
    return _sqlite_session_makers[abs_path]


async def _sync_sqlite_missing_columns(conn) -> None:
    """Safely adds any missing model columns to existing SQLite tables."""
    for table in Base.metadata.sorted_tables:
        res = await conn.execute(text(f'PRAGMA table_info("{table.name}")'))
        existing_cols = {row[1] for row in res.fetchall()}
        if not existing_cols:
            continue
        for col in table.columns:
            if col.name in existing_cols:
                continue
            col_type = col.type.compile(dialect=conn.dialect)
            default_sql = ""
            if col.default is not None and getattr(col.default, "is_scalar", False):
                arg = col.default.arg
                if isinstance(arg, bool):
                    default_sql = f" DEFAULT {1 if arg else 0}"
                elif isinstance(arg, (int, float)):
                    default_sql = f" DEFAULT {arg}"
                elif isinstance(arg, str):
                    escaped = arg.replace("'", "''")
                    default_sql = f" DEFAULT '{escaped}'"
            try:
                await conn.execute(
                    text(f'ALTER TABLE "{table.name}" ADD COLUMN "{col.name}" {col_type}{default_sql};')
                )
                logger.info(f"SQLite migration: added column {table.name}.{col.name}")
            except Exception as mig_err:
                logger.warning(f"SQLite migration skipped {table.name}.{col.name}: {mig_err}")


async def provision_tenant_sqlite(sqlite_path: str) -> str:
    """
    Provisions a local SQLite database file for a tenant with all clinical tables.
    """
    abs_path = os.path.abspath(sqlite_path)
    get_sqlite_session_maker(abs_path)
    eng = _sqlite_engines[abs_path]
    async with eng.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        await _sync_sqlite_missing_columns(conn)
    logger.info(f"Provisioned local SQLite database for tenant at: {abs_path}")
    return abs_path


@asynccontextmanager
async def open_tenant_session(
    schema_name: str,
    db_type: str = "POSTGRESQL",
    sqlite_db_path: Optional[str] = None,
    pg_connection_url: Optional[str] = None,
) -> AsyncGenerator[AsyncSession, None]:
    """
    Opens an AsyncSession routed either to the tenant's dedicated local SQLite file,
    a custom Local/Cloud PostgreSQL connection string, or the default PostgreSQL schema.
    """
    if (db_type or "POSTGRESQL").upper() == "SQLITE":
        target_path = resolve_tenant_sqlite_path(schema_name, sqlite_db_path)
        abs_path = os.path.abspath(target_path)
        if abs_path not in _sqlite_session_makers:
            await provision_tenant_sqlite(abs_path)
        maker = get_sqlite_session_maker(abs_path)
        async with maker() as session:
            try:
                yield session
            finally:
                await session.close()
    elif pg_connection_url and pg_connection_url.strip():
        maker = get_pg_session_maker(pg_connection_url.strip())
        safe_schema = sanitize_schema_name(schema_name)
        async with maker() as session:
            try:
                await session.execute(text(f'SET search_path TO "{safe_schema}", public;'))
                yield session
            finally:
                await session.close()
    else:
        async with AsyncSessionLocal() as session:
            try:
                if is_postgres():
                    safe_schema = sanitize_schema_name(schema_name)
                    await session.execute(text(f'SET search_path TO "{safe_schema}", public;'))
                yield session
            finally:
                await session.close()


def session_is_postgres(session: AsyncSession) -> bool:
    """Returns True if the given AsyncSession is bound to PostgreSQL."""
    try:
        bind = session.get_bind()
        return getattr(getattr(bind, "dialect", None), "name", "") == "postgresql"
    except Exception:
        return False


async def get_tenant_db_meta(schema_name: str) -> tuple[str, Optional[str]]:
    """
    Looks up (db_type, sqlite_db_path) for a tenant schema in public.tenants.
    """
    db_type, sqlite_path, _ = await get_tenant_db_config(schema_name)
    return (db_type, sqlite_path)


async def get_tenant_db_config(schema_name: str) -> tuple[str, Optional[str], Optional[str]]:
    """
    Looks up (db_type, sqlite_db_path, pg_connection_url) for a tenant schema in public.tenants.
    """
    safe_schema = sanitize_schema_name(schema_name)
    try:
        async with AsyncSessionLocal() as meta_sess:
            if is_postgres():
                await meta_sess.execute(text("SET search_path TO public;"))
            row = (await meta_sess.execute(
                text("SELECT db_type, sqlite_db_path, pg_connection_url FROM public.tenants WHERE schema_name = :s LIMIT 1;")
                if is_postgres() else
                text("SELECT db_type, sqlite_db_path, pg_connection_url FROM tenants WHERE schema_name = :s LIMIT 1;"),
                {"s": safe_schema},
            )).first()
            if row:
                return ((row[0] or "POSTGRESQL").upper(), row[1], row[2])
    except Exception:
        pass
    return ("POSTGRESQL", None, None)


@asynccontextmanager
async def open_session_for_schema(schema_name: str) -> AsyncGenerator[AsyncSession, None]:
    """
    Opens an AsyncSession routed automatically to the tenant's configured DB
    (local SQLite file when db_type='SQLITE', custom Local/Cloud PostgreSQL, or default PostgreSQL schema).
    """
    safe_schema = sanitize_schema_name(schema_name)
    db_type, sqlite_path, pg_url = await get_tenant_db_config(safe_schema)
    async with open_tenant_session(
        safe_schema,
        db_type=db_type,
        sqlite_db_path=sqlite_path,
        pg_connection_url=pg_url,
    ) as session:
        yield session


async def get_db_for_tenant(tenant_schema: str = "clinic_default") -> AsyncGenerator[AsyncSession, None]:
    """
    Yields an async database session routed to either the tenant's local SQLite file
    (when db_type='SQLITE') or its PostgreSQL schema (search_path).
    """
    async with open_session_for_schema(tenant_schema) as session:
        yield session


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    """
    FastAPI dependency yielding an async database session per request.
    Defaults to public schema.
    """
    async with AsyncSessionLocal() as session:
        try:
            if is_postgres():
                await session.execute(text('SET search_path TO public;'))
            yield session
        finally:
            await session.close()


async def init_db():
    """
    Initializes database schema with connection ping, self-provisioning,
    public schema tables, and default clinic tenant schema.
    """
    global engine, AsyncSessionLocal
    current_url = settings.get_database_url()
    masked_url = settings.get_masked_db_url()

    logger.info(f"Connecting to database: {masked_url}...")

    try:
        # 1. Verify connection with a lightweight ping
        async with engine.begin() as conn:
            await conn.execute(text("SELECT 1"))

            if is_postgres():
                # Create public tables in public schema
                await conn.execute(text('SET search_path TO public;'))
                
                # Ensure ONLY core shared/common tables exist in public schema
                # (tenants, admin_users, specializations, webhook_events)
                # All clinical entity tables (clinics, doctors, patients, appointments)
                # are strictly isolated within each tenant's dedicated PostgreSQL schema.
                public_ddl = """
                    CREATE TABLE IF NOT EXISTS public.tenants (
                        id VARCHAR(36) PRIMARY KEY,
                        name VARCHAR(100) NOT NULL,
                        schema_name VARCHAR(63) NOT NULL,
                        owner_name VARCHAR(100),
                        owner_phone VARCHAR(30),
                        owner_email VARCHAR(100),
                        status VARCHAR(20) DEFAULT 'ACTIVE',
                        is_active BOOLEAN DEFAULT TRUE,
                        subscription_plan VARCHAR(30) DEFAULT 'TRIAL',
                        subscription_status VARCHAR(20) DEFAULT 'ACTIVE',
                        subscription_start_date TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                        subscription_end_date TIMESTAMP WITH TIME ZONE,
                        max_doctors INTEGER DEFAULT 5,
                        max_staff INTEGER DEFAULT 10,
                        monthly_price INTEGER DEFAULT 0,
                        billing_notes TEXT,
                        db_type VARCHAR(20) DEFAULT 'SQLITE',
                        sqlite_db_path VARCHAR(255),
                        backup_frequency VARCHAR(20) DEFAULT 'NONE',
                        last_backup_at TIMESTAMP WITH TIME ZONE,
                        last_backup_file VARCHAR(255),
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS public.admin_users (
                        id VARCHAR(36) PRIMARY KEY,
                        username VARCHAR(50) UNIQUE NOT NULL,
                        hashed_password VARCHAR(255) NOT NULL,
                        full_name VARCHAR(100) NOT NULL,
                        role VARCHAR(30) NOT NULL,
                        tenant_id VARCHAR(36),
                        clinic_id VARCHAR(36),
                        permissions JSON,
                        is_active BOOLEAN DEFAULT TRUE,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS public.specializations (
                        id VARCHAR(36) PRIMARY KEY,
                        name VARCHAR(100) UNIQUE NOT NULL,
                        description VARCHAR(255),
                        is_active BOOLEAN DEFAULT TRUE,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS public.webhook_events (
                        id VARCHAR(36) PRIMARY KEY,
                        event_type VARCHAR(50) DEFAULT 'message',
                        sender_phone VARCHAR(30),
                        recipient_phone_id VARCHAR(50),
                        message_id VARCHAR(100),
                        message_body TEXT,
                        status VARCHAR(30) DEFAULT 'PROCESSED',
                        error_message TEXT,
                        raw_payload JSON,
                        headers JSON,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE INDEX IF NOT EXISTS idx_webhook_events_created_at ON public.webhook_events (created_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_webhook_events_sender_phone ON public.webhook_events (sender_phone);

                    CREATE TABLE IF NOT EXISTS public.subscription_invoices (
                        id VARCHAR(36) PRIMARY KEY,
                        tenant_id VARCHAR(36) NOT NULL,
                        clinic_name VARCHAR(150) NOT NULL,
                        invoice_number VARCHAR(40) UNIQUE NOT NULL,
                        plan VARCHAR(30) NOT NULL,
                        amount INTEGER DEFAULT 0,
                        currency VARCHAR(10) DEFAULT 'INR',
                        status VARCHAR(20) DEFAULT 'PAID',
                        payment_method VARCHAR(30) DEFAULT 'ONLINE',
                        payment_reference VARCHAR(100),
                        period_start TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                        period_end TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE INDEX IF NOT EXISTS idx_sub_invoices_tenant ON public.subscription_invoices (tenant_id);

                    CREATE TABLE IF NOT EXISTS public.audit_logs (
                        id VARCHAR(36) PRIMARY KEY,
                        actor_username VARCHAR(50) NOT NULL,
                        actor_role VARCHAR(30) NOT NULL,
                        tenant_id VARCHAR(36),
                        action VARCHAR(80) NOT NULL,
                        entity_type VARCHAR(50) NOT NULL,
                        entity_id VARCHAR(60),
                        details TEXT,
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs (created_at DESC);

                    CREATE TABLE IF NOT EXISTS public.subscription_plans (
                        id VARCHAR(36) PRIMARY KEY,
                        plan_key VARCHAR(30) UNIQUE NOT NULL,
                        display_name VARCHAR(60) NOT NULL,
                        description VARCHAR(255),
                        monthly_price INTEGER DEFAULT 0,
                        max_doctors INTEGER DEFAULT 5,
                        max_staff INTEGER DEFAULT 10,
                        trial_days INTEGER DEFAULT 30,
                        discount_3m_pct INTEGER DEFAULT 10,
                        discount_1y_pct INTEGER DEFAULT 10,
                        is_active BOOLEAN DEFAULT TRUE,
                        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS public.enquiries (
                        id VARCHAR(36) PRIMARY KEY,
                        full_name VARCHAR(100) NOT NULL,
                        clinic_name VARCHAR(120),
                        email VARCHAR(120) NOT NULL,
                        phone VARCHAR(30) NOT NULL,
                        message TEXT NOT NULL,
                        status VARCHAR(20) DEFAULT 'NEW',
                        created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS public.email_settings (
                        id VARCHAR(36) PRIMARY KEY,
                        provider VARCHAR(20) DEFAULT 'NONE',
                        smtp_host VARCHAR(255),
                        smtp_port INTEGER DEFAULT 587,
                        smtp_user VARCHAR(255),
                        smtp_password TEXT,
                        smtp_from_email VARCHAR(255),
                        smtp_use_tls BOOLEAN DEFAULT TRUE,
                        frontend_base_url VARCHAR(255),
                        is_active BOOLEAN DEFAULT TRUE,
                        updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE INDEX IF NOT EXISTS idx_enquiries_created_at ON public.enquiries (created_at DESC);
                """
                for p_stmt in public_ddl.split(";"):
                    p_cleaned = p_stmt.strip()
                    if p_cleaned:
                        await conn.execute(text(p_cleaned))

                # Auto-migrate any missing columns on public tables safely using savepoints
                public_migrations = [
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS schema_name VARCHAR(63);",
                    "ALTER TABLE public.tenants ALTER COLUMN schema_name DROP DEFAULT;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS owner_name VARCHAR(100);",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS owner_phone VARCHAR(30);",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS owner_email VARCHAR(100);",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS subscription_plan VARCHAR(30) DEFAULT 'TRIAL';",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS subscription_status VARCHAR(20) DEFAULT 'ACTIVE';",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS subscription_start_date TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS subscription_end_date TIMESTAMP WITH TIME ZONE;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS max_doctors INTEGER DEFAULT 5;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS max_staff INTEGER DEFAULT 10;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS monthly_price INTEGER DEFAULT 0;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS billing_notes TEXT;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS db_type VARCHAR(20) DEFAULT 'SQLITE';",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS sqlite_db_path VARCHAR(255);",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS pg_mode VARCHAR(20) DEFAULT 'LOCAL';",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS pg_connection_url TEXT;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS backup_frequency VARCHAR(20) DEFAULT 'NONE';",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS last_backup_at TIMESTAMP WITH TIME ZONE;",
                    "ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS last_backup_file VARCHAR(255);",
                    "ALTER TABLE public.admin_users ADD COLUMN IF NOT EXISTS permissions JSON;",
                    "ALTER TABLE public.admin_users ALTER COLUMN role DROP DEFAULT;",
                ]
                for p_mig in public_migrations:
                    try:
                        async with conn.begin_nested():
                            await conn.execute(text(p_mig))
                    except Exception:
                        pass

                # Remove any legacy tenant-only clinical tables if they were ever created in public schema
                for legacy_tbl in ["appointments", "doctors", "patients", "clinics"]:
                    try:
                        async with conn.begin_nested():
                            await conn.execute(text(f'DROP TABLE IF EXISTS public."{legacy_tbl}" CASCADE;'))
                    except Exception:
                        pass

                # Auto-migrate all active tenant schemas to ensure latest columns & types
                try:
                    t_res = await conn.execute(text("SELECT schema_name FROM public.tenants;"))
                    for row in t_res.fetchall():
                        s_name = sanitize_schema_name(row[0])
                        for t_sql in [
                            f'ALTER TABLE "{s_name}".doctors ALTER COLUMN specialty TYPE TEXT;',
                            f'ALTER TABLE "{s_name}".doctors ALTER COLUMN morning_slots TYPE TEXT;',
                            f'ALTER TABLE "{s_name}".doctors ALTER COLUMN evening_slots TYPE TEXT;',
                            f'ALTER TABLE "{s_name}".doctors ADD COLUMN IF NOT EXISTS leave_dates TEXT;',
                            f'ALTER TABLE "{s_name}".doctors ADD COLUMN IF NOT EXISTS consultation_fee INTEGER;',
                            f'ALTER TABLE "{s_name}".doctors ADD COLUMN IF NOT EXISTS show_fee_to_patient BOOLEAN DEFAULT TRUE;',
                            f'ALTER TABLE "{s_name}".clinics ALTER COLUMN consultation_hours TYPE TEXT;',
                            f'ALTER TABLE "{s_name}".clinics ADD COLUMN IF NOT EXISTS whatsapp_phone_number_id VARCHAR(50);',
                            f'ALTER TABLE "{s_name}".clinics ADD COLUMN IF NOT EXISTS whatsapp_business_account_id VARCHAR(50);',
                            f'ALTER TABLE "{s_name}".clinics ADD COLUMN IF NOT EXISTS whatsapp_access_token TEXT;',
                            f'ALTER TABLE "{s_name}".clinics ADD COLUMN IF NOT EXISTS whatsapp_verify_token VARCHAR(100);',
                            f'ALTER TABLE "{s_name}".clinics ADD COLUMN IF NOT EXISTS bot_config JSON;',
                            f'ALTER TABLE "{s_name}".appointments ADD COLUMN IF NOT EXISTS notes TEXT;',
                            f'ALTER TABLE "{s_name}".appointments ADD COLUMN IF NOT EXISTS token_number INTEGER;',
                            f'ALTER TABLE "{s_name}".appointments ADD COLUMN IF NOT EXISTS booking_id VARCHAR(64);',
                            f'ALTER TABLE "{s_name}".patients ADD COLUMN IF NOT EXISTS height_cm DOUBLE PRECISION;',
                            f'ALTER TABLE "{s_name}".patients ADD COLUMN IF NOT EXISTS weight_kg DOUBLE PRECISION;',
                            f'CREATE TABLE IF NOT EXISTS "{s_name}".patient_visits (id VARCHAR(36) PRIMARY KEY, tenant_id VARCHAR(36), patient_id VARCHAR(36) NOT NULL REFERENCES "{s_name}".patients(id) ON DELETE CASCADE, appointment_id VARCHAR(36), doctor_id VARCHAR(36), doctor_name VARCHAR(120), visit_date VARCHAR(15) NOT NULL, chief_complaint TEXT, diagnosis TEXT, bp VARCHAR(30), spo2 INTEGER, pulse_rate INTEGER, temperature DOUBLE PRECISION, respiratory_rate INTEGER, blood_sugar VARCHAR(40), height_cm DOUBLE PRECISION, weight_kg DOUBLE PRECISION, medicines JSON, clinical_notes TEXT, follow_up_date VARCHAR(15), created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP);',
                        ]:
                            try:
                                async with conn.begin_nested():
                                    await conn.execute(text(t_sql))
                            except Exception:
                                pass
                except Exception:
                    pass
            else:
                await conn.run_sync(Base.metadata.create_all)
                await _sync_sqlite_missing_columns(conn)

        dialect_name = engine.dialect.name
        logger.info(f"Database ({dialect_name}) public tables initialized successfully.")

    except Exception as e:
        logger.warning(f"Could not connect to primary database at {masked_url}: {e}")

        # If PostgreSQL target database does not exist, auto-create it
        if "postgresql" in current_url and ("does not exist" in str(e).lower() or "invalidcatalognameerror" in str(e).lower()):
            try:
                from urllib.parse import urlparse
                parsed = urlparse(current_url)
                target_db = parsed.path.lstrip("/").split("?")[0]
                if target_db:
                    logger.info(f"Target database '{target_db}' does not exist. Auto-provisioning on PostgreSQL server...")
                    import asyncpg
                    maint_conn = await asyncpg.connect(
                        user=parsed.username or "postgres",
                        password=parsed.password or "",
                        host=parsed.hostname or "localhost",
                        port=parsed.port or 5432,
                        database="postgres"
                    )
                    await maint_conn.execute(f'CREATE DATABASE "{target_db}";')
                    await maint_conn.close()
                    logger.info(f"Database '{target_db}' auto-created successfully. Reconnecting...")
                    async with engine.begin() as conn:
                        await conn.execute(text("SELECT 1"))
                        await conn.execute(text('SET search_path TO public;'))
                        public_tables = [
                            Base.metadata.tables[t]
                            for t in ["tenants", "admin_users", "specializations", "webhook_events", "subscription_invoices", "audit_logs", "subscription_plans", "enquiries", "email_settings"]
                            if t in Base.metadata.tables
                        ]
                        if public_tables:
                            await conn.run_sync(lambda sync_conn: Base.metadata.create_all(sync_conn, tables=public_tables))
                    logger.info("PostgreSQL database and tables initialized successfully.")
                    return
            except Exception as auto_err:
                logger.warning(f"Auto-provisioning failed: {auto_err}")

        # If PostgreSQL was configured but unavailable locally, fall back to SQLite
        if "postgresql" in current_url:
            fallback_url = "sqlite+aiosqlite:///./siddhi_assistant.db"
            logger.info(f"Falling back to resilient local database: {fallback_url}")
            engine = create_engine_instance(fallback_url)
            AsyncSessionLocal.configure(bind=engine)
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
                await _sync_sqlite_missing_columns(conn)
            logger.info("Resilient local database schema initialized successfully.")
        else:
            raise e


async def check_db_health() -> Dict[str, Any]:
    """
    Health check probe for database connectivity.
    """
    try:
        async with engine.connect() as conn:
            result = await conn.execute(text("SELECT 1"))
            result.fetchone()
            return {
                "status": "UP",
                "dialect": engine.dialect.name,
                "driver": engine.dialect.driver,
                "pool_size": settings.DB_POOL_SIZE if "postgresql" in settings.get_database_url() else 1
            }
    except Exception as e:
        return {
            "status": "DOWN",
            "error": str(e)
        }
