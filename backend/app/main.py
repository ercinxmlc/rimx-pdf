from __future__ import annotations

import asyncio
import logging
import re
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from collections import defaultdict, deque
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from .admin_routes import get_banner_custom, get_growth_config, router as admin_router, verify_and_track_api_key
from .user_routes import get_plan_settings, router as user_router
from .cleanup import cleanup_worker
from .config import settings
from .database import (
    broadcaster,
    create_job_log,
    get_admin_config,
    get_job_log,
    get_runtime_settings,
    init_db,
    update_job_log,
)
from .models import ClientEventRequest, ProcessResponse
from .pdf_engine import (
    PDFEngineError,
    ai_analyze_contract_or_visa,
    ai_chat_pdf,
    alternate_mix_pdfs,
    batch_process_pdfs,
    bates_numbering,
    capture_url_to_file,
    clean_scanned_pdf,
    compare_pdfs,
    compress_pdf,
    compress_pdf_exact_kb,
    create_bookmarks,
    create_form_fields,
    crop_pdf,
    crop_shipping_label_4x6,
    deskew_pdf,
    edit_metadata,
    extract_images_from_pdf,
    extract_tables_to_spreadsheet,
    flatten_pdf,
    flip_pdf,
    generate_bulk_docs_zip,
    generate_qr_png_bytes,
    generate_self_signed_p12,
    generate_template_pdf,
    get_engine_capabilities,
    grayscale_pdf,
    header_footer_pdf,
    html_to_pdf,
    inspect_pdf_forensics,
    lock_pdf,
    make_booklet_pdf,
    make_nid_card_pdf,
    make_passport_photo_sheet_pdf,
    normalize_pdf_page_sizes,
    nup_pdf,
    ocr_pdf,
    office_or_markdown_to_pdf,
    page_numbers_pdf,
    pdf_to_docx,
    pdf_to_excel,
    pdf_to_images,
    pdf_to_long_image,
    pdf_to_ppt,
    pdf_to_text,
    recolor_pdf,
    redact_pdf_permanent,
    remove_annotations,
    remove_blank_and_duplicate_pages,
    rename_pdf_by_text,
    repair_pdf,
    resize_pdf,
    reverse_or_filter_pages,
    scrub_pdf_privacy,
    split_by_bookmarks,
    split_by_pages,
    split_by_size,
    split_by_text,
    split_in_half,
    stamp_qr_or_barcode,
    stamp_round_office_seal,
    sign_pdf_with_p12,
    translate_pdf,
    unlock_pdf,
    verify_pdf_pki,
    word_to_pdf,
)

logging.basicConfig(
    level=logging.INFO if settings.DEBUG else logging.WARNING,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("pdf_suite.main")


@asynccontextmanager
async def lifespan(_app: FastAPI):
    settings.temp_dir_path.mkdir(parents=True, exist_ok=True)
    init_db()
    # Load saved Gemini & Ollama API keys/config from app_settings if present
    try:
        from .database import get_db
        with get_db() as _conn:
            for _k, _attr in [
                ("gemini_api_key", "GEMINI_API_KEY"),
                ("ollama_url", "OLLAMA_URL"),
                ("ollama_api_key", "OLLAMA_API_KEY"),
                ("ollama_model", "OLLAMA_MODEL"),
                ("admin_password_override", "ADMIN_PASSWORD"),
            ]:
                _row = _conn.execute("SELECT value FROM app_settings WHERE key = ?", (_k,)).fetchone()
                if _row and _row["value"]:
                    setattr(settings, _attr, _row["value"])
    except Exception:
        pass
    broadcaster.set_loop(asyncio.get_running_loop())

    stop_event = asyncio.Event()
    cleanup_task = asyncio.create_task(cleanup_worker(stop_event))
    logger.info("%s started on %s:%s", settings.APP_NAME, settings.APP_HOST, settings.APP_PORT)
    try:
        yield
    finally:
        stop_event.set()
        cleanup_task.cancel()
        try:
            await cleanup_task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title=settings.APP_NAME,
    version="2.0.0",
    lifespan=lifespan,
    docs_url="/docs" if settings.DEBUG else None,
    redoc_url="/redoc" if settings.DEBUG else None,
    openapi_url="/openapi.json" if settings.DEBUG else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(admin_router)
app.include_router(user_router)


@app.exception_handler(Exception)
async def global_json_exception_handler(_request: Request, exc: Exception):
    logger.exception("Unhandled server exception: %s", exc)
    msg = f"Server error: {exc}" if settings.DEBUG else "Internal server error."
    return JSONResponse(status_code=500, content={"detail": msg})

# Lightweight per-IP sliding-window rate limiter controlled via Admin Settings
_rate_buckets: Dict[str, deque] = defaultdict(deque)


@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/tools/") or path.startswith("/api/auth/"):
        ip = _client_ip(request)
        cfg = get_admin_config()
        if ip in cfg.get("blocked_ips", []):
            return JSONResponse(
                status_code=403,
                content={"detail": f"Access denied: IP {ip} is blocked by administrator."},
            )
    if path.startswith("/api/tools/"):
        # Optional Developer API Key verification & usage tracking
        api_key_hdr = request.headers.get("x-api-key")
        if api_key_hdr:
            key_rec = verify_and_track_api_key(api_key_hdr.strip())
            if not key_rec:
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Invalid or revoked X-API-Key header."},
                )
        ip = _client_ip(request)
        limit = get_runtime_settings().get("rate_limit_per_min", 60)
        now = time.time()
        q = _rate_buckets[ip]
        while q and now - q[0] > 60.0:
            q.popleft()
        if len(q) >= limit:
            return JSONResponse(
                status_code=429,
                content={"detail": f"Rate limit exceeded ({limit} requests/min). Try again shortly."},
            )
        q.append(now)
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("Permissions-Policy", "geolocation=()")
    return response


def _sanitize_filename(filename: str | None, default: str = "document.pdf") -> str:
    name = Path(filename or default).name
    name = re.sub(r"[^A-Za-z0-9._\- ]+", "_", name).strip()
    return name or default


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "127.0.0.1"


async def _save_upload(
    upload: UploadFile,
    job_dir: Path,
    allowed_exts: Tuple[str, ...] = (".pdf",),
    prefix: str = "input_",
) -> Tuple[Path, str, int]:
    original_name = _sanitize_filename(upload.filename)
    if not any(original_name.lower().endswith(ext) for ext in allowed_exts):
        raise HTTPException(
            status_code=400,
            detail=f"Invalid file type. Allowed: {', '.join(allowed_exts)}",
        )

    input_path = job_dir / f"{prefix}{original_name}"
    total_bytes = 0
    runtime_max_mb = get_runtime_settings().get("max_file_size_mb", settings.MAX_FILE_SIZE_MB)
    max_bytes = runtime_max_mb * 1024 * 1024

    with input_path.open("wb") as out_f:
        while True:
            chunk = await upload.read(1024 * 1024)
            if not chunk:
                break
            total_bytes += len(chunk)
            if total_bytes > max_bytes:
                out_f.close()
                input_path.unlink(missing_ok=True)
                raise HTTPException(
                    status_code=413,
                    detail=f"File exceeds maximum limit of {runtime_max_mb} MB.",
                )
            out_f.write(chunk)

    if total_bytes == 0:
        input_path.unlink(missing_ok=True)
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    return input_path, original_name, total_bytes


