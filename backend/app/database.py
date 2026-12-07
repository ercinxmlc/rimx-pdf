from __future__ import annotations

import asyncio
import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Generator, List, Optional, Set

from .config import settings


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def utc_future_iso(minutes: int) -> str:
    return (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()


class LogBroadcaster:
    """In-memory pub/sub for streaming live log events over SSE to Admin Dashboard."""

    def __init__(self) -> None:
        self._subscribers: Set[asyncio.Queue[str]] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def set_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(self) -> asyncio.Queue[str]:
        q: asyncio.Queue[str] = asyncio.Queue(maxsize=100)
        self._subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue[str]) -> None:
        self._subscribers.discard(q)

    def publish(self, event_type: str, payload: Dict[str, Any]) -> None:
        if not self._subscribers:
            return
        message = json.dumps({"event": event_type, "data": payload}, default=str)

        def _dispatch() -> None:
            dead: List[asyncio.Queue[str]] = []
            for q in list(self._subscribers):
                try:
                    q.put_nowait(message)
                except asyncio.QueueFull:
                    dead.append(q)
            for q in dead:
                self._subscribers.discard(q)

        try:
            running_loop = asyncio.get_running_loop()
            running_loop.call_soon(_dispatch)
        except RuntimeError:
            if self._loop and self._loop.is_running():
                self._loop.call_soon_threadsafe(_dispatch)


broadcaster = LogBroadcaster()


_db_initialized_inode: Optional[tuple] = None


def _ensure_tables(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS job_logs (
            id TEXT PRIMARY KEY,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            tool TEXT NOT NULL,
            mode TEXT NOT NULL DEFAULT 'server',
            original_filename TEXT NOT NULL,
            output_filename TEXT,
            input_path TEXT,
            output_path TEXT,
            input_size_bytes INTEGER DEFAULT 0,
            output_size_bytes INTEGER DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'processing',
            client_ip TEXT DEFAULT '',
            duration_ms INTEGER DEFAULT 0,
            details TEXT DEFAULT '',
            error_message TEXT DEFAULT '',
            file_exists INTEGER DEFAULT 0
        );
        """
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_logs_created_at ON job_logs(created_at DESC);"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_logs_status ON job_logs(status);"
    )
    conn.execute(
        "CREATE INDEX IF NOT EXISTS idx_job_logs_expires_at ON job_logs(expires_at);"
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            plan TEXT NOT NULL DEFAULT 'free',
            status TEXT NOT NULL DEFAULT 'active',
            plan_expires_at TEXT,
            custom_daily_limit INTEGER,
            notes TEXT DEFAULT '',
            daily_used INTEGER NOT NULL DEFAULT 0,
            daily_reset_date TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        """
    )
    # Self-healing column migrations for existing users tables
    existing_cols = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
    for col_name, col_def in [
        ("status", "TEXT NOT NULL DEFAULT 'active'"),
        ("plan_expires_at", "TEXT"),
        ("custom_daily_limit", "INTEGER"),
        ("notes", "TEXT DEFAULT ''"),
        ("referral_code", "TEXT"),
        ("referred_by", "TEXT"),
        ("referral_count", "INTEGER NOT NULL DEFAULT 0"),
        ("email_verified", "INTEGER NOT NULL DEFAULT 1"),
        ("otp_code", "TEXT"),
        ("otp_expires_at", "TEXT"),
        ("otp_purpose", "TEXT"),
        ("token_version", "INTEGER NOT NULL DEFAULT 1"),
        ("totp_secret", "TEXT"),
        ("totp_enabled", "INTEGER NOT NULL DEFAULT 0"),
        ("login_alert_enabled", "INTEGER NOT NULL DEFAULT 1"),
        ("last_login_at", "TEXT"),
        ("last_login_ip", "TEXT"),
        ("last_login_ua", "TEXT"),
    ]:
        if col_name not in existing_cols:
            conn.execute(f"ALTER TABLE users ADD COLUMN {col_name} {col_def};")

    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS upgrade_requests (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            user_name TEXT NOT NULL,
            user_email TEXT NOT NULL,
            requested_plan TEXT NOT NULL DEFAULT 'pro',
            payment_method TEXT DEFAULT '',
            tx_id TEXT DEFAULT '',
            note TEXT DEFAULT '',
            amount TEXT DEFAULT '',
            duration_days INTEGER DEFAULT 30,
            sender_number TEXT DEFAULT '',
            status TEXT NOT NULL DEFAULT 'pending',
            created_at TEXT NOT NULL,
            resolved_at TEXT
        );
        """
    )
    existing_req_cols = {r[1] for r in conn.execute("PRAGMA table_info(upgrade_requests)").fetchall()}
    for col_name, col_def in [
        ("amount", "TEXT DEFAULT ''"),
        ("duration_days", "INTEGER DEFAULT 30"),
        ("sender_number", "TEXT DEFAULT ''"),
    ]:
        if col_name not in existing_req_cols:
            conn.execute(f"ALTER TABLE upgrade_requests ADD COLUMN {col_name} {col_def};")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS api_keys (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            key_prefix TEXT NOT NULL,
            key_hash TEXT UNIQUE NOT NULL,
            rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
            requests_count INTEGER NOT NULL DEFAULT 0,
            last_used_at TEXT,
            status TEXT NOT NULL DEFAULT 'active',
            created_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS promo_codes (
            id TEXT PRIMARY KEY,
            code TEXT UNIQUE NOT NULL,
            plan TEXT NOT NULL DEFAULT 'pro',
            duration_days INTEGER NOT NULL DEFAULT 30,
            max_uses INTEGER NOT NULL DEFAULT 100,
            used_count INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS feedback_inbox (
            id TEXT PRIMARY KEY,
            user_name TEXT DEFAULT 'Anonymous',
            user_email TEXT DEFAULT '',
            category TEXT NOT NULL DEFAULT 'support',
            message TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'open',
            created_at TEXT NOT NULL
        );
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS audit_logs (
            id TEXT PRIMARY KEY,
            actor TEXT NOT NULL DEFAULT 'admin',
            action TEXT NOT NULL,
            details TEXT DEFAULT '',
            created_at TEXT NOT NULL
        );
        """
    )


