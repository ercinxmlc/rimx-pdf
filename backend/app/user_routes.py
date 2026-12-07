from __future__ import annotations

import asyncio
import base64
import csv
import hashlib
import hmac
import io
import json
import os
import re
import secrets
import smtplib
import ssl
import struct
import time
import uuid
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field

from .admin_routes import require_admin
from .config import settings
from .database import get_db, send_telegram_alert, utc_now_iso

router = APIRouter(tags=["Auth & Users"])


def _get_app_setting(key: str) -> Optional[str]:
    with get_db() as conn:
        row = conn.execute("SELECT value FROM app_settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else None


def _set_app_setting(key: str, value: str) -> None:
    with get_db() as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

DEFAULT_PLAN_SETTINGS: Dict[str, Any] = {
    "free_daily_limit": 20,
    "free_max_mb": 25,
    "pro_max_mb": 150,
    "enterprise_max_mb": 500,
    "enforce_quota": False,
    "pro_only_tools": [],
    "pro_price_label": "৳299 / month",
    "upgrade_instructions": "Send payment to any enabled account below and paste your Transaction ID for instant admin approval.",
    "payment_methods": {
        "bkash": {"enabled": True, "number": "", "type": "Personal"},
        "nagad": {"enabled": True, "number": "", "type": "Personal"},
        "rocket": {"enabled": False, "number": "", "type": "Personal"},
        "bank": {"enabled": False, "details": ""},
        "gateway_url": "",
    },
}


def get_plan_settings() -> Dict[str, Any]:
    raw = _get_app_setting("plan_settings")
    merged = dict(DEFAULT_PLAN_SETTINGS)
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                merged.update(data)
        except Exception:
            pass
    merged["free_daily_limit"] = max(1, int(merged.get("free_daily_limit") or 20))
    merged["free_max_mb"] = max(1, int(merged.get("free_max_mb") or 25))
    merged["pro_max_mb"] = max(1, int(merged.get("pro_max_mb") or 150))
    merged["enterprise_max_mb"] = max(1, int(merged.get("enterprise_max_mb") or 500))
    merged["enforce_quota"] = bool(merged.get("enforce_quota", False))
    if not isinstance(merged.get("pro_only_tools"), list):
        merged["pro_only_tools"] = []
    if not isinstance(merged.get("payment_methods"), dict):
        merged["payment_methods"] = dict(DEFAULT_PLAN_SETTINGS["payment_methods"])
    return merged


class RegisterRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    email: str = Field(..., min_length=5, max_length=120)
    password: str = Field(..., min_length=8, max_length=128)
    ref: Optional[str] = Field(default=None, max_length=40)
    website: Optional[str] = Field(default=None, max_length=120)  # Anti-bot honeypot
    turnstile_token: Optional[str] = Field(default=None, max_length=2048)


class LoginRequest(BaseModel):
    email: str
    password: str
    totp_code: Optional[str] = Field(default=None, max_length=12)
    remember_me: bool = True
    turnstile_token: Optional[str] = Field(default=None, max_length=2048)


class LoginOtpRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)


class LoginOtpVerifyRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)
    otp: str = Field(..., min_length=6, max_length=10)
    remember_me: bool = True


class TotpEnableRequest(BaseModel):
    code: str = Field(..., min_length=6, max_length=10)


class TotpDisableRequest(BaseModel):
    password: str = Field(..., min_length=1, max_length=128)


class ProfileUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=80)
    login_alert_enabled: Optional[bool] = None


class DeleteAccountRequest(BaseModel):
    password: Optional[str] = Field(default=None, max_length=128)
    confirm_text: str = Field(default="", max_length=20)


class AdminTurnstileRequest(BaseModel):
    enabled: bool = False
    site_key: str = Field(default="", max_length=200)
    secret_key: Optional[str] = Field(default=None, max_length=200)


class ChangePasswordRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=8, max_length=128)


class VerifyEmailRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)
    otp: str = Field(..., min_length=6, max_length=10)


class ResendOtpRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)


class ForgotPasswordRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)


class ResetPasswordRequest(BaseModel):
    email: str = Field(..., min_length=5, max_length=120)
    otp: str = Field(..., min_length=6, max_length=10)
    new_password: str = Field(..., min_length=8, max_length=128)


class AdminSmtpUpdateRequest(BaseModel):
    enabled: bool = False
    host: str = Field(default="smtp.gmail.com", max_length=150)
    port: int = Field(default=587, ge=1, le=65535)
    username: str = Field(default="", max_length=150)
    password: Optional[str] = Field(default=None, max_length=200)
    from_name: str = Field(default="RimX PDF Suite", max_length=100)
    use_tls: bool = True


class AdminSmtpTestRequest(BaseModel):
    to_email: str = Field(..., min_length=5, max_length=120)


class GoogleAuthRequest(BaseModel):
    credential: str = Field(..., min_length=20, max_length=4096)
    ref: Optional[str] = Field(default=None, max_length=40)


class AdminGoogleAuthRequest(BaseModel):
    enabled: bool = False
    client_id: str = Field(default="", max_length=250)


class AdminCreateUserRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=80)
    email: str = Field(..., min_length=5, max_length=120)
    password: str = Field(..., min_length=6, max_length=128)
    plan: str = Field(default="free")
    duration_days: int = Field(default=0, ge=0, le=3650)
    custom_daily_limit: Optional[int] = Field(default=None, ge=1, le=100000)


class AdminPlanUpdateRequest(BaseModel):
    plan: str = Field(default="free")
    duration_days: Optional[int] = Field(default=None, ge=0, le=3650)
    custom_daily_limit: Optional[int] = Field(default=None, ge=0, le=100000)


class AdminStatusUpdateRequest(BaseModel):
    status: str = Field(..., pattern="^(active|suspended)$")


class AdminPasswordResetRequest(BaseModel):
    password: str = Field(..., min_length=6, max_length=128)


class UpgradeRequestBody(BaseModel):
    requested_plan: str = Field(default="pro")
    payment_method: str = Field(default="bKash", max_length=40)
    tx_id: str = Field(..., min_length=3, max_length=100)
    note: str = Field(default="", max_length=300)
    amount: str = Field(default="", max_length=40)
    duration_days: int = Field(default=30, ge=0, le=3650)
    sender_number: str = Field(default="", max_length=40)


def _hash_password(password: str, salt: bytes | None = None) -> str:
    salt = salt or os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return f"{base64.b64encode(salt).decode()}:{base64.b64encode(dk).decode()}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        salt_b64, dk_b64 = stored.split(":", 1)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_dec(data: str) -> bytes:
    return base64.urlsafe_b64decode(data + "=" * (-len(data) % 4))


def _user_signing_key() -> bytes:
    return hashlib.sha256((settings.ADMIN_SECRET_KEY + "::rimx_user_v2").encode("utf-8")).digest()


_EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$")
_DISPOSABLE_DOMAINS = {
    "tempmail.com", "temp-mail.org", "mailinator.com", "guerrillamail.com",
    "10minutemail.com", "yopmail.com", "sharklasers.com", "trashmail.com",
    "dispostable.com", "fakeinbox.com", "throwawaymail.com", "getnada.com",
    "maildrop.cc", "mohmal.com", "minutemail.com", "guerrillamailblock.com",
}
_WEAK_PASSWORDS = {
    "12345678", "123456789", "1234567890", "password", "password1",
    "password123", "qwerty123", "admin123", "11111111", "00000000", "abc12345",
}

_USER_LOGIN_FAILS: Dict[str, List[float]] = {}
_USER_SIGNUP_HITS: Dict[str, List[float]] = {}
_USER_OTP_FAILS: Dict[str, List[float]] = {}
_USER_OTP_RESEND_LAST: Dict[str, float] = {}
_USER_FORGOT_HITS: Dict[str, List[float]] = {}
_USER_LOGIN_MAX_ATTEMPTS = 5
_USER_LOGIN_LOCKOUT_SEC = 900  # 15 minutes
_USER_SIGNUP_MAX_PER_HOUR = 5
_USER_SIGNUP_WINDOW_SEC = 3600  # 1 hour

DEFAULT_SMTP_CONFIG: Dict[str, Any] = {
    "enabled": False,
    "host": "smtp.gmail.com",
    "port": 587,
    "username": "",
    "password": "",
    "from_name": "RimX PDF Suite",
    "use_tls": True,
}