async def _execute_server_tool(
    request: Request,
    upload: UploadFile,
    tool_name: str,
    worker_fn: Callable[[Path, Path, str], Tuple[Path, str, Dict[str, object]]],
    allowed_exts: Tuple[str, ...] = (".pdf",),
) -> ProcessResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)

    start_ts = time.perf_counter()
    input_path, original_name, input_size = await _save_upload(
        upload, job_dir, allowed_exts=allowed_exts
    )
    rel_input = str(input_path.relative_to(settings.temp_dir_path)).replace("\\", "/")

    job_record = create_job_log(
        job_id=job_id,
        tool=tool_name,
        mode="server",
        original_filename=original_name,
        input_path=rel_input,
        input_size_bytes=input_size,
        client_ip=_client_ip(request),
        status="processing",
    )

    stem = Path(original_name).stem
    try:
        output_path, output_filename, meta = await asyncio.to_thread(
            worker_fn, input_path, job_dir, stem
        )
        duration_ms = int((time.perf_counter() - start_ts) * 1000)
        output_size = output_path.stat().st_size if output_path.exists() else 0
        rel_output = str(output_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
        summary = str(meta.get("summary", "Completed"))

        updated = update_job_log(
            job_id,
            status="completed",
            output_filename=output_filename,
            output_path=rel_output,
            output_size_bytes=output_size,
            duration_ms=duration_ms,
            details=summary,
            file_exists=True,
        )
        return ProcessResponse(
            job_id=job_id,
            tool=tool_name,
            original_filename=original_name,
            output_filename=output_filename,
            input_size_bytes=input_size,
            output_size_bytes=output_size,
            duration_ms=duration_ms,
            download_url=f"/api/files/{job_id}/download",
            details=summary,
            expires_at=(updated or job_record)["expires_at"],
        )
    except PDFEngineError as exc:
        duration_ms = int((time.perf_counter() - start_ts) * 1000)
        update_job_log(
            job_id,
            status="failed",
            duration_ms=duration_ms,
            error_message=str(exc),
            file_exists=input_path.exists(),
        )
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        duration_ms = int((time.perf_counter() - start_ts) * 1000)
        logger.exception("Unexpected error in tool %s: %s", tool_name, exc)
        update_job_log(
            job_id,
            status="failed",
            duration_ms=duration_ms,
            error_message=str(exc),
            file_exists=input_path.exists(),
        )
        raise HTTPException(status_code=500, detail="Internal PDF processing error.")


async def _execute_multi_file_tool(
    request: Request,
    uploads: List[UploadFile],
    tool_name: str,
    worker_fn: Callable[[List[Path], Path], Tuple[Path, str, Dict[str, object]]],
) -> ProcessResponse:
    if not uploads:
        raise HTTPException(status_code=400, detail="Please upload at least one PDF file.")

    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    saved_paths: List[Path] = []
    names: List[str] = []
    total_in = 0
    for idx, up in enumerate(uploads):
        p, name, sz = await _save_upload(up, job_dir, prefix=f"input_{idx:02d}_")
        saved_paths.append(p)
        names.append(name)
        total_in += sz

    rel_first = str(saved_paths[0].relative_to(settings.temp_dir_path)).replace("\\", "/")
    display_in = ", ".join(names)[:220]
    job_record = create_job_log(
        job_id=job_id,
        tool=tool_name,
        mode="server",
        original_filename=display_in,
        input_path=rel_first,
        input_size_bytes=total_in,
        client_ip=_client_ip(request),
        status="processing",
    )

    try:
        output_path, output_filename, meta = await asyncio.to_thread(
            worker_fn, saved_paths, job_dir
        )
        duration_ms = int((time.perf_counter() - start_ts) * 1000)
        output_size = output_path.stat().st_size if output_path.exists() else 0
        rel_output = str(output_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
        summary = str(meta.get("summary", "Completed"))

        updated = update_job_log(
            job_id,
            status="completed",
            output_filename=output_filename,
            output_path=rel_output,
            output_size_bytes=output_size,
            duration_ms=duration_ms,
            details=summary,
            file_exists=True,
        )
        return ProcessResponse(
            job_id=job_id,
            tool=tool_name,
            original_filename=display_in,
            output_filename=output_filename,
            input_size_bytes=total_in,
            output_size_bytes=output_size,
            duration_ms=duration_ms,
            download_url=f"/api/files/{job_id}/download",
            details=summary,
            expires_at=(updated or job_record)["expires_at"],
        )
    except PDFEngineError as exc:
        duration_ms = int((time.perf_counter() - start_ts) * 1000)
        update_job_log(
            job_id,
            status="failed",
            duration_ms=duration_ms,
            error_message=str(exc),
            file_exists=True,
        )
        raise HTTPException(status_code=422, detail=str(exc))


# ---------------- Health & Capabilities ---------------- #


@app.get("/api/health")
async def health_check() -> Dict[str, object]:
    rt = get_runtime_settings()
    cfg = get_admin_config()
    return {
        "status": "ok",
        "app_name": cfg["branding"].get("brand_name") or settings.APP_NAME,
        "max_file_size_mb": rt["max_file_size_mb"],
        "retention_minutes": rt["file_retention_minutes"],
        "rate_limit_per_min": rt["rate_limit_per_min"],
        "disabled_tools": cfg["disabled_tools"],
        "feature_flags": cfg["feature_flags"],
        "custom_tools": cfg["custom_tools"],
        "branding": cfg["branding"],
        "maintenance": {
            "enabled": cfg["maintenance_enabled"],
            "message": cfg["maintenance_message"],
        },
        "announcement": {
            "enabled": cfg["announcement_enabled"],
            "text": cfg["announcement_text"],
            **get_banner_custom(),
        },
        "plan_settings": get_plan_settings(),
        "growth_config": get_growth_config(),
        "capabilities": get_engine_capabilities(),
    }


@app.get("/api/v1/ping")
async def api_v1_ping(request: Request) -> Dict[str, object]:
    """Developer API Key test endpoint (pass X-API-Key header)."""
    raw = (request.headers.get("x-api-key") or "").strip()
    if not raw:
        raise HTTPException(status_code=401, detail="Missing X-API-Key header.")
    rec = verify_and_track_api_key(raw)
    if not rec:
        raise HTTPException(status_code=401, detail="Invalid or revoked X-API-Key.")
    return {
        "ok": True,
        "service": settings.APP_NAME,
        "key_name": rec["name"],
        "requests_count": rec["requests_count"],
        "last_used_at": rec["last_used_at"],
    }


@app.post("/api/feedback")
async def submit_user_feedback(body: Dict[str, str]) -> Dict[str, object]:
    """Public endpoint for Homepage Feedback / Bug Report / Support widget."""
    from .database import get_db, send_telegram_alert, utc_now_iso

    msg = (body.get("message") or "").strip()
    if len(msg) < 3:
        raise HTTPException(status_code=400, detail="Please enter your message.")
    fid = uuid.uuid4().hex[:10]
    name = (body.get("name") or "Anonymous").strip()[:80]
    email = (body.get("email") or "").strip()[:120]
    cat = (body.get("category") or "support").strip().lower()
    if cat not in {"bug", "support", "feature"}:
        cat = "support"
    with get_db() as conn:
        conn.execute(
            "INSERT INTO feedback_inbox (id, user_name, user_email, category, message, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)",
            (fid, name, email, cat, msg[:1000], utc_now_iso()),
        )
    send_telegram_alert(f"New {cat.upper()} feedback from {name} ({email or 'no email'}): {msg[:160]}")
    # Also fire optional Discord / custom webhook if configured
    gc = get_growth_config()
    wh = (gc.get("webhook_url") or "").strip()
    if wh:
        try:
            import json as _json
            import urllib.request as _ur
            payload = _json.dumps({"content": f"💬 **RimX {cat.upper()}** from {name}: {msg[:240]}"}).encode("utf-8")
            _ur.urlopen(_ur.Request(wh, data=payload, headers={"Content-Type": "application/json"}, method="POST"), timeout=4)
        except Exception:
            pass
    return {"submitted": True, "id": fid, "message": "Thank you! Your message was sent to the RimX Admin Inbox."}


# ---------------- MERGE & SPLIT TOOLS ---------------- #


@app.post("/api/tools/alternate-mix", response_model=ProcessResponse)
async def api_alternate_mix(
    request: Request,
    files: List[UploadFile] = File(...),
    reverse_second: bool = Form(default=False),
) -> ProcessResponse:
    def _work(paths: List[Path], job_dir: Path):
        out_name = "mixed_alternated.pdf"
        out_path = job_dir / out_name
        meta = alternate_mix_pdfs(paths, out_path, reverse_second=reverse_second)
        return out_path, out_name, meta

    return await _execute_multi_file_tool(request, files, "alternate_mix", _work)


@app.post("/api/tools/split-by-pages", response_model=ProcessResponse)
async def api_split_by_pages(
    request: Request,
    file: UploadFile = File(...),
    every_n: int = Form(default=1),
    ranges: str = Form(default=""),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_split_pages.zip"
        out_path = job_dir / out_name
        meta = split_by_pages(in_path, out_path, every_n=every_n, ranges=ranges)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "split_by_pages", _work)


@app.post("/api/tools/split-by-bookmarks", response_model=ProcessResponse)
async def api_split_by_bookmarks(
    request: Request,
    file: UploadFile = File(...),
    level: int = Form(default=1),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_chapters.zip"
        out_path = job_dir / out_name
        meta = split_by_bookmarks(in_path, out_path, level=level)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "split_by_bookmarks", _work)


@app.post("/api/tools/split-in-half", response_model=ProcessResponse)
async def api_split_in_half(
    request: Request,
    file: UploadFile = File(...),
    direction: str = Form(default="vertical"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_split_half.pdf"
        out_path = job_dir / out_name
        meta = split_in_half(in_path, out_path, direction=direction)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "split_in_half", _work)


@app.post("/api/tools/split-by-size", response_model=ProcessResponse)
async def api_split_by_size(
    request: Request,
    file: UploadFile = File(...),
    max_mb: float = Form(default=2.0),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_split_size.zip"
        out_path = job_dir / out_name
        meta = split_by_size(in_path, out_path, max_mb=max_mb)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "split_by_size", _work)


@app.post("/api/tools/split-by-text", response_model=ProcessResponse)
async def api_split_by_text(
    request: Request,
    file: UploadFile = File(...),
    keyword: str = Form(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_split_text.zip"
        out_path = job_dir / out_name
        meta = split_by_text(in_path, out_path, keyword=keyword)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "split_by_text", _work)


# ---------------- EDIT, FORMS, COMPRESS & SCANS ---------------- #


@app.post("/api/tools/create-forms", response_model=ProcessResponse)
async def api_create_forms(
    request: Request,
    file: UploadFile = File(...),
    fields_spec: str = Form(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_fillable.pdf"
        out_path = job_dir / out_name
        meta = create_form_fields(in_path, out_path, fields_spec=fields_spec)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "create_forms", _work)


@app.post("/api/tools/compress", response_model=ProcessResponse)
async def api_compress_pdf(
    request: Request,
    file: UploadFile = File(...),
    level: str = Form("medium"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_compressed.pdf"
        out_path = job_dir / out_name
        meta = compress_pdf(in_path, out_path, level=level)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "compress", _work)


@app.post("/api/tools/deskew", response_model=ProcessResponse)
async def api_deskew_pdf(
    request: Request,
    file: UploadFile = File(...),
    dpi: int = Form(default=150),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_deskewed.pdf"
        out_path = job_dir / out_name
        meta = deskew_pdf(in_path, out_path, dpi=dpi)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "deskew", _work)


@app.post("/api/tools/ocr", response_model=ProcessResponse)
async def api_ocr_pdf(
    request: Request,
    file: UploadFile = File(...),
    lang: str = Form("eng"),
    output_mode: str = Form("pdf"),
) -> ProcessResponse:
    mode = "text" if output_mode.lower().strip() == "text" else "pdf"

    def _work(in_path: Path, job_dir: Path, stem: str):
        ext = "txt" if mode == "text" else "pdf"
        out_name = f"{stem}_ocr.{ext}"
        out_path = job_dir / out_name
        meta = ocr_pdf(in_path, out_path, lang=lang, output_mode=mode)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "ocr", _work)


# ---------------- SECURITY ---------------- #


@app.post("/api/tools/lock", response_model=ProcessResponse)
async def api_lock_pdf(
    request: Request,
    file: UploadFile = File(...),
    password: str = Form(...),
    owner_password: Optional[str] = Form(default=None),
    allow_printing: bool = Form(default=True),
    allow_copying: bool = Form(default=False),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_locked.pdf"
        out_path = job_dir / out_name
        meta = lock_pdf(
            in_path,
            out_path,
            user_password=password,
            owner_password=owner_password or None,
            allow_printing=allow_printing,
            allow_copying=allow_copying,
        )
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "lock", _work)


@app.post("/api/tools/unlock", response_model=ProcessResponse)
async def api_unlock_pdf(
    request: Request,
    file: UploadFile = File(...),
    password: str = Form(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_unlocked.pdf"
        out_path = job_dir / out_name
        meta = unlock_pdf(in_path, out_path, password=password)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "unlock", _work)


@app.post("/api/tools/flatten", response_model=ProcessResponse)
async def api_flatten_pdf(
    request: Request,
    file: UploadFile = File(...),
    dpi: int = Form(default=150),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_flattened.pdf"
        out_path = job_dir / out_name
        meta = flatten_pdf(in_path, out_path, dpi=dpi)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "flatten", _work)


# ---------------- CONVERT FROM PDF & TO PDF ---------------- #


@app.post("/api/tools/convert/images", response_model=ProcessResponse)
async def api_pdf_to_images(
    request: Request,
    file: UploadFile = File(...),
    fmt: str = Form("jpg"),
    dpi: int = Form(150),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        return pdf_to_images(in_path, job_dir, stem, fmt=fmt, dpi=dpi)

    return await _execute_server_tool(request, file, "pdf_to_images", _work)


@app.post("/api/tools/convert/docx", response_model=ProcessResponse)
async def api_pdf_to_docx(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}.docx"
        out_path = job_dir / out_name
        meta = pdf_to_docx(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_to_docx", _work)


@app.post("/api/tools/convert/excel", response_model=ProcessResponse)
async def api_pdf_to_excel(
    request: Request,
    file: UploadFile = File(...),
    fmt: str = Form(default="xlsx"),
) -> ProcessResponse:
    ext = "csv" if fmt.lower().strip() == "csv" else "xlsx"

    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}.{ext}"
        out_path = job_dir / out_name
        meta = pdf_to_excel(in_path, out_path, fmt=ext)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_to_excel", _work)


@app.post("/api/tools/convert/ppt", response_model=ProcessResponse)
async def api_pdf_to_ppt(
    request: Request,
    file: UploadFile = File(...),
    dpi: int = Form(default=150),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}.pptx"
        out_path = job_dir / out_name
        meta = pdf_to_ppt(in_path, out_path, dpi=dpi)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_to_ppt", _work)


@app.post("/api/tools/convert/text", response_model=ProcessResponse)
async def api_pdf_to_text(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}.txt"
        out_path = job_dir / out_name
        meta = pdf_to_text(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_to_text", _work)


@app.post("/api/tools/convert/html-to-pdf", response_model=ProcessResponse)
async def api_html_to_pdf(
    request: Request,
    html_code: str = Form(default=""),
    file: Optional[UploadFile] = File(default=None),
) -> ProcessResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    if file and file.filename:
        in_path, orig_name, in_size = await _save_upload(file, job_dir, allowed_exts=(".html", ".htm"))
        html_str = in_path.read_text(encoding="utf-8", errors="ignore")
        rel_in = str(in_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
    else:
        orig_name = "snippet.html"
        in_path = job_dir / "input_snippet.html"
        html_str = html_code
        in_path.write_text(html_str, encoding="utf-8")
        in_size = len(html_str.encode("utf-8"))
        rel_in = str(in_path.relative_to(settings.temp_dir_path)).replace("\\", "/")

    job_record = create_job_log(
        job_id=job_id,
        tool="html_to_pdf",
        mode="server",
        original_filename=orig_name,
        input_path=rel_in,
        input_size_bytes=in_size,
        client_ip=_client_ip(request),
        status="processing",
    )

    out_name = f"{Path(orig_name).stem}.pdf"
    out_path = job_dir / out_name
    try:
        meta = await asyncio.to_thread(html_to_pdf, html_str, out_path)
        dur = int((time.perf_counter() - start_ts) * 1000)
        out_sz = out_path.stat().st_size
        rel_out = str(out_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
        updated = update_job_log(
            job_id,
            status="completed",
            output_filename=out_name,
            output_path=rel_out,
            output_size_bytes=out_sz,
            duration_ms=dur,
            details=str(meta["summary"]),
            file_exists=True,
        )
        return ProcessResponse(
            job_id=job_id,
            tool="html_to_pdf",
            original_filename=orig_name,
            output_filename=out_name,
            input_size_bytes=in_size,
            output_size_bytes=out_sz,
            duration_ms=dur,
            download_url=f"/api/files/{job_id}/download",
            details=str(meta["summary"]),
            expires_at=(updated or job_record)["expires_at"],
        )
    except PDFEngineError as exc:
        update_job_log(job_id, status="failed", error_message=str(exc), file_exists=True)
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/tools/convert/word-to-pdf", response_model=ProcessResponse)
async def api_word_to_pdf(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}.pdf"
        out_path = job_dir / out_name
        meta = word_to_pdf(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(
        request, file, "word_to_pdf", _work, allowed_exts=(".docx",)
    )


# ---------------- OTHERS (ALL 15 RIMX UTILITIES) ---------------- #


@app.post("/api/tools/bates-numbering", response_model=ProcessResponse)
async def api_bates_numbering(
    request: Request,
    files: List[UploadFile] = File(...),
    prefix: str = Form(default="BATES-"),
    start: int = Form(default=1),
    digits: int = Form(default=6),
    position: str = Form(default="bottom-right"),
) -> ProcessResponse:
    def _work(paths: List[Path], job_dir: Path):
        out_path = job_dir / "bates_numbered.pdf"
        return bates_numbering(
            paths, out_path, prefix=prefix, start=start, digits=digits, position=position
        )

    return await _execute_multi_file_tool(request, files, "bates_numbering", _work)


@app.post("/api/tools/create-bookmarks", response_model=ProcessResponse)
async def api_create_bookmarks(
    request: Request,
    file: UploadFile = File(...),
    bookmarks_text: str = Form(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_bookmarked.pdf"
        out_path = job_dir / out_name
        meta = create_bookmarks(in_path, out_path, bookmarks_text=bookmarks_text)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "create_bookmarks", _work)


@app.post("/api/tools/crop", response_model=ProcessResponse)
async def api_crop_pdf(
    request: Request,
    file: UploadFile = File(...),
    top_mm: float = Form(default=0),
    right_mm: float = Form(default=0),
    bottom_mm: float = Form(default=0),
    left_mm: float = Form(default=0),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_cropped.pdf"
        out_path = job_dir / out_name
        meta = crop_pdf(
            in_path, out_path, top_mm=top_mm, right_mm=right_mm, bottom_mm=bottom_mm, left_mm=left_mm
        )
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "crop", _work)


@app.post("/api/tools/edit-metadata", response_model=ProcessResponse)
async def api_edit_metadata(
    request: Request,
    file: UploadFile = File(...),
    title: str = Form(default=""),
    author: str = Form(default=""),
    subject: str = Form(default=""),
    keywords: str = Form(default=""),
    creator: str = Form(default=""),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_metadata.pdf"
        out_path = job_dir / out_name
        meta = edit_metadata(
            in_path, out_path, title=title, author=author, subject=subject, keywords=keywords, creator=creator
        )
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "edit_metadata", _work)


@app.post("/api/tools/extract-images", response_model=ProcessResponse)
async def api_extract_images(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_extracted_images.zip"
        out_path = job_dir / out_name
        meta = extract_images_from_pdf(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "extract_images", _work)


@app.post("/api/tools/flip", response_model=ProcessResponse)
async def api_flip_pdf(
    request: Request,
    file: UploadFile = File(...),
    direction: str = Form(default="horizontal"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_flipped.pdf"
        out_path = job_dir / out_name
        meta = flip_pdf(in_path, out_path, direction=direction)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "flip", _work)


@app.post("/api/tools/grayscale", response_model=ProcessResponse)
async def api_grayscale_pdf(
    request: Request,
    file: UploadFile = File(...),
    dpi: int = Form(default=150),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_grayscale.pdf"
        out_path = job_dir / out_name
        meta = grayscale_pdf(in_path, out_path, dpi=dpi)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "grayscale", _work)


@app.post("/api/tools/header-footer", response_model=ProcessResponse)
async def api_header_footer(
    request: Request,
    file: UploadFile = File(...),
    header_text: str = Form(default=""),
    footer_text: str = Form(default="Page {page} of {total}"),
    font_size: int = Form(default=10),
) -> ProcessResponse:
    orig = file.filename or "document.pdf"

    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_header_footer.pdf"
        out_path = job_dir / out_name
        meta = header_footer_pdf(
            in_path,
            out_path,
            header_text=header_text,
            footer_text=footer_text,
            font_size=font_size,
            original_filename=orig,
        )
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "header_footer", _work)


@app.post("/api/tools/nup", response_model=ProcessResponse)
async def api_nup_pdf(
    request: Request,
    file: UploadFile = File(...),
    pages_per_sheet: int = Form(default=4),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_{pages_per_sheet}up.pdf"
        out_path = job_dir / out_name
        meta = nup_pdf(in_path, out_path, pages_per_sheet=pages_per_sheet)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "nup", _work)


@app.post("/api/tools/page-numbers", response_model=ProcessResponse)
async def api_page_numbers(
    request: Request,
    file: UploadFile = File(...),
    position: str = Form(default="bottom-center"),
    fmt: str = Form(default="Page {page} of {total}"),
    start_num: int = Form(default=1),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_numbered.pdf"
        out_path = job_dir / out_name
        meta = page_numbers_pdf(in_path, out_path, position=position, fmt=fmt, start_num=start_num)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "page_numbers", _work)


@app.post("/api/tools/rename", response_model=ProcessResponse)
async def api_rename_pdf(
    request: Request,
    file: UploadFile = File(...),
    page_num: int = Form(default=1),
    prefix: str = Form(default=""),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        return rename_pdf_by_text(in_path, job_dir, page_num=page_num, prefix=prefix)

    return await _execute_server_tool(request, file, "rename", _work)


@app.post("/api/tools/repair", response_model=ProcessResponse)
async def api_repair_pdf(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_repaired.pdf"
        out_path = job_dir / out_name
        meta = repair_pdf(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "repair", _work)


@app.post("/api/tools/resize", response_model=ProcessResponse)
async def api_resize_pdf(
    request: Request,
    file: UploadFile = File(...),
    page_size: str = Form(default="A4"),
    margin_mm: float = Form(default=10.0),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_{page_size.upper()}.pdf"
        out_path = job_dir / out_name
        meta = resize_pdf(in_path, out_path, page_size=page_size, margin_mm=margin_mm)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "resize", _work)


@app.post("/api/tools/remove-annotations", response_model=ProcessResponse)
async def api_remove_annotations(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_no_annotations.pdf"
        out_path = job_dir / out_name
        meta = remove_annotations(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "remove_annotations", _work)


# ---------------- PRO-LEVEL TOOLS ---------------- #


@app.post("/api/tools/compare")
async def api_compare_pdfs(
    request: Request,
    file_a: UploadFile = File(...),
    file_b: UploadFile = File(...),
) -> JSONResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    path_a, name_a, sz_a = await _save_upload(file_a, job_dir, prefix="a_")
    path_b, name_b, sz_b = await _save_upload(file_b, job_dir, prefix="b_")
    create_job_log(
        job_id=job_id,
        tool="compare_pdf",
        mode="server",
        original_filename=f"{name_a} vs {name_b}",
        input_path=str(path_a.relative_to(settings.temp_dir_path)).replace("\\", "/"),
        input_size_bytes=sz_a + sz_b,
        client_ip=_client_ip(request),
        status="processing",
    )
    try:
        diff_res = await asyncio.to_thread(compare_pdfs, path_a, path_b)
        dur = int((time.perf_counter() - start_ts) * 1000)
        update_job_log(
            job_id,
            status="completed",
            duration_ms=dur,
            details=str(diff_res["summary"]),
            file_exists=True,
        )
        return JSONResponse({"job_id": job_id, "duration_ms": dur, "name_a": name_a, "name_b": name_b, **diff_res})
    except PDFEngineError as exc:
        update_job_log(job_id, status="failed", error_message=str(exc), file_exists=True)
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/tools/qr-stamp", response_model=ProcessResponse)
async def api_qr_stamp(
    request: Request,
    file: UploadFile = File(...),
    content: str = Form(...),
    code_type: str = Form(default="qr"),
    position: str = Form(default="bottom-right"),
    size_mm: float = Form(default=28.0),
    pages_mode: str = Form(default="all"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_{code_type}.pdf"
        out_path = job_dir / out_name
        meta = stamp_qr_or_barcode(
            in_path, out_path, content=content, code_type=code_type,
            position=position, size_mm=size_mm, pages_mode=pages_mode,
        )
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "qr_stamper", _work)


@app.post("/api/tools/redact", response_model=ProcessResponse)
async def api_redact_permanent(
    request: Request,
    file: UploadFile = File(...),
    terms_text: str = Form(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_redacted.pdf"
        out_path = job_dir / out_name
        meta = redact_pdf_permanent(in_path, out_path, terms_text=terms_text)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_redact", _work)


@app.post("/api/tools/convert/office-to-pdf", response_model=ProcessResponse)
async def api_office_to_pdf(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}.pdf"
        out_path = job_dir / out_name
        meta = office_or_markdown_to_pdf(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(
        request, file, "office_to_pdf", _work, allowed_exts=(".xlsx", ".pptx", ".md")
    )


@app.post("/api/tools/batch", response_model=ProcessResponse)
async def api_batch_process(
    request: Request,
    files: List[UploadFile] = File(...),
    action: str = Form(default="compress"),
    level: str = Form(default="medium"),
    password: str = Form(default=""),
) -> ProcessResponse:
    def _work(paths: List[Path], job_dir: Path):
        out_name = f"rimx_batch_{action}.zip"
        out_path = job_dir / out_name
        meta = batch_process_pdfs(paths, out_path, action=action, level=level, password=password)
        return out_path, out_name, meta

    return await _execute_multi_file_tool(request, files, "batch_process", _work)


@app.post("/api/tools/ai-chat")
async def api_ai_chat_pdf(
    request: Request,
    file: UploadFile = File(...),
    question: str = Form(default=""),
    mode: str = Form(default="summarize"),
    api_key: str = Form(default=""),
) -> JSONResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    in_path, orig_name, in_sz = await _save_upload(file, job_dir)
    create_job_log(
        job_id=job_id,
        tool="ai_pdf_chat",
        mode="server",
        original_filename=orig_name,
        input_path=str(in_path.relative_to(settings.temp_dir_path)).replace("\\", "/"),
        input_size_bytes=in_sz,
        client_ip=_client_ip(request),
        status="processing",
    )
    try:
        res = await asyncio.to_thread(
            ai_chat_pdf, in_path, question=question, mode=mode, api_key_override=api_key
        )
        dur = int((time.perf_counter() - start_ts) * 1000)
        update_job_log(job_id, status="completed", duration_ms=dur, details=str(res["summary"]), file_exists=True)
        return JSONResponse({"job_id": job_id, "duration_ms": dur, **res})
    except PDFEngineError as exc:
        update_job_log(job_id, status="failed", error_message=str(exc), file_exists=True)
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/tools/generate-doc", response_model=ProcessResponse)
async def api_generate_doc(
    request: Request,
    doc_type: str = Form(default="invoice"),
    title: str = Form(default="Invoice #1001"),
    recipient: str = Form(default="Client Name"),
    sender: str = Form(default="RimX Studio"),
    subtitle: str = Form(default=""),
    body_lines: str = Form(default=""),
    qr_text: str = Form(default=""),
) -> ProcessResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    out_name = f"rimx_{doc_type.lower()}_{job_id[:6]}.pdf"
    out_path = job_dir / out_name
    job_record = create_job_log(
        job_id=job_id,
        tool="doc_generator",
        mode="server",
        original_filename=f"{doc_type}_template",
        input_path=None,
        input_size_bytes=0,
        client_ip=_client_ip(request),
        status="processing",
    )
    try:
        meta = await asyncio.to_thread(
            generate_template_pdf,
            out_path,
            doc_type=doc_type,
            title=title,
            recipient=recipient,
            sender=sender,
            subtitle=subtitle,
            body_lines=body_lines,
            qr_text=qr_text,
        )
        dur = int((time.perf_counter() - start_ts) * 1000)
        out_sz = out_path.stat().st_size
        rel_out = str(out_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
        updated = update_job_log(
            job_id,
            status="completed",
            output_filename=out_name,
            output_path=rel_out,
            output_size_bytes=out_sz,
            duration_ms=dur,
            details=str(meta["summary"]),
            file_exists=True,
        )
        return ProcessResponse(
            job_id=job_id,
            tool="doc_generator",
            original_filename=f"{doc_type}_template",
            output_filename=out_name,
            input_size_bytes=0,
            output_size_bytes=out_sz,
            duration_ms=dur,
            download_url=f"/api/files/{job_id}/download",
            details=str(meta["summary"]),
            expires_at=(updated or job_record)["expires_at"],
        )
    except PDFEngineError as exc:
        update_job_log(job_id, status="failed", error_message=str(exc), file_exists=False)
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/tools/generate-p12")
async def api_generate_p12(
    common_name: str = Form(default="RimX Signer"),
    password: str = Form(...),
) -> FileResponse:
    job_dir = settings.temp_dir_path / f"p12_{uuid.uuid4().hex[:8]}"
    job_dir.mkdir(parents=True, exist_ok=True)
    out_path = job_dir / "rimx_certificate.p12"
    try:
        await asyncio.to_thread(generate_self_signed_p12, common_name, password, out_path)
        return FileResponse(path=str(out_path), filename="rimx_certificate.p12", media_type="application/x-pkcs12")
    except PDFEngineError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/tools/sign-pki", response_model=ProcessResponse)
async def api_sign_pki(
    request: Request,
    file: UploadFile = File(...),
    cert_file: UploadFile = File(...),
    cert_password: str = Form(...),
    reason: str = Form(default="Approved & Digitally Signed"),
) -> ProcessResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    in_path, orig_name, in_sz = await _save_upload(file, job_dir, allowed_exts=(".pdf",))
    p12_path, _, _ = await _save_upload(cert_file, job_dir, allowed_exts=(".p12", ".pfx"), prefix="cert_")
    job_record = create_job_log(
        job_id=job_id,
        tool="digital_sign",
        mode="server",
        original_filename=orig_name,
        input_path=str(in_path.relative_to(settings.temp_dir_path)).replace("\\", "/"),
        input_size_bytes=in_sz,
        client_ip=_client_ip(request),
        status="processing",
    )
    out_name = f"{Path(orig_name).stem}_signed.pdf"
    out_path = job_dir / out_name
    try:
        meta = await asyncio.to_thread(sign_pdf_with_p12, in_path, p12_path, cert_password, out_path, reason)
        p12_path.unlink(missing_ok=True)  # never retain private keys on disk
        dur = int((time.perf_counter() - start_ts) * 1000)
        out_sz = out_path.stat().st_size
        rel_out = str(out_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
        updated = update_job_log(
            job_id, status="completed", output_filename=out_name, output_path=rel_out,
            output_size_bytes=out_sz, duration_ms=dur, details=str(meta["summary"]), file_exists=True,
        )
        return ProcessResponse(
            job_id=job_id, tool="digital_sign", original_filename=orig_name, output_filename=out_name,
            input_size_bytes=in_sz, output_size_bytes=out_sz, duration_ms=dur,
            download_url=f"/api/files/{job_id}/download", details=str(meta["summary"]),
            expires_at=(updated or job_record)["expires_at"],
        )
    except PDFEngineError as exc:
        p12_path.unlink(missing_ok=True)
        update_job_log(job_id, status="failed", error_message=str(exc), file_exists=True)
        raise HTTPException(status_code=422, detail=str(exc))


@app.post("/api/tools/verify-pki")
async def api_verify_pki(file: UploadFile = File(...)) -> JSONResponse:
    job_dir = settings.temp_dir_path / f"ver_{uuid.uuid4().hex[:8]}"
    job_dir.mkdir(parents=True, exist_ok=True)
    in_path, _, _ = await _save_upload(file, job_dir)
    try:
        res = await asyncio.to_thread(verify_pdf_pki, in_path)
        return JSONResponse(res)
    finally:
        in_path.unlink(missing_ok=True)


@app.post("/api/tools/translate", response_model=ProcessResponse)
async def api_translate_pdf(
    request: Request,
    file: UploadFile = File(...),
    source_lang: str = Form(default="auto"),
    target_lang: str = Form(default="bn"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_{target_lang}.pdf"
        out_path = job_dir / out_name
        meta = translate_pdf(in_path, out_path, source_lang=source_lang, target_lang=target_lang)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_translator", _work)


@app.post("/api/tools/recolor", response_model=ProcessResponse)
async def api_recolor_pdf(
    request: Request,
    file: UploadFile = File(...),
    mode: str = Form(default="brand_recolor"),
    target_color: str = Form(default="#1d4ed8"),
    source_color: str = Form(default="#0e6b38"),
    tolerance: int = Form(default=35),
    dpi: int = Form(default=180),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_recolored.pdf"
        out_path = job_dir / out_name
        meta = recolor_pdf(
            in_path,
            out_path,
            mode=mode,
            target_color=target_color,
            source_color=source_color,
            tolerance=tolerance,
            dpi=dpi,
        )
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "recolor_pdf", _work)


@app.post("/api/tools/nid-card-maker", response_model=ProcessResponse)
async def api_nid_card_maker(
    request: Request,
    front_file: UploadFile = File(...),
    back_file: UploadFile = File(...),
    copies: int = Form(default=1),
) -> ProcessResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()
    f_path, f_name, f_sz = await _save_upload(front_file, job_dir, allowed_exts=(".png", ".jpg", ".jpeg", ".webp"), prefix="front_")
    b_path, b_name, b_sz = await _save_upload(back_file, job_dir, allowed_exts=(".png", ".jpg", ".jpeg", ".webp"), prefix="back_")
    out_name = "nid_id_card_sheet.pdf"
    out_path = job_dir / out_name
    rel_in = str(f_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
    create_job_log(
        job_id=job_id, tool="nid_card_maker", mode="server",
        original_filename=f"{f_name} + {b_name}", input_path=rel_in,
        input_size_bytes=f_sz + b_sz, client_ip=_client_ip(request), status="processing",
    )
    meta = await asyncio.to_thread(make_nid_card_pdf, f_path, b_path, out_path, copies)
    dur = int((time.perf_counter() - start_ts) * 1000)
    out_sz = out_path.stat().st_size if out_path.exists() else 0
    rel_out = str(out_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
    updated = update_job_log(job_id, status="completed", output_filename=out_name, output_path=rel_out, output_size_bytes=out_sz, duration_ms=dur, details=str(meta["summary"]), file_exists=True)
    return ProcessResponse(job_id=job_id, tool="nid_card_maker", status="completed", original_filename=f"{f_name} + {b_name}", output_filename=out_name, input_size_bytes=f_sz + b_sz, output_size_bytes=out_sz, duration_ms=dur, download_url=f"/api/files/{job_id}/download", expires_at=updated["expires_at"], details=str(meta["summary"]), meta=meta)


@app.post("/api/tools/passport-photo-sheet", response_model=ProcessResponse)
async def api_passport_photo_sheet(
    request: Request,
    file: UploadFile = File(...),
    size_preset: str = Form(default="35x45"),
    copies: int = Form(default=8),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_passport_{size_preset}.pdf"
        out_path = job_dir / out_name
        meta = make_passport_photo_sheet_pdf(in_path, out_path, size_preset=size_preset, copies=copies)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "passport_photo_sheet", _work, allowed_exts=(".png", ".jpg", ".jpeg", ".webp"))


@app.post("/api/tools/compress-exact-kb", response_model=ProcessResponse)
async def api_compress_exact_kb(
    request: Request,
    file: UploadFile = File(...),
    target_kb: int = Form(default=200),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_under_{target_kb}kb.pdf"
        out_path = job_dir / out_name
        meta = compress_pdf_exact_kb(in_path, out_path, target_kb=target_kb)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "compress_exact_kb", _work)


@app.post("/api/tools/round-seal-stamp", response_model=ProcessResponse)
async def api_round_seal_stamp(
    request: Request,
    file: UploadFile = File(...),
    org_name: str = Form(default="RIMX OFFICIAL"),
    bottom_text: str = Form(default="DHAKA • BANGLADESH"),
    center_text: str = Form(default="APPROVED"),
    color_hex: str = Form(default="#dc2626"),
    position: str = Form(default="bottom-right"),
    pages_mode: str = Form(default="all"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_sealed.pdf"
        out_path = job_dir / out_name
        meta = stamp_round_office_seal(in_path, out_path, org_name=org_name, bottom_text=bottom_text, center_text=center_text, color_hex=color_hex, position=position, pages_mode=pages_mode)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "round_seal_stamp", _work)


@app.post("/api/tools/scan-cleaner", response_model=ProcessResponse)
async def api_scan_cleaner(
    request: Request,
    file: UploadFile = File(...),
    mode: str = Form(default="crisp_white"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_cleaned.pdf"
        out_path = job_dir / out_name
        meta = clean_scanned_pdf(in_path, out_path, mode=mode)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "scan_cleaner", _work)


@app.post("/api/tools/booklet-maker", response_model=ProcessResponse)
async def api_booklet_maker(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_booklet.pdf"
        out_path = job_dir / out_name
        meta = make_booklet_pdf(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "booklet_maker", _work)


@app.post("/api/tools/table-extractor", response_model=ProcessResponse)
async def api_table_extractor(
    request: Request,
    file: UploadFile = File(...),
    fmt: str = Form(default="xlsx"),
) -> ProcessResponse:
    ext = "csv" if fmt.lower() == "csv" else "xlsx"

    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_tables.{ext}"
        out_path = job_dir / out_name
        meta = extract_tables_to_spreadsheet(in_path, out_path, fmt=ext)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "table_extractor", _work)


@app.post("/api/tools/ai-contract-analyzer")
async def api_ai_contract_analyzer(
    request: Request,
    file: UploadFile = File(...),
) -> JSONResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()
    in_path, orig_name, in_sz = await _save_upload(file, job_dir)
    meta = await asyncio.to_thread(ai_analyze_contract_or_visa, in_path)
    dur = int((time.perf_counter() - start_ts) * 1000)
    rel_in = str(in_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
    create_job_log(
        job_id=job_id, tool="ai_contract_analyzer", mode="server",
        original_filename=orig_name, input_path=rel_in,
        input_size_bytes=in_sz, client_ip=_client_ip(request), status="completed",
    )
    update_job_log(job_id, status="completed", duration_ms=dur, details=str(meta.get("summary", "")), file_exists=True)
    return JSONResponse({"job_id": job_id, "duration_ms": dur, **meta})


@app.post("/api/tools/bulk-doc-zip", response_model=ProcessResponse)
async def api_bulk_doc_zip(
    request: Request,
    file: UploadFile = File(...),
    template_type: str = Form(default="invoice"),
    sender: str = Form(default="RimX Organization"),
    title: str = Form(default="INVOICE"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_bulk_{template_type}s.zip"
        out_path = job_dir / out_name
        meta = generate_bulk_docs_zip(in_path, out_path, template_type=template_type, sender=sender, title=title)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "bulk_doc_zip", _work, allowed_exts=(".csv", ".xlsx", ".xlsm"))


@app.post("/api/tools/pdf-long-image", response_model=ProcessResponse)
async def api_pdf_long_image(
    request: Request,
    file: UploadFile = File(...),
    dpi: int = Form(default=140),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_long_scroll.png"
        out_path = job_dir / out_name
        meta = pdf_to_long_image(in_path, out_path, dpi=dpi)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "pdf_long_image", _work)


@app.post("/api/tools/blank-dup-remover", response_model=ProcessResponse)
async def api_blank_dup_remover(
    request: Request,
    file: UploadFile = File(...),
    remove_blank: bool = Form(default=True),
    remove_duplicates: bool = Form(default=True),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_cleaned_pages.pdf"
        out_path = job_dir / out_name
        meta = remove_blank_and_duplicate_pages(in_path, out_path, remove_blank=remove_blank, remove_duplicates=remove_duplicates)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "blank_dup_remover", _work)


@app.post("/api/tools/privacy-scrubber", response_model=ProcessResponse)
async def api_privacy_scrubber(
    request: Request,
    file: UploadFile = File(...),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_scrubbed.pdf"
        out_path = job_dir / out_name
        meta = scrub_pdf_privacy(in_path, out_path)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "privacy_scrubber", _work)


@app.post("/api/tools/reverse-odd-even", response_model=ProcessResponse)
async def api_reverse_odd_even(
    request: Request,
    file: UploadFile = File(...),
    mode: str = Form(default="reverse"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_{mode}.pdf"
        out_path = job_dir / out_name
        meta = reverse_or_filter_pages(in_path, out_path, mode=mode)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "reverse_odd_even", _work)


@app.post("/api/tools/shipping-label-crop", response_model=ProcessResponse)
async def api_shipping_label_crop(
    request: Request,
    file: UploadFile = File(...),
    region: str = Form(default="auto"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_4x6_label.pdf"
        out_path = job_dir / out_name
        meta = crop_shipping_label_4x6(in_path, out_path, region=region)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "shipping_label_crop", _work)


@app.post("/api/tools/page-size-normalizer", response_model=ProcessResponse)
async def api_page_size_normalizer(
    request: Request,
    file: UploadFile = File(...),
    paper: str = Form(default="A4"),
) -> ProcessResponse:
    def _work(in_path: Path, job_dir: Path, stem: str):
        out_name = f"{stem}_uniform_{paper}.pdf"
        out_path = job_dir / out_name
        meta = normalize_pdf_page_sizes(in_path, out_path, paper=paper)
        return out_path, out_name, meta

    return await _execute_server_tool(request, file, "page_size_normalizer", _work)


@app.post("/api/tools/pdf-forensics")
async def api_pdf_forensics(
    request: Request,
    file: UploadFile = File(...),
) -> JSONResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()
    in_path, orig_name, in_sz = await _save_upload(file, job_dir)
    meta = await asyncio.to_thread(inspect_pdf_forensics, in_path)
    dur = int((time.perf_counter() - start_ts) * 1000)
    rel_in = str(in_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
    create_job_log(
        job_id=job_id, tool="pdf_forensics", mode="server",
        original_filename=orig_name, input_path=rel_in,
        input_size_bytes=in_sz, client_ip=_client_ip(request), status="completed",
    )
    update_job_log(job_id, status="completed", duration_ms=dur, details=str(meta.get("summary", "")), file_exists=True)
    return JSONResponse({"job_id": job_id, "duration_ms": dur, **meta})


@app.post("/api/tools/url-screenshot", response_model=ProcessResponse)
async def api_url_screenshot(
    request: Request,
    url: str = Form(...),
    output_format: str = Form(default="png"),
    device: str = Form(default="desktop"),
    full_page: bool = Form(default=True),
) -> ProcessResponse:
    job_id = uuid.uuid4().hex[:12]
    job_dir = settings.temp_dir_path / job_id
    job_dir.mkdir(parents=True, exist_ok=True)
    start_ts = time.perf_counter()

    ext = "pdf" if output_format.lower().strip() == "pdf" else "png"
    safe_host = re.sub(r"[^a-zA-Z0-9_-]+", "_", url.replace("https://", "").replace("http://", ""))[:32] or "webpage"
    out_name = f"{safe_host}_{device}.{ext}"
    out_path = job_dir / out_name

    create_job_log(
        job_id=job_id, tool="url_screenshot", mode="server",
        original_filename=url[:180], input_path=None,
        input_size_bytes=0, client_ip=_client_ip(request), status="processing",
    )
    try:
        meta = await asyncio.to_thread(
            capture_url_to_file, url, out_path, output_format=ext, device=device, full_page=full_page
        )
    except PDFEngineError as exc:
        update_job_log(job_id, status="failed", error_message=str(exc), file_exists=False)
        raise HTTPException(status_code=422, detail=str(exc))

    dur = int((time.perf_counter() - start_ts) * 1000)
    out_sz = out_path.stat().st_size if out_path.exists() else 0
    rel_out = str(out_path.relative_to(settings.temp_dir_path)).replace("\\", "/")
    updated = update_job_log(
        job_id, status="completed", output_filename=out_name,
        output_path=rel_out, output_size_bytes=out_sz,
        duration_ms=dur, details=str(meta["summary"]), file_exists=True,
    )
    return ProcessResponse(
        job_id=job_id, tool="url_screenshot", status="completed",
        original_filename=url[:180], output_filename=out_name,
        input_size_bytes=0, output_size_bytes=out_sz, duration_ms=dur,
        download_url=f"/api/files/{job_id}/download", expires_at=updated["expires_at"],
        details=str(meta["summary"]), meta=meta,
    )


@app.get("/api/files/{job_id}/qr")
async def get_download_qr(request: Request, job_id: str) -> Response:
    """Return a PNG QR code pointing directly to this job's expiring download URL."""
    job = await asyncio.to_thread(get_job_log, job_id)
    if not job or not job.get("output_path"):
        raise HTTPException(status_code=404, detail="Job not found.")
    base_url = str(request.base_url).rstrip("/")
    dl_url = f"{base_url}/api/files/{job_id}/download"
    png_bytes = await asyncio.to_thread(generate_qr_png_bytes, dl_url)
    return Response(content=png_bytes, media_type="image/png")


# ---------------- File Download & Client Audit Log ---------------- #


@app.get("/api/files/{job_id}/download")
async def download_processed_file(job_id: str) -> FileResponse:
    job = await asyncio.to_thread(get_job_log, job_id)
    if not job or not job.get("output_path"):
        raise HTTPException(status_code=404, detail="Processed file not found.")

    temp_root = settings.temp_dir_path.resolve()
    target = (temp_root / job["output_path"]).resolve()
    try:
        target.relative_to(temp_root)
    except ValueError:
        raise HTTPException(status_code=403, detail="Invalid file path.")

    if not target.exists() or not target.is_file():
        raise HTTPException(
            status_code=410,
            detail="This temporary file has expired or been removed.",
        )

    return FileResponse(
        path=str(target),
        filename=job.get("output_filename") or target.name,
        media_type="application/octet-stream",
    )


@app.post("/api/events/client")
async def log_client_tool_event(request: Request, event: ClientEventRequest) -> JSONResponse:
    job_id = uuid.uuid4().hex[:12]
    create_job_log(
        job_id=job_id,
        tool=event.tool,
        mode="client",
        original_filename=event.original_filename,
        input_path=None,
        input_size_bytes=event.input_size_bytes,
        client_ip=_client_ip(request),
        status="completed",
        details=event.details,
    )
    update_job_log(
        job_id,
        output_filename=event.output_filename or event.original_filename,
        output_size_bytes=event.output_size_bytes,
        duration_ms=event.duration_ms,
        file_exists=False,
    )
    return JSONResponse({"logged": True, "job_id": job_id})


# ---------------- Static Frontend Serving (Local-First Mode) ---------------- #

frontend_dir = settings.frontend_dir_path
if frontend_dir.exists():
    assets_dir = frontend_dir / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    _html_nocache = {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Pragma": "no-cache",
        "Expires": "0",
    }

    @app.get("/", include_in_schema=False)
    async def serve_index():
        return FileResponse(str(frontend_dir / "index.html"), headers=_html_nocache)

    _admin_path = "/" + settings.ADMIN_PATH.strip("/")
    if _admin_path == "/":
        _admin_path = "/rimx-hq-94"

    @app.get(_admin_path, include_in_schema=False)
    async def serve_admin():
        return FileResponse(str(frontend_dir / "admin.html"), headers=_html_nocache)

    @app.get("/pricing", include_in_schema=False)
    @app.get("/pricing.html", include_in_schema=False)
    async def serve_pricing():
        return FileResponse(str(frontend_dir / "pricing.html"), headers=_html_nocache)

    @app.get("/desktop", include_in_schema=False)
    @app.get("/desktop.html", include_in_schema=False)
    async def serve_desktop():
        return FileResponse(str(frontend_dir / "desktop.html"), headers=_html_nocache)

    @app.get("/api/desktop/launcher", include_in_schema=False)
    async def download_desktop_launcher():
        bat = (
            "@echo off\r\n"
            "title RimX PDF Desktop\r\n"
            "echo Starting RimX PDF Desktop App...\r\n"
            "start http://127.0.0.1:8000/\r\n"
        )
        return Response(
            content=bat,
            media_type="application/octet-stream",
            headers={"Content-Disposition": 'attachment; filename="RimX-PDF-Desktop.bat"'},
        )

    @app.get("/manifest.json", include_in_schema=False)
    async def serve_manifest():
        return FileResponse(str(frontend_dir / "manifest.json"), media_type="application/manifest+json")

    @app.get("/sw.js", include_in_schema=False)
    async def serve_sw():
        return FileResponse(str(frontend_dir / "sw.js"), media_type="application/javascript")
