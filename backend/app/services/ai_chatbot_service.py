import json
import logging
import re
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

import pytz
from google import genai
from google.genai import types
from sqlalchemy import and_, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import is_postgres, open_session_for_schema
from app.models.domain import AdminUser, Appointment, Doctor, Enquiry, Patient, Tenant
from app.tools.appointment_tools import (
    book_appointment as tool_book_appointment,
    cancel_appointment as tool_cancel_appointment,
    get_available_slots as tool_get_available_slots,
)

logger = logging.getLogger("ai_chatbot_service")

IST = pytz.timezone("Asia/Kolkata")


def _resolve_date_str(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    val = raw.strip().lower()
    today = datetime.now(IST).date()
    if val == "today":
        return today.strftime("%Y-%m-%d")
    if val == "tomorrow":
        return (today + timedelta(days=1)).strftime("%Y-%m-%d")
    if val == "yesterday":
        return (today - timedelta(days=1)).strftime("%Y-%m-%d")
    if re.match(r"^\d{4}-\d{2}-\d{2}$", val):
        return val
    return None


def _has_perm(user: AdminUser, screen: str, action: str = "view") -> bool:
    if user.role in ("SUPER_ADMIN", "CLINIC_ADMIN"):
        return True
    perms = user.permissions or {}
    return bool(perms.get(screen, {}).get(action, False))


async def _exec_get_dashboard_stats(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, Dict[str, Any]]:
    today_str = datetime.now(IST).strftime("%Y-%m-%d")
    stats: Dict[str, Any] = {"date": today_str, "tenant_schema": tenant_schema}

    async with open_session_for_schema(tenant_schema) as t_sess:
        total_appts = await t_sess.scalar(select(func.count(Appointment.id))) or 0
        today_appts = (
            await t_sess.scalar(
                select(func.count(Appointment.id)).where(Appointment.appointment_date == today_str)
            )
            or 0
        )
        confirmed_today = (
            await t_sess.scalar(
                select(func.count(Appointment.id)).where(
                    and_(Appointment.appointment_date == today_str, Appointment.status == "CONFIRMED")
                )
            )
            or 0
        )
        cancelled_today = (
            await t_sess.scalar(
                select(func.count(Appointment.id)).where(
                    and_(Appointment.appointment_date == today_str, Appointment.status == "CANCELLED")
                )
            )
            or 0
        )
        active_doctors = (
            await t_sess.scalar(select(func.count(Doctor.id)).where(Doctor.is_active == True)) or 0
        )
        total_patients = await t_sess.scalar(select(func.count(Patient.id))) or 0

        stats.update(
            {
                "today_appointments": today_appts,
                "confirmed_today": confirmed_today,
                "cancelled_today": cancelled_today,
                "total_appointments": total_appts,
                "active_doctors": active_doctors,
                "total_patients": total_patients,
            }
        )

    if user.role == "SUPER_ADMIN":
        total_tenants = await db_session.scalar(select(func.count(Tenant.id))) or 0
        active_tenants = (
            await db_session.scalar(select(func.count(Tenant.id)).where(Tenant.status == "ACTIVE")) or 0
        )
        new_enquiries = (
            await db_session.scalar(select(func.count(Enquiry.id)).where(Enquiry.status == "NEW")) or 0
        )
        stats.update(
            {
                "total_tenants": total_tenants,
                "active_tenants": active_tenants,
                "new_enquiries": new_enquiries,
            }
        )

    return "/api/v1/admin/stats", stats


async def _exec_list_appointments(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, List[Dict[str, Any]]]:
    if not _has_perm(user, "appointments", "view"):
        raise PermissionError("You do not have permission to view appointments.")

    date_filter = _resolve_date_str(params.get("date"))
    status_filter = (params.get("status") or "").strip().upper() or None
    search = (params.get("search") or "").strip()
    limit = min(max(int(params.get("limit") or 10), 1), 25)

    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Appointment)
        conditions = []
        if date_filter:
            conditions.append(Appointment.appointment_date == date_filter)
        if status_filter:
            conditions.append(Appointment.status == status_filter)
        if search:
            pat = f"%{search}%"
            conditions.append(
                or_(
                    Appointment.patient_name.ilike(pat),
                    Appointment.mobile_number.ilike(pat),
                    Appointment.doctor_name.ilike(pat),
                )
            )
        if conditions:
            stmt = stmt.where(and_(*conditions))
        stmt = stmt.order_by(desc(Appointment.appointment_date), Appointment.time_slot).limit(limit)
        rows = (await t_sess.execute(stmt)).scalars().all()

    data = [
        {
            "id": a.id,
            "patient_name": a.patient_name,
            "mobile_number": a.mobile_number,
            "doctor_name": a.doctor_name,
            "date": a.appointment_date,
            "time_slot": a.time_slot,
            "status": a.status,
        }
        for a in rows
    ]
    return "/api/v1/appointments", data


