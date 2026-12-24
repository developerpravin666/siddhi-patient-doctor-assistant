import logging
from datetime import datetime, timedelta, timezone
from sqlalchemy import and_, select, text
from app.core.database import AsyncSessionLocal, is_postgres
from app.core.security import mask_phone_number
from app.models.domain import WebhookEvent
from app.services.database_service import db
from app.services.whatsapp_service import WhatsAppService

logger = logging.getLogger("reminder_scheduler")


async def _upsert_failed_reminder_event(appt: dict, error_msg: str) -> None:
    """Persists or updates a FAILED reminder_1hr WebhookEvent so Super Admin can inspect and retry later."""
    try:
        async with AsyncSessionLocal() as s:
            if is_postgres():
                await s.execute(text("SET search_path TO public;"))
            existing = (
                await s.execute(
                    select(WebhookEvent).where(
                        and_(
                            WebhookEvent.event_type == "reminder_1hr",
                            WebhookEvent.message_id == appt["id"],
                            WebhookEvent.status == "FAILED",
                        )
                    ).limit(1)
                )
            ).scalar_one_or_none()

            body = f"1-hr reminder for {appt['patient_name']} with {appt['doctor_name']} at {appt['time_slot']}"
            payload = {
                "appointment_id": appt["id"],
                "tenant_schema": appt.get("tenant_schema", "public"),
                "patient_name": appt["patient_name"],
                "doctor_name": appt["doctor_name"],
                "time_slot": appt["time_slot"],
                "clinic_address": appt.get("clinic_address") or "",
                "mobile_number": appt["mobile_number"],
                "appointment_date": appt.get("appointment_date"),
            }

            if existing:
                existing.error_message = error_msg
                existing.message_body = body
                existing.raw_payload = payload
                existing.created_at = datetime.now(timezone.utc)
            else:
                s.add(
                    WebhookEvent(
                        event_type="reminder_1hr",
                        sender_phone=appt["mobile_number"],
                        recipient_phone_id=appt.get("phone_number_id"),
                        message_id=appt["id"],
                        message_body=body,
                        status="FAILED",
                        error_message=error_msg,
                        raw_payload=payload,
                    )
                )
            await s.commit()
    except Exception as log_err:
        logger.warning(f"Could not record failed reminder webhook event for {appt.get('id')}: {log_err}")


async def _resolve_failed_reminder_event(appointment_id: str) -> None:
    """Marks any previously FAILED reminder_1hr WebhookEvent for this appointment as PROCESSED."""
    try:
        async with AsyncSessionLocal() as s:
            if is_postgres():
                await s.execute(text("SET search_path TO public;"))
            rows = (
                await s.execute(
                    select(WebhookEvent).where(
                        and_(
                            WebhookEvent.event_type == "reminder_1hr",
                            WebhookEvent.message_id == appointment_id,
                            WebhookEvent.status == "FAILED",
                        )
                    )
                )
            ).scalars().all()
            if rows:
                for ev in rows:
                    ev.status = "PROCESSED"
                    ev.error_message = None
                await s.commit()
    except Exception:
        pass


async def check_and_send_1hr_reminders():
    """
    Triggered periodically every 60 seconds by APScheduler.
    Finds confirmed appointments whose appointment_datetime is within the 1-hour window (58-62 min from now).
    Dispatches the official WhatsApp template 'appointment_reminder_1hr'.
    """
    try:
        now_utc = datetime.now(timezone.utc)
        window_start = now_utc + timedelta(minutes=58)
        window_end = now_utc + timedelta(minutes=62)

        logger.debug(f"Checking for reminders in window: {window_start} to {window_end}")
        upcoming = await db.get_unreminded_appointments_between(window_start, window_end)

        for appt in upcoming:
            try:
                masked = mask_phone_number(appt["mobile_number"])
                logger.info(f"Dispatching 1-hour reminder for appointment {appt['id']} to {masked}")

                pid = appt.get("phone_number_id")
                tok = appt.get("access_token")
                wa_svc = WhatsAppService(phone_number_id=pid, access_token=tok) if (pid or tok) else WhatsAppService()

                success = await wa_svc.send_template_reminder(
                    recipient_phone=appt["mobile_number"],
                    patient_name=appt["patient_name"],
                    doctor_name=appt["doctor_name"],
                    time_slot=appt["time_slot"],
                    clinic_address=appt["clinic_address"] or "",
                    custom_phone_number_id=pid,
                    custom_access_token=tok,
                )

                if success:
                    await db.mark_reminder_sent(
                        appt["id"],
                        tenant_schema=appt.get("tenant_schema", "public")
                    )
                    await _resolve_failed_reminder_event(appt["id"])
                    logger.info(f"Reminder marked as sent for appointment ID {appt['id']} (schema: {appt.get('tenant_schema', 'public')})")
                else:
                    err_msg = wa_svc.last_error or "Failed to send 1-hour reminder via WhatsApp API."
                    await _upsert_failed_reminder_event(appt, err_msg)
            except Exception as e:
                logger.error(f"Error sending reminder for appointment {appt.get('id')}: {e}")
                await _upsert_failed_reminder_event(appt, str(e))

    except Exception as e:
        logger.error(f"Error in check_and_send_1hr_reminders scheduler job: {e}")