def get_smtp_config() -> Dict[str, Any]:
    raw = _get_app_setting("smtp_config")
    cfg = dict(DEFAULT_SMTP_CONFIG)
    if raw:
        try:
            data = json.loads(raw)
            if isinstance(data, dict):
                cfg.update(data)
        except Exception:
            pass
    cfg["enabled"] = bool(cfg.get("enabled", False))
    cfg["host"] = str(cfg.get("host") or "smtp.gmail.com").strip()
    cfg["port"] = int(cfg.get("port") or 587)
    cfg["username"] = str(cfg.get("username") or "").strip()
    cfg["password"] = str(cfg.get("password") or "")
    cfg["from_name"] = str(cfg.get("from_name") or "RimX PDF Suite").strip()
    cfg["use_tls"] = bool(cfg.get("use_tls", True))
    return cfg


def _generate_otp() -> str:
    return f"{secrets.randbelow(900000) + 100000}"


def _hash_otp(otp: str) -> str:
    return hashlib.sha256((otp.strip() + "::rimx_otp_v1").encode("utf-8")).hexdigest()


def _send_smtp_email(to_email: str, subject: str, html_body: str, text_body: str, cfg: Optional[Dict[str, Any]] = None) -> None:
    c = cfg or get_smtp_config()
    if not c.get("host") or not c.get("username") or not c.get("password"):
        raise RuntimeError("SMTP email settings are not configured.")
    pw = c["password"].replace(" ", "") if "gmail" in c["host"].lower() else c["password"]
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = f"{c['from_name']} <{c['username']}>"
    msg["To"] = to_email
    msg.set_content(text_body)
    msg.add_alternative(html_body, subtype="html")

    port = int(c["port"])
    ctx = ssl.create_default_context()
    if port == 465:
        with smtplib.SMTP_SSL(c["host"], port, timeout=15, context=ctx) as server:
            server.login(c["username"], pw)
            server.send_message(msg)
    else:
        with smtplib.SMTP(c["host"], port, timeout=15) as server:
            server.ehlo()
            if c.get("use_tls", True):
                server.starttls(context=ctx)
                server.ehlo()
            server.login(c["username"], pw)
            server.send_message(msg)


def _otp_email_templates(name: str, otp: str, purpose: str) -> tuple[str, str, str]:
    safe_name = (name or "there").replace("<", "").replace(">", "")
    if purpose == "reset":
        subject = f"{otp} — Reset your RimX PDF password"
        headline = "Reset your password"
        intro = "Use the 6-digit code below to reset your RimX PDF Suite password. It expires in 10 minutes."
    else:
        subject = f"{otp} — Verify your RimX PDF account"
        headline = "Verify your email address"
        intro = "Welcome to RimX PDF Suite! Enter the 6-digit verification code below to activate your account (valid for 10 minutes)."
    text_body = f"Hi {safe_name},\n\n{intro}\n\nYour code: {otp}\n\nIf you didn't request this, you can safely ignore this email."
    html_body = f"""
    <div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#f8fafc;border-radius:16px;border:1px solid #e2e8f0;">
      <div style="font-weight:800;font-size:18px;color:#4f46e5;margin-bottom:12px;">RimX PDF Suite</div>
      <h2 style="margin:0 0 8px;color:#0f172a;font-size:20px;">{headline}</h2>
      <p style="margin:0 0 20px;color:#475569;font-size:14px;line-height:1.6;">Hi {safe_name},<br>{intro}</p>
      <div style="background:#ffffff;border:2px dashed #6366f1;border-radius:12px;padding:18px;text-align:center;font-size:32px;font-weight:800;letter-spacing:8px;color:#1e1b4b;">{otp}</div>
      <p style="margin:18px 0 0;color:#94a3b8;font-size:12px;">If you did not request this code, simply ignore this email.</p>
    </div>
    """
    return subject, html_body, text_body


def _auth_client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "127.0.0.1"


def _validate_user_email(email: str) -> str:
    cleaned = email.strip().lower()
    if not _EMAIL_RE.match(cleaned):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    domain = cleaned.rsplit("@", 1)[1]
    if domain in _DISPOSABLE_DOMAINS:
        raise HTTPException(status_code=400, detail="Disposable/temporary email addresses are not allowed.")
    return cleaned


def _validate_strong_password(password: str) -> None:
    if len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long.")
    if password.lower() in _WEAK_PASSWORDS:
        raise HTTPException(status_code=400, detail="This password is too common. Please choose a stronger password.")
    if not re.search(r"[A-Za-z]", password) or not re.search(r"\d", password):
        raise HTTPException(status_code=400, detail="Password must include at least one letter and one number.")


def _generate_totp_secret() -> str:
    return base64.b32encode(os.urandom(20)).decode("ascii").rstrip("=")