async def _exec_list_doctors(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, List[Dict[str, Any]]]:
    if not _has_perm(user, "doctors", "view"):
        raise PermissionError("You do not have permission to view doctors.")

    active_only = params.get("active_only")
    search = (params.get("search") or "").strip()
    limit = min(max(int(params.get("limit") or 15), 1), 30)

    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Doctor)
        conditions = []
        if active_only is True:
            conditions.append(Doctor.is_active == True)
        if search:
            pat = f"%{search}%"
            conditions.append(or_(Doctor.name.ilike(pat), Doctor.specialty.ilike(pat)))
        if conditions:
            stmt = stmt.where(and_(*conditions))
        stmt = stmt.order_by(Doctor.name).limit(limit)
        rows = (await t_sess.execute(stmt)).scalars().all()

    data = [
        {
            "id": d.id,
            "name": d.name,
            "specialty": d.specialty,
            "available_days": d.available_days,
            "is_active": d.is_active,
        }
        for d in rows
    ]
    return "/api/v1/admin/doctors", data


async def _exec_get_doctor_slots(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, Dict[str, Any]]:
    date_str = _resolve_date_str(params.get("date") or "today") or datetime.now(IST).strftime("%Y-%m-%d")
    doctor_query = (params.get("doctor_name") or "").strip()
    doctor_id = params.get("doctor_id")

    if not doctor_id and doctor_query:
        async with open_session_for_schema(tenant_schema) as t_sess:
            doc = (
                await t_sess.execute(
                    select(Doctor).where(Doctor.name.ilike(f"%{doctor_query}%")).limit(1)
                )
            ).scalar_one_or_none()
            if doc:
                doctor_id = doc.id

    res = await tool_get_available_slots(date=date_str, doctor_id=doctor_id, tenant_schema=tenant_schema)
    return "/api/v1/appointments/slots", res


async def _exec_search_patients(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, List[Dict[str, Any]]]:
    if not _has_perm(user, "patients", "view"):
        raise PermissionError("You do not have permission to view patients.")

    search = (params.get("search") or "").strip()
    limit = min(max(int(params.get("limit") or 15), 1), 30)

    async with open_session_for_schema(tenant_schema) as t_sess:
        stmt = select(Patient)
        if search:
            pat = f"%{search}%"
            stmt = stmt.where(or_(Patient.full_name.ilike(pat), Patient.mobile_number.ilike(pat)))
        stmt = stmt.order_by(desc(Patient.created_at)).limit(limit)
        rows = (await t_sess.execute(stmt)).scalars().all()

    data = [
        {
            "id": p.id,
            "full_name": p.full_name,
            "mobile_number": p.mobile_number,
            "gender": p.gender,
            "age": p.age,
            "status": p.status,
        }
        for p in rows
    ]
    return "/api/v1/admin/patients", data


