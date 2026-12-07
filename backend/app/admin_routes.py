from __future__ import annotations

import asyncio
import base64
import csv
import hashlib
import hmac
import io
import json
import platform
import shutil
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from fastapi.responses import FileResponse, Response, StreamingResponse

from .cleanup import delete_job_files, run_cleanup
from .config import settings
from .database import (
    broadcaster,
    clear_job_logs,
    get_admin_analytics,
    get_admin_config,
    get_admin_stats,
    get_job_log,
    get_runtime_settings,
    list_job_logs,
    send_telegram_alert,
    update_admin_config,
    update_runtime_settings,
)
from .pdf_engine import get_engine_capabilities

SERVER_BOOT_TIME = time.time()
from .models import (
    AdminLoginRequest,
    AdminLoginResponse,
    AdminLogsResponse,
    AdminStatsResponse,
    CleanupResponse,
)

router = APIRouter(prefix="/api/admin", tags=["Admin"])


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def create_admin_token(username: str) -> str:
    payload = {
        "sub": username,
        "iat": int(time.time()),
        "exp": int(time.time()) + settings.ADMIN_TOKEN_EXPIRE_HOURS * 3600,
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(
        settings.ADMIN_SECRET_KEY.encode("utf-8"),
        payload_b64.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return f"{payload_b64}.{_b64url_encode(sig)}"


def verify_admin_token(token: str) -> Dict[str, Any]:
    if not token or "." not in token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing admin token.",
        )
    try:
        payload_b64, sig_b64 = token.split(".", 1)
        expected_sig = hmac.new(
            settings.ADMIN_SECRET_KEY.encode("utf-8"),
            payload_b64.encode("ascii"),
            hashlib.sha256,
        ).digest()
        provided_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            raise ValueError("Signature mismatch")
        payload = json.loads(_b64url_decode(payload_b64).decode("utf-8"))
        if payload.get("exp", 0) < int(time.time()):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Admin session expired. Please sign in again.",
            )
        return payload
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid admin token.",
        )


def require_admin(
    authorization: Optional[str] = Header(default=None),
    token: Optional[str] = Query(default=None),
) -> Dict[str, Any]:
    raw_token = None
    if authorization and authorization.lower().startswith("bearer "):
        raw_token = authorization.split(" ", 1)[1].strip()
    elif token:
        raw_token = token.strip()
    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required.",
        )
    return verify_admin_token(raw_token)


def _hash_admin_pw(password: str) -> str:
    import os
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
    return f"{base64.b64encode(salt).decode()}:{base64.b64encode(dk).decode()}"


def _verify_admin_pw(password: str, stored: str) -> bool:
    try:
        salt_b64, dk_b64 = stored.split(":", 1)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(dk_b64)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 120_000)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


_ADMIN_LOGIN_FAILS: Dict[str, list[float]] = {}
_ADMIN_MAX_ATTEMPTS = 5
_ADMIN_LOCKOUT_SECONDS = 900  # 15 minutes


def _login_client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else "127.0.0.1"


@router.post("/login", response_model=AdminLoginResponse)
async def admin_login(body: AdminLoginRequest, request: Request) -> AdminLoginResponse:
    from .database import get_db

    ip = _login_client_ip(request)
    now = time.time()
    recent_fails = [t for t in _ADMIN_LOGIN_FAILS.get(ip, []) if now - t < _ADMIN_LOCKOUT_SECONDS]
    if len(recent_fails) >= _ADMIN_MAX_ATTEMPTS:
        wait_min = max(1, int((_ADMIN_LOCKOUT_SECONDS - (now - recent_fails[0])) / 60) + 1)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Too many failed login attempts. Try again in {wait_min} minute(s).",
        )

    user_ok = hmac.compare_digest(body.username, settings.ADMIN_USERNAME)
    stored_hash = None
    try:
        with get_db() as conn:
            row = conn.execute("SELECT value FROM app_settings WHERE key = 'admin_password_hash'").fetchone()
            if row and row["value"]:
                stored_hash = row["value"]
    except Exception:
        pass
    pass_ok = _verify_admin_pw(body.password, stored_hash) if stored_hash else hmac.compare_digest(body.password, settings.ADMIN_PASSWORD)
    if not (user_ok and pass_ok):
        recent_fails.append(now)
        _ADMIN_LOGIN_FAILS[ip] = recent_fails
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid admin username or password.",
        )
    _ADMIN_LOGIN_FAILS.pop(ip, None)
    token = create_admin_token(body.username)
    return AdminLoginResponse(
        access_token=token,
        username=body.username,
        expires_in_hours=settings.ADMIN_TOKEN_EXPIRE_HOURS,
    )