@contextmanager
def get_db() -> Generator[sqlite3.Connection, None, None]:
    global _db_initialized_inode
    db_path = settings.database_file_path
    db_path.parent.mkdir(parents=True, exist_ok=True)
    existed = db_path.exists() and db_path.stat().st_size > 0
    conn = sqlite3.connect(str(db_path), timeout=15.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        stat = db_path.stat()
        sig = (stat.st_ino, stat.st_dev)
        if not existed or _db_initialized_inode != sig:
            _ensure_tables(conn)
            _db_initialized_inode = sig
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with get_db() as conn:
        _ensure_tables(conn)


def _row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    d = dict(row)
    d["file_exists"] = bool(d.get("file_exists", 0))
    return d


def create_job_log(
    *,
    job_id: str,
    tool: str,
    mode: str,
    original_filename: str,
    input_path: Optional[str] = None,
    input_size_bytes: int = 0,
    client_ip: str = "",
    status: str = "processing",
    details: str = "",
) -> Dict[str, Any]:
    created_at = utc_now_iso()
    expires_at = utc_future_iso(settings.FILE_RETENTION_MINUTES)
    with get_db() as conn:
        conn.execute(
            """
            INSERT INTO job_logs (
                id, created_at, expires_at, tool, mode,
                original_filename, input_path, input_size_bytes,
                status, client_ip, details, file_exists
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                job_id,
                created_at,
                expires_at,
                tool,
                mode,
                original_filename,
                input_path,
                input_size_bytes,
                status,
                client_ip,
                details,
                1 if input_path else 0,
            ),
        )
        row = conn.execute("SELECT * FROM job_logs WHERE id = ?", (job_id,)).fetchone()
    record = _row_to_dict(row)
    broadcaster.publish("job_created", record)
    return record


def update_job_log(
    job_id: str,
    *,
    status: Optional[str] = None,
    output_filename: Optional[str] = None,
    output_path: Optional[str] = None,
    output_size_bytes: Optional[int] = None,
    duration_ms: Optional[int] = None,
    details: Optional[str] = None,
    error_message: Optional[str] = None,
    file_exists: Optional[bool] = None,
) -> Optional[Dict[str, Any]]:
    updates: List[str] = []
    values: List[Any] = []

    if status is not None:
        updates.append("status = ?")
        values.append(status)
    if output_filename is not None:
        updates.append("output_filename = ?")
        values.append(output_filename)
    if output_path is not None:
        updates.append("output_path = ?")
        values.append(output_path)
    if output_size_bytes is not None:
        updates.append("output_size_bytes = ?")
        values.append(output_size_bytes)
    if duration_ms is not None:
        updates.append("duration_ms = ?")
        values.append(duration_ms)
    if details is not None:
        updates.append("details = ?")
        values.append(details)
    if error_message is not None:
        updates.append("error_message = ?")
        values.append(error_message)
    if file_exists is not None:
        updates.append("file_exists = ?")
        values.append(1 if file_exists else 0)

    if not updates:
        return get_job_log(job_id)

    values.append(job_id)
    with get_db() as conn:
        conn.execute(
            f"UPDATE job_logs SET {', '.join(updates)} WHERE id = ?",
            values,
        )
        row = conn.execute("SELECT * FROM job_logs WHERE id = ?", (job_id,)).fetchone()

    if not row:
        return None
    record = _row_to_dict(row)
    broadcaster.publish("job_updated", record)
    return record


def get_job_log(job_id: str) -> Optional[Dict[str, Any]]:
    with get_db() as conn:
        row = conn.execute("SELECT * FROM job_logs WHERE id = ?", (job_id,)).fetchone()
    return _row_to_dict(row) if row else None


def list_job_logs(
    *,
    tool: Optional[str] = None,
    status: Optional[str] = None,
    search: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
) -> Dict[str, Any]:
    where_clauses: List[str] = []
    params: List[Any] = []

    if tool:
        where_clauses.append("tool = ?")
        params.append(tool)
    if status:
        where_clauses.append("status = ?")
        params.append(status)
    if search:
        where_clauses.append(
            "(original_filename LIKE ? OR output_filename LIKE ? OR id LIKE ? OR tool LIKE ? OR client_ip LIKE ?)"
        )
        like = f"%{search}%"
        params.extend([like, like, like, like, like])

    where_sql = f"WHERE {' AND '.join(where_clauses)}" if where_clauses else ""

    with get_db() as conn:
        total = conn.execute(
            f"SELECT COUNT(*) FROM job_logs {where_sql}", params
        ).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT * FROM job_logs
            {where_sql}
            ORDER BY created_at DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

    return {
        "total": total,
        "items": [_row_to_dict(r) for r in rows],
    }


def get_admin_stats() -> Dict[str, Any]:
    with get_db() as conn:
        total_jobs = conn.execute("SELECT COUNT(*) FROM job_logs").fetchone()[0]
        completed_jobs = conn.execute(
            "SELECT COUNT(*) FROM job_logs WHERE status = 'completed'"
        ).fetchone()[0]
        failed_jobs = conn.execute(
            "SELECT COUNT(*) FROM job_logs WHERE status = 'failed'"
        ).fetchone()[0]
        active_files = conn.execute(
            "SELECT COUNT(*) FROM job_logs WHERE file_exists = 1"
        ).fetchone()[0]
        tool_rows = conn.execute(
            "SELECT tool, COUNT(*) as count FROM job_logs GROUP BY tool ORDER BY count DESC"
        ).fetchall()

    # Calculate actual disk usage of temp_files directory
    temp_dir = settings.temp_dir_path
    disk_bytes = 0
    file_count = 0
    if temp_dir.exists():
        for p in temp_dir.rglob("*"):
            if p.is_file() and p.name != ".gitkeep":
                try:
                    disk_bytes += p.stat().st_size
                    file_count += 1
                except OSError:
                    pass

    return {
        "total_jobs": total_jobs,
        "completed_jobs": completed_jobs,
        "failed_jobs": failed_jobs,
        "active_file_jobs": active_files,
        "temp_files_on_disk": file_count,
        "temp_disk_usage_bytes": disk_bytes,
        "retention_minutes": get_runtime_settings()["file_retention_minutes"],
        "tool_breakdown": {r["tool"]: r["count"] for r in tool_rows},
    }


def get_runtime_settings() -> Dict[str, int]:
    defaults = {
        "max_file_size_mb": settings.MAX_FILE_SIZE_MB,
        "file_retention_minutes": settings.FILE_RETENTION_MINUTES,
        "rate_limit_per_min": 60,
    }
    try:
        with get_db() as conn:
            rows = conn.execute("SELECT key, value FROM app_settings").fetchall()
        for r in rows:
            if r["key"] in defaults:
                defaults[r["key"]] = int(r["value"])
    except Exception:
        pass
    return defaults


def update_runtime_settings(
    *,
    max_file_size_mb: Optional[int] = None,
    file_retention_minutes: Optional[int] = None,
    rate_limit_per_min: Optional[int] = None,
) -> Dict[str, int]:
    updates: Dict[str, int] = {}
    if max_file_size_mb is not None:
        updates["max_file_size_mb"] = max(1, min(1024, int(max_file_size_mb)))
    if file_retention_minutes is not None:
        updates["file_retention_minutes"] = max(5, min(10080, int(file_retention_minutes)))
    if rate_limit_per_min is not None:
        updates["rate_limit_per_min"] = max(5, min(1000, int(rate_limit_per_min)))

    if updates:
        with get_db() as conn:
            for k, v in updates.items():
                conn.execute(
                    "INSERT INTO app_settings (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (k, str(v)),
                )
    current = get_runtime_settings()
    broadcaster.publish("settings_updated", current)
    return current


def get_admin_analytics(days: int = 7) -> Dict[str, Any]:
    now = datetime.now(timezone.utc)
    day_keys = [
        (now - timedelta(days=i)).strftime("%Y-%m-%d")
        for i in range(days - 1, -1, -1)
    ]
    daily_counts = {k: 0 for k in day_keys}

    with get_db() as conn:
        rows = conn.execute(
            """
            SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS cnt
            FROM job_logs
            WHERE substr(created_at, 1, 10) >= ?
            GROUP BY day
            """,
            (day_keys[0],),
        ).fetchall()
        for r in rows:
            if r["day"] in daily_counts:
                daily_counts[r["day"]] = r["cnt"]

        top_tools = conn.execute(
            """
            SELECT tool, COUNT(*) AS cnt
            FROM job_logs
            GROUP BY tool
            ORDER BY cnt DESC
            LIMIT 10
            """
        ).fetchall()

        mode_rows = conn.execute(
            "SELECT mode, COUNT(*) AS cnt FROM job_logs GROUP BY mode"
        ).fetchall()

    return {
        "days": day_keys,
        "daily_counts": [daily_counts[k] for k in day_keys],
        "top_tools": [{"tool": r["tool"], "count": r["cnt"]} for r in top_tools],
        "modes": {r["mode"]: r["cnt"] for r in mode_rows},
    }


DEFAULT_FEATURE_FLAGS = {
    "doyel_bird": True,
    "neon_trail": True,
    "user_accounts": True,
    "share_qr": True,
    "lang_toggle": True,
    "cmd_palette": True,
}

DEFAULT_BRANDING = {
    "brand_name": "RimX",
    "hero_title": "We help with your PDF tasks",
    "hero_subtitle": "Easy, pleasant and productive PDF editor — fast & private",
    "footer_text": "© RimX PDF Suite • All-in-One PDF Editor & Tools",
    "accent_theme": "indigo",
}


def get_admin_config() -> Dict[str, Any]:
    """Read feature flags, disabled tools, custom tools, branding, maintenance, banner, Telegram & IP blocklist."""
    cfg: Dict[str, Any] = {
        "disabled_tools": [],
        "announcement_enabled": False,
        "announcement_text": "",
        "blocked_ips": [],
        "feature_flags": dict(DEFAULT_FEATURE_FLAGS),
        "custom_tools": [],
        "branding": dict(DEFAULT_BRANDING),
        "maintenance_enabled": False,
        "maintenance_message": "RimX is undergoing scheduled maintenance. Please check back shortly.",
        "telegram_alerts_enabled": False,
        "telegram_bot_token": "",
        "telegram_chat_id": "",
    }
    keys = (
        "disabled_tools", "announcement_enabled", "announcement_text", "blocked_ips",
        "feature_flags", "custom_tools", "branding",
        "maintenance_enabled", "maintenance_message",
        "telegram_alerts_enabled", "telegram_bot_token", "telegram_chat_id",
    )
    try:
        placeholders = ",".join("?" for _ in keys)
        with get_db() as conn:
            rows = conn.execute(
                f"SELECT key, value FROM app_settings WHERE key IN ({placeholders})",
                keys,
            ).fetchall()
        for r in rows:
            k, v = r["key"], r["value"]
            if k in ("disabled_tools", "blocked_ips"):
                try:
                    parsed = json.loads(v)
                    if isinstance(parsed, list):
                        cfg[k] = [str(x).strip() for x in parsed if str(x).strip()]
                except Exception:
                    pass
            elif k == "custom_tools":
                try:
                    parsed = json.loads(v)
                    if isinstance(parsed, list):
                        cfg[k] = parsed
                except Exception:
                    pass
            elif k == "feature_flags":
                try:
                    parsed = json.loads(v)
                    if isinstance(parsed, dict):
                        cfg[k] = {**DEFAULT_FEATURE_FLAGS, **{fk: bool(fv) for fk, fv in parsed.items()}}
                except Exception:
                    pass
            elif k == "branding":
                try:
                    parsed = json.loads(v)
                    if isinstance(parsed, dict):
                        cfg[k] = {**DEFAULT_BRANDING, **{bk: str(bv) for bk, bv in parsed.items() if bv is not None}}
                except Exception:
                    pass
            elif k in ("announcement_enabled", "maintenance_enabled", "telegram_alerts_enabled"):
                cfg[k] = v == "1"
            else:
                cfg[k] = v
    except Exception:
        pass
    return cfg


def update_admin_config(
    *,
    disabled_tools: Optional[List[str]] = None,
    announcement_enabled: Optional[bool] = None,
    announcement_text: Optional[str] = None,
    blocked_ips: Optional[List[str]] = None,
    feature_flags: Optional[Dict[str, bool]] = None,
    custom_tools: Optional[List[Dict[str, Any]]] = None,
    branding: Optional[Dict[str, str]] = None,
    maintenance_enabled: Optional[bool] = None,
    maintenance_message: Optional[str] = None,
    telegram_alerts_enabled: Optional[bool] = None,
    telegram_bot_token: Optional[str] = None,
    telegram_chat_id: Optional[str] = None,
) -> Dict[str, Any]:
    pairs: Dict[str, str] = {}
    if disabled_tools is not None:
        pairs["disabled_tools"] = json.dumps(sorted(set(str(x).strip() for x in disabled_tools if str(x).strip())))
    if announcement_enabled is not None:
        pairs["announcement_enabled"] = "1" if announcement_enabled else "0"
    if announcement_text is not None:
        pairs["announcement_text"] = announcement_text.strip()[:400]
    if blocked_ips is not None:
        pairs["blocked_ips"] = json.dumps(sorted(set(str(x).strip() for x in blocked_ips if str(x).strip())))
    if feature_flags is not None:
        merged = {**DEFAULT_FEATURE_FLAGS, **{k: bool(v) for k, v in feature_flags.items()}}
        pairs["feature_flags"] = json.dumps(merged)
    if custom_tools is not None:
        pairs["custom_tools"] = json.dumps(custom_tools[:30])
    if branding is not None:
        merged_b = {**DEFAULT_BRANDING, **{k: str(v).strip()[:200] for k, v in branding.items() if v is not None}}
        pairs["branding"] = json.dumps(merged_b)
    if maintenance_enabled is not None:
        pairs["maintenance_enabled"] = "1" if maintenance_enabled else "0"
    if maintenance_message is not None:
        pairs["maintenance_message"] = maintenance_message.strip()[:400]
    if telegram_alerts_enabled is not None:
        pairs["telegram_alerts_enabled"] = "1" if telegram_alerts_enabled else "0"
    if telegram_bot_token is not None:
        pairs["telegram_bot_token"] = telegram_bot_token.strip()[:200]
    if telegram_chat_id is not None:
        pairs["telegram_chat_id"] = telegram_chat_id.strip()[:100]

    if pairs:
        with get_db() as conn:
            for k, v in pairs.items():
                conn.execute(
                    "INSERT INTO app_settings (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (k, v),
                )
    updated = get_admin_config()
    broadcaster.publish("config_updated", updated)
    return updated


def send_telegram_alert(text: str) -> Dict[str, Any]:
    """Send an instant alert to configured Telegram bot (no-op if disabled)."""
    import urllib.parse
    import urllib.request

    cfg = get_admin_config()
    if not cfg.get("telegram_alerts_enabled") or not cfg.get("telegram_bot_token") or not cfg.get("telegram_chat_id"):
        return {"sent": False, "reason": "Telegram alerts not enabled or missing bot token/chat ID."}
    try:
        url = f"https://api.telegram.org/bot{cfg['telegram_bot_token']}/sendMessage"
        data = urllib.parse.urlencode({"chat_id": cfg["telegram_chat_id"], "text": f"🛡️ RimX Alert:\n{text}"}).encode()
        req = urllib.request.Request(url, data=data, method="POST")
        with urllib.request.urlopen(req, timeout=8) as r:
            return {"sent": r.status == 200}
    except Exception as exc:
        return {"sent": False, "reason": str(exc)}


def clear_job_logs() -> int:
    with get_db() as conn:
        cur = conn.execute("DELETE FROM job_logs")
        deleted = cur.rowcount
    broadcaster.publish("logs_cleared", {"deleted": deleted})
    return deleted