async def _exec_book_appointment(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, Dict[str, Any]]:
    if not _has_perm(user, "appointments", "create"):
        raise PermissionError("You do not have permission to book appointments.")

    patient_name = (params.get("patient_name") or "").strip()
    mobile_number = (params.get("mobile_number") or "").strip()
    date_str = _resolve_date_str(params.get("date")) or datetime.now(IST).strftime("%Y-%m-%d")
    time_slot = (params.get("time_slot") or "").strip()
    doctor_name = (params.get("doctor_name") or "").strip()
    doctor_id = params.get("doctor_id")

    if not patient_name or not mobile_number or not time_slot:
        return "/api/v1/appointments", {
            "status": "MISSING_PARAMS",
            "message": "To book an appointment, please provide patient_name, 10-digit mobile_number, date, and time_slot.",
        }

    if not doctor_id and doctor_name:
        async with open_session_for_schema(tenant_schema) as t_sess:
            doc = (
                await t_sess.execute(select(Doctor).where(Doctor.name.ilike(f"%{doctor_name}%")).limit(1))
            ).scalar_one_or_none()
            if doc:
                doctor_id = doc.id

    res = await tool_book_appointment(
        patient_name=patient_name,
        mobile_number=mobile_number,
        date=date_str,
        time_slot=time_slot,
        doctor_id=doctor_id,
        tenant_schema=tenant_schema,
    )
    return "/api/v1/appointments", res


async def _exec_cancel_appointment(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, Dict[str, Any]]:
    if not _has_perm(user, "appointments", "edit"):
        raise PermissionError("You do not have permission to cancel appointments.")

    mobile_number = (params.get("mobile_number") or "").strip()
    date_str = _resolve_date_str(params.get("date"))
    if not mobile_number:
        return "/api/v1/appointments", {
            "status": "MISSING_PARAMS",
            "message": "Please provide the patient's mobile_number to cancel their appointment.",
        }

    res = await tool_cancel_appointment(
        mobile_number=mobile_number,
        date=date_str,
        tenant_schema=tenant_schema,
    )
    return "/api/v1/appointments", res


async def _exec_list_tenants(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, List[Dict[str, Any]]]:
    if user.role != "SUPER_ADMIN":
        raise PermissionError("Only Super Admin can list all clinic tenants.")

    status_filter = (params.get("status") or "").strip().upper() or None
    stmt = select(Tenant)
    if status_filter:
        stmt = stmt.where(Tenant.status == status_filter)
    stmt = stmt.order_by(desc(Tenant.created_at)).limit(25)
    rows = (await db_session.execute(stmt)).scalars().all()
    return "/api/v1/admin/tenants", [
        {
            "id": t.id,
            "name": t.name,
            "schema_name": t.schema_name,
            "db_type": t.db_type,
            "subscription_plan": t.subscription_plan,
            "subscription_status": t.subscription_status,
            "status": t.status,
        }
        for t in rows
    ]


async def _exec_list_enquiries(
    user: AdminUser, tenant_schema: str, db_session: AsyncSession, params: Dict[str, Any]
) -> Tuple[str, List[Dict[str, Any]]]:
    if user.role != "SUPER_ADMIN":
        raise PermissionError("Only Super Admin can view marketing enquiries.")

    status_filter = (params.get("status") or "").strip().upper() or None
    stmt = select(Enquiry)
    if status_filter:
        stmt = stmt.where(Enquiry.status == status_filter)
    stmt = stmt.order_by(desc(Enquiry.created_at)).limit(20)
    rows = (await db_session.execute(stmt)).scalars().all()
    return "/api/v1/admin/enquiries", [
        {
            "id": e.id,
            "full_name": e.full_name,
            "clinic_name": e.clinic_name,
            "email": e.email,
            "phone": e.phone,
            "status": e.status,
            "message": e.message[:120],
        }
        for e in rows
    ]


