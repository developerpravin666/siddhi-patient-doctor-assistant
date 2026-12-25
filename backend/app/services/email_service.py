import asyncio
import html
import json
import logging
import smtplib
import urllib.request
from email.message import EmailMessage
from typing import Dict, Optional, Tuple

from app.core.config import settings

logger = logging.getLogger("email_service")


def _wrap_html_template(title: str, body_html: str) -> str:
    safe_title = html.escape(title)
    return f"""<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>{safe_title}</title>
</head>
<body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f5f9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px;background:#ffffff;border-radius:16px;border:1px solid #e2e8f0;overflow:hidden;">
          <tr>
            <td style="background:#312e81;padding:20px 28px;color:#ffffff;">
              <h1 style="margin:0;font-size:18px;font-weight:700;letter-spacing:-0.01em;">DPS Software Solutions</h1>
              <p style="margin:4px 0 0;font-size:12px;color:#c7d2fe;">Patient &amp; Doctor Appointment Assistant</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              {body_html}
            </td>
          </tr>
          <tr>
            <td style="background:#f8fafc;padding:14px 28px;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
              This is an automated email from DPS Software Solutions. If you did not expect this message, you can safely ignore it.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>"""


class EmailService:
    """Async-safe SMTP email delivery service with HTML + plain-text multipart templates."""

    def __init__(self) -> None:
        self._ethereal_account: Optional[Dict[str, str]] = None

    def is_configured(self) -> bool:
        return bool((settings.SMTP_HOST or "").strip()) or bool(settings.SMTP_USE_ETHEREAL)

    def get_from_address(self) -> str:
        return (
            (settings.SMTP_FROM_EMAIL or "").strip()
            or (settings.SMTP_USER or "").strip()
            or "noreply@dpssoftware.local"
        )

    def get_status(self) -> dict:
        provider = "smtp" if (settings.SMTP_HOST or "").strip() else ("ethereal" if settings.SMTP_USE_ETHEREAL else "none")
        return {
            "configured": self.is_configured(),
            "provider": provider,
            "smtp_host": (settings.SMTP_HOST or "").strip() or ("smtp.ethereal.email" if settings.SMTP_USE_ETHEREAL else None),
            "smtp_port": settings.SMTP_PORT,
            "smtp_use_tls": settings.SMTP_USE_TLS,
            "smtp_use_ethereal": bool(settings.SMTP_USE_ETHEREAL),
            "from_email": self.get_from_address(),
            "has_auth": bool((settings.SMTP_USER or "").strip() and (settings.SMTP_PASSWORD or "").strip()) or bool(settings.SMTP_USE_ETHEREAL),
            "ethereal_user": self._ethereal_account.get("user") if self._ethereal_account else None,
            "ethereal_web_url": "https://ethereal.email/messages" if (self._ethereal_account or settings.SMTP_USE_ETHEREAL) else None,
        }

    def _get_or_create_ethereal_account(self) -> Tuple[Optional[Dict[str, str]], Optional[str]]:
        if self._ethereal_account:
            return self._ethereal_account, None
        try:
            req = urllib.request.Request(
                "https://api.nodemailer.com/user",
                data=json.dumps({"requestor": "dps-patient-doctor-assistant", "version": "1.0"}).encode("utf-8"),
                headers={"Content-Type": "application/json", "User-Agent": "dps-patient-doctor-assistant/1.0"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            smtp_info = data.get("smtp") or {}
            account = {
                "user": data["user"],
                "pass": data["pass"],
                "host": smtp_info.get("host", "smtp.ethereal.email"),
                "port": str(smtp_info.get("port", 587)),
                "web": data.get("web", "https://ethereal.email/messages"),
            }
            self._ethereal_account = account
            logger.info(f"Created free Ethereal test SMTP account: {account['user']} (inbox: {account['web']})")
            return account, None
        except Exception as e:
            err = f"Could not create Ethereal test account: {e}"
            logger.error(err)
            return None, err

    def _send_with_creds(
        self,
        to_email: str,
        subject: str,
        text_body: str,
        html_body: Optional[str],
        host: str,
        port: int,
        user: str,
        password: str,
        from_email: str,
        use_tls: bool = True,
    ) -> Tuple[bool, Optional[str]]:
        msg = EmailMessage()
        msg["Subject"] = subject
        msg["From"] = from_email
        msg["To"] = to_email
        msg.set_content(text_body)
        if html_body:
            msg.add_alternative(html_body, subtype="html")
        try:
            if port == 465:
                with smtplib.SMTP_SSL(host, port, timeout=15) as smtp:
                    if user and password:
                        smtp.login(user, password)
                    smtp.send_message(msg)
            else:
                with smtplib.SMTP(host, port, timeout=15) as smtp:
                    smtp.ehlo()
                    if use_tls:
                        smtp.starttls()
                        smtp.ehlo()
                    if user and password:
                        smtp.login(user, password)
                    smtp.send_message(msg)
            logger.info(f"Email delivered via {host}:{port} to {to_email} (subject='{subject}')")
            return True, None
        except Exception as e:
            err = f"SMTP delivery failed: {str(e)}"
            logger.error(f"Failed sending email via {host}:{port} to {to_email} (subject='{subject}'): {err}")
            return False, err

    async def _load_runtime_config(self) -> Dict[str, object]:
        """Reads EmailSettings from the DB (public schema / SQLite) and falls back to .env if unset."""
        try:
            from sqlalchemy import select, text
            from app.core.database import AsyncSessionLocal, is_postgres
            from app.models.domain import EmailSettings

            async with AsyncSessionLocal() as s:
                if is_postgres():
                    await s.execute(text("SET search_path TO public;"))
                row = (await s.execute(select(EmailSettings).where(EmailSettings.id == "default"))).scalar_one_or_none()
                if row and row.is_active:
                    provider = (row.provider or "NONE").strip().upper()
                    if provider in ("SMTP", "ETHEREAL"):
                        return {
                            "source": "db",
                            "provider": provider,
                            "smtp_host": (row.smtp_host or "").strip(),
                            "smtp_port": int(row.smtp_port or 587),
                            "smtp_user": (row.smtp_user or "").strip(),
                            "smtp_password": (row.smtp_password or "").strip(),
                            "smtp_from_email": (row.smtp_from_email or "").strip() or (row.smtp_user or "").strip() or "noreply@dpssoftware.local",
                            "smtp_use_tls": bool(row.smtp_use_tls),
                            "frontend_base_url": (row.frontend_base_url or "").strip() or settings.FRONTEND_BASE_URL,
                        }
                    if provider == "NONE":
                        return {
                            "source": "db",
                            "provider": "NONE",
                            "smtp_host": "",
                            "smtp_port": int(row.smtp_port or 587),
                            "smtp_user": "",
                            "smtp_password": "",
                            "smtp_from_email": (row.smtp_from_email or "").strip() or "noreply@dpssoftware.local",
                            "smtp_use_tls": bool(row.smtp_use_tls),
                            "frontend_base_url": (row.frontend_base_url or "").strip() or settings.FRONTEND_BASE_URL,
                        }
        except Exception as e:
            logger.debug(f"Falling back to .env email settings (DB read skipped): {e}")

        # Fallback to .env configuration
        env_host = (settings.SMTP_HOST or "").strip()
        if env_host:
            provider = "SMTP"
        elif settings.SMTP_USE_ETHEREAL:
            provider = "ETHEREAL"
        else:
            provider = "NONE"
        return {
            "source": "env",
            "provider": provider,
            "smtp_host": env_host,
            "smtp_port": int(settings.SMTP_PORT or 587),
            "smtp_user": (settings.SMTP_USER or "").strip(),
            "smtp_password": (settings.SMTP_PASSWORD or "").strip(),
            "smtp_from_email": self.get_from_address(),
            "smtp_use_tls": bool(settings.SMTP_USE_TLS),
            "frontend_base_url": settings.FRONTEND_BASE_URL,
        }

    def _send_sync(
        self,
        to_email: str,
        subject: str,
        text_body: str,
        html_body: Optional[str] = None,
        force_ethereal: bool = False,
        runtime_cfg: Optional[Dict[str, object]] = None,
    ) -> Tuple[bool, Optional[str]]:
        recipient = (to_email or "").strip()
        if not recipient or "@" not in recipient:
            return False, "Invalid recipient email address."

        cfg = runtime_cfg or {}
        provider = str(cfg.get("provider") or ("SMTP" if (settings.SMTP_HOST or "").strip() else ("ETHEREAL" if settings.SMTP_USE_ETHEREAL else "NONE"))).upper()

        use_ethereal = force_ethereal or provider == "ETHEREAL"
        if use_ethereal:
            acct, acct_err = self._get_or_create_ethereal_account()
            if not acct:
                return False, acct_err
            ok, err = self._send_with_creds(
                to_email=recipient,
                subject=subject,
                text_body=text_body,
                html_body=html_body,
                host=acct["host"],
                port=int(acct["port"]),
                user=acct["user"],
                password=acct["pass"],
                from_email=acct["user"],
                use_tls=True,
            )
            if ok:
                logger.info(f"[ETHEREAL INBOX] View email at {acct['web']} (login: {acct['user']})")
            return ok, err

        host = str(cfg.get("smtp_host") or "").strip()
        if provider != "SMTP" or not host:
            logger.info(
                f"[SIMULATED EMAIL] To: {recipient} | Subject: {subject}\n{text_body}"
            )
            return False, "Email provider is not configured. Open Super Admin → Email Settings to select SMTP or Ethereal (Free Test Inbox)."

        return self._send_with_creds(
            to_email=recipient,
            subject=subject,
            text_body=text_body,
            html_body=html_body,
            host=host,
            port=int(cfg.get("smtp_port") or 587),
            user=str(cfg.get("smtp_user") or "").strip(),
            password=str(cfg.get("smtp_password") or "").strip(),
            from_email=str(cfg.get("smtp_from_email") or self.get_from_address()).strip(),
            use_tls=bool(cfg.get("smtp_use_tls", True)),
        )

    async def send_email(
        self,
        to_email: str,
        subject: str,
        text_body: str,
        html_body: Optional[str] = None,
        force_ethereal: bool = False,
    ) -> Tuple[bool, Optional[str]]:
        runtime_cfg = await self._load_runtime_config()
        return await asyncio.to_thread(
            self._send_sync, to_email, subject, text_body, html_body, force_ethereal, runtime_cfg
        )

    async def send_test_email(self, to_email: str, use_ethereal: bool = False) -> Tuple[bool, Optional[str]]:
        subject = "DPS Software Solutions — SMTP Test Email"
        text_body = (
            "Hello,\n\n"
            "Your SMTP email configuration is working properly.\n"
            "Clinic onboarding, password reset, and enquiry emails are ready to send.\n"
        )
        body_html = """
        <h2 style="margin:0 0 12px;font-size:18px;color:#0f172a;">SMTP Test Successful</h2>
        <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#334155;">
          Your SMTP email configuration is working properly. Clinic onboarding, password reset,
          subscription, and enquiry emails are ready to deliver.
        </p>
        """
        return await self.send_email(
            to_email,
            subject,
            text_body,
            _wrap_html_template(subject, body_html),
            force_ethereal=use_ethereal,
        )

    async def send_clinic_onboarding_email(
        self,
        to_email: str,
        clinic_name: str,
        owner_name: str,
        username: str,
        temp_password: Optional[str],
        login_url: Optional[str] = None,
        plan_name: str = "TRIAL",
        trial_days: Optional[int] = None,
    ) -> Tuple[bool, Optional[str]]:
        safe_login_url = login_url or f"{settings.FRONTEND_BASE_URL.rstrip('/')}/login"
        plan_label = f"{plan_name} ({trial_days} days)" if trial_days else plan_name
        pwd_text = f"Temporary Password: {temp_password}\n" if temp_password else ""
        pwd_html = (
            f'<tr><td style="padding:6px 0;color:#64748b;font-size:13px;">Temporary Password</td>'
            f'<td style="padding:6px 0;font-family:monospace;font-weight:700;color:#0f172a;font-size:13px;">{html.escape(temp_password)}</td></tr>'
            if temp_password
            else ""
        )

        subject = f"Welcome to DPS Software Solutions — {clinic_name} is Ready"
        text_body = (
            f"Hello {owner_name},\n\n"
            f"Welcome! Your clinic workspace '{clinic_name}' has been provisioned on DPS Software Solutions.\n\n"
            f"Plan: {plan_label}\n"
            f"Username: {username}\n"
            f"{pwd_text}"
            f"Login URL: {safe_login_url}\n\n"
            f"For security, please change your password after your first login.\n"
        )
        body_html = f"""
        <h2 style="margin:0 0 10px;font-size:18px;color:#0f172a;">Welcome, {html.escape(owner_name)}!</h2>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
          Your clinic workspace <strong>{html.escape(clinic_name)}</strong> has been provisioned and is ready to use.
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;margin-bottom:20px;">
          <tr>
            <td style="padding:6px 0;color:#64748b;font-size:13px;">Plan</td>
            <td style="padding:6px 0;font-weight:700;color:#312e81;font-size:13px;">{html.escape(plan_label)}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#64748b;font-size:13px;">Username</td>
            <td style="padding:6px 0;font-family:monospace;font-weight:700;color:#0f172a;font-size:13px;">{html.escape(username)}</td>
          </tr>
          {pwd_html}
        </table>
        <a href="{html.escape(safe_login_url)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:11px 22px;border-radius:10px;">
          Sign In to Your Clinic Portal
        </a>
        <p style="margin:18px 0 0;font-size:12px;color:#64748b;">
          For security, please update your password after your first sign-in.
        </p>
        """
        return await self.send_email(to_email, subject, text_body, _wrap_html_template(subject, body_html))

    async def send_password_reset_email(
        self,
        to_email: str,
        full_name: str,
        reset_url: str,
    ) -> Tuple[bool, Optional[str]]:
        subject = "DPS Software Solutions — Password Reset Request"
        text_body = (
            f"Hello {full_name},\n\n"
            f"Use the link below to reset your password (valid for 15 minutes):\n{reset_url}\n\n"
            f"If you did not request this, you can safely ignore this email.\n"
        )
        body_html = f"""
        <h2 style="margin:0 0 10px;font-size:18px;color:#0f172a;">Reset Your Password</h2>
        <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#334155;">
          Hello <strong>{html.escape(full_name)}</strong>, click the button below to choose a new password.
          This link is valid for <strong>15 minutes</strong>.
        </p>
        <a href="{html.escape(reset_url)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:11px 22px;border-radius:10px;">
          Reset Password
        </a>
        <p style="margin:16px 0 0;font-size:12px;color:#64748b;word-break:break-all;">
          Or paste this link into your browser: {html.escape(reset_url)}
        </p>
        """
        return await self.send_email(to_email, subject, text_body, _wrap_html_template(subject, body_html))

    async def send_password_changed_email(
        self,
        to_email: str,
        full_name: str,
    ) -> Tuple[bool, Optional[str]]:
        subject = "DPS Software Solutions — Your Password Was Changed"
        text_body = (
            f"Hello {full_name},\n\n"
            f"This is a confirmation that your account password was just updated.\n"
            f"If you did not make this change, please contact your administrator immediately.\n"
        )
        body_html = f"""
        <h2 style="margin:0 0 10px;font-size:18px;color:#0f172a;">Password Updated</h2>
        <p style="margin:0;font-size:14px;line-height:1.6;color:#334155;">
          Hello <strong>{html.escape(full_name)}</strong>, your account password was just changed.
          If you did not perform this action, please contact your administrator immediately.
        </p>
        """
        return await self.send_email(to_email, subject, text_body, _wrap_html_template(subject, body_html))

    async def send_enquiry_acknowledgement_email(
        self,
        to_email: str,
        full_name: str,
        clinic_name: Optional[str] = None,
    ) -> Tuple[bool, Optional[str]]:
        clinic_line = f" for <strong>{html.escape(clinic_name)}</strong>" if clinic_name else ""
        subject = "Thank You for Contacting DPS Software Solutions"
        text_body = (
            f"Hello {full_name},\n\n"
            f"Thank you for reaching out to DPS Software Solutions"
            f"{f' regarding {clinic_name}' if clinic_name else ''}. "
            f"Our team has received your enquiry and will get back to you shortly.\n"
        )
        body_html = f"""
        <h2 style="margin:0 0 10px;font-size:18px;color:#0f172a;">We Received Your Enquiry</h2>
        <p style="margin:0;font-size:14px;line-height:1.6;color:#334155;">
          Hello <strong>{html.escape(full_name)}</strong>, thank you for contacting us{clinic_line}.
          Our team will review your request and respond shortly.
        </p>
        """
        return await self.send_email(to_email, subject, text_body, _wrap_html_template(subject, body_html))

    async def send_enquiry_admin_alert_email(
        self,
        admin_email: str,
        full_name: str,
        clinic_name: Optional[str],
        email: str,
        phone: str,
        message: str,
    ) -> Tuple[bool, Optional[str]]:
        subject = f"New Sales Enquiry — {clinic_name or full_name}"
        text_body = (
            f"New enquiry submitted:\n"
            f"Name: {full_name}\n"
            f"Clinic: {clinic_name or '-'}\n"
            f"Email: {email}\n"
            f"Phone: {phone}\n\n"
            f"Message:\n{message}\n"
        )
        body_html = f"""
        <h2 style="margin:0 0 12px;font-size:18px;color:#0f172a;">New Public Enquiry</h2>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;color:#334155;margin-bottom:14px;">
          <tr><td style="padding:4px 0;color:#64748b;width:90px;">Name</td><td style="padding:4px 0;font-weight:700;">{html.escape(full_name)}</td></tr>
          <tr><td style="padding:4px 0;color:#64748b;">Clinic</td><td style="padding:4px 0;">{html.escape(clinic_name or '-')}</td></tr>
          <tr><td style="padding:4px 0;color:#64748b;">Email</td><td style="padding:4px 0;">{html.escape(email)}</td></tr>
          <tr><td style="padding:4px 0;color:#64748b;">Phone</td><td style="padding:4px 0;">{html.escape(phone)}</td></tr>
        </table>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;font-size:13px;color:#0f172a;">
          {html.escape(message)}
        </div>
        """
        return await self.send_email(admin_email, subject, text_body, _wrap_html_template(subject, body_html))

    async def send_subscription_updated_email(
        self,
        to_email: str,
        clinic_name: str,
        plan: str,
        status: str,
        end_date: Optional[str] = None,
        amount: Optional[int] = None,
        invoice_number: Optional[str] = None,
    ) -> Tuple[bool, Optional[str]]:
        subject = f"Subscription Update — {clinic_name} ({plan})"
        extra = ""
        if end_date:
            extra += f"Valid Until: {end_date}\n"
        if amount is not None:
            extra += f"Amount: INR {amount}\n"
        if invoice_number:
            extra += f"Invoice: {invoice_number}\n"
        text_body = (
            f"Hello,\n\n"
            f"The subscription for '{clinic_name}' has been updated.\n"
            f"Plan: {plan}\n"
            f"Status: {status}\n"
            f"{extra}"
        )
        rows = f"""
          <tr><td style="padding:5px 0;color:#64748b;">Plan</td><td style="padding:5px 0;font-weight:700;">{html.escape(plan)}</td></tr>
          <tr><td style="padding:5px 0;color:#64748b;">Status</td><td style="padding:5px 0;font-weight:700;">{html.escape(status)}</td></tr>
        """
        if end_date:
            rows += f'<tr><td style="padding:5px 0;color:#64748b;">Valid Until</td><td style="padding:5px 0;">{html.escape(end_date)}</td></tr>'
        if amount is not None:
            rows += f'<tr><td style="padding:5px 0;color:#64748b;">Amount</td><td style="padding:5px 0;">INR {amount}</td></tr>'
        if invoice_number:
            rows += f'<tr><td style="padding:5px 0;color:#64748b;">Invoice</td><td style="padding:5px 0;font-family:monospace;">{html.escape(invoice_number)}</td></tr>'
        body_html = f"""
        <h2 style="margin:0 0 10px;font-size:18px;color:#0f172a;">Subscription Updated</h2>
        <p style="margin:0 0 14px;font-size:14px;color:#334155;">
          The subscription for <strong>{html.escape(clinic_name)}</strong> has been updated:
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px 16px;font-size:13px;">
          {rows}
        </table>
        """
        return await self.send_email(to_email, subject, text_body, _wrap_html_template(subject, body_html))


email_service = EmailService()
