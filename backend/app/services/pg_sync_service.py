import json
import logging
import re
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import settings
from app.core.database import Base

logger = logging.getLogger("pg_sync_service")

PUBLIC_TABLE_ORDER = [
    "tenants",
    "admin_users",
    "specializations",
    "subscription_plans",
    "subscription_invoices",
    "enquiries",
    "audit_logs",
    "webhook_events",
]

TENANT_TABLE_ORDER = [
    "admin_users",
    "clinics",
    "doctors",
    "patients",
    "appointments",
    "patient_visits",
]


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


def mask_pg_url(raw_url: Optional[str]) -> str:
    if not raw_url:
        return ""
    return re.sub(r":([^/@]+)@", r":******@", raw_url)


def resolve_pg_url(raw_url: Optional[str], use_default: bool = False) -> str:
    if use_default or not (raw_url or "").strip():
        default_url = settings.get_database_url()
        if "postgresql" not in default_url.lower():
            raise ValueError("Default server database is not PostgreSQL. Provide an explicit PostgreSQL connection URL.")
        return normalize_pg_url(default_url)
    norm = normalize_pg_url(raw_url or "")
    if "postgresql" not in norm.lower():
        raise ValueError("Connection URL must be a PostgreSQL URL (postgresql:// or postgres://).")
    return norm


def _safe_ident(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_]", "", name or "")


def _order_tables(schema_name: str, discovered: List[str]) -> List[str]:
    preferred = PUBLIC_TABLE_ORDER if schema_name == "public" else TENANT_TABLE_ORDER
    ordered = [t for t in preferred if t in discovered]
    extras = sorted([t for t in discovered if t not in ordered])
    return ordered + extras


async def _list_user_schemas(conn) -> List[str]:
    res = await conn.execute(text("""
        SELECT schema_name
        FROM information_schema.schemata
        WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
          AND schema_name NOT LIKE 'pg_temp_%'
          AND schema_name NOT LIKE 'pg_toast_temp_%'
        ORDER BY CASE WHEN schema_name = 'public' THEN 0 ELSE 1 END, schema_name;
    """))
    return [r[0] for r in res.fetchall()]


async def _list_schema_tables(conn, schema_name: str) -> List[str]:
    res = await conn.execute(
        text("""
            SELECT table_name
            FROM information_schema.tables
            WHERE table_schema = :s AND table_type = 'BASE TABLE'
            ORDER BY table_name;
        """),
        {"s": schema_name},
    )
    return [r[0] for r in res.fetchall()]


async def _get_table_columns(conn, schema_name: str, table_name: str) -> List[Tuple[str, str]]:
    """Returns list of (column_name, udt_name)."""
    res = await conn.execute(
        text("""
            SELECT column_name, udt_name
            FROM information_schema.columns
            WHERE table_schema = :s AND table_name = :t
            ORDER BY ordinal_position;
        """),
        {"s": schema_name, "t": table_name},
    )
    return [(r[0], (r[1] or "").lower()) for r in res.fetchall()]


async def _get_primary_keys(conn, schema_name: str, table_name: str) -> List[str]:
    res = await conn.execute(
        text("""
            SELECT kcu.column_name
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
              ON tc.constraint_name = kcu.constraint_name
             AND tc.table_schema = kcu.table_schema
             AND tc.table_name = kcu.table_name
            WHERE tc.constraint_type = 'PRIMARY KEY'
              AND tc.table_schema = :s
              AND tc.table_name = :t
            ORDER BY kcu.ordinal_position;
        """),
        {"s": schema_name, "t": table_name},
    )
    return [r[0] for r in res.fetchall()]


async def _count_rows(conn, schema_name: str, table_name: str) -> int:
    s = _safe_ident(schema_name)
    t = _safe_ident(table_name)
    res = await conn.execute(text(f'SELECT COUNT(*) FROM "{s}"."{t}";'))
    return int(res.scalar_one_or_none() or 0)