TOOL_MAP = {
    "get_dashboard_stats": _exec_get_dashboard_stats,
    "list_appointments": _exec_list_appointments,
    "list_doctors": _exec_list_doctors,
    "get_doctor_slots": _exec_get_doctor_slots,
    "search_patients": _exec_search_patients,
    "book_appointment": _exec_book_appointment,
    "cancel_appointment": _exec_cancel_appointment,
    "list_tenants": _exec_list_tenants,
    "list_enquiries": _exec_list_enquiries,
}


def _build_gemini_declarations(role: str) -> List[Dict[str, Any]]:
    decls = [
        {
            "name": "get_dashboard_stats",
            "description": "Gets today's clinic appointment summary, active doctors count, total patients, and platform counts (if Super Admin).",
            "parameters": {"type": "OBJECT", "properties": {}},
        },
        {
            "name": "list_appointments",
            "description": "Lists appointments filtered by optional date ('today', 'tomorrow', YYYY-MM-DD), status (CONFIRMED, CANCELLED, COMPLETED, RESCHEDULED), or search text (patient/doctor/mobile).",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "date": {"type": "STRING"},
                    "status": {"type": "STRING"},
                    "search": {"type": "STRING"},
                    "limit": {"type": "INTEGER"},
                },
            },
        },
        {
            "name": "list_doctors",
            "description": "Lists clinic doctors with optional active_only flag or search term (name/specialty).",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "active_only": {"type": "BOOLEAN"},
                    "search": {"type": "STRING"},
                },
            },
        },
        {
            "name": "get_doctor_slots",
            "description": "Gets available appointment slots for a date ('today', 'tomorrow', YYYY-MM-DD) and optional doctor_name.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "date": {"type": "STRING"},
                    "doctor_name": {"type": "STRING"},
                },
            },
        },
        {
            "name": "search_patients",
            "description": "Searches patients by name or mobile number.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "search": {"type": "STRING"},
                },
            },
        },
        {
            "name": "book_appointment",
            "description": "Books an appointment when patient_name, mobile_number, date, and time_slot are known.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "patient_name": {"type": "STRING"},
                    "mobile_number": {"type": "STRING"},
                    "date": {"type": "STRING"},
                    "time_slot": {"type": "STRING"},
                    "doctor_name": {"type": "STRING"},
                },
                "required": ["patient_name", "mobile_number", "date", "time_slot"],
            },
        },
        {
            "name": "cancel_appointment",
            "description": "Cancels an appointment by patient mobile_number and optional date.",
            "parameters": {
                "type": "OBJECT",
                "properties": {
                    "mobile_number": {"type": "STRING"},
                    "date": {"type": "STRING"},
                },
                "required": ["mobile_number"],
            },
        },
    ]
    if role == "SUPER_ADMIN":
        decls.extend(
            [
                {
                    "name": "list_tenants",
                    "description": "Lists all clinic tenants, their database engine (POSTGRESQL/SQLITE), and subscription plan (Super Admin only).",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {"status": {"type": "STRING"}},
                    },
                },
                {
                    "name": "list_enquiries",
                    "description": "Lists marketing/contact enquiries with optional status filter such as NEW or RESOLVED (Super Admin only).",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {"status": {"type": "STRING"}},
                    },
                },
            ]
        )
    return decls