def _totp_code(secret_b32: str, counter: int) -> str:
    pad = "=" * (-len(secret_b32) % 8)
    key = base64.b32decode(secret_b32.upper() + pad, casefold=True)
    msg = struct.pack(">Q", counter)
    digest = hmac.new(key, msg, hashlib.sha1).digest()
    off = digest[-1] & 0x0F
    code_int = (struct.unpack(">I", digest[off : off + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code_int:06d}"


def _verify_totp(secret_b32: str, code: str) -> bool:
    cleaned = re.sub(r"\s+", "", code or "")
    if not cleaned.isdigit() or len(cleaned) != 6 or not secret_b32:
        return False
    now_step = int(time.time()) // 30
    for step in (now_step - 1, now_step, now_step + 1):
        if hmac.compare_digest(_totp_code(secret_b32, step), cleaned):
            return True
    return False


def _make_qr_data_url(data: str) -> str:
    try:
        import qrcode
        qr = qrcode.QRCode(version=1, box_size=5, border=2)
        qr.add_data(data)
        qr.make(fit=True)
        img = qr.make_image(fill_color="black", back_color="white")
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    except Exception:
        return ""


def get_turnstile_config() -> Dict[str, Any]:
    raw = _get_app_setting("turnstile_config")
    cfg = {"enabled": False, "site_key": "", "secret_key": ""}
    if raw:
        try:
            d = json.loads(raw)
            if isinstance(d, dict):
                cfg["enabled"] = bool(d.get("enabled", False))
                cfg["site_key"] = str(d.get("site_key") or "").strip()
                cfg["secret_key"] = str(d.get("secret_key") or "").strip()
        except Exception:
            pass
    return cfg


def _verify_turnstile_token(token: str, ip: str, secret_key: str) -> bool:
    import urllib.parse
    import urllib.request

    data = urllib.parse.urlencode({"secret": secret_key, "response": token, "remoteip": ip}).encode("utf-8")
    req = urllib.request.Request(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        data=data,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=8) as resp:
        res = json.loads(resp.read().decode("utf-8"))
    return bool(res.get("success"))


async def _enforce_turnstile_if_enabled(token: Optional[str], ip: str) -> None:
    cfg = get_turnstile_config()
    if not (cfg["enabled"] and cfg["site_key"] and cfg["secret_key"]):
        return
    if not token or not token.strip():
        raise HTTPException(status_code=400, detail="Please complete the security verification check.")
    ok = await asyncio.to_thread(_verify_turnstile_token, token.strip(), ip, cfg["secret_key"])
    if not ok:
        raise HTTPException(status_code=400, detail="Human verification failed. Please refresh and try again.")


def _record_login_and_alert(user_id: str, email: str, name: str, alert_enabled: bool, request: Request) -> None:
    ip = _auth_client_ip(request)
    ua = (request.headers.get("user-agent") or "Unknown browser")[:140]
    now_iso = utc_now_iso()
    try:
        with get_db() as conn:
            conn.execute(
                "UPDATE users SET last_login_at = ?, last_login_ip = ?, last_login_ua = ? WHERE id = ?",
                (now_iso, ip, ua, user_id),
            )
    except Exception:
        pass
    if alert_enabled:
        smtp_cfg = get_smtp_config()
        if smtp_cfg.get("username") and smtp_cfg.get("password"):
            safe_name = (name or "there").replace("<", "").replace(">", "")
            subj = "New sign-in to your RimX PDF account"
            text_b = f"Hi {safe_name},\n\nA new sign-in was detected on your RimX PDF Suite account.\nTime (UTC): {now_iso[:19].replace('T',' ')}\nIP: {ip}\nDevice: {ua}\n\nIf this wasn't you, change your password and click 'Logout All Devices' immediately."
            html_b = f"""
            <div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#f8fafc;border-radius:16px;border:1px solid #e2e8f0;">
              <div style="font-weight:800;font-size:18px;color:#4f46e5;margin-bottom:10px;">RimX PDF Suite Security</div>
              <h2 style="margin:0 0 8px;color:#0f172a;font-size:18px;">New sign-in detected</h2>
              <p style="margin:0 0 14px;color:#475569;font-size:13px;">Hi {safe_name}, your account was just accessed:</p>
              <div style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px;font-size:12px;color:#334155;line-height:1.7;">
                <div><strong>Time (UTC):</strong> {now_iso[:19].replace('T',' ')}</div>
                <div><strong>IP Address:</strong> {ip}</div>
                <div><strong>Browser:</strong> {ua}</div>
              </div>
              <p style="margin:14px 0 0;color:#64748b;font-size:12px;">If this wasn't you, open your Account settings to change your password and click <strong>Logout All Devices</strong>.</p>
            </div>
            """
            try:
                asyncio.create_task(asyncio.to_thread(_send_smtp_email, email, subj, html_b, text_b, smtp_cfg))
            except Exception:
                pass


def create_user_token(user_id: str, email: str, token_version: int = 1, remember_me: bool = True) -> str:
    ttl_days = 30 if remember_me else 1
    payload = {"uid": user_id, "email": email, "tv": int(token_version or 1), "exp": int(time.time()) + ttl_days * 86400}
    p_b64 = _b64url(json.dumps(payload, separators=(",", ":")).encode())
    sig = hmac.new(_user_signing_key(), p_b64.encode(), hashlib.sha256).digest()
    return f"{p_b64}.{_b64url(sig)}"


def verify_user_token(token: str) -> Dict[str, Any]:
    try:
        p_b64, s_b64 = token.split(".", 1)
        expected = hmac.new(_user_signing_key(), p_b64.encode(), hashlib.sha256).digest()
        if not hmac.compare_digest(expected, _b64url_dec(s_b64)):
            raise ValueError("bad sig")
        payload = json.loads(_b64url_dec(p_b64).decode())
        if payload.get("exp", 0) < int(time.time()):
            raise ValueError("expired")
        return payload
    except Exception:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid or expired session.")


def _today_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _check_auto_downgrade(conn, row) -> Any:
    """If a paid plan has expired, automatically downgrade to free."""
    plan = row["plan"]
    expires_at = row["plan_expires_at"] if "plan_expires_at" in row.keys() else None
    if plan != "free" and expires_at:
        try:
            exp_dt = datetime.fromisoformat(expires_at)
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
            if exp_dt < datetime.now(timezone.utc):
                conn.execute(
                    "UPDATE users SET plan = 'free', plan_expires_at = NULL WHERE id = ?",
                    (row["id"],),
                )
                row = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
        except Exception:
            pass
    return row


def _format_user(row, plan_cfg: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    cfg = plan_cfg or get_plan_settings()
    keys = set(row.keys())
    plan = row["plan"]
    user_status = row["status"] if "status" in keys and row["status"] else "active"
    expires_at = row["plan_expires_at"] if "plan_expires_at" in keys else None
    custom_limit = row["custom_daily_limit"] if "custom_daily_limit" in keys else None
    today = _today_str()
    used = row["daily_used"] if row["daily_reset_date"] == today else 0

    if custom_limit is not None and custom_limit > 0:
        daily_limit: Optional[int] = int(custom_limit)
    elif plan in {"pro", "enterprise"}:
        daily_limit = None
    else:
        daily_limit = int(cfg["free_daily_limit"])

    max_mb = (
        cfg["enterprise_max_mb"]
        if plan == "enterprise"
        else cfg["pro_max_mb"]
        if plan == "pro"
        else cfg["free_max_mb"]
    )

    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "plan": plan,
        "status": user_status,
        "plan_expires_at": expires_at,
        "custom_daily_limit": custom_limit,
        "daily_used": used,
        "daily_limit": daily_limit,
        "max_file_size_mb": max_mb,
        "referral_code": (row["referral_code"] if "referral_code" in keys and row["referral_code"] else f"RIMX-{row['id'][:6].upper()}"),
        "referred_by": row["referred_by"] if "referred_by" in keys else None,
        "referral_count": int(row["referral_count"]) if "referral_count" in keys and row["referral_count"] is not None else 0,
        "totp_enabled": bool(row["totp_enabled"]) if "totp_enabled" in keys and row["totp_enabled"] is not None else False,
        "login_alert_enabled": bool(row["login_alert_enabled"]) if "login_alert_enabled" in keys and row["login_alert_enabled"] is not None else True,
        "last_login_at": row["last_login_at"] if "last_login_at" in keys else None,
        "last_login_ip": row["last_login_ip"] if "last_login_ip" in keys else None,
        "created_at": row["created_at"],
    }


def require_user(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Sign in required.")
    payload = verify_user_token(authorization.split(" ", 1)[1].strip())
    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (payload["uid"],)).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="User not found.")
        row_tv = int(row["token_version"] or 1) if "token_version" in row.keys() else 1
        if int(payload.get("tv", 1)) != row_tv:
            raise HTTPException(status_code=401, detail="Session was logged out. Please sign in again.")
        row = _check_auto_downgrade(conn, row)
    formatted = _format_user(row)
    if formatted["status"] == "suspended":
        raise HTTPException(status_code=403, detail="Your account has been suspended by the administrator.")
    return formatted


# ---------------- Public / User Endpoints ---------------- #


@router.get("/api/plan-settings")
async def public_plan_settings() -> Dict[str, Any]:
    return get_plan_settings()


@router.post("/api/auth/register")
async def register_user(body: RegisterRequest, request: Request) -> Dict[str, Any]:
    # 1. Anti-bot honeypot & optional Cloudflare Turnstile check
    if body.website and body.website.strip():
        raise HTTPException(status_code=400, detail="Registration blocked.")

    # 2. Per-IP signup rate limit (max 5 accounts/hour)
    ip = _auth_client_ip(request)
    await _enforce_turnstile_if_enabled(body.turnstile_token, ip)
    now = time.time()
    hits = [t for t in _USER_SIGNUP_HITS.get(ip, []) if now - t < _USER_SIGNUP_WINDOW_SEC]
    if len(hits) >= _USER_SIGNUP_MAX_PER_HOUR:
        raise HTTPException(
            status_code=429,
            detail="Too many accounts created from this IP. Please try again later.",
        )

    # 3. Email & strong password validation
    email = _validate_user_email(body.email)
    _validate_strong_password(body.password)

    uid = uuid.uuid4().hex[:12]
    ref_code = f"RIMX-{uid[:6].upper()}"
    pw_hash = _hash_password(body.password)
    today = _today_str()
    incoming_ref = (body.ref or "").strip().upper()
    smtp_cfg = get_smtp_config()
    need_verify = bool(smtp_cfg["enabled"] and smtp_cfg["username"] and smtp_cfg["password"])
    otp_plain = _generate_otp() if need_verify else None
    otp_hash = _hash_otp(otp_plain) if otp_plain else None
    otp_exp = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat() if need_verify else None

    with get_db() as conn:
        existing = conn.execute("SELECT id, email_verified FROM users WHERE email = ?", (email,)).fetchone()
        if existing:
            if "email_verified" in existing.keys() and int(existing["email_verified"] or 0) == 0 and need_verify:
                # Re-send OTP for unverified existing signup instead of blocking them forever
                conn.execute(
                    "UPDATE users SET name = ?, password_hash = ?, otp_code = ?, otp_expires_at = ?, otp_purpose = 'verify' WHERE id = ?",
                    (body.name.strip(), pw_hash, otp_hash, otp_exp, existing["id"]),
                )
                uid = existing["id"]
                reusing_unverified = True
            else:
                raise HTTPException(status_code=409, detail="An account with this email already exists.")
        else:
            reusing_unverified = False

        if not reusing_unverified:
            referrer_row = None
            if incoming_ref:
                referrer_row = conn.execute(
                    "SELECT * FROM users WHERE UPPER(referral_code) = ?", (incoming_ref,)
                ).fetchone()

            conn.execute(
                """
                INSERT INTO users (id, email, name, password_hash, plan, status, referral_code, referred_by, referral_count, email_verified, otp_code, otp_expires_at, otp_purpose, daily_used, daily_reset_date, created_at)
                VALUES (?, ?, ?, ?, 'free', 'active', ?, ?, 0, ?, ?, ?, ?, 0, ?, ?)
                """,
                (
                    uid, email, body.name.strip(), pw_hash, ref_code,
                    incoming_ref if referrer_row else None,
                    0 if need_verify else 1,
                    otp_hash, otp_exp, "verify" if need_verify else None,
                    today, utc_now_iso(),
                ),
            )
            if referrer_row:
                conn.execute(
                    "UPDATE users SET referral_count = COALESCE(referral_count, 0) + 1 WHERE id = ?",
                    (referrer_row["id"],),
                )
                try:
                    gc_raw = _get_app_setting("growth_config")
                    bonus_days = int(json.loads(gc_raw).get("referral_bonus_days", 7)) if gc_raw else 7
                except Exception:
                    bonus_days = 7
                if bonus_days > 0:
                    base_dt = datetime.now(timezone.utc)
                    if referrer_row["plan_expires_at"]:
                        try:
                            cur_exp = datetime.fromisoformat(referrer_row["plan_expires_at"])
                            if cur_exp.tzinfo is None:
                                cur_exp = cur_exp.replace(tzinfo=timezone.utc)
                            if cur_exp > base_dt:
                                base_dt = cur_exp
                        except Exception:
                            pass
                    new_exp = (base_dt + timedelta(days=bonus_days)).isoformat()
                    if referrer_row["plan"] == "free" or referrer_row["plan_expires_at"]:
                        conn.execute(
                            "UPDATE users SET plan = 'pro', plan_expires_at = ? WHERE id = ?",
                            (new_exp, referrer_row["id"]),
                        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()

    if need_verify and otp_plain:
        try:
            subj, html_b, text_b = _otp_email_templates(body.name.strip(), otp_plain, "verify")
            await asyncio.to_thread(_send_smtp_email, email, subj, html_b, text_b, smtp_cfg)
        except Exception as exc:
            if not reusing_unverified:
                with get_db() as conn:
                    conn.execute("DELETE FROM users WHERE id = ?", (uid,))
            raise HTTPException(status_code=500, detail=f"Failed to send verification email: {exc}")
        hits.append(now)
        _USER_SIGNUP_HITS[ip] = hits
        return {
            "requires_verification": True,
            "email": email,
            "message": f"6-digit verification code sent to {email}. Please check your inbox (or spam folder).",
        }

    hits.append(now)
    _USER_SIGNUP_HITS[ip] = hits
    send_telegram_alert(f"New user registered: {body.name.strip()} ({email})")
    return {
        "access_token": create_user_token(uid, email),
        "user": _format_user(row),
    }


@router.post("/api/auth/verify-email")
async def verify_user_email(body: VerifyEmailRequest, request: Request) -> Dict[str, Any]:
    email = body.email.strip().lower()
    otp = body.otp.strip()
    now = time.time()
    recent = [t for t in _USER_OTP_FAILS.get(email, []) if now - t < _USER_LOGIN_LOCKOUT_SEC]
    if len(recent) >= _USER_LOGIN_MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="Too many wrong OTP attempts. Please request a new code later.")

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Account not found.")
        if int(row["email_verified"] or 0) == 1:
            return {"access_token": create_user_token(row["id"], row["email"]), "user": _format_user(row)}
        stored_hash = row["otp_code"] or ""
        exp_str = row["otp_expires_at"] or ""
        purpose = row["otp_purpose"] or ""
        if purpose != "verify" or not stored_hash or not hmac.compare_digest(_hash_otp(otp), stored_hash):
            recent.append(now)
            _USER_OTP_FAILS[email] = recent
            raise HTTPException(status_code=400, detail="Invalid verification code.")
        try:
            exp_dt = datetime.fromisoformat(exp_str)
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
            if exp_dt < datetime.now(timezone.utc):
                raise HTTPException(status_code=400, detail="Verification code expired. Please click Resend Code.")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Verification code expired.")

        conn.execute(
            "UPDATE users SET email_verified = 1, otp_code = NULL, otp_expires_at = NULL, otp_purpose = NULL WHERE id = ?",
            (row["id"],),
        )
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()

    _USER_OTP_FAILS.pop(email, None)
    send_telegram_alert(f"New verified user: {updated['name']} ({email})")
    return {
        "access_token": create_user_token(updated["id"], updated["email"]),
        "user": _format_user(updated),
        "message": "Email verified! Welcome to RimX.",
    }


@router.post("/api/auth/resend-otp")
async def resend_verification_otp(body: ResendOtpRequest) -> Dict[str, Any]:
    email = body.email.strip().lower()
    now = time.time()
    last = _USER_OTP_RESEND_LAST.get(email, 0.0)
    if now - last < 45:
        wait = int(45 - (now - last)) + 1
        raise HTTPException(status_code=429, detail=f"Please wait {wait}s before resending the code.")

    smtp_cfg = get_smtp_config()
    if not (smtp_cfg["username"] and smtp_cfg["password"]):
        raise HTTPException(status_code=400, detail="Email delivery is not configured.")

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Account not found.")
        if int(row["email_verified"] or 0) == 1:
            return {"ok": True, "message": "Email is already verified. Please sign in."}
        otp_plain = _generate_otp()
        otp_exp = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
        conn.execute(
            "UPDATE users SET otp_code = ?, otp_expires_at = ?, otp_purpose = 'verify' WHERE id = ?",
            (_hash_otp(otp_plain), otp_exp, row["id"]),
        )
        user_name = row["name"]

    subj, html_b, text_b = _otp_email_templates(user_name, otp_plain, "verify")
    await asyncio.to_thread(_send_smtp_email, email, subj, html_b, text_b, smtp_cfg)
    _USER_OTP_RESEND_LAST[email] = now
    return {"ok": True, "message": f"New 6-digit code sent to {email}."}


@router.post("/api/auth/forgot-password")
async def forgot_password(body: ForgotPasswordRequest, request: Request) -> Dict[str, Any]:
    email = body.email.strip().lower()
    ip = _auth_client_ip(request)
    await _enforce_turnstile_if_enabled(body.turnstile_token, ip)
    now = time.time()
    hits = [t for t in _USER_FORGOT_HITS.get(ip, []) if now - t < _USER_LOGIN_LOCKOUT_SEC]
    if len(hits) >= 4:
        raise HTTPException(status_code=429, detail="Too many password reset requests. Please try again later.")

    smtp_cfg = get_smtp_config()
    if not (smtp_cfg["username"] and smtp_cfg["password"]):
        raise HTTPException(status_code=400, detail="Password reset email is not enabled yet. Contact administrator.")

    hits.append(now)
    _USER_FORGOT_HITS[ip] = hits

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row:
            otp_plain = _generate_otp()
            otp_exp = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
            conn.execute(
                "UPDATE users SET otp_code = ?, otp_expires_at = ?, otp_purpose = 'reset' WHERE id = ?",
                (_hash_otp(otp_plain), otp_exp, row["id"]),
            )
            user_name = row["name"]
        else:
            otp_plain = None
            user_name = ""

    if otp_plain:
        try:
            subj, html_b, text_b = _otp_email_templates(user_name, otp_plain, "reset")
            await asyncio.to_thread(_send_smtp_email, email, subj, html_b, text_b, smtp_cfg)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"Could not send reset email: {exc}")

    return {"ok": True, "message": "If an account exists for this email, a 6-digit reset code has been sent."}