@router.get("/me")
async def admin_me(admin: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    return {"username": admin["sub"], "authenticated": True}


@router.get("/stats", response_model=AdminStatsResponse)
async def admin_stats(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    return await asyncio.to_thread(get_admin_stats)


@router.get("/logs", response_model=AdminLogsResponse)
async def admin_logs(
    tool: Optional[str] = Query(default=None),
    status_filter: Optional[str] = Query(default=None, alias="status"),
    search: Optional[str] = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    return await asyncio.to_thread(
        list_job_logs,
        tool=tool or None,
        status=status_filter or None,
        search=search or None,
        limit=limit,
        offset=offset,
    )


@router.get("/logs/stream")
async def admin_logs_stream(
    request: Request,
    _: Dict[str, Any] = Depends(require_admin),
) -> StreamingResponse:
    """Real-time SSE stream of job logs and cleanup events."""
    queue = broadcaster.subscribe()

    async def event_generator():
        try:
            yield "event: connected\ndata: {\"status\": \"live\"}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    raw = await asyncio.wait_for(queue.get(), timeout=20.0)
                    parsed = json.loads(raw)
                    ev_name = parsed.get("event", "message")
                    ev_data = json.dumps(parsed.get("data", {}), default=str)
                    yield f"event: {ev_name}\ndata: {ev_data}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            broadcaster.unsubscribe(queue)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


@router.get("/files/{job_id}/download")
async def admin_download_file(
    job_id: str,
    which: str = Query(default="output", pattern="^(output|input)$"),
    _: Dict[str, Any] = Depends(require_admin),
) -> FileResponse:
    job = await asyncio.to_thread(get_job_log, job_id)
    if not job:
        raise HTTPException(status_code=404, detail="Job not found.")

    rel_path = job["output_path"] if which == "output" else job["input_path"]
    download_name = (
        job["output_filename"] if which == "output" else job["original_filename"]
    )
    if not rel_path:
        raise HTTPException(
            status_code=404,
            detail=f"No {which} file recorded for this job.",
        )

    temp_root = settings.temp_dir_path.resolve()
    target = (temp_root / rel_path).resolve()
    try:
        target.relative_to(temp_root)
    except ValueError:
        raise HTTPException(status_code=403, detail="Invalid file path.")

    if not target.exists() or not target.is_file():
        raise HTTPException(
            status_code=404,
            detail="File no longer exists on disk (may have expired or been deleted).",
        )

    return FileResponse(
        path=str(target),
        filename=download_name or target.name,
        media_type="application/octet-stream",
    )


@router.delete("/files/{job_id}")
async def admin_delete_file(
    job_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    result = await asyncio.to_thread(delete_job_files, job_id, "deleted")
    if not result["found"]:
        raise HTTPException(status_code=404, detail="Job not found.")
    return result


@router.post("/cleanup", response_model=CleanupResponse)
async def admin_trigger_cleanup(
    force_all: bool = Query(default=False),
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    return await asyncio.to_thread(run_cleanup, force_all)


@router.get("/analytics")
async def admin_analytics(
    days: int = Query(default=7, ge=1, le=30),
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    return await asyncio.to_thread(get_admin_analytics, days)


@router.get("/settings")
async def admin_get_settings(
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, int]:
    return await asyncio.to_thread(get_runtime_settings)


@router.put("/settings")
async def admin_update_settings(
    body: Dict[str, int],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, int]:
    return await asyncio.to_thread(
        update_runtime_settings,
        max_file_size_mb=body.get("max_file_size_mb"),
        file_retention_minutes=body.get("file_retention_minutes"),
        rate_limit_per_min=body.get("rate_limit_per_min"),
    )


@router.get("/config")
async def admin_get_config(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    cfg = await asyncio.to_thread(get_admin_config)
    cfg["banner_custom"] = get_banner_custom()
    return cfg


def get_banner_custom() -> Dict[str, Any]:
    from .database import get_db

    defaults = {
        "bg_color": "#4f46e5",
        "text_color": "#ffffff",
        "cta_text": "",
        "link_url": "",
        "image_url": "",
    }
    with get_db() as conn:
        row = conn.execute("SELECT value FROM app_settings WHERE key = 'banner_custom'").fetchone()
    if row and row["value"]:
        try:
            d = json.loads(row["value"])
            if isinstance(d, dict):
                defaults.update(d)
        except Exception:
            pass
    return defaults


@router.put("/banner-custom")
async def admin_save_banner_custom(
    body: Dict[str, Any],
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    cur = get_banner_custom()
    for k in ("bg_color", "text_color", "cta_text", "link_url", "image_url"):
        if k in body:
            cur[k] = str(body[k] or "").strip()
    with get_db() as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('banner_custom', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (json.dumps(cur),),
        )
    log_admin_audit(admin.get("sub", "admin"), "update_custom_banner", "Updated custom homepage banner style/image")
    return cur


@router.put("/config")
async def admin_put_config(
    body: Dict[str, Any],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    return await asyncio.to_thread(
        update_admin_config,
        disabled_tools=body.get("disabled_tools"),
        announcement_enabled=body.get("announcement_enabled"),
        announcement_text=body.get("announcement_text"),
        blocked_ips=body.get("blocked_ips"),
        feature_flags=body.get("feature_flags"),
        custom_tools=body.get("custom_tools"),
        branding=body.get("branding"),
        maintenance_enabled=body.get("maintenance_enabled"),
        maintenance_message=body.get("maintenance_message"),
        telegram_alerts_enabled=body.get("telegram_alerts_enabled"),
        telegram_bot_token=body.get("telegram_bot_token"),
        telegram_chat_id=body.get("telegram_chat_id"),
    )


@router.post("/telegram/test")
async def admin_telegram_test(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    return await asyncio.to_thread(send_telegram_alert, "Test alert from RimX Admin Dashboard — notifications are working!")


@router.get("/backup/db")
async def admin_backup_db(_: Dict[str, Any] = Depends(require_admin)) -> FileResponse:
    """Download a live consistent SQLite backup of app.db."""
    import sqlite3

    src_path = settings.database_file_path
    backup_path = settings.temp_dir_path / f"rimx_backup_{int(time.time())}.db"

    def _snap():
        src = sqlite3.connect(str(src_path))
        dst = sqlite3.connect(str(backup_path))
        try:
            src.backup(dst)
        finally:
            dst.close()
            src.close()

    await asyncio.to_thread(_snap)
    return FileResponse(
        path=str(backup_path),
        filename="rimx_app_backup.db",
        media_type="application/octet-stream",
    )


@router.get("/logs/export")
async def admin_export_logs(
    fmt: str = Query(default="csv", pattern="^(csv|json)$"),
    _: Dict[str, Any] = Depends(require_admin),
) -> Response:
    data = await asyncio.to_thread(list_job_logs, limit=5000, offset=0)
    items = data["items"]
    if fmt == "json":
        return Response(
            content=json.dumps(items, indent=2),
            media_type="application/json",
            headers={"Content-Disposition": 'attachment; filename="rimx_logs.json"'},
        )
    buf = io.StringIO()
    cols = [
        "id", "created_at", "tool", "mode", "original_filename",
        "output_filename", "input_size_bytes", "output_size_bytes",
        "duration_ms", "status", "client_ip", "details", "error_message",
    ]
    writer = csv.DictWriter(buf, fieldnames=cols, extrasaction="ignore")
    writer.writeheader()
    for row in items:
        writer.writerow(row)
    return Response(
        content=buf.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="rimx_logs.csv"'},
    )


@router.delete("/logs")
async def admin_clear_logs(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    deleted = await asyncio.to_thread(clear_job_logs)
    return {"cleared": True, "deleted_rows": deleted}


def _check_ollama_online() -> bool:
    if settings.OLLAMA_API_KEY.strip():
        return True
    if not settings.OLLAMA_URL:
        return False
    try:
        req = urllib.request.Request(f"{settings.OLLAMA_URL.rstrip('/')}/api/tags")
        with urllib.request.urlopen(req, timeout=1.5) as r:
            return r.status == 200
    except Exception:
        return False


@router.get("/system")
async def admin_system_health(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    def _collect() -> Dict[str, Any]:
        disk = shutil.disk_usage(str(settings.temp_dir_path))
        db_path = settings.database_file_path
        db_size = db_path.stat().st_size if db_path.exists() else 0
        caps = get_engine_capabilities()
        return {
            "os": f"{platform.system()} {platform.release()}",
            "python_version": sys.version.split()[0],
            "uptime_seconds": int(time.time() - SERVER_BOOT_TIME),
            "disk_total_bytes": disk.total,
            "disk_used_bytes": disk.used,
            "disk_free_bytes": disk.free,
            "db_size_bytes": db_size,
            "tesseract_installed": bool(caps.get("ocr_tesseract_installed")),
            "ollama_online": _check_ollama_online(),
            "gemini_configured": bool(settings.GEMINI_API_KEY.strip()),
        }

    return await asyncio.to_thread(_collect)


# ---------------- Developer API Keys & Gemini Key Management ---------------- #


def verify_and_track_api_key(raw_key: str) -> Optional[Dict[str, Any]]:
    """Verify an X-API-Key header, increment usage counter, and return key record or None."""
    if not raw_key or not raw_key.startswith("rmx_"):
        return None
    k_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    from .database import get_db, utc_now_iso

    with get_db() as conn:
        row = conn.execute("SELECT * FROM api_keys WHERE key_hash = ?", (k_hash,)).fetchone()
        if not row or row["status"] != "active":
            return None
        now = utc_now_iso()
        conn.execute(
            "UPDATE api_keys SET requests_count = requests_count + 1, last_used_at = ? WHERE id = ?",
            (now, row["id"]),
        )
        return {
            "id": row["id"],
            "name": row["name"],
            "key_prefix": row["key_prefix"],
            "rate_limit_per_min": row["rate_limit_per_min"],
            "requests_count": row["requests_count"] + 1,
            "last_used_at": now,
        }


@router.get("/api-keys")
async def admin_list_api_keys(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    from .database import get_db

    with get_db() as conn:
        rows = conn.execute(
            "SELECT id, name, key_prefix, rate_limit_per_min, requests_count, last_used_at, status, created_at FROM api_keys ORDER BY created_at DESC"
        ).fetchall()
    return {
        "items": [dict(r) for r in rows],
        "gemini_configured": bool(settings.GEMINI_API_KEY.strip()),
        "ollama_key_configured": bool(settings.OLLAMA_API_KEY.strip()),
        "ollama_url": settings.OLLAMA_URL,
        "ollama_model": settings.OLLAMA_MODEL,
    }


@router.post("/api-keys")
async def admin_create_api_key(
    body: Dict[str, Any],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    import secrets
    import uuid
    from .database import get_db, utc_now_iso

    name = str(body.get("name") or "API Integration").strip()[:80]
    rate_limit = max(5, min(1000, int(body.get("rate_limit_per_min") or 60)))
    raw_key = f"rmx_live_{secrets.token_hex(20)}"
    key_prefix = raw_key[:16] + "••••••••"
    key_hash = hashlib.sha256(raw_key.encode("utf-8")).hexdigest()
    kid = uuid.uuid4().hex[:10]
    now = utc_now_iso()

    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO api_keys (id, name, key_prefix, key_hash, rate_limit_per_min, requests_count, status, created_at)
            VALUES (?, ?, ?, ?, ?, 0, 'active', ?)
            """,
            (kid, name, key_prefix, key_hash, rate_limit, now),
        )
    return {
        "id": kid,
        "name": name,
        "key_prefix": key_prefix,
        "raw_key": raw_key,
        "rate_limit_per_min": rate_limit,
        "status": "active",
        "created_at": now,
    }


@router.put("/api-keys/{key_id}/status")
async def admin_toggle_api_key_status(
    key_id: str,
    body: Dict[str, str],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    new_status = (body.get("status") or "revoked").lower().strip()
    if new_status not in {"active", "revoked"}:
        raise HTTPException(status_code=400, detail="Status must be 'active' or 'revoked'.")
    with get_db() as conn:
        cur = conn.execute("UPDATE api_keys SET status = ? WHERE id = ?", (new_status, key_id))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="API key not found.")
    return {"id": key_id, "status": new_status}


@router.delete("/api-keys/{key_id}")
async def admin_delete_api_key(
    key_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    with get_db() as conn:
        cur = conn.execute("DELETE FROM api_keys WHERE id = ?", (key_id,))
    if cur.rowcount == 0:
        raise HTTPException(status_code=404, detail="API key not found.")
    return {"deleted": True, "id": key_id}


@router.put("/gemini-key")
async def admin_set_gemini_key(
    body: Dict[str, str],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    key_val = (body.get("gemini_api_key") or "").strip()
    settings.GEMINI_API_KEY = key_val
    with get_db() as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('gemini_api_key', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key_val,),
        )
    return {"gemini_configured": bool(key_val)}


@router.put("/ollama-config")
async def admin_set_ollama_config(
    body: Dict[str, str],
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    url_val = (body.get("ollama_url") or "https://ollama.com").strip()
    key_val = (body.get("ollama_api_key") or "").strip()
    model_val = (body.get("ollama_model") or "llama3.2").strip()

    settings.OLLAMA_URL = url_val
    settings.OLLAMA_API_KEY = key_val
    settings.OLLAMA_MODEL = model_val

    with get_db() as conn:
        for k, v in [("ollama_url", url_val), ("ollama_api_key", key_val), ("ollama_model", model_val)]:
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (k, v),
            )
    return {
        "ollama_key_configured": bool(key_val),
        "ollama_url": url_val,
        "ollama_model": model_val,
    }


# ---------------- Growth Config, Feedback Inbox, Audit Logs, Purge & Password ---------------- #

DEFAULT_GROWTH_CONFIG: Dict[str, Any] = {
    "referral_bonus_days": 7,
    "popup_enabled": False,
    "popup_title": "🎉 Special Offer on RimX Pro!",
    "popup_message": "Upgrade to RimX Pro today for unlimited tasks, AI PDF Chat & Batch ZIP.",
    "popup_btn_text": "View Pro Plans →",
    "popup_btn_url": "/pricing",
    "ad_enabled": False,
    "ad_text": "🚀 Sponsor Slot — Upgrade to RimX Pro for an Ad-Free experience!",
    "ad_link": "/pricing",
    "whatsapp_enabled": False,
    "whatsapp_number": "",
    "seo_title": "",
    "seo_description": "",
    "webhook_url": "",
}


def get_growth_config() -> Dict[str, Any]:
    from .database import get_db

    merged = dict(DEFAULT_GROWTH_CONFIG)
    with get_db() as conn:
        row = conn.execute("SELECT value FROM app_settings WHERE key = 'growth_config'").fetchone()
    if row and row["value"]:
        try:
            data = json.loads(row["value"])
            if isinstance(data, dict):
                merged.update(data)
        except Exception:
            pass
    return merged


def log_admin_audit(actor: str, action: str, details: str = "") -> None:
    import uuid
    from .database import get_db, utc_now_iso

    try:
        with get_db() as conn:
            conn.execute(
                "INSERT INTO audit_logs (id, actor, action, details, created_at) VALUES (?, ?, ?, ?, ?)",
                (uuid.uuid4().hex[:10], actor, action, details[:300], utc_now_iso()),
            )
    except Exception:
        pass


@router.get("/growth-config")
async def admin_get_growth_config(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    return get_growth_config()


@router.put("/growth-config")
async def admin_put_growth_config(
    body: Dict[str, Any],
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    cur = get_growth_config()
    for k in DEFAULT_GROWTH_CONFIG.keys():
        if k in body:
            cur[k] = body[k]
    with get_db() as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('growth_config', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (json.dumps(cur),),
        )
    log_admin_audit(admin.get("sub", "admin"), "update_growth_config", "Updated popup/ad/whatsapp/SEO/referral settings")
    return cur


@router.get("/feedback")
async def admin_list_feedback(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    from .database import get_db

    with get_db() as conn:
        rows = conn.execute(
            "SELECT * FROM feedback_inbox ORDER BY CASE WHEN status='open' THEN 0 ELSE 1 END, created_at DESC LIMIT 100"
        ).fetchall()
    return {"items": [dict(r) for r in rows]}


@router.put("/feedback/{fb_id}/status")
async def admin_update_feedback_status(
    fb_id: str,
    body: Dict[str, str],
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    st = "resolved" if (body.get("status") or "").lower() == "resolved" else "open"
    with get_db() as conn:
        conn.execute("UPDATE feedback_inbox SET status = ? WHERE id = ?", (st, fb_id))
    log_admin_audit(admin.get("sub", "admin"), "feedback_status", f"{fb_id} -> {st}")
    return {"id": fb_id, "status": st}


@router.delete("/feedback/{fb_id}")
async def admin_delete_feedback(
    fb_id: str,
    _: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    with get_db() as conn:
        conn.execute("DELETE FROM feedback_inbox WHERE id = ?", (fb_id,))
    return {"deleted": True, "id": fb_id}


@router.post("/storage/purge")
async def admin_purge_temp_storage(admin: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    """One-click immediate cleanup of all temporary PDF files."""
    removed_files = 0
    freed_bytes = 0
    tmp = settings.temp_dir_path
    if tmp.exists():
        for child in list(tmp.iterdir()):
            try:
                if child.is_file():
                    freed_bytes += child.stat().st_size
                    child.unlink(missing_ok=True)
                    removed_files += 1
                elif child.is_dir():
                    for sub in child.rglob("*"):
                        if sub.is_file():
                            freed_bytes += sub.stat().st_size
                            removed_files += 1
                    shutil.rmtree(child, ignore_errors=True)
            except Exception:
                pass
    log_admin_audit(admin.get("sub", "admin"), "purge_temp_storage", f"Removed {removed_files} files ({freed_bytes} bytes)")
    return {"purged": True, "removed_files": removed_files, "freed_bytes": freed_bytes}


@router.put("/change-password")
async def admin_change_password(
    body: Dict[str, str],
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    new_pw = (body.get("new_password") or "").strip()
    if len(new_pw) < 6:
        raise HTTPException(status_code=400, detail="New password must be at least 6 characters.")
    pw_hash = _hash_admin_pw(new_pw)
    with get_db() as conn:
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES ('admin_password_hash', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (pw_hash,),
        )
        conn.execute("DELETE FROM app_settings WHERE key = 'admin_password_override'")
    log_admin_audit(admin.get("sub", "admin"), "change_admin_password", "Updated admin console password (PBKDF2 hashed)")
    return {"updated": True}


@router.get("/audit-logs")
async def admin_get_audit_logs(_: Dict[str, Any] = Depends(require_admin)) -> Dict[str, Any]:
    from .database import get_db

    with get_db() as conn:
        rows = conn.execute("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 80").fetchall()
    return {"items": [dict(r) for r in rows]}


@router.get("/config/export")
async def admin_export_full_config(_: Dict[str, Any] = Depends(require_admin)) -> Response:
    from .database import get_db

    with get_db() as conn:
        rows = conn.execute("SELECT key, value FROM app_settings WHERE key NOT IN ('admin_password_override', 'admin_password_hash', 'gemini_api_key', 'ollama_api_key')").fetchall()
    payload = {r["key"]: r["value"] for r in rows}
    return Response(
        content=json.dumps(payload, indent=2),
        media_type="application/json",
        headers={"Content-Disposition": 'attachment; filename="rimx_config_snapshot.json"'},
    )


@router.post("/config/import")
async def admin_import_full_config(
    body: Dict[str, Any],
    admin: Dict[str, Any] = Depends(require_admin),
) -> Dict[str, Any]:
    from .database import get_db

    if not isinstance(body, dict):
        raise HTTPException(status_code=400, detail="Invalid JSON snapshot.")
    imported = 0
    with get_db() as conn:
        for k, v in body.items():
            if k in {"admin_password_override", "admin_password_hash"}:
                continue
            conn.execute(
                "INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (str(k), str(v) if not isinstance(v, (dict, list)) else json.dumps(v)),
            )
            imported += 1
    log_admin_audit(admin.get("sub", "admin"), "import_config", f"Imported {imported} setting key(s)")
    return {"imported": imported}