def _fallback_parse_intent(message: str, role: str) -> Tuple[str, Dict[str, Any]]:
    """Deterministic NLP fallback when Gemini API key is absent or unavailable."""
    q = message.lower().strip()

    date_val: Optional[str] = None
    if "today" in q:
        date_val = "today"
    elif "tomorrow" in q:
        date_val = "tomorrow"
    elif "yesterday" in q:
        date_val = "yesterday"
    else:
        m_date = re.search(r"\b(\d{4}-\d{2}-\d{2})\b", q)
        if m_date:
            date_val = m_date.group(1)

    if role == "SUPER_ADMIN" and any(k in q for k in ("tenant", "tenants", "clinics list", "all clinics", "sqlite", "postgres")):
        st = "ACTIVE" if "active" in q else ("SUSPENDED" if "suspended" in q else None)
        return "list_tenants", {"status": st} if st else {}

    if role == "SUPER_ADMIN" and any(k in q for k in ("enquiry", "enquiries", "lead", "leads", "contact")):
        st = "NEW" if "new" in q or "pending" in q else None
        return "list_enquiries", {"status": st} if st else {}

    if any(k in q for k in ("slot", "slots", "available", "free time", "availability")):
        m_doc = re.search(r"(?:dr\.?\s+[a-z]+(?:\s+[a-z]+)?)", q)
        return "get_doctor_slots", {
            "date": date_val or "today",
            "doctor_name": m_doc.group(0) if m_doc else None,
        }

    if any(k in q for k in ("cancel appointment", "cancel booking")) and re.search(r"\b\d{10}\b", q):
        phone = re.search(r"\b(\d{10})\b", q).group(1)  # type: ignore[union-attr]
        return "cancel_appointment", {"mobile_number": phone, "date": date_val}

    if any(k in q for k in ("summary", "stats", "overview", "dashboard", "how many", "kpi", "count")):
        return "get_dashboard_stats", {}

    if any(k in q for k in ("patient", "patients")):
        cleaned = re.sub(r"\b(show|list|find|search|get|all|patients|patient|for|named|with|me)\b", " ", q).strip()
        return "search_patients", {"search": cleaned}

    if any(k in q for k in ("doctor", "doctors", "specialist", "dr.")):
        active_only = True if "active" in q else None
        cleaned = re.sub(r"\b(show|list|find|search|get|all|active|doctors|doctor|for|me)\b", " ", q).strip()
        return "list_doctors", {"active_only": active_only, "search": cleaned}

    if any(k in q for k in ("appointment", "appointments", "booking", "bookings", "schedule", "today", "tomorrow", "cancelled", "confirmed")):
        status = None
        for st in ("CONFIRMED", "CANCELLED", "COMPLETED", "RESCHEDULED"):
            if st.lower() in q:
                status = st
                break
        return "list_appointments", {"date": date_val, "status": status}

    return "get_dashboard_stats", {}


def _format_fallback_reply(tool_name: str, data: Any) -> str:
    if isinstance(data, dict) and data.get("status") == "MISSING_PARAMS":
        return data.get("message", "More details are needed.")

    if tool_name == "get_dashboard_stats" and isinstance(data, dict):
        parts = [
            f"Today ({data.get('date')}): **{data.get('today_appointments', 0)}** appointments "
            f"(**{data.get('confirmed_today', 0)}** confirmed, **{data.get('cancelled_today', 0)}** cancelled).",
            f"Clinic has **{data.get('active_doctors', 0)}** active doctors and **{data.get('total_patients', 0)}** patients.",
        ]
        if "total_tenants" in data:
            parts.append(
                f"Platform: **{data.get('active_tenants', 0)}/{data.get('total_tenants', 0)}** active clinics, **{data.get('new_enquiries', 0)}** new enquiries."
            )
        return " ".join(parts)

    if tool_name == "get_doctor_slots" and isinstance(data, dict):
        slots = data.get("available_slots") or data.get("slots") or []
        if not slots:
            return data.get("message") or f"No open slots found for {data.get('date', 'that date')}."
        preview = ", ".join(slots[:8])
        more = f" (+{len(slots) - 8} more)" if len(slots) > 8 else ""
        return f"Found **{len(slots)}** available slots on **{data.get('date')}**: {preview}{more}."

    if isinstance(data, list):
        label = tool_name.replace("list_", "").replace("search_", "").replace("_", " ")
        if len(data) == 0:
            return f"No matching {label} records were found."
        return f"Retrieved **{len(data)}** {label} record{'s' if len(data) != 1 else ''} from the live API."

    return json.dumps(data, default=str)[:400]