@router.post("/api/auth/reset-password")
async def reset_password(body: ResetPasswordRequest) -> Dict[str, Any]:
    email = body.email.strip().lower()
    otp = body.otp.strip()
    _validate_strong_password(body.new_password)

    now = time.time()
    recent = [t for t in _USER_OTP_FAILS.get(email, []) if now - t < _USER_LOGIN_LOCKOUT_SEC]
    if len(recent) >= _USER_LOGIN_MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="Too many wrong reset code attempts. Try again later.")

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not row or (row["otp_purpose"] or "") != "reset" or not hmac.compare_digest(_hash_otp(otp), row["otp_code"] or ""):
            recent.append(now)
            _USER_OTP_FAILS[email] = recent
            raise HTTPException(status_code=400, detail="Invalid or expired reset code.")
        try:
            exp_dt = datetime.fromisoformat(row["otp_expires_at"] or "")
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
            if exp_dt < datetime.now(timezone.utc):
                raise HTTPException(status_code=400, detail="Reset code expired. Please request a new one.")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Reset code expired.")

        conn.execute(
            "UPDATE users SET password_hash = ?, email_verified = 1, otp_code = NULL, otp_expires_at = NULL, otp_purpose = NULL WHERE id = ?",
            (_hash_password(body.new_password), row["id"]),
        )

    _USER_OTP_FAILS.pop(email, None)
    _USER_LOGIN_FAILS.pop(f"em:{email}", None)
    return {"ok": True, "message": "Password reset successfully! You can now sign in."}


