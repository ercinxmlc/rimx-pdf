from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Set

from .config import settings
from .database import broadcaster, get_db, utc_now_iso

logger = logging.getLogger("pdf_suite.cleanup")


def _safe_resolve_temp_path(rel_path: str | None) -> Path | None:
    if not rel_path:
        return None
    temp_root = settings.temp_dir_path.resolve()
    candidate = (temp_root / rel_path).resolve()
    try:
        candidate.relative_to(temp_root)
    except ValueError:
        return None
    return candidate


def delete_job_files(job_id: str, new_status: str = "deleted") -> Dict[str, Any]:
    """Delete temp input/output files for a specific job and sync DB state."""
    deleted_files = 0
    freed_bytes = 0

    with get_db() as conn:
        row = conn.execute(
            "SELECT id, input_path, output_path, status FROM job_logs WHERE id = ?",
            (job_id,),
        ).fetchone()
        if not row:
            return {"found": False, "deleted_files": 0, "freed_bytes": 0}

        for col in ("input_path", "output_path"):
            p = _safe_resolve_temp_path(row[col])
            if p and p.exists() and p.is_file():
                try:
                    freed_bytes += p.stat().st_size
                    p.unlink()
                    deleted_files += 1
                except OSError as exc:
                    logger.warning("Failed deleting %s: %s", p, exc)

        # Clean up job directory if empty
        job_dir = _safe_resolve_temp_path(job_id)
        if job_dir and job_dir.exists() and job_dir.is_dir():
            try:
                if not any(job_dir.iterdir()):
                    job_dir.rmdir()
            except OSError:
                pass

        conn.execute(
            "UPDATE job_logs SET file_exists = 0, status = ? WHERE id = ?",
            (new_status, job_id),
        )
        updated_row = conn.execute(
            "SELECT * FROM job_logs WHERE id = ?", (job_id,)
        ).fetchone()

    record = dict(updated_row)
    record["file_exists"] = bool(record.get("file_exists", 0))
    broadcaster.publish("job_updated", record)
    return {
        "found": True,
        "deleted_files": deleted_files,
        "freed_bytes": freed_bytes,
        "job": record,
    }


def run_cleanup(force_all: bool = False) -> Dict[str, Any]:
    """
    Auto-delete expired temporary files (or all temp files if force_all=True),
    sync DB state, and remove orphaned files in TEMP_DIR.
    """
    now_iso = utc_now_iso()
    temp_root = settings.temp_dir_path.resolve()

    deleted_files = 0
    updated_jobs = 0
    orphans_removed = 0
    freed_bytes = 0

    active_referenced_paths: Set[Path] = set()

    with get_db() as conn:
        if force_all:
            rows = conn.execute(
                "SELECT id, input_path, output_path, status FROM job_logs WHERE file_exists = 1"
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT id, input_path, output_path, status
                FROM job_logs
                WHERE file_exists = 1 AND expires_at <= ?
                """,
                (now_iso,),
            ).fetchall()

        for row in rows:
            job_id = row["id"]
            for col in ("input_path", "output_path"):
                p = _safe_resolve_temp_path(row[col])
                if p and p.exists() and p.is_file():
                    try:
                        freed_bytes += p.stat().st_size
                        p.unlink()
                        deleted_files += 1
                    except OSError as exc:
                        logger.warning("Cleanup could not delete %s: %s", p, exc)

            job_dir = _safe_resolve_temp_path(job_id)
            if job_dir and job_dir.exists() and job_dir.is_dir():
                try:
                    if not any(job_dir.iterdir()):
                        job_dir.rmdir()
                except OSError:
                    pass

            next_status = "deleted" if force_all else "expired"
            if row["status"] == "failed":
                next_status = "failed"
            conn.execute(
                "UPDATE job_logs SET file_exists = 0, status = ? WHERE id = ?",
                (next_status, job_id),
            )
            updated_jobs += 1

        # Collect still-active paths so we don't delete them during orphan sweep
        active_rows = conn.execute(
            "SELECT input_path, output_path FROM job_logs WHERE file_exists = 1"
        ).fetchall()
        for r in active_rows:
            for col in ("input_path", "output_path"):
                p = _safe_resolve_temp_path(r[col])
                if p:
                    active_referenced_paths.add(p)

    # Sweep orphaned files in temp_files/
    now_ts = time.time()
    grace_seconds = 0 if force_all else 300  # 5 min grace for in-flight uploads
    if temp_root.exists():
        for path in list(temp_root.rglob("*")):
            if path.is_file() and path.name != ".gitkeep":
                resolved = path.resolve()
                if resolved not in active_referenced_paths:
                    try:
                        age = now_ts - resolved.stat().st_mtime
                        if age >= grace_seconds:
                            freed_bytes += resolved.stat().st_size
                            resolved.unlink()
                            orphans_removed += 1
                    except OSError:
                        pass
        # Remove empty subdirectories
        for path in sorted(temp_root.rglob("*"), reverse=True):
            if path.is_dir():
                try:
                    if not any(path.iterdir()):
                        path.rmdir()
                except OSError:
                    pass

    summary = {
        "deleted_files": deleted_files,
        "updated_jobs": updated_jobs,
        "orphans_removed": orphans_removed,
        "freed_bytes": freed_bytes,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }

    if deleted_files > 0 or updated_jobs > 0 or orphans_removed > 0 or force_all:
        broadcaster.publish("cleanup_completed", summary)

    return summary


async def cleanup_worker(stop_event: asyncio.Event) -> None:
    """Periodic background cleanup loop."""
    interval = max(10, settings.CLEANUP_INTERVAL_SECONDS)
    logger.info("Cleanup worker started (interval=%ss, retention=%sm)", interval, settings.FILE_RETENTION_MINUTES)
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(run_cleanup, False)
        except Exception as exc:
            logger.exception("Cleanup worker error: %s", exc)
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            continue