async def run_ai_chatbot_query(
    message: str,
    history: List[Dict[str, str]],
    current_user: AdminUser,
    tenant_schema: str,
    db_session: AsyncSession,
) -> Dict[str, Any]:
    tool_name: Optional[str] = None
    tool_params: Dict[str, Any] = {}
    endpoint_called = ""
    raw_data: Any = None
    reply_text = ""
    mode = "intent_engine"

    client = None
    if settings.GEMINI_API_KEY and not settings.GEMINI_API_KEY.startswith("AIzaSyYour"):
        try:
            client = genai.Client(api_key=settings.GEMINI_API_KEY)
        except Exception as e:
            logger.warning(f"Gemini client init failed, using fallback parser: {e}")

    if client is not None:
        try:
            decls = _build_gemini_declarations(current_user.role)
            system_prompt = (
                f"You are an internal Clinic & SaaS AI Copilot for {current_user.full_name} (role: {current_user.role}, "
                f"tenant_schema: {tenant_schema}). Always call the single most relevant tool to answer the user's question "
                f"with real API data, then summarize the returned result concisely in 1-3 sentences."
            )
            contents: List[types.Content] = []
            for h in (history or [])[-6:]:
                r = "user" if h.get("role") == "user" else "model"
                contents.append(types.Content(role=r, parts=[types.Part.from_text(text=h.get("content", ""))]))
            contents.append(types.Content(role="user", parts=[types.Part.from_text(text=message)]))

            resp = client.models.generate_content(
                model=settings.GEMINI_MODEL,
                contents=contents,
                config=types.GenerateContentConfig(
                    system_instruction=system_prompt,
                    tools=[types.Tool(function_declarations=decls)],
                    temperature=0.1,
                ),
            )

            fn_call = None
            if resp.candidates and resp.candidates[0].content and resp.candidates[0].content.parts:
                for part in resp.candidates[0].content.parts:
                    if getattr(part, "function_call", None):
                        fn_call = part.function_call
                        break

            if fn_call and fn_call.name in TOOL_MAP:
                tool_name = fn_call.name
                tool_params = dict(fn_call.args or {})
                endpoint_called, raw_data = await TOOL_MAP[tool_name](
                    current_user, tenant_schema, db_session, tool_params
                )
                mode = "gemini"

                # Ask Gemini to format a natural reply from the tool response
                follow_contents = contents + [
                    resp.candidates[0].content,
                    types.Content(
                        role="tool",
                        parts=[
                            types.Part.from_function_response(
                                name=tool_name,
                                response={"result": raw_data},
                            )
                        ],
                    ),
                ]
                resp2 = client.models.generate_content(
                    model=settings.GEMINI_MODEL,
                    contents=follow_contents,
                    config=types.GenerateContentConfig(system_instruction=system_prompt, temperature=0.2),
                )
                reply_text = (resp2.text or "").strip() or _format_fallback_reply(tool_name, raw_data)
            elif resp.text:
                # Even if Gemini answered directly, still return cleanly
                reply_text = resp.text.strip()
                mode = "gemini"
        except Exception as gem_err:
            logger.warning(f"Gemini chatbot call failed, falling back to intent engine: {gem_err}")

    if tool_name is None and not reply_text:
        tool_name, tool_params = _fallback_parse_intent(message, current_user.role)
        endpoint_called, raw_data = await TOOL_MAP[tool_name](
            current_user, tenant_schema, db_session, tool_params
        )
        reply_text = _format_fallback_reply(tool_name, raw_data)

    count = len(raw_data) if isinstance(raw_data, list) else None
    return {
        "reply": reply_text,
        "api_called": tool_name or "direct_answer",
        "endpoint": endpoint_called,
        "params": tool_params,
        "count": count,
        "data": raw_data,
        "mode": mode,
    }