async def test_pg_connection(raw_url: Optional[str] = None, use_default: bool = False) -> Dict[str, Any]:
    try:
        norm_url = resolve_pg_url(raw_url, use_default=use_default)
    except ValueError as e:
        return {"ok": False, "message": str(e), "masked_url": mask_pg_url(raw_url)}

    eng = create_async_engine(norm_url, pool_pre_ping=True, connect_args={"timeout": 8})
    try:
        async with eng.connect() as conn:
            ver = (await conn.execute(text("SELECT version();"))).scalar_one_or_none()
            db_name = (await conn.execute(text("SELECT current_database();"))).scalar_one_or_none()
            schemas = await _list_user_schemas(conn)
            total_tables = 0
            for s in schemas:
                total_tables += len(await _list_schema_tables(conn, s))
        return {
            "ok": True,
            "message": "Connection successful.",
            "version": str(ver or "PostgreSQL").split(",")[0],
            "database": str(db_name or urlparse(norm_url).path.lstrip("/")),
            "masked_url": mask_pg_url(norm_url),
            "schemas": schemas,
            "tables_count": total_tables,
        }
    except Exception as e:
        return {
            "ok": False,
            "message": f"Connection failed: {str(e)}",
            "masked_url": mask_pg_url(norm_url),
        }
    finally:
        await eng.dispose()


async def compare_pg_databases(
    source_url: Optional[str],
    target_url: str,
    source_use_default: bool = True,
    schemas: Optional[List[str]] = None,
) -> Dict[str, Any]:
    src_norm = resolve_pg_url(source_url, use_default=source_use_default)
    tgt_norm = resolve_pg_url(target_url, use_default=False)

    src_eng = create_async_engine(src_norm, pool_pre_ping=True, connect_args={"timeout": 8})
    tgt_eng = create_async_engine(tgt_norm, pool_pre_ping=True, connect_args={"timeout": 8})
    try:
        async with src_eng.connect() as src_conn, tgt_eng.connect() as tgt_conn:
            src_schemas = await _list_user_schemas(src_conn)
            selected_schemas = (
                [s for s in src_schemas if s in schemas]
                if schemas
                else src_schemas
            )

            tables_report: List[Dict[str, Any]] = []
            total_src = 0
            total_tgt = 0

            for s_name in selected_schemas:
                src_tables = _order_tables(s_name, await _list_schema_tables(src_conn, s_name))
                tgt_tables = set(await _list_schema_tables(tgt_conn, s_name))
                for t_name in src_tables:
                    s_count = await _count_rows(src_conn, s_name, t_name)
                    exists_in_tgt = t_name in tgt_tables
                    t_count = await _count_rows(tgt_conn, s_name, t_name) if exists_in_tgt else 0
                    total_src += s_count
                    total_tgt += t_count
                    tables_report.append({
                        "schema": s_name,
                        "table": t_name,
                        "source_count": s_count,
                        "target_count": t_count,
                        "exists_in_target": exists_in_tgt,
                        "diff": s_count - t_count,
                    })

            return {
                "source_masked": mask_pg_url(src_norm),
                "target_masked": mask_pg_url(tgt_norm),
                "schemas": selected_schemas,
                "tables": tables_report,
                "total_source_rows": total_src,
                "total_target_rows": total_tgt,
            }
    finally:
        await src_eng.dispose()
        await tgt_eng.dispose()


async def _ensure_target_schema_and_tables(tgt_eng, schema_name: str) -> None:
    """Ensures schema and known tables exist on the target PostgreSQL database."""
    safe_s = _safe_ident(schema_name)
    if schema_name == "public":
        async with tgt_eng.begin() as conn:
            await conn.execute(text("SET search_path TO public;"))
            public_tables = [
                Base.metadata.tables[t]
                for t in PUBLIC_TABLE_ORDER
                if t in Base.metadata.tables
            ]
            if public_tables:
                await conn.run_sync(
                    lambda sync_conn: Base.metadata.create_all(sync_conn, tables=public_tables)
                )
    else:
        from app.core.database import provision_tenant_schema
        await provision_tenant_schema(safe_s, eng=tgt_eng)