@router.post("/api/auth/login")
async def login_user(body: LoginRequest, request: Request) -> Dict[str, Any]:
    email = body.email.strip().lower()
    ip = _auth_client_ip(request)
    await _enforce_turnstile_if_enabled(body.turnstile_token, ip)
    now = time.time()

    # Brute-force check by both IP and email (5 fails -> 15 min lockout)
    for key in (f"ip:{ip}", f"em:{email}"):
        recent = [t for t in _USER_LOGIN_FAILS.get(key, []) if now - t < _USER_LOGIN_LOCKOUT_SEC]
        if len(recent) >= _USER_LOGIN_MAX_ATTEMPTS:
            wait_min = max(1, int((_USER_LOGIN_LOCKOUT_SEC - (now - recent[0])) / 60) + 1)
            raise HTTPException(
                status_code=429,
                detail=f"Too many failed login attempts. Please try again in {wait_min} minute(s).",
            )
        _USER_LOGIN_FAILS[key] = recent

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not row or not _verify_password(body.password, row["password_hash"]):
            for key in (f"ip:{ip}", f"em:{email}"):
                _USER_LOGIN_FAILS.setdefault(key, []).append(now)
            raise HTTPException(status_code=401, detail="Invalid email or password.")
        row = _check_auto_downgrade(conn, row)
    user = _format_user(row)
    if user["status"] == "suspended":
        raise HTTPException(status_code=403, detail="Your account is suspended. Contact administrator.")
    if "email_verified" in row.keys() and int(row["email_verified"] or 0) == 0:
        raise HTTPException(
            status_code=403,
            detail="EMAIL_NOT_VERIFIED: Please verify your email with the 6-digit OTP code sent to your inbox.",
        )

    # Authenticator App 2FA check
    if "totp_enabled" in row.keys() and int(row["totp_enabled"] or 0) == 1 and row["totp_secret"]:
        if not body.totp_code or not body.totp_code.strip():
            return {"requires_2fa": True, "message": "Enter the 6-digit code from your Authenticator App."}
        if not _verify_totp(row["totp_secret"], body.totp_code):
            for key in (f"ip:{ip}", f"em:{email}"):
                _USER_LOGIN_FAILS.setdefault(key, []).append(now)
            raise HTTPException(status_code=401, detail="Invalid 2FA Authenticator code.")

    _USER_LOGIN_FAILS.pop(f"ip:{ip}", None)
    _USER_LOGIN_FAILS.pop(f"em:{email}", None)
    tv = int(row["token_version"] or 1) if "token_version" in row.keys() else 1
    _record_login_and_alert(row["id"], row["email"], row["name"], user["login_alert_enabled"], request)
    return {
        "access_token": create_user_token(row["id"], row["email"], tv, body.remember_me),
        "user": user,
    }


@router.post("/api/auth/login-otp/request")
async def request_login_otp(body: LoginOtpRequest, request: Request) -> Dict[str, Any]:
    email = body.email.strip().lower()
    ip = _auth_client_ip(request)
    now = time.time()
    hits = [t for t in _USER_FORGOT_HITS.get(f"lotp:{ip}", []) if now - t < _USER_LOGIN_LOCKOUT_SEC]
    if len(hits) >= 5:
        raise HTTPException(status_code=429, detail="Too many login code requests. Try again shortly.")
    smtp_cfg = get_smtp_config()
    if not (smtp_cfg["username"] and smtp_cfg["password"]):
        raise HTTPException(status_code=400, detail="Email OTP login is not configured yet.")
    hits.append(now)
    _USER_FORGOT_HITS[f"lotp:{ip}"] = hits

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row and (row["status"] or "active") != "suspended":
            otp_plain = _generate_otp()
            otp_exp = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
            conn.execute(
                "UPDATE users SET otp_code = ?, otp_expires_at = ?, otp_purpose = 'login' WHERE id = ?",
                (_hash_otp(otp_plain), otp_exp, row["id"]),
            )
            user_name = row["name"]
        else:
            otp_plain = None
            user_name = ""

    if otp_plain:
        subj, html_b, text_b = _otp_email_templates(user_name, otp_plain, "verify")
        subj = f"{otp_plain} — Your RimX one-time sign-in code"
        await asyncio.to_thread(_send_smtp_email, email, subj, html_b, text_b, smtp_cfg)
    return {"ok": True, "message": "If an account exists for this email, a 6-digit login code has been sent."}


@router.post("/api/auth/login-otp/verify")
async def verify_login_otp(body: LoginOtpVerifyRequest, request: Request) -> Dict[str, Any]:
    email = body.email.strip().lower()
    otp = body.otp.strip()
    now = time.time()
    recent = [t for t in _USER_OTP_FAILS.get(email, []) if now - t < _USER_LOGIN_LOCKOUT_SEC]
    if len(recent) >= _USER_LOGIN_MAX_ATTEMPTS:
        raise HTTPException(status_code=429, detail="Too many wrong login codes. Try again later.")

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if not row or (row["otp_purpose"] or "") != "login" or not hmac.compare_digest(_hash_otp(otp), row["otp_code"] or ""):
            recent.append(now)
            _USER_OTP_FAILS[email] = recent
            raise HTTPException(status_code=400, detail="Invalid or expired login code.")
        try:
            exp_dt = datetime.fromisoformat(row["otp_expires_at"] or "")
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=timezone.utc)
            if exp_dt < datetime.now(timezone.utc):
                raise HTTPException(status_code=400, detail="Login code expired. Request a new one.")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=400, detail="Login code expired.")
        conn.execute(
            "UPDATE users SET email_verified = 1, otp_code = NULL, otp_expires_at = NULL, otp_purpose = NULL WHERE id = ?",
            (row["id"],),
        )
        row = _check_auto_downgrade(conn, conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone())

    user = _format_user(row)
    if user["status"] == "suspended":
        raise HTTPException(status_code=403, detail="Your account is suspended.")
    _USER_OTP_FAILS.pop(email, None)
    tv = int(row["token_version"] or 1) if "token_version" in row.keys() else 1
    _record_login_and_alert(row["id"], row["email"], row["name"], user["login_alert_enabled"], request)
    return {
        "access_token": create_user_token(row["id"], row["email"], tv, body.remember_me),
        "user": user,
    }