async def sync_pg_databases(
    source_url: Optional[str],
    target_url: str,
    source_use_default: bool = True,
    mode: str = "upsert",
    schemas: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Copies tables from source PostgreSQL database to target PostgreSQL database.
    mode:
      - 'upsert': inserts new rows and updates existing rows by primary key (safe default).
      - 'replace': clears target tables (reverse FK order) before inserting rows from source.
    """
    started = time.time()
    sync_mode = (mode or "upsert").strip().lower()
    if sync_mode not in ("upsert", "replace"):
        raise ValueError("mode must be 'upsert' or 'replace'.")

    src_norm = resolve_pg_url(source_url, use_default=source_use_default)
    tgt_norm = resolve_pg_url(target_url, use_default=False)

    if src_norm == tgt_norm:
        raise ValueError("Source and Target database URLs cannot be identical.")

    src_eng = create_async_engine(src_norm, pool_pre_ping=True, connect_args={"timeout": 10})
    tgt_eng = create_async_engine(tgt_norm, pool_pre_ping=True, connect_args={"timeout": 10})

    results: List[Dict[str, Any]] = []
    total_rows_copied = 0
    error_count = 0

    try:
        async with src_eng.connect() as src_conn:
            src_schemas = await _list_user_schemas(src_conn)
            selected_schemas = (
                [s for s in src_schemas if s in schemas]
                if schemas
                else src_schemas
            )

            # Put public first so tenants/shared metadata exist before tenant schemas
            selected_schemas.sort(key=lambda s: (0 if s == "public" else 1, s))

            for s_name in selected_schemas:
                safe_s = _safe_ident(s_name)
                try:
                    await _ensure_target_schema_and_tables(tgt_eng, safe_s)
                except Exception as schema_err:
                    logger.warning(f"Failed to provision schema '{safe_s}' on target: {schema_err}")
                    results.append({
                        "schema": safe_s,
                        "table": "*",
                        "source_count": 0,
                        "synced_count": 0,
                        "status": "ERROR",
                        "error": f"Schema setup failed: {schema_err}",
                    })
                    error_count += 1
                    continue

                src_tables = _order_tables(safe_s, await _list_schema_tables(src_conn, safe_s))

                # For replace mode, clear tables in reverse dependency order
                if sync_mode == "replace":
                    async with tgt_eng.begin() as tgt_conn:
                        tgt_existing = set(await _list_schema_tables(tgt_conn, safe_s))
                        for t_name in reversed(src_tables):
                            if t_name in tgt_existing:
                                safe_t = _safe_ident(t_name)
                                await tgt_conn.execute(text(f'DELETE FROM "{safe_s}"."{safe_t}";'))

                for t_name in src_tables:
                    safe_t = _safe_ident(t_name)
                    try:
                        src_cols_info = await _get_table_columns(src_conn, safe_s, safe_t)
                        src_col_names = [c[0] for c in src_cols_info]
                        src_col_types = {c[0]: c[1] for c in src_cols_info}

                        async with tgt_eng.connect() as tgt_meta_conn:
                            tgt_cols_info = await _get_table_columns(tgt_meta_conn, safe_s, safe_t)
                            tgt_col_set = {c[0] for c in tgt_cols_info}
                            tgt_col_types = {c[0]: c[1] for c in tgt_cols_info}
                            pk_cols = await _get_primary_keys(tgt_meta_conn, safe_s, safe_t)

                        if not tgt_col_set:
                            results.append({
                                "schema": safe_s,
                                "table": safe_t,
                                "source_count": 0,
                                "synced_count": 0,
                                "status": "SKIPPED",
                                "error": "Table does not exist in target.",
                            })
                            continue

                        common_cols = [c for c in src_col_names if c in tgt_col_set]
                        if not common_cols:
                            results.append({
                                "schema": safe_s,
                                "table": safe_t,
                                "source_count": 0,
                                "synced_count": 0,
                                "status": "SKIPPED",
                                "error": "No matching columns between source and target.",
                            })
                            continue

                        col_list_sql = ", ".join(f'"{c}"' for c in common_cols)
                        rows = (
                            await src_conn.execute(
                                text(f'SELECT {col_list_sql} FROM "{safe_s}"."{safe_t}";')
                            )
                        ).mappings().all()

                        src_count = len(rows)
                        if src_count == 0:
                            results.append({
                                "schema": safe_s,
                                "table": safe_t,
                                "source_count": 0,
                                "synced_count": 0,
                                "status": "OK",
                            })
                            continue

                        placeholders = []
                        for i, col in enumerate(common_cols):
                            t_udt = tgt_col_types.get(col, "")
                            if t_udt in ("json", "jsonb"):
                                placeholders.append(f"CAST(:p{i} AS {t_udt})")
                            else:
                                placeholders.append(f":p{i}")
                        vals_sql = ", ".join(placeholders)

                        valid_pks = [pk for pk in pk_cols if pk in common_cols]
                        if sync_mode == "upsert" and valid_pks:
                            pk_sql = ", ".join(f'"{pk}"' for pk in valid_pks)
                            non_pk_cols = [c for c in common_cols if c not in valid_pks]
                            if non_pk_cols:
                                update_sql = ", ".join(f'"{c}" = EXCLUDED."{c}"' for c in non_pk_cols)
                                insert_sql = (
                                    f'INSERT INTO "{safe_s}"."{safe_t}" ({col_list_sql}) '
                                    f'VALUES ({vals_sql}) '
                                    f'ON CONFLICT ({pk_sql}) DO UPDATE SET {update_sql};'
                                )
                            else:
                                insert_sql = (
                                    f'INSERT INTO "{safe_s}"."{safe_t}" ({col_list_sql}) '
                                    f'VALUES ({vals_sql}) '
                                    f'ON CONFLICT ({pk_sql}) DO NOTHING;'
                                )
                        else:
                            insert_sql = (
                                f'INSERT INTO "{safe_s}"."{safe_t}" ({col_list_sql}) '
                                f'VALUES ({vals_sql});'
                            )

                        stmt = text(insert_sql)
                        synced_count = 0

                        async with tgt_eng.begin() as tgt_conn:
                            for row in rows:
                                params: Dict[str, Any] = {}
                                for i, col in enumerate(common_cols):
                                    val = row[col]
                                    t_udt = tgt_col_types.get(col, src_col_types.get(col, ""))
                                    if t_udt in ("json", "jsonb") and val is not None:
                                        if not isinstance(val, str):
                                            val = json.dumps(val, default=str)
                                    params[f"p{i}"] = val
                                await tgt_conn.execute(stmt, params)
                                synced_count += 1

                        total_rows_copied += synced_count
                        results.append({
                            "schema": safe_s,
                            "table": safe_t,
                            "source_count": src_count,
                            "synced_count": synced_count,
                            "status": "OK",
                        })
                    except Exception as tbl_err:
                        logger.error(f"DB sync failed for {safe_s}.{safe_t}: {tbl_err}")
                        error_count += 1
                        results.append({
                            "schema": safe_s,
                            "table": safe_t,
                            "source_count": 0,
                            "synced_count": 0,
                            "status": "ERROR",
                            "error": str(tbl_err),
                        })

        duration = round(time.time() - started, 2)
        return {
            "ok": error_count == 0,
            "mode": sync_mode,
            "source_masked": mask_pg_url(src_norm),
            "target_masked": mask_pg_url(tgt_norm),
            "duration_seconds": duration,
            "total_tables": len(results),
            "total_rows_copied": total_rows_copied,
            "error_count": error_count,
            "results": results,
        }
    finally:
        await src_eng.dispose()
        await tgt_eng.dispose()