@router.post("/api/auth/2fa/setup")
async def setup_user_2fa(user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    import urllib.parse

    secret = _generate_totp_secret()
    with get_db() as conn:
        conn.execute("UPDATE users SET totp_secret = ? WHERE id = ?", (secret, user["id"]))
    label = urllib.parse.quote(f"RimX PDF:{user['email']}")
    otpauth_url = f"otpauth://totp/{label}?secret={secret}&issuer=RimX%20PDF&digits=6&period=30"
    qr_data_url = _make_qr_data_url(otpauth_url)
    return {"secret": secret, "otpauth_url": otpauth_url, "qr_data_url": qr_data_url}


@router.post("/api/auth/2fa/enable")
async def enable_user_2fa(body: TotpEnableRequest, user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT totp_secret FROM users WHERE id = ?", (user["id"],)).fetchone()
        secret = row["totp_secret"] if row else None
        if not secret or not _verify_totp(secret, body.code):
            raise HTTPException(status_code=400, detail="Invalid 6-digit Authenticator code. Please try again.")
        conn.execute("UPDATE users SET totp_enabled = 1 WHERE id = ?", (user["id"],))
    return {"ok": True, "message": "2FA Authenticator App enabled!"}


@router.post("/api/auth/2fa/disable")
async def disable_user_2fa(body: TotpDisableRequest, user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not row or not _verify_password(body.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="Incorrect password.")
        conn.execute("UPDATE users SET totp_enabled = 0, totp_secret = NULL WHERE id = ?", (user["id"],))
    return {"ok": True, "message": "2FA Authenticator App disabled."}


@router.post("/api/auth/logout-all")
async def logout_all_devices(user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    with get_db() as conn:
        conn.execute("UPDATE users SET token_version = COALESCE(token_version, 1) + 1 WHERE id = ?", (user["id"],))
    return {"ok": True, "message": "Logged out from all devices!"}


@router.patch("/api/auth/profile")
async def update_user_profile(body: ProfileUpdateRequest, user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    with get_db() as conn:
        if body.name is not None:
            conn.execute("UPDATE users SET name = ? WHERE id = ?", (body.name.strip(), user["id"]))
        if body.login_alert_enabled is not None:
            conn.execute(
                "UPDATE users SET login_alert_enabled = ? WHERE id = ?",
                (1 if body.login_alert_enabled else 0, user["id"]),
            )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return {"ok": True, "user": _format_user(row), "message": "Profile updated!"}


@router.post("/api/auth/delete-account")
async def delete_own_account(body: DeleteAccountRequest, user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT password_hash FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Account not found.")
        pw_ok = bool(body.password and _verify_password(body.password, row["password_hash"]))
        confirm_ok = body.confirm_text.strip().upper() == "DELETE"
        if not (pw_ok or confirm_ok):
            raise HTTPException(status_code=400, detail='Enter your password or type "DELETE" to confirm account deletion.')
        conn.execute("DELETE FROM upgrade_requests WHERE user_id = ?", (user["id"],))
        conn.execute("DELETE FROM users WHERE id = ?", (user["id"],))
    return {"ok": True, "message": "Your account has been permanently deleted."}


@router.post("/api/auth/change-password")
async def change_user_password(
    body: ChangePasswordRequest,
    user: Dict[str, Any] = Depends(require_user),
) -> Dict[str, Any]:
    _validate_strong_password(body.new_password)
    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not row or not _verify_password(body.current_password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="Current password is incorrect.")
        new_hash = _hash_password(body.new_password)
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (new_hash, user["id"]))
    return {
        "ok": True,
        "message": "Password updated successfully!",
        "access_token": create_user_token(user["id"], user["email"]),
    }


@router.get("/api/auth/me")
async def get_me(user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    return user


@router.post("/api/auth/consume-quota")
async def consume_quota(user: Dict[str, Any] = Depends(require_user)) -> Dict[str, Any]:
    cfg = get_plan_settings()
    today = _today_str()
    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="User not found.")
        used = row["daily_used"] if row["daily_reset_date"] == today else 0
        limit = user["daily_limit"]
        if cfg["enforce_quota"] and limit is not None and used >= limit:
            raise HTTPException(
                status_code=429,
                detail=f"Daily free limit ({limit} tasks) reached. Upgrade to Pro for unlimited tasks!",
            )
        conn.execute(
            "UPDATE users SET daily_used = ?, daily_reset_date = ? WHERE id = ?",
            (used + 1, today, user["id"]),
        )
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return _format_user(updated, cfg)


@router.post("/api/auth/upgrade-request")
async def submit_upgrade_request(
    body: UpgradeRequestBody,
    user: Dict[str, Any] = Depends(require_user),
) -> Dict[str, Any]:
    req_plan = body.requested_plan.lower().strip()
    if req_plan not in {"pro", "enterprise"}:
        req_plan = "pro"
    req_id = uuid.uuid4().hex[:10]
    cfg = get_plan_settings()
    amt = body.amount.strip()
    if not amt:
        note_l = (body.note or "").lower()
        if "week" in note_l or "7 day" in note_l:
            amt = "৳99"
        elif "annual" in note_l or "year" in note_l:
            amt = "৳4,999" if req_plan == "enterprise" else "৳2,299"
        elif req_plan == "enterprise":
            amt = "৳4,999"
        else:
            amt = (cfg.get("pro_price_label") or "৳299").split("/")[0].strip()
    dur = int(body.duration_days or 30)
    sender_num = body.sender_number.strip()
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO upgrade_requests
            (id, user_id, user_name, user_email, requested_plan, payment_method, tx_id, note, amount, duration_days, sender_number, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
            """,
            (
                req_id,
                user["id"],
                user["name"],
                user["email"],
                req_plan,
                body.payment_method.strip(),
                body.tx_id.strip(),
                body.note.strip(),
                amt,
                dur,
                sender_num,
                utc_now_iso(),
            ),
        )
    send_telegram_alert(
        f"Pro Upgrade Request from {user['name']} ({user['email']}) • {amt} ({body.note or req_plan}, {dur}d) • {body.payment_method} TxID: {body.tx_id}"
    )
    return {"id": req_id, "status": "pending", "message": "Upgrade request submitted! Admin will approve shortly."}


# ---------------- Admin User & Plan Management ---------------- #


@router.put("/api/admin/plan-settings")
async def admin_save_plan_settings(
    body: Dict[str, Any],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    current = get_plan_settings()
    for key in [
        "free_daily_limit",
        "free_max_mb",
        "pro_max_mb",
        "enterprise_max_mb",
        "enforce_quota",
        "pro_only_tools",
        "pro_price_label",
        "upgrade_instructions",
        "payment_methods",
    ]:
        if key in body:
            current[key] = body[key]
    _set_app_setting("plan_settings", json.dumps(current))
    return get_plan_settings()


@router.get("/api/admin/users")
async def admin_list_users(
    search: str = Query(default=""),
    plan: str = Query(default=""),
    user_status: str = Query(default="", alias="status"),
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    cfg = get_plan_settings()
    today = _today_str()
    with get_db() as conn:
        raw_rows = conn.execute("SELECT * FROM users ORDER BY created_at DESC").fetchall()
        all_users: List[Dict[str, Any]] = []
        for r in raw_rows:
            r2 = _check_auto_downgrade(conn, r)
            all_users.append(_format_user(r2, cfg))

        req_rows = conn.execute(
            "SELECT * FROM upgrade_requests ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 50"
        ).fetchall()
        upgrade_requests = [dict(rr) for rr in req_rows]

    stats = {
        "total": len(all_users),
        "free": sum(1 for u in all_users if u["plan"] == "free"),
        "pro": sum(1 for u in all_users if u["plan"] == "pro"),
        "enterprise": sum(1 for u in all_users if u["plan"] == "enterprise"),
        "suspended": sum(1 for u in all_users if u["status"] == "suspended"),
        "active_today": sum(1 for u in all_users if u["daily_used"] > 0),
        "pending_requests": sum(1 for rr in upgrade_requests if rr["status"] == "pending"),
    }

    q = search.strip().lower()
    p_filter = plan.strip().lower()
    s_filter = user_status.strip().lower()
    filtered = [
        u
        for u in all_users
        if (not q or q in u["name"].lower() or q in u["email"].lower())
        and (not p_filter or u["plan"] == p_filter)
        and (not s_filter or u["status"] == s_filter)
    ]

    return {
        "items": filtered,
        "stats": stats,
        "plan_settings": cfg,
        "upgrade_requests": upgrade_requests,
        "today": today,
    }


@router.post("/api/admin/users")
async def admin_create_user(
    body: AdminCreateUserRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    email = body.email.strip().lower()
    plan = body.plan.lower().strip()
    if plan not in {"free", "pro", "enterprise"}:
        raise HTTPException(status_code=400, detail="Plan must be 'free', 'pro', or 'enterprise'.")
    uid = uuid.uuid4().hex[:12]
    pw_hash = _hash_password(body.password)
    today = _today_str()
    expires_at = (
        (datetime.now(timezone.utc) + timedelta(days=body.duration_days)).isoformat()
        if plan != "free" and body.duration_days > 0
        else None
    )

    with get_db() as conn:
        if conn.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone():
            raise HTTPException(status_code=409, detail="An account with this email already exists.")
        conn.execute(
            """
            INSERT INTO users
            (id, email, name, password_hash, plan, status, plan_expires_at, custom_daily_limit, daily_used, daily_reset_date, created_at)
            VALUES (?, ?, ?, ?, ?, 'active', ?, ?, 0, ?, ?)
            """,
            (uid, email, body.name.strip(), pw_hash, plan, expires_at, body.custom_daily_limit, today, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()
    return _format_user(row)


@router.put("/api/admin/users/{user_id}/plan")
async def admin_set_user_plan(
    user_id: str,
    body: AdminPlanUpdateRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    plan = (body.plan or "free").lower().strip()
    if plan not in {"free", "pro", "enterprise"}:
        raise HTTPException(status_code=400, detail="Plan must be 'free', 'pro', or 'enterprise'.")

    expires_at: Optional[str] = None
    if plan != "free" and body.duration_days and body.duration_days > 0:
        expires_at = (datetime.now(timezone.utc) + timedelta(days=body.duration_days)).isoformat()

    with get_db() as conn:
        if body.custom_daily_limit is not None:
            lim_val = body.custom_daily_limit if body.custom_daily_limit > 0 else None
            conn.execute(
                "UPDATE users SET plan = ?, plan_expires_at = ?, custom_daily_limit = ? WHERE id = ?",
                (plan, expires_at, lim_val, user_id),
            )
        else:
            conn.execute(
                "UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?",
                (plan, expires_at, user_id),
            )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="User not found.")
    return _format_user(row)


@router.put("/api/admin/users/{user_id}/status")
async def admin_set_user_status(
    user_id: str,
    body: AdminStatusUpdateRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    with get_db() as conn:
        conn.execute("UPDATE users SET status = ? WHERE id = ?", (body.status, user_id))
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="User not found.")
    return _format_user(row)


@router.put("/api/admin/users/{user_id}/password")
async def admin_reset_user_password(
    user_id: str,
    body: AdminPasswordResetRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    pw_hash = _hash_password(body.password)
    with get_db() as conn:
        cur = conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (pw_hash, user_id))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"updated": True, "id": user_id}


@router.post("/api/admin/users/{user_id}/reset-quota")
async def admin_reset_user_quota(
    user_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    with get_db() as conn:
        conn.execute(
            "UPDATE users SET daily_used = 0, daily_reset_date = ? WHERE id = ?",
            (_today_str(), user_id),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="User not found.")
    return _format_user(row)


@router.get("/api/admin/users/export/csv")
async def admin_export_users_csv(_: Dict[str, Any] = Depends(require_admin)) -> Response:
    cfg = get_plan_settings()
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM users ORDER BY created_at DESC").fetchall()
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["ID", "Name", "Email", "Plan", "Status", "Expires At", "Daily Used", "Daily Limit", "Created At"])
    for r in rows:
        u = _format_user(r, cfg)
        writer.writerow([
            u["id"], u["name"], u["email"], u["plan"], u["status"],
            u["plan_expires_at"] or "Lifetime", u["daily_used"],
            u["daily_limit"] if u["daily_limit"] is not None else "Unlimited", u["created_at"],
        ])
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="rimx_users.csv"'},
    )


@router.post("/api/admin/upgrade-requests/{req_id}/approve")
async def admin_approve_upgrade_request(
    req_id: str,
    body: Dict[str, Any] = {},
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    duration_days = int(body.get("duration_days") or 30)
    expires_at = (
        (datetime.now(timezone.utc) + timedelta(days=duration_days)).isoformat()
        if duration_days > 0
        else None
    )
    with get_db() as conn:
        req = conn.execute("SELECT * FROM upgrade_requests WHERE id = ?", (req_id,)).fetchone()
        if not req:
            raise HTTPException(status_code=404, detail="Upgrade request not found.")
        conn.execute(
            "UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?",
            (req["requested_plan"], expires_at, req["user_id"]),
        )
        conn.execute(
            "UPDATE upgrade_requests SET status = 'approved', resolved_at = ? WHERE id = ?",
            (utc_now_iso(), req_id),
        )
    return {"approved": True, "id": req_id, "plan": req["requested_plan"], "expires_at": expires_at}


@router.post("/api/admin/upgrade-requests/{req_id}/reject")
async def admin_reject_upgrade_request(
    req_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    with get_db() as conn:
        cur = conn.execute(
            "UPDATE upgrade_requests SET status = 'rejected', resolved_at = ? WHERE id = ?",
            (utc_now_iso(), req_id),
        )
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="Upgrade request not found.")
    return {"rejected": True, "id": req_id}


@router.delete("/api/admin/users/{user_id}")
async def admin_delete_user(
    user_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="User not found.")
    return {"deleted": True, "id": user_id}


# ---------------- Promo Codes, Referrals & Revenue Receipts ---------------- #


@router.post("/api/auth/redeem-promo")
async def redeem_promo_code(
    body: Dict[str, str],
    user: Dict[str, Any] = Depends(require_user),
) -> Dict[str, Any]:
    code = (body.get("code") or "").strip().upper()
    if not code:
        raise HTTPException(status_code=400, detail="Enter a promo code.")
    with get_db() as conn:
        promo = conn.execute("SELECT * FROM promo_codes WHERE UPPER(code) = ?", (code,)).fetchone()
        if not promo or not promo["active"]:
            raise HTTPException(status_code=404, detail="Invalid or inactive promo code.")
        if promo["used_count"] >= promo["max_uses"]:
            raise HTTPException(status_code=400, detail="This promo code has reached its usage limit.")

        days = int(promo["duration_days"] or 30)
        expires_at = (datetime.now(timezone.utc) + timedelta(days=days)).isoformat() if days > 0 else None
        conn.execute(
            "UPDATE users SET plan = ?, plan_expires_at = ? WHERE id = ?",
            (promo["plan"], expires_at, user["id"]),
        )
        conn.execute("UPDATE promo_codes SET used_count = used_count + 1 WHERE id = ?", (promo["id"],))
        row = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return {
        "redeemed": True,
        "message": f"Code {code} applied! Unlocked {promo['plan'].upper()} for {days} day(s)." if days > 0 else f"Code {code} applied! Unlocked Lifetime {promo['plan'].upper()}.",
        "user": _format_user(row),
    }


@router.get("/api/admin/promos")
async def admin_list_promos(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM promo_codes ORDER BY created_at DESC").fetchall()
    return {"items": [dict(r) for r in rows]}


@router.post("/api/admin/promos")
async def admin_create_promo(
    body: Dict[str, Any],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    code = str(body.get("code") or "").strip().upper()
    if len(code) < 3:
        raise HTTPException(status_code=400, detail="Promo code must be at least 3 characters.")
    plan = str(body.get("plan") or "pro").lower().strip()
    if plan not in {"pro", "enterprise"}:
        plan = "pro"
    days = max(0, int(body.get("duration_days") or 30))
    max_uses = max(1, int(body.get("max_uses") or 100))
    pid = uuid.uuid4().hex[:10]
    with get_db() as conn:
        if conn.execute("SELECT id FROM promo_codes WHERE UPPER(code) = ?", (code,)).fetchone():
            raise HTTPException(status_code=409, detail="Promo code already exists.")
        conn.execute(
            "INSERT INTO promo_codes (id, code, plan, duration_days, max_uses, used_count, active, created_at) VALUES (?, ?, ?, ?, ?, 0, 1, ?)",
            (pid, code, plan, days, max_uses, utc_now_iso()),
        )
    return {"id": pid, "code": code, "plan": plan, "duration_days": days, "max_uses": max_uses, "active": 1}


@router.put("/api/admin/promos/{promo_id}/toggle")
async def admin_toggle_promo(
    promo_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    with get_db() as conn:
        row = conn.execute("SELECT active FROM promo_codes WHERE id = ?", (promo_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Promo code not found.")
        nxt = 0 if row["active"] else 1
        conn.execute("UPDATE promo_codes SET active = ? WHERE id = ?", (nxt, promo_id))
    return {"id": promo_id, "active": nxt}


@router.delete("/api/admin/promos/{promo_id}")
async def admin_delete_promo(
    promo_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    with get_db() as conn:
        conn.execute("DELETE FROM promo_codes WHERE id = ?", (promo_id,))
    return {"deleted": True, "id": promo_id}


@router.get("/api/admin/referrals")
async def admin_list_referrals(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, name, email, plan, referral_code, referred_by, COALESCE(referral_count, 0) as referral_count, created_at FROM users ORDER BY referral_count DESC, created_at DESC LIMIT 100"
        ).fetchall()
    items = []
    total_refs = 0
    for r in rows:
        d = dict(r)
        if not d.get("referral_code"):
            d["referral_code"] = f"RIMX-{d['id'][:6].upper()}"
        total_refs += int(d["referral_count"] or 0)
        items.append(d)
    return {"items": items, "total_referrals": total_refs}


@router.get("/api/admin/revenue")
async def admin_revenue_ledger(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    with get_db() as conn:
        rows = conn.execute("SELECT * FROM upgrade_requests ORDER BY created_at DESC LIMIT 100").fetchall()
    items = [dict(r) for r in rows]
    approved = [x for x in items if x["status"] == "approved"]
    pending = [x for x in items if x["status"] == "pending"]
    by_method: Dict[str, int] = {}
    for a in approved:
        m = a.get("payment_method") or "Other"
        by_method[m] = by_method.get(m, 0) + 1
    return {
        "approved_count": len(approved),
        "pending_count": len(pending),
        "by_method": by_method,
        "items": items,
    }


@router.get("/api/admin/upgrade-requests/{req_id}/receipt")
async def admin_download_receipt_pdf(
    req_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Response:
    from .pdf_engine import render_modern_wave_invoice_pdf

    with get_db() as conn:
        req = conn.execute("SELECT * FROM upgrade_requests WHERE id = ?", (req_id,)).fetchone()
    if not req:
        raise HTTPException(status_code=404, detail="Upgrade request not found.")

    plan_name = (req["requested_plan"] or "pro").upper()
    raw_amt = (req["amount"] if "amount" in req.keys() and req["amount"] else "")
    amt_nums = re.sub(r"[^0-9.]", "", raw_amt)
    price_val = float(amt_nums) if amt_nums else (4999.0 if plan_name == "ENTERPRISE" else 299.0)
    pdf_bytes = render_modern_wave_invoice_pdf(
        title="INVOICE",
        recipient=f"{req['user_name']} ({req['user_email']})",
        sender="RimX PDF Suite",
        subtitle=f"Payment: {req['payment_method']} | TxID: {req['tx_id']} | Status: {req['status'].upper()}",
        items=[
            {
                "name": f"RimX {plan_name} Subscription",
                "desc": req["note"] or "Full access to RimX Pro PDF tools & unlimited daily tasks",
                "qty": 1,
                "price": price_val,
            }
        ],
        invoice_no=f"RMX-{req['id'].upper()}",
        account_no=req["tx_id"] or req["payment_method"],
        date_str=(req["resolved_at"] or req["created_at"])[:10],
        currency="BDT ",
        vat_rate=0.0,
        terms_text=f"Paid via {req['payment_method']} (TxID: {req['tx_id']}). Status: {req['status'].upper()}.",
        qr_text=f"RimX Receipt RMX-{req['id'].upper()} | {req['user_email']} | {plan_name}",
    )
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="rimx_invoice_{req_id}.pdf"'},
    )


@router.get("/api/auth/providers")
async def get_auth_providers() -> Dict[str, Any]:
    raw = _get_app_setting("google_auth_config")
    cfg = {"enabled": False, "client_id": ""}
    if raw:
        try:
            d = json.loads(raw)
            if isinstance(d, dict):
                cfg["enabled"] = bool(d.get("enabled", False))
                cfg["client_id"] = str(d.get("client_id") or "").strip()
        except Exception:
            pass
    ts = get_turnstile_config()
    smtp = get_smtp_config()
    return {
        "google_enabled": bool(cfg["enabled"] and cfg["client_id"]),
        "google_client_id": cfg["client_id"] if cfg["enabled"] else "",
        "turnstile_enabled": bool(ts["enabled"] and ts["site_key"] and ts["secret_key"]),
        "turnstile_site_key": ts["site_key"] if ts["enabled"] else "",
        "otp_login_enabled": bool(smtp["username"] and smtp["password"]),
    }


def _verify_google_id_token(id_token: str, expected_client_id: str) -> Dict[str, Any]:
    import urllib.parse
    import urllib.request

    url = "https://oauth2.googleapis.com/tokeninfo?" + urllib.parse.urlencode({"id_token": id_token})
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        info = json.loads(resp.read().decode("utf-8"))
    if info.get("aud") != expected_client_id:
        raise ValueError("Google token audience mismatch.")
    if info.get("iss") not in {"https://accounts.google.com", "accounts.google.com"}:
        raise ValueError("Invalid Google token issuer.")
    if str(info.get("email_verified", "")).lower() != "true":
        raise ValueError("Google email is not verified.")
    if int(info.get("exp", 0)) < int(time.time()):
        raise ValueError("Google token expired.")
    return info


@router.post("/api/auth/google")
async def login_with_google(body: GoogleAuthRequest, request: Request) -> Dict[str, Any]:
    raw = _get_app_setting("google_auth_config")
    cfg = json.loads(raw) if raw else {}
    client_id = str(cfg.get("client_id") or "").strip()
    if not (cfg.get("enabled") and client_id):
        raise HTTPException(status_code=400, detail="Google Sign-In is not enabled yet.")

    try:
        info = await asyncio.to_thread(_verify_google_id_token, body.credential.strip(), client_id)
    except Exception as exc:
        raise HTTPException(status_code=401, detail=f"Google verification failed: {exc}")

    email = str(info.get("email") or "").strip().lower()
    name = str(info.get("name") or email.split("@")[0]).strip()[:80]
    if not email:
        raise HTTPException(status_code=400, detail="Google account did not return an email.")

    with get_db() as conn:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row:
            if "email_verified" in row.keys() and int(row["email_verified"] or 0) == 0:
                conn.execute("UPDATE users SET email_verified = 1, otp_code = NULL, otp_expires_at = NULL, otp_purpose = NULL WHERE id = ?", (row["id"],))
                row = conn.execute("SELECT * FROM users WHERE id = ?", (row["id"],)).fetchone()
            row = _check_auto_downgrade(conn, row)
            user = _format_user(row)
            if user["status"] == "suspended":
                raise HTTPException(status_code=403, detail="Your account is suspended. Contact administrator.")
            tv = int(row["token_version"] or 1) if "token_version" in row.keys() else 1
            _record_login_and_alert(row["id"], row["email"], row["name"], user["login_alert_enabled"], request)
            return {"access_token": create_user_token(row["id"], row["email"], tv, True), "user": user}

        # Create new verified account via Google
        uid = uuid.uuid4().hex[:12]
        ref_code = f"RIMX-{uid[:6].upper()}"
        pw_hash = _hash_password(secrets.token_urlsafe(32))
        today = _today_str()
        incoming_ref = (body.ref or "").strip().upper()
        referrer_row = None
        if incoming_ref:
            referrer_row = conn.execute(
                "SELECT * FROM users WHERE UPPER(referral_code) = ?", (incoming_ref,)
            ).fetchone()

        conn.execute(
            """
            INSERT INTO users (id, email, name, password_hash, plan, status, referral_code, referred_by, referral_count, email_verified, daily_used, daily_reset_date, created_at)
            VALUES (?, ?, ?, ?, 'free', 'active', ?, ?, 0, 1, 0, ?, ?)
            """,
            (uid, email, name, pw_hash, ref_code, incoming_ref if referrer_row else None, today, utc_now_iso()),
        )
        if referrer_row:
            conn.execute(
                "UPDATE users SET referral_count = COALESCE(referral_count, 0) + 1 WHERE id = ?",
                (referrer_row["id"],),
            )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone()

    send_telegram_alert(f"New Google Sign-In user: {name} ({email})")
    return {
        "access_token": create_user_token(row["id"], row["email"]),
        "user": _format_user(row),
    }


@router.get("/api/admin/google-auth")
async def admin_get_google_auth(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    raw = _get_app_setting("google_auth_config")
    cfg = {"enabled": False, "client_id": ""}
    if raw:
        try:
            d = json.loads(raw)
            if isinstance(d, dict):
                cfg["enabled"] = bool(d.get("enabled", False))
                cfg["client_id"] = str(d.get("client_id") or "").strip()
        except Exception:
            pass
    return cfg


@router.put("/api/admin/google-auth")
async def admin_update_google_auth(
    body: AdminGoogleAuthRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    updated = {
        "enabled": bool(body.enabled),
        "client_id": body.client_id.strip(),
    }
    _set_app_setting("google_auth_config", json.dumps(updated))
    return {"ok": True, **updated}


@router.get("/api/admin/turnstile")
async def admin_get_turnstile(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    ts = get_turnstile_config()
    return {
        "enabled": ts["enabled"],
        "site_key": ts["site_key"],
        "has_secret": bool(ts["secret_key"]),
    }


@router.put("/api/admin/turnstile")
async def admin_update_turnstile(
    body: AdminTurnstileRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    cur = get_turnstile_config()
    new_sec = body.secret_key.strip() if (body.secret_key is not None and body.secret_key.strip()) else cur["secret_key"]
    updated = {
        "enabled": bool(body.enabled),
        "site_key": body.site_key.strip(),
        "secret_key": new_sec,
    }
    _set_app_setting("turnstile_config", json.dumps(updated))
    return {
        "ok": True,
        "enabled": updated["enabled"],
        "site_key": updated["site_key"],
        "has_secret": bool(updated["secret_key"]),
    }


@router.get("/api/admin/smtp")
async def admin_get_smtp(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    cfg = get_smtp_config()
    return {
        "enabled": cfg["enabled"],
        "host": cfg["host"],
        "port": cfg["port"],
        "username": cfg["username"],
        "has_password": bool(cfg["password"]),
        "from_name": cfg["from_name"],
        "use_tls": cfg["use_tls"],
    }


@router.put("/api/admin/smtp")
async def admin_update_smtp(
    body: AdminSmtpUpdateRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    cur = get_smtp_config()
    new_pw = body.password.strip() if (body.password is not None and body.password.strip()) else cur["password"]
    updated = {
        "enabled": bool(body.enabled),
        "host": body.host.strip() or "smtp.gmail.com",
        "port": int(body.port or 587),
        "username": body.username.strip(),
        "password": new_pw,
        "from_name": body.from_name.strip() or "RimX PDF Suite",
        "use_tls": bool(body.use_tls),
    }
    _set_app_setting("smtp_config", json.dumps(updated))
    return {
        "ok": True,
        "enabled": updated["enabled"],
        "host": updated["host"],
        "port": updated["port"],
        "username": updated["username"],
        "has_password": bool(updated["password"]),
        "from_name": updated["from_name"],
        "use_tls": updated["use_tls"],
    }


@router.post("/api/admin/smtp/test")
async def admin_test_smtp(
    body: AdminSmtpTestRequest,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    to_email = _validate_user_email(body.to_email)
    cfg = get_smtp_config()
    if not (cfg["username"] and cfg["password"]):
        raise HTTPException(status_code=400, detail="Please save your SMTP Email and App Password first.")
    subj, html_b, text_b = _otp_email_templates("Admin", "123456", "verify")
    try:
        await asyncio.to_thread(_send_smtp_email, to_email, "[Test] " + subj, html_b, text_b, cfg)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"SMTP Test Failed: {exc}")
    return {"ok": True, "message": f"Test verification email sent to {to_email}!"}
