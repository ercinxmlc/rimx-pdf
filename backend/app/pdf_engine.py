from __future__ import annotations

import csv
import html
import io
import math
import re
import shutil
import zipfile
from pathlib import Path
from typing import Dict, List, Tuple

import fitz  # PyMuPDF
import pikepdf
from docx import Document
from openpyxl import Workbook
from PIL import Image, ImageOps
from pptx import Presentation
from pptx.util import Inches

from .config import settings


class PDFEngineError(Exception):
    """Domain exception for PDF processing failures."""


PAGE_SIZES_PT = {
    "A4": (595.28, 841.89),
    "LETTER": (612.0, 792.0),
    "LEGAL": (612.0, 1008.0),
    "A3": (841.89, 1190.55),
    "A5": (419.53, 595.28),
}


def _detect_tesseract() -> str | None:
    if settings.TESSERACT_CMD:
        cmd = Path(settings.TESSERACT_CMD)
        if cmd.exists():
            return str(cmd)
    found = shutil.which("tesseract")
    if found:
        return found
    for candidate in (
        r"C:\Program Files\Tesseract-OCR\tesseract.exe",
        r"C:\Program Files (x86)\Tesseract-OCR\tesseract.exe",
    ):
        if Path(candidate).exists():
            return candidate
    return None


def _parse_page_ranges(range_str: str, max_page: int) -> List[List[int]]:
    """Parse comma-separated groups like '1-3, 4-6, 7' into lists of 0-based page indices."""
    groups: List[List[int]] = []
    for part in (p.strip() for p in range_str.split(",") if p.strip()):
        if "-" in part:
            a_s, b_s = part.split("-", 1)
            a, b = int(a_s.strip()), int(b_s.strip())
            start = max(1, min(a, b))
            end = min(max_page, max(a, b))
            if start <= end:
                groups.append([p - 1 for p in range(start, end + 1)])
        else:
            p = int(part)
            if 1 <= p <= max_page:
                groups.append([p - 1])
    return groups


# ============================================================================
# COMPRESS & SCANS
# ============================================================================


def compress_pdf(
    input_path: Path, output_path: Path, level: str = "medium"
) -> Dict[str, object]:
    level = level.lower().strip()
    if level not in {"low", "medium", "high"}:
        level = "medium"

    try:
        doc = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    page_count = len(doc)
    recompressed_images = 0

    try:
        if level in {"medium", "high"}:
            jpeg_quality = 72 if level == "medium" else 48
            max_dim = 1600 if level == "medium" else 1100
            seen_xrefs = set()

            for page in doc:
                for img_info in page.get_images(full=True):
                    xref = img_info[0]
                    if xref in seen_xrefs:
                        continue
                    seen_xrefs.add(xref)
                    try:
                        base_img = doc.extract_image(xref)
                        if not base_img or not base_img.get("image"):
                            continue
                        raw_bytes = base_img["image"]
                        if len(raw_bytes) < 12_000:
                            continue
                        pil_img = Image.open(io.BytesIO(raw_bytes))
                        if pil_img.mode in ("RGBA", "LA") or (
                            pil_img.mode == "P" and "transparency" in pil_img.info
                        ):
                            continue
                        if pil_img.mode != "RGB":
                            pil_img = pil_img.convert("RGB")
                        w, h = pil_img.size
                        if max(w, h) > max_dim:
                            pil_img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
                        buf = io.BytesIO()
                        pil_img.save(buf, format="JPEG", quality=jpeg_quality, optimize=True)
                        new_bytes = buf.getvalue()
                        if len(new_bytes) < len(raw_bytes):
                            page.replace_image(xref, stream=new_bytes)
                            recompressed_images += 1
                    except Exception:
                        continue

        doc.save(
            str(output_path),
            garbage=4 if level != "low" else 3,
            deflate=True,
            clean=True,
        )
    except Exception as exc:
        raise PDFEngineError(f"Compression failed: {exc}") from exc
    finally:
        doc.close()

    in_size = input_path.stat().st_size
    out_size = output_path.stat().st_size
    if out_size > in_size:
        shutil.copy2(input_path, output_path)
        out_size = in_size

    saved_pct = round(((in_size - out_size) / in_size) * 100, 1) if in_size > 0 else 0.0
    return {
        "pages": page_count,
        "level": level,
        "recompressed_images": recompressed_images,
        "saved_percent": saved_pct,
        "summary": f"Compressed {page_count} page(s) ({level}), saved {saved_pct}%",
    }


def _estimate_skew_angle(gray_img: Image.Image) -> float:
    """Fast projection-profile skew estimator (-8° to +8°)."""
    small = gray_img.copy()
    small.thumbnail((420, 420), Image.Resampling.BILINEAR)
    # Binarize dark ink pixels
    bw = small.point(lambda p: 1 if p < 180 else 0)
    best_angle = 0.0
    best_score = -1.0

    for step in range(-16, 17):  # -8.0 to +8.0 in 0.5° steps
        angle = step * 0.5
        rot = bw.rotate(angle, resample=Image.Resampling.NEAREST, fillcolor=0)
        w, h = rot.size
        pixels = list(rot.getdata())
        row_sums = [sum(pixels[r * w : (r + 1) * w]) for r in range(h)]
        # Variance of horizontal projection peaks when text lines are horizontal
        mean = sum(row_sums) / max(1, h)
        score = sum((rs - mean) ** 2 for rs in row_sums)
        if score > best_score:
            best_score = score
            best_angle = angle
    return best_angle


def deskew_pdf(input_path: Path, output_path: Path, dpi: int = 150) -> Dict[str, object]:
    """Automatically straighten tilted scanned PDF pages."""
    dpi = max(100, min(dpi, 220))
    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        angles: List[float] = []
        for page in src:
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            angle = _estimate_skew_angle(img.convert("L"))
            angles.append(angle)
            if abs(angle) >= 0.5:
                img = img.rotate(angle, resample=Image.Resampling.BICUBIC, fillcolor=(255, 255, 255))
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=88)
            new_page = out.new_page(width=page.rect.width, height=page.rect.height)
            new_page.insert_image(new_page.rect, stream=buf.getvalue())
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Deskew failed: {exc}") from exc

    corrected = sum(1 for a in angles if abs(a) >= 0.5)
    return {
        "pages": len(angles),
        "corrected_pages": corrected,
        "summary": f"Deskewed {len(angles)} page(s) ({corrected} straightened)",
    }


def ocr_pdf(
    input_path: Path,
    output_path: Path,
    lang: str = "eng",
    output_mode: str = "pdf",
) -> Dict[str, object]:
    tesseract_cmd = _detect_tesseract()

    try:
        src_doc = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    page_count = len(src_doc)

    if not tesseract_cmd:
        if output_mode == "text":
            chunks = []
            for idx, page in enumerate(src_doc, start=1):
                chunks.append(f"--- Page {idx} (embedded text) ---\n{page.get_text('text').strip()}\n")
            src_doc.close()
            output_path.write_text("\n".join(chunks), encoding="utf-8")
            return {
                "pages": page_count,
                "engine": "embedded-fallback",
                "summary": f"Tesseract not found; extracted embedded text from {page_count} page(s)",
            }
        src_doc.close()
        raise PDFEngineError(
            "Tesseract OCR binary was not found on this machine. "
            "Install Tesseract OCR (or set TESSERACT_CMD in backend/.env) to generate searchable OCR PDFs, "
            "or switch OCR Output Mode to 'Text' for embedded text extraction."
        )

    import pytesseract

    pytesseract.pytesseract.tesseract_cmd = tesseract_cmd
    zoom = 200 / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    try:
        if output_mode == "text":
            chunks = []
            for idx, page in enumerate(src_doc, start=1):
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                text = pytesseract.image_to_string(img, lang=lang).strip()
                chunks.append(f"--- Page {idx} ---\n{text}\n")
            output_path.write_text("\n".join(chunks), encoding="utf-8")
            return {
                "pages": page_count,
                "engine": "tesseract",
                "lang": lang,
                "summary": f"OCR extracted text from {page_count} page(s) ({lang})",
            }
        else:
            out_doc = fitz.open()
            for page in src_doc:
                pix = page.get_pixmap(matrix=matrix, alpha=False)
                img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                pdf_bytes = pytesseract.image_to_pdf_or_hocr(img, lang=lang, extension="pdf")
                ocr_page_doc = fitz.open("pdf", pdf_bytes)
                out_doc.insert_pdf(ocr_page_doc)
                ocr_page_doc.close()
            out_doc.save(str(output_path), garbage=3, deflate=True)
            out_doc.close()
            return {
                "pages": page_count,
                "engine": "tesseract",
                "lang": lang,
                "summary": f"Created searchable OCR PDF for {page_count} page(s) ({lang})",
            }
    except Exception as exc:
        raise PDFEngineError(f"OCR processing failed: {exc}") from exc
    finally:
        src_doc.close()


# ============================================================================
# MERGE & SPLIT SUITE
# ============================================================================


def alternate_mix_pdfs(
    input_paths: List[Path], output_path: Path, reverse_second: bool = False
) -> Dict[str, object]:
    """Mix pages from 2+ PDFs alternating page-by-page (great for duplex scans)."""
    if len(input_paths) < 2:
        raise PDFEngineError("Upload at least 2 PDF files for Alternate & Mix.")

    docs = [fitz.open(str(p)) for p in input_paths]
    try:
        page_orders: List[List[int]] = []
        for idx, d in enumerate(docs):
            order = list(range(len(d)))
            if idx == 1 and reverse_second:
                order.reverse()
            page_orders.append(order)

        max_len = max(len(o) for o in page_orders)
        out = fitz.open()
        total_pages = 0
        for i in range(max_len):
            for doc_idx, d in enumerate(docs):
                if i < len(page_orders[doc_idx]):
                    pno = page_orders[doc_idx][i]
                    out.insert_pdf(d, from_page=pno, to_page=pno)
                    total_pages += 1
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
    except Exception as exc:
        raise PDFEngineError(f"Alternate & Mix failed: {exc}") from exc
    finally:
        for d in docs:
            d.close()

    return {
        "files": len(input_paths),
        "pages": total_pages,
        "summary": f"Alternated {len(input_paths)} PDFs into {total_pages} pages",
    }


def split_by_pages(
    input_path: Path, output_path: Path, every_n: int = 1, ranges: str = ""
) -> Dict[str, object]:
    """Split PDF by custom page ranges or every N pages into a ZIP archive."""
    try:
        src = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    total = len(src)
    try:
        if ranges.strip():
            groups = _parse_page_ranges(ranges, total)
        else:
            step = max(1, every_n)
            groups = [list(range(i, min(i + step, total))) for i in range(0, total, step)]

        if not groups:
            raise PDFEngineError("No valid pages matched the split criteria.")

        with zipfile.ZipFile(str(output_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, grp in enumerate(groups, start=1):
                part_doc = fitz.open()
                for pno in grp:
                    part_doc.insert_pdf(src, from_page=pno, to_page=pno)
                zf.writestr(f"part_{idx:03d}_pages_{grp[0]+1}-{grp[-1]+1}.pdf", part_doc.tobytes(deflate=True))
                part_doc.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Split by pages failed: {exc}") from exc
    finally:
        src.close()

    return {
        "parts": len(groups),
        "summary": f"Split {total} pages into {len(groups)} PDF file(s) (ZIP)",
    }


def split_by_bookmarks(
    input_path: Path, output_path: Path, level: int = 1
) -> Dict[str, object]:
    """Split PDF into separate chapter PDFs based on its Table of Contents bookmarks."""
    try:
        src = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    total = len(src)
    try:
        toc = [item for item in src.get_toc() if item[0] <= level]
        if not toc:
            raise PDFEngineError("This PDF does not contain any bookmarks/table of contents.")

        chapters = []
        for idx, (_, title, start_page) in enumerate(toc):
            start_idx = max(0, min(total - 1, start_page - 1))
            if idx + 1 < len(toc):
                end_idx = max(start_idx, min(total - 1, toc[idx + 1][2] - 2))
            else:
                end_idx = total - 1
            safe_title = re.sub(r"[^A-Za-z0-9._\- ]+", "_", title).strip()[:50] or f"chapter_{idx+1}"
            chapters.append((safe_title, start_idx, end_idx))

        with zipfile.ZipFile(str(output_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, (title, s_idx, e_idx) in enumerate(chapters, start=1):
                part = fitz.open()
                part.insert_pdf(src, from_page=s_idx, to_page=e_idx)
                zf.writestr(f"{idx:02d}_{title}.pdf", part.tobytes(deflate=True))
                part.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Split by bookmarks failed: {exc}") from exc
    finally:
        src.close()

    return {
        "parts": len(chapters),
        "summary": f"Split into {len(chapters)} chapter PDF(s) by bookmarks",
    }


def split_in_half(
    input_path: Path, output_path: Path, direction: str = "vertical"
) -> Dict[str, object]:
    """Split 2-page spread scans vertically (left/right) or horizontally (top/bottom)."""
    direction = direction.lower().strip()
    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        for page in src:
            r = page.rect
            if direction == "horizontal":
                halves = [
                    fitz.Rect(r.x0, r.y0, r.x1, r.y0 + r.height / 2),
                    fitz.Rect(r.x0, r.y0 + r.height / 2, r.x1, r.y1),
                ]
            else:
                halves = [
                    fitz.Rect(r.x0, r.y0, r.x0 + r.width / 2, r.y1),
                    fitz.Rect(r.x0 + r.width / 2, r.y0, r.x1, r.y1),
                ]
            for clip in halves:
                np = out.new_page(width=clip.width, height=clip.height)
                np.show_pdf_page(np.rect, src, page.number, clip=clip)
        out_pages = len(out)
        in_pages = len(src)
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Split in half failed: {exc}") from exc

    return {
        "pages": out_pages,
        "summary": f"Split {in_pages} spread(s) {direction}ly into {out_pages} pages",
    }


def split_by_size(
    input_path: Path, output_path: Path, max_mb: float = 2.0
) -> Dict[str, object]:
    """Split PDF into multiple smaller PDFs each under target MB size (ZIP)."""
    max_bytes = max(100_000, int(max_mb * 1024 * 1024))
    try:
        src = fitz.open(str(input_path))
        total = len(src)
        parts: List[bytes] = []
        current = fitz.open()

        for pno in range(total):
            current.insert_pdf(src, from_page=pno, to_page=pno)
            buf = current.tobytes(garbage=3, deflate=True)
            if len(buf) > max_bytes and len(current) > 1:
                current.delete_page(len(current) - 1)
                parts.append(current.tobytes(garbage=3, deflate=True))
                current.close()
                current = fitz.open()
                current.insert_pdf(src, from_page=pno, to_page=pno)

        if len(current) > 0:
            parts.append(current.tobytes(garbage=3, deflate=True))
        current.close()
        src.close()

        with zipfile.ZipFile(str(output_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, data in enumerate(parts, start=1):
                zf.writestr(f"chunk_{idx:03d}.pdf", data)
    except Exception as exc:
        raise PDFEngineError(f"Split by size failed: {exc}") from exc

    return {
        "parts": len(parts),
        "summary": f"Split into {len(parts)} PDF(s) targeting <= {max_mb} MB each",
    }


def split_by_text(
    input_path: Path, output_path: Path, keyword: str
) -> Dict[str, object]:
    """Start a new PDF document each time a page contains the given keyword."""
    kw = keyword.strip()
    if not kw:
        raise PDFEngineError("Please provide a text keyword to split on.")

    try:
        src = fitz.open(str(input_path))
        total = len(src)
        split_starts = [0]
        for pno in range(1, total):
            if kw.lower() in src[pno].get_text("text").lower():
                split_starts.append(pno)

        groups: List[Tuple[int, int]] = []
        for idx, start in enumerate(split_starts):
            end = (split_starts[idx + 1] - 1) if idx + 1 < len(split_starts) else total - 1
            groups.append((start, end))

        with zipfile.ZipFile(str(output_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, (s, e) in enumerate(groups, start=1):
                part = fitz.open()
                part.insert_pdf(src, from_page=s, to_page=e)
                zf.writestr(f"section_{idx:03d}_p{s+1}-{e+1}.pdf", part.tobytes(deflate=True))
                part.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Split by text failed: {exc}") from exc

    return {
        "parts": len(groups),
        "summary": f"Split into {len(groups)} PDF(s) matching '{kw}'",
    }


# ============================================================================
# EDIT, FORMS & SECURITY
# ============================================================================


def create_form_fields(
    input_path: Path, output_path: Path, fields_spec: str
) -> Dict[str, object]:
    """
    Add interactive AcroForm fields from newline spec:
    'page, type(text|checkbox), field_name, x, y, width, height'
    Example: '1, text, Full Name, 72, 120, 220, 24'
    """
    try:
        doc = fitz.open(str(input_path))
        added = 0
        for raw_line in fields_spec.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split(",")]
            if len(parts) < 3:
                continue
            page_num = max(1, min(len(doc), int(parts[0])))
            ftype = parts[1].lower()
            name = parts[2] or f"field_{added+1}"
            x = float(parts[3]) if len(parts) > 3 else 72.0
            y = float(parts[4]) if len(parts) > 4 else 100.0 + added * 36
            w = float(parts[5]) if len(parts) > 5 else (20.0 if ftype == "checkbox" else 220.0)
            h = float(parts[6]) if len(parts) > 6 else 22.0

            page = doc[page_num - 1]
            widget = fitz.Widget()
            widget.field_name = name
            widget.rect = fitz.Rect(x, y, x + w, y + h)
            if ftype == "checkbox":
                widget.field_type = fitz.PDF_WIDGET_TYPE_CHECKBOX
            else:
                widget.field_type = fitz.PDF_WIDGET_TYPE_TEXT
            widget.border_color = (0.2, 0.4, 0.7)
            widget.fill_color = (0.95, 0.97, 1.0)
            page.add_widget(widget)
            added += 1

        if added == 0:
            doc.close()
            raise PDFEngineError("No valid form fields specified.")

        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Create forms failed: {exc}") from exc

    return {
        "fields_added": added,
        "summary": f"Added {added} interactive form field(s) to PDF",
    }


def flatten_pdf(
    input_path: Path, output_path: Path, dpi: int = 150
) -> Dict[str, object]:
    """Flatten interactive form fields & annotations into read-only pages."""
    dpi = max(100, min(dpi, 220))
    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)
        for page in src:
            pix = page.get_pixmap(matrix=matrix, annots=True, alpha=False)
            np = out.new_page(width=page.rect.width, height=page.rect.height)
            np.insert_image(np.rect, stream=pix.tobytes("png"))
        out.save(str(output_path), garbage=4, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Flatten failed: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Flattened {pages} page(s) into read-only PDF",
    }


def lock_pdf(
    input_path: Path,
    output_path: Path,
    user_password: str,
    owner_password: str | None = None,
    allow_printing: bool = True,
    allow_copying: bool = False,
) -> Dict[str, object]:
    if not user_password:
        raise PDFEngineError("A password is required to protect the PDF.")

    try:
        with pikepdf.open(str(input_path)) as pdf:
            page_count = len(pdf.pages)
            perms = pikepdf.Permissions(
                print_lowres=allow_printing,
                print_highres=allow_printing,
                extract=allow_copying,
                modify_annotation=False,
                modify_assembly=False,
                modify_form=False,
                modify_other=False,
            )
            encryption = pikepdf.Encryption(
                user=user_password,
                owner=owner_password or user_password,
                R=6,
                allow=perms,
            )
            pdf.save(str(output_path), encryption=encryption)
    except pikepdf.PasswordError as exc:
        raise PDFEngineError("Input PDF is already password-protected. Unlock it first.") from exc
    except Exception as exc:
        raise PDFEngineError(f"Failed to encrypt PDF: {exc}") from exc

    return {
        "pages": page_count,
        "encryption": "AES-256",
        "summary": f"Encrypted {page_count} page(s) with AES-256 password protection",
    }


def unlock_pdf(
    input_path: Path, output_path: Path, password: str
) -> Dict[str, object]:
    try:
        with pikepdf.open(str(input_path), password=password) as pdf:
            page_count = len(pdf.pages)
            pdf.save(str(output_path))
    except pikepdf.PasswordError as exc:
        raise PDFEngineError("Incorrect password for this PDF.") from exc
    except Exception as exc:
        raise PDFEngineError(f"Failed to unlock PDF: {exc}") from exc

    return {
        "pages": page_count,
        "summary": f"Unlocked {page_count} page(s) and removed encryption",
    }


# ============================================================================
# CONVERT FROM PDF & CONVERT TO PDF
# ============================================================================


def pdf_to_images(
    input_path: Path,
    output_dir: Path,
    base_name: str,
    fmt: str = "png",
    dpi: int = 150,
) -> Tuple[Path, str, Dict[str, object]]:
    fmt = fmt.lower().strip()
    if fmt not in {"png", "jpg", "jpeg", "tiff"}:
        fmt = "png"
    ext = "jpg" if fmt in {"jpg", "jpeg"} else fmt
    dpi = max(72, min(dpi, 300))

    try:
        doc = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    page_count = len(doc)
    if page_count == 0:
        doc.close()
        raise PDFEngineError("PDF has no pages.")

    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    def _render_bytes(page) -> bytes:
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        if ext == "png":
            return pix.tobytes("png")
        img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
        buf = io.BytesIO()
        if ext == "jpg":
            img.save(buf, format="JPEG", quality=90)
        else:
            img.save(buf, format="TIFF")
        return buf.getvalue()

    try:
        if page_count == 1:
            out_filename = f"{base_name}.{ext}"
            out_path = output_dir / out_filename
            out_path.write_bytes(_render_bytes(doc[0]))
        else:
            out_filename = f"{base_name}_images.zip"
            out_path = output_dir / out_filename
            with zipfile.ZipFile(str(out_path), "w", zipfile.ZIP_DEFLATED) as zf:
                for idx, page in enumerate(doc, start=1):
                    zf.writestr(f"page_{idx:03d}.{ext}", _render_bytes(page))
    except Exception as exc:
        raise PDFEngineError(f"Failed rendering PDF to images: {exc}") from exc
    finally:
        doc.close()

    return (
        out_path,
        out_filename,
        {
            "pages": page_count,
            "format": ext.upper(),
            "dpi": dpi,
            "summary": f"Rendered {page_count} page(s) to {ext.upper()} at {dpi} DPI",
        },
    )


def pdf_to_docx(input_path: Path, output_path: Path) -> Dict[str, object]:
    try:
        doc = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    page_count = len(doc)
    word_doc = Document()
    total_paragraphs = 0

    try:
        for page_idx, page in enumerate(doc):
            blocks = page.get_text("blocks")
            blocks.sort(key=lambda b: (round(b[1], 1), round(b[0], 1)))
            for block in blocks:
                text = (block[4] or "").strip()
                if not text:
                    continue
                cleaned = " ".join(line.strip() for line in text.splitlines() if line.strip())
                if cleaned:
                    word_doc.add_paragraph(cleaned)
                    total_paragraphs += 1
            if page_idx < page_count - 1:
                word_doc.add_page_break()

        word_doc.save(str(output_path))
    except Exception as exc:
        raise PDFEngineError(f"PDF to DOCX conversion failed: {exc}") from exc
    finally:
        doc.close()

    return {
        "pages": page_count,
        "paragraphs": total_paragraphs,
        "summary": f"Converted {page_count} page(s) ({total_paragraphs} text blocks) to DOCX",
    }


def pdf_to_excel(
    input_path: Path, output_path: Path, fmt: str = "xlsx"
) -> Dict[str, object]:
    """Extract tables (or structured text lines) from PDF into Excel (.xlsx) or CSV."""
    fmt = "csv" if fmt.lower().strip() == "csv" else "xlsx"
    try:
        doc = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    page_count = len(doc)
    total_rows = 0

    try:
        all_rows: List[List[str]] = []
        wb = Workbook() if fmt == "xlsx" else None
        if wb:
            wb.remove(wb.active)

        for idx, page in enumerate(doc, start=1):
            page_rows: List[List[str]] = []
            try:
                finder = page.find_tables()
                if finder and finder.tables:
                    for tbl in finder.tables:
                        for row in tbl.extract():
                            page_rows.append([(c or "").strip() for c in row])
            except Exception:
                pass

            if not page_rows:
                # Fallback: split lines by multi-space columns
                for line in page.get_text("text").splitlines():
                    line = line.strip()
                    if line:
                        cols = re.split(r"\s{2,}|\t", line)
                        page_rows.append(cols)

            total_rows += len(page_rows)
            if fmt == "xlsx" and wb:
                ws = wb.create_sheet(title=f"Page_{idx}")
                for r in page_rows:
                    ws.append(r)
            else:
                all_rows.extend(page_rows)

        if fmt == "xlsx" and wb:
            if not wb.sheetnames:
                wb.create_sheet(title="Sheet1")
            wb.save(str(output_path))
        else:
            with output_path.open("w", newline="", encoding="utf-8") as f:
                writer = csv.writer(f)
                writer.writerows(all_rows)
    except Exception as exc:
        raise PDFEngineError(f"PDF to Excel failed: {exc}") from exc
    finally:
        doc.close()

    return {
        "pages": page_count,
        "rows": total_rows,
        "summary": f"Extracted {total_rows} row(s) from {page_count} page(s) to {fmt.upper()}",
    }


def pdf_to_ppt(input_path: Path, output_path: Path, dpi: int = 150) -> Dict[str, object]:
    """Convert each PDF page into a crisp PowerPoint (.pptx) slide."""
    dpi = max(96, min(dpi, 220))
    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    try:
        doc = fitz.open(str(input_path))
        page_count = len(doc)
        if page_count == 0:
            doc.close()
            raise PDFEngineError("PDF has no pages.")

        prs = Presentation()
        first_rect = doc[0].rect
        prs.slide_width = Inches(first_rect.width / 72.0)
        prs.slide_height = Inches(first_rect.height / 72.0)
        blank_layout = prs.slide_layouts[6]

        for page in doc:
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            slide = prs.slides.add_slide(blank_layout)
            slide.shapes.add_picture(
                io.BytesIO(pix.tobytes("png")),
                0,
                0,
                width=prs.slide_width,
                height=prs.slide_height,
            )
        prs.save(str(output_path))
        doc.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"PDF to PPT failed: {exc}") from exc

    return {
        "pages": page_count,
        "summary": f"Converted {page_count} page(s) into PowerPoint (.pptx)",
    }


def pdf_to_text(input_path: Path, output_path: Path) -> Dict[str, object]:
    try:
        doc = fitz.open(str(input_path))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    page_count = len(doc)
    chunks = []
    try:
        for idx, page in enumerate(doc, start=1):
            text = page.get_text("text").strip()
            chunks.append(f"--- Page {idx} ---\n{text}\n")
        full_text = "\n".join(chunks)
        output_path.write_text(full_text, encoding="utf-8")
    except Exception as exc:
        raise PDFEngineError(f"Text extraction failed: {exc}") from exc
    finally:
        doc.close()

    return {
        "pages": page_count,
        "characters": len(full_text),
        "summary": f"Extracted {len(full_text)} characters from {page_count} page(s)",
    }


def html_to_pdf(html_content: str, output_path: Path) -> Dict[str, object]:
    """Render HTML markup into a multi-page A4 PDF using PyMuPDF Story."""
    if not html_content.strip():
        raise PDFEngineError("HTML content is empty.")

    try:
        mediabox = fitz.paper_rect("a4")
        where = mediabox + (36, 36, -36, -36)
        story = fitz.Story(html=html_content)
        writer = fitz.DocumentWriter(str(output_path))
        more = 1
        pages = 0
        while more:
            device = writer.begin_page(mediabox)
            more, _ = story.place(where)
            story.draw(device)
            writer.end_page()
            pages += 1
        writer.close()
    except Exception as exc:
        raise PDFEngineError(f"HTML to PDF failed: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Rendered HTML into {pages}-page A4 PDF",
    }


def word_to_pdf(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Convert Microsoft Word (.docx) to PDF cleanly using python-docx + PyMuPDF Story."""
    try:
        word_doc = Document(str(input_path))
        parts = [
            "<html><head><style>"
            "body{font-family:Helvetica,Arial,sans-serif;font-size:11pt;line-height:1.45;color:#111;}"
            "h1{font-size:18pt;margin:12px 0 6px;}h2{font-size:14pt;margin:10px 0 4px;}"
            "p{margin:0 0 8px;}table{border-collapse:collapse;width:100%;margin:10px 0;}"
            "td,th{border:1px solid #ccc;padding:5px;font-size:10pt;}"
            "</style></head><body>"
        ]
        for para in word_doc.paragraphs:
            txt = html.escape(para.text.strip())
            if not txt:
                continue
            style_name = (para.style.name or "").lower()
            if "heading 1" in style_name:
                parts.append(f"<h1>{txt}</h1>")
            elif "heading" in style_name:
                parts.append(f"<h2>{txt}</h2>")
            else:
                parts.append(f"<p>{txt}</p>")

        for tbl in word_doc.tables:
            parts.append("<table>")
            for row in tbl.rows:
                parts.append("<tr>" + "".join(f"<td>{html.escape(c.text.strip())}</td>" for c in row.cells) + "</tr>")
            parts.append("</table>")

        parts.append("</body></html>")
        res = html_to_pdf("".join(parts), output_path)
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Word to PDF failed: {exc}") from exc

    return {
        "pages": res["pages"],
        "summary": f"Converted DOCX to {res['pages']}-page PDF",
    }


# ============================================================================
# OTHERS (ALL 15 RIMX UTILITIES)
# ============================================================================


def _stamp_position(rect: fitz.Rect, position: str, margin: float = 28.0) -> Tuple[fitz.Rect, int]:
    """Return (textbox_rect, align) for 6 standard stamp positions."""
    pos = position.lower().strip()
    is_top = pos.startswith("top")
    y0 = margin if is_top else rect.height - margin - 18
    y1 = y0 + 20
    if pos.endswith("left"):
        return fitz.Rect(margin, y0, rect.width - margin, y1), fitz.TEXT_ALIGN_LEFT
    if pos.endswith("right"):
        return fitz.Rect(margin, y0, rect.width - margin, y1), fitz.TEXT_ALIGN_RIGHT
    return fitz.Rect(margin, y0, rect.width - margin, y1), fitz.TEXT_ALIGN_CENTER


def bates_numbering(
    input_paths: List[Path],
    output_path: Path,
    prefix: str = "BATES-",
    start: int = 1,
    digits: int = 6,
    position: str = "bottom-right",
) -> Tuple[Path, str, Dict[str, object]]:
    """Stamp sequential Bates numbers across one or multiple PDFs."""
    counter = start
    digits = max(1, min(digits, 12))

    try:
        if len(input_paths) == 1:
            doc = fitz.open(str(input_paths[0]))
            for page in doc:
                label = f"{prefix}{str(counter).zfill(digits)}"
                box, align = _stamp_position(page.rect, position)
                page.insert_textbox(box, label, fontsize=10, fontname="helv", color=(0.15, 0.15, 0.15), align=align)
                counter += 1
            doc.save(str(output_path), garbage=3, deflate=True)
            doc.close()
            out_name = output_path.name
        else:
            out_zip = output_path.with_suffix(".zip")
            with zipfile.ZipFile(str(out_zip), "w", zipfile.ZIP_DEFLATED) as zf:
                for p in input_paths:
                    doc = fitz.open(str(p))
                    for page in doc:
                        label = f"{prefix}{str(counter).zfill(digits)}"
                        box, align = _stamp_position(page.rect, position)
                        page.insert_textbox(box, label, fontsize=10, fontname="helv", color=(0.15, 0.15, 0.15), align=align)
                        counter += 1
                    clean_name = p.name.replace("input_", "", 1)
                    zf.writestr(f"bates_{clean_name}", doc.tobytes(deflate=True))
                    doc.close()
            output_path = out_zip
            out_name = out_zip.name
    except Exception as exc:
        raise PDFEngineError(f"Bates numbering failed: {exc}") from exc

    stamped = counter - start
    return output_path, out_name, {
        "pages_stamped": stamped,
        "summary": f"Stamped {stamped} page(s) ({prefix}{str(start).zfill(digits)}..{prefix}{str(counter-1).zfill(digits)})",
    }


def create_bookmarks(
    input_path: Path, output_path: Path, bookmarks_text: str
) -> Dict[str, object]:
    """Create PDF TOC bookmarks from lines formatted as 'Title | Page' (optional leading '-' for sub-level)."""
    try:
        doc = fitz.open(str(input_path))
        total = len(doc)
        toc = []
        for raw in bookmarks_text.splitlines():
            line = raw.strip()
            if not line or "|" not in line:
                continue
            level = 1
            while line.startswith("-"):
                level += 1
                line = line[1:].strip()
            title, page_s = line.rsplit("|", 1)
            page_num = max(1, min(total, int(page_s.strip())))
            toc.append([min(level, 3), title.strip() or f"Page {page_num}", page_num])

        if not toc:
            doc.close()
            raise PDFEngineError("Enter at least one bookmark as 'Title | PageNumber' (e.g. 'Introduction | 1').")

        doc.set_toc(toc)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Create bookmarks failed: {exc}") from exc

    return {
        "bookmarks": len(toc),
        "summary": f"Added {len(toc)} bookmark(s) to PDF outline",
    }


def crop_pdf(
    input_path: Path,
    output_path: Path,
    top_mm: float = 0,
    right_mm: float = 0,
    bottom_mm: float = 0,
    left_mm: float = 0,
) -> Dict[str, object]:
    """Trim margins from every page (values in millimeters)."""
    mm_to_pt = 72.0 / 25.4
    try:
        doc = fitz.open(str(input_path))
        pages = len(doc)
        for page in doc:
            r = page.rect
            new_rect = fitz.Rect(
                r.x0 + left_mm * mm_to_pt,
                r.y0 + top_mm * mm_to_pt,
                r.x1 - right_mm * mm_to_pt,
                r.y1 - bottom_mm * mm_to_pt,
            )
            if new_rect.width < 20 or new_rect.height < 20:
                doc.close()
                raise PDFEngineError("Crop margins are larger than the page dimensions.")
            page.set_cropbox(new_rect)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Crop failed: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Cropped {pages} page(s) (T:{top_mm} R:{right_mm} B:{bottom_mm} L:{left_mm} mm)",
    }


def edit_metadata(
    input_path: Path,
    output_path: Path,
    title: str = "",
    author: str = "",
    subject: str = "",
    keywords: str = "",
    creator: str = "",
) -> Dict[str, object]:
    try:
        doc = fitz.open(str(input_path))
        meta = doc.metadata or {}
        if title:
            meta["title"] = title
        if author:
            meta["author"] = author
        if subject:
            meta["subject"] = subject
        if keywords:
            meta["keywords"] = keywords
        if creator:
            meta["creator"] = creator
        doc.set_metadata(meta)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Edit metadata failed: {exc}") from exc

    return {"summary": "Updated PDF metadata properties"}


def extract_images_from_pdf(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Extract all embedded raster images from a PDF into a ZIP archive."""
    try:
        doc = fitz.open(str(input_path))
        seen = set()
        count = 0
        with zipfile.ZipFile(str(output_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for p_idx, page in enumerate(doc, start=1):
                for img_idx, info in enumerate(page.get_images(full=True), start=1):
                    xref = info[0]
                    if xref in seen:
                        continue
                    seen.add(xref)
                    base = doc.extract_image(xref)
                    if not base or not base.get("image"):
                        continue
                    ext = base.get("ext", "png")
                    count += 1
                    zf.writestr(f"page{p_idx:03d}_img{img_idx:02d}.{ext}", base["image"])
        doc.close()
        if count == 0:
            output_path.unlink(missing_ok=True)
            raise PDFEngineError("No embedded images were found inside this PDF.")
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Extract images failed: {exc}") from exc

    return {
        "images": count,
        "summary": f"Extracted {count} embedded image(s) into ZIP",
    }


def flip_pdf(
    input_path: Path, output_path: Path, direction: str = "horizontal"
) -> Dict[str, object]:
    """Mirror every PDF page horizontally or vertically."""
    direction = direction.lower().strip()
    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)
        zoom = 150 / 72.0
        matrix = fitz.Matrix(zoom, zoom)
        for page in src:
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            flipped = ImageOps.flip(img) if direction == "vertical" else ImageOps.mirror(img)
            buf = io.BytesIO()
            flipped.save(buf, format="PNG")
            np = out.new_page(width=page.rect.width, height=page.rect.height)
            np.insert_image(np.rect, stream=buf.getvalue())
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Flip failed: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Flipped {pages} page(s) {direction}ly",
    }


def grayscale_pdf(
    input_path: Path, output_path: Path, dpi: int = 150
) -> Dict[str, object]:
    """Convert PDF pages to clean grayscale."""
    dpi = max(100, min(dpi, 220))
    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)
    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)
        for page in src:
            pix = page.get_pixmap(matrix=matrix, colorspace=fitz.csGRAY, alpha=False)
            np = out.new_page(width=page.rect.width, height=page.rect.height)
            np.insert_image(np.rect, stream=pix.tobytes("png"))
        out.save(str(output_path), garbage=4, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Grayscale conversion failed: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Converted {pages} page(s) to grayscale",
    }


def header_footer_pdf(
    input_path: Path,
    output_path: Path,
    header_text: str = "",
    footer_text: str = "",
    font_size: int = 10,
    original_filename: str = "document.pdf",
) -> Dict[str, object]:
    if not header_text.strip() and not footer_text.strip():
        raise PDFEngineError("Enter header text, footer text, or both.")
    font_size = max(7, min(font_size, 28))

    try:
        doc = fitz.open(str(input_path))
        total = len(doc)
        for idx, page in enumerate(doc, start=1):
            if header_text.strip():
                txt = (
                    header_text.replace("{page}", str(idx))
                    .replace("{total}", str(total))
                    .replace("{filename}", original_filename)
                )
                box, align = _stamp_position(page.rect, "top-center")
                page.insert_textbox(box, txt, fontsize=font_size, fontname="helv", color=(0.25, 0.25, 0.25), align=align)
            if footer_text.strip():
                txt = (
                    footer_text.replace("{page}", str(idx))
                    .replace("{total}", str(total))
                    .replace("{filename}", original_filename)
                )
                box, align = _stamp_position(page.rect, "bottom-center")
                page.insert_textbox(box, txt, fontsize=font_size, fontname="helv", color=(0.25, 0.25, 0.25), align=align)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Header & Footer failed: {exc}") from exc

    return {
        "pages": total,
        "summary": f"Applied header/footer to {total} page(s)",
    }


def nup_pdf(
    input_path: Path, output_path: Path, pages_per_sheet: int = 4
) -> Dict[str, object]:
    """Arrange multiple PDF pages per sheet (2, 4, 6, or 9-up)."""
    layouts = {2: (2, 1), 4: (2, 2), 6: (3, 2), 9: (3, 3)}
    cols, rows = layouts.get(pages_per_sheet, (2, 2))
    per_sheet = cols * rows

    try:
        src = fitz.open(str(input_path))
        total = len(src)
        out = fitz.open()
        sheet_w, sheet_h = PAGE_SIZES_PT["A4"]
        if cols > rows:
            sheet_w, sheet_h = sheet_h, sheet_w  # landscape for 2-up / 6-up

        margin = 18.0
        cell_w = (sheet_w - margin * (cols + 1)) / cols
        cell_h = (sheet_h - margin * (rows + 1)) / rows

        for start in range(0, total, per_sheet):
            sheet = out.new_page(width=sheet_w, height=sheet_h)
            for slot in range(per_sheet):
                pno = start + slot
                if pno >= total:
                    break
                r_idx = slot // cols
                c_idx = slot % cols
                x0 = margin + c_idx * (cell_w + margin)
                y0 = margin + r_idx * (cell_h + margin)
                target = fitz.Rect(x0, y0, x0 + cell_w, y0 + cell_h)
                sheet.show_pdf_page(target, src, pno, keep_proportion=True)

        out_pages = len(out)
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"N-Up layout failed: {exc}") from exc

    return {
        "sheets": out_pages,
        "summary": f"Arranged {total} page(s) as {per_sheet}-up onto {out_pages} sheet(s)",
    }


def page_numbers_pdf(
    input_path: Path,
    output_path: Path,
    position: str = "bottom-center",
    fmt: str = "Page {page} of {total}",
    start_num: int = 1,
) -> Dict[str, object]:
    try:
        doc = fitz.open(str(input_path))
        total = len(doc)
        for idx, page in enumerate(doc):
            num = start_num + idx
            label = fmt.replace("{page}", str(num)).replace("{total}", str(total + start_num - 1))
            box, align = _stamp_position(page.rect, position)
            page.insert_textbox(box, label, fontsize=10, fontname="helv", color=(0.2, 0.2, 0.2), align=align)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Page numbering failed: {exc}") from exc

    return {
        "pages": total,
        "summary": f"Numbered {total} page(s) ({position})",
    }


def rename_pdf_by_text(
    input_path: Path,
    output_dir: Path,
    page_num: int = 1,
    prefix: str = "",
) -> Tuple[Path, str, Dict[str, object]]:
    """Auto-rename PDF using the first meaningful text line extracted from the chosen page."""
    try:
        doc = fitz.open(str(input_path))
        p_idx = max(0, min(len(doc) - 1, page_num - 1))
        text = doc[p_idx].get_text("text")
        doc.close()

        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        raw_title = lines[0] if lines else "renamed_document"
        slug = re.sub(r"[^A-Za-z0-9._\- ]+", "", raw_title).strip()
        slug = re.sub(r"\s+", "_", slug)[:60] or "renamed_document"
        out_name = f"{prefix}{slug}.pdf"
        out_path = output_dir / out_name
        shutil.copy2(input_path, out_path)
    except Exception as exc:
        raise PDFEngineError(f"Rename by text failed: {exc}") from exc

    return out_path, out_name, {
        "new_name": out_name,
        "summary": f"Renamed PDF based on page {page_num} text -> {out_name}",
    }


def repair_pdf(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Attempt to recover/rebuild xref tables and streams of a damaged PDF."""
    try:
        # Try pikepdf first for deep object-stream recovery, fallback to PyMuPDF
        try:
            with pikepdf.open(str(input_path)) as pdf:
                pages = len(pdf.pages)
                pdf.save(str(output_path), linearize=False, fix_metadata_version=True)
        except Exception:
            doc = fitz.open(str(input_path))
            pages = len(doc)
            doc.save(str(output_path), garbage=4, deflate=True, clean=True)
            doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Could not repair PDF: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Repaired & rebuilt {pages}-page PDF structure",
    }


def resize_pdf(
    input_path: Path,
    output_path: Path,
    page_size: str = "A4",
    margin_mm: float = 10.0,
) -> Dict[str, object]:
    """Resize every PDF page to a standard paper size with optional margin padding."""
    size_key = page_size.upper().strip()
    w, h = PAGE_SIZES_PT.get(size_key, PAGE_SIZES_PT["A4"])
    margin_pt = max(0.0, margin_mm) * (72.0 / 25.4)

    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)
        for page in src:
            np = out.new_page(width=w, height=h)
            target = fitz.Rect(margin_pt, margin_pt, w - margin_pt, h - margin_pt)
            np.show_pdf_page(target, src, page.number, keep_proportion=True)
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Resize failed: {exc}") from exc

    return {
        "pages": pages,
        "summary": f"Resized {pages} page(s) to {size_key} with {margin_mm}mm margin",
    }


def remove_annotations(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Batch remove highlights, strikeouts, notes, and other annotations."""
    try:
        doc = fitz.open(str(input_path))
        removed = 0
        for page in doc:
            annots = list(page.annots() or [])
            for annot in annots:
                page.delete_annot(annot)
                removed += 1
        pages = len(doc)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Remove annotations failed: {exc}") from exc

    return {
        "pages": pages,
        "removed": removed,
        "summary": f"Removed {removed} annotation(s) across {pages} page(s)",
    }


def get_engine_capabilities() -> Dict[str, object]:
    tesseract_cmd = _detect_tesseract()
    return {
        "total_tools": 47,
        "compress": True,
        "deskew": True,
        "compare_pdf": True,
        "qr_stamper": True,
        "pdf_redact": True,
        "office_to_pdf": True,
        "batch_process": True,
        "convert_images": True,
        "convert_docx": True,
        "convert_excel": True,
        "convert_ppt": True,
        "convert_text": True,
        "html_to_pdf": True,
        "word_to_pdf": True,
        "lock_aes256": True,
        "unlock": True,
        "ocr_tesseract_installed": bool(tesseract_cmd),
    }


# ============================================================================
# PRO-LEVEL TOOLS (COMPARE, QR/BARCODE, PERMANENT REDACT, OFFICE/MD->PDF, BATCH)
# ============================================================================


def generate_qr_png_bytes(data_str: str) -> bytes:
    import qrcode

    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=2,
    )
    qr.add_data(data_str)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#0f172a", back_color="white").convert("RGB")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def compare_pdfs(path_a: Path, path_b: Path) -> Dict[str, object]:
    """Compare two PDFs page-by-page and return line-level additions & removals."""
    import difflib

    try:
        doc_a = fitz.open(str(path_a))
        doc_b = fitz.open(str(path_b))
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDFs for comparison: {exc}") from exc

    pages_a = len(doc_a)
    pages_b = len(doc_b)
    max_pages = max(pages_a, pages_b)
    page_diffs = []
    total_added = 0
    total_removed = 0

    try:
        for i in range(max_pages):
            lines_a = doc_a[i].get_text("text").splitlines() if i < pages_a else []
            lines_b = doc_b[i].get_text("text").splitlines() if i < pages_b else []
            diff_lines = []
            added = 0
            removed = 0
            for raw in difflib.unified_diff(lines_a, lines_b, lineterm="", n=2):
                if raw.startswith(("---", "+++", "@@")):
                    continue
                if raw.startswith("+"):
                    diff_lines.append({"type": "add", "text": raw[1:]})
                    added += 1
                elif raw.startswith("-"):
                    diff_lines.append({"type": "del", "text": raw[1:]})
                    removed += 1
                else:
                    diff_lines.append({"type": "same", "text": raw[1:]})
            total_added += added
            total_removed += removed
            page_diffs.append(
                {
                    "page": i + 1,
                    "added": added,
                    "removed": removed,
                    "identical": added == 0 and removed == 0,
                    "lines": diff_lines[:250],
                }
            )
    finally:
        doc_a.close()
        doc_b.close()

    return {
        "pages_a": pages_a,
        "pages_b": pages_b,
        "total_added": total_added,
        "total_removed": total_removed,
        "page_diffs": page_diffs,
        "summary": f"Compared {pages_a} vs {pages_b} page(s): +{total_added} added / -{total_removed} removed lines",
    }


def stamp_qr_or_barcode(
    input_path: Path,
    output_path: Path,
    content: str,
    code_type: str = "qr",
    position: str = "bottom-right",
    size_mm: float = 28.0,
    pages_mode: str = "all",
) -> Dict[str, object]:
    """Generate a QR Code or Code128 Barcode and stamp it cleanly onto the PDF."""
    content = content.strip()
    if not content:
        raise PDFEngineError("Enter text or URL to encode into the QR/Barcode.")

    code_type = code_type.lower().strip()
    if code_type == "barcode":
        import barcode
        from barcode.writer import ImageWriter

        buf = io.BytesIO()
        code128 = barcode.get("code128", content, writer=ImageWriter())
        code128.write(buf, options={"module_height": 12.0, "font_size": 8, "quiet_zone": 2.0})
        img_bytes = buf.getvalue()
        img = Image.open(io.BytesIO(img_bytes))
        aspect = img.width / max(1, img.height)
    else:
        img_bytes = generate_qr_png_bytes(content)
        aspect = 1.0

    mm_to_pt = 72.0 / 25.4
    h_pt = max(12.0, min(90.0, size_mm)) * mm_to_pt
    w_pt = h_pt * aspect
    margin = 24.0

    try:
        doc = fitz.open(str(input_path))
        total = len(doc)
        target_pages = [doc[0]] if pages_mode == "first" else list(doc)

        for page in target_pages:
            r = page.rect
            pos = position.lower().strip()
            x0 = margin if pos.endswith("left") else (r.width - margin - w_pt)
            y0 = margin if pos.startswith("top") else (r.height - margin - h_pt)
            box = fitz.Rect(x0, y0, x0 + w_pt, y0 + h_pt)
            page.insert_image(box, stream=img_bytes)

        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"QR/Barcode stamping failed: {exc}") from exc

    label = "Barcode" if code_type == "barcode" else "QR Code"
    return {
        "pages": len(target_pages),
        "summary": f"Stamped {label} on {len(target_pages)}/{total} page(s) ({position})",
    }


def redact_pdf_permanent(
    input_path: Path, output_path: Path, terms_text: str
) -> Dict[str, object]:
    """
    Permanently redact matching words/phrases from the PDF text layer using PyMuPDF
    apply_redactions() — underlying text is irreversibly destroyed, not just covered.
    """
    terms = [t.strip() for t in re.split(r"[\n,;]+", terms_text) if t.strip()]
    if not terms:
        raise PDFEngineError("Enter at least one word or phrase to redact.")

    try:
        doc = fitz.open(str(input_path))
        redacted_hits = 0
        pages = len(doc)
        for page in doc:
            page_hits = 0
            for term in terms:
                rects = page.search_for(term)
                for rect in rects:
                    page.add_redact_annot(rect, fill=(0, 0, 0))
                    page_hits += 1
            if page_hits > 0:
                page.apply_redactions()
                redacted_hits += page_hits
        doc.save(str(output_path), garbage=4, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Permanent redaction failed: {exc}") from exc

    return {
        "pages": pages,
        "redacted_hits": redacted_hits,
        "summary": f"Permanently redacted {redacted_hits} match(es) across {pages} page(s)",
    }


def office_or_markdown_to_pdf(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Convert Excel (.xlsx), PowerPoint (.pptx), or Markdown (.md) to a clean PDF."""
    ext = input_path.suffix.lower()
    style_css = (
        "<style>"
        "body{font-family:Helvetica,Arial,sans-serif;font-size:10.5pt;line-height:1.45;color:#111;}"
        "h1{font-size:17pt;margin:12px 0 6px;color:#1e293b;}"
        "h2{font-size:13pt;margin:10px 0 5px;color:#334155;}"
        "table{border-collapse:collapse;width:100%;margin:8px 0 14px;}"
        "td,th{border:1px solid #cbd5e1;padding:4px 6px;font-size:9pt;text-align:left;}"
        "th{background:#f1f5f9;font-weight:bold;}"
        ".slide{border:1px solid #cbd5e1;border-radius:6px;padding:12px;margin:10px 0;background:#fafafa;}"
        "pre,code{background:#f1f5f9;padding:2px 4px;font-family:Courier,monospace;font-size:9.5pt;}"
        "</style>"
    )

    try:
        if ext == ".md":
            import markdown

            raw_md = input_path.read_text(encoding="utf-8", errors="ignore")
            body_html = markdown.markdown(raw_md, extensions=["tables", "fenced_code"])
            res = html_to_pdf(f"<html><head>{style_css}</head><body>{body_html}</body></html>", output_path)
            return {"pages": res["pages"], "summary": f"Converted Markdown to {res['pages']}-page PDF"}

        if ext == ".xlsx":
            from openpyxl import load_workbook

            wb = load_workbook(str(input_path), data_only=True)
            chunks = [f"<html><head>{style_css}</head><body>"]
            for name in wb.sheetnames:
                ws = wb[name]
                chunks.append(f"<h2>{html.escape(name)}</h2><table>")
                for row_idx, row in enumerate(ws.iter_rows(values_only=True)):
                    if all(c is None or str(c).strip() == "" for c in row):
                        continue
                    tag = "th" if row_idx == 0 else "td"
                    cells = "".join(f"<{tag}>{html.escape('' if c is None else str(c))}</{tag}>" for c in row)
                    chunks.append(f"<tr>{cells}</tr>")
                chunks.append("</table>")
            chunks.append("</body></html>")
            res = html_to_pdf("".join(chunks), output_path)
            return {"pages": res["pages"], "summary": f"Converted Excel ({len(wb.sheetnames)} sheet(s)) to {res['pages']}-page PDF"}

        if ext == ".pptx":
            prs = Presentation(str(input_path))
            chunks = [f"<html><head>{style_css}</head><body>"]
            for idx, slide in enumerate(prs.slides, start=1):
                chunks.append(f"<div class='slide'><h2>Slide {idx}</h2>")
                for shape in slide.shapes:
                    if hasattr(shape, "text") and shape.text.strip():
                        for line in shape.text.splitlines():
                            if line.strip():
                                chunks.append(f"<p>{html.escape(line.strip())}</p>")
                chunks.append("</div>")
            chunks.append("</body></html>")
            res = html_to_pdf("".join(chunks), output_path)
            return {"pages": res["pages"], "summary": f"Converted PowerPoint ({len(prs.slides)} slide(s)) to {res['pages']}-page PDF"}

        raise PDFEngineError(f"Unsupported file format: {ext}. Use .xlsx, .pptx, or .md.")
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Office/Markdown conversion failed: {exc}") from exc


def batch_process_pdfs(
    input_paths: List[Path],
    output_path: Path,
    action: str = "compress",
    level: str = "medium",
    password: str = "",
) -> Dict[str, object]:
    """Run one operation across 1..50 PDFs and package all results into a single ZIP."""
    if not input_paths:
        raise PDFEngineError("Upload at least 1 PDF file for batch processing.")
    action = action.lower().strip()
    processed = 0

    try:
        with zipfile.ZipFile(str(output_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, in_p in enumerate(input_paths, start=1):
                clean_name = re.sub(r"^input_\d+_", "", in_p.name)
                tmp_out = output_path.parent / f"batch_{idx:03d}_{clean_name}"
                if action == "compress":
                    compress_pdf(in_p, tmp_out, level=level)
                elif action == "grayscale":
                    grayscale_pdf(in_p, tmp_out, dpi=140)
                elif action == "lock":
                    if not password:
                        raise PDFEngineError("A password is required for batch Lock.")
                    lock_pdf(in_p, tmp_out, user_password=password)
                elif action == "page_numbers":
                    page_numbers_pdf(in_p, tmp_out)
                elif action == "remove_annotations":
                    remove_annotations(in_p, tmp_out)
                else:
                    raise PDFEngineError(f"Unknown batch action: {action}")
                zf.write(str(tmp_out), arcname=f"{action}_{clean_name}")
                tmp_out.unlink(missing_ok=True)
                processed += 1
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Batch processing failed: {exc}") from exc

    return {
        "files": processed,
        "summary": f"Batch {action} completed for {processed} PDF file(s) (ZIP)",
    }


# ============================================================================
# AI PDF CHAT / SUMMARIZER (GEMINI / LOCAL OLLAMA / OFFLINE EXTRACTIVE ENGINE)
# ============================================================================


def _local_extractive_qa(pages_text: List[str], question: str, mode: str) -> str:
    """Fast, zero-dependency offline extractive summarizer & Q&A over PDF text."""
    all_sentences: List[Tuple[int, str]] = []
    for p_idx, txt in enumerate(pages_text, start=1):
        for raw in re.split(r"(?<=[.!?])\s+|\n+", txt):
            s = raw.strip()
            if len(s) >= 20:
                all_sentences.append((p_idx, s))

    if not all_sentences:
        return "No selectable text was found in this PDF. Try running OCR first."

    stopwords = {
        "the", "and", "for", "with", "that", "this", "from", "are", "was", "were",
        "have", "has", "had", "not", "but", "what", "when", "where", "who", "how",
        "about", "into", "your", "their", "there", "which", "will", "would", "could",
    }

    if mode == "summarize" or not question.strip():
        # Score sentences by word frequency + position weight
        freq: Dict[str, int] = {}
        for _, s in all_sentences:
            for w in re.findall(r"[a-zA-Z0-9\u0980-\u09FF]{3,}", s.lower()):
                if w not in stopwords:
                    freq[w] = freq.get(w, 0) + 1
        scored = []
        for idx, (pno, s) in enumerate(all_sentences):
            words = [w for w in re.findall(r"[a-zA-Z0-9\u0980-\u09FF]{3,}", s.lower()) if w not in stopwords]
            score = sum(freq.get(w, 0) for w in words) / max(1, len(words) ** 0.5)
            if idx < 5:
                score *= 1.25  # boost title/intro lines
            scored.append((score, idx, pno, s))
        top = sorted(sorted(scored, key=lambda x: x[0], reverse=True)[:6], key=lambda x: x[1])
        bullets = "\n".join(f"• [Page {pno}] {s}" for _, _, pno, s in top)
        return f"Key Summary ({len(pages_text)} page(s)):\n\n{bullets}"

    # Question answering: rank sentences by query keyword overlap
    q_terms = {w for w in re.findall(r"[a-zA-Z0-9\u0980-\u09FF]{2,}", question.lower()) if w not in stopwords}
    scored = []
    for idx, (pno, s) in enumerate(all_sentences):
        s_low = s.lower()
        hits = sum(2 if t in s_low else 0 for t in q_terms)
        if hits > 0:
            scored.append((hits, idx, pno, s))
    if not scored:
        # For general questions (e.g. "eta kiser pdf?", "what is this about?"), return Key Summary instead of failing!
        return _local_extractive_qa(pages_text, "", "summarize")
    top = sorted(scored, key=lambda x: (-x[0], x[1]))[:5]
    lines = "\n".join(f"• [Page {pno}] {s}" for _, _, pno, s in top)
    return f"Relevant passages for \"{question}\":\n\n{lines}"


def ai_chat_pdf(
    input_path: Path,
    question: str = "",
    mode: str = "summarize",
    api_key_override: str = "",
) -> Dict[str, object]:
    """Summarize or answer questions about a PDF via Gemini (Text + Vision), Ollama, or offline engine."""
    import base64
    import json
    import urllib.request

    page_images_b64: List[str] = []
    try:
        doc = fitz.open(str(input_path))
        pages_text = [page.get_text("text") for page in doc]
        page_count = len(doc)
        has_text = any(len(t.strip()) >= 15 for t in pages_text)

        # If PDF has no selectable text (scanned or recolored/edited image PDF),
        # prepare page images for Gemini Vision AND attempt local Tesseract OCR if available.
        if not has_text:
            for p_idx in range(min(page_count, 3)):
                pix = doc[p_idx].get_pixmap(dpi=150)
                png_bytes = pix.tobytes("png")
                page_images_b64.append(base64.b64encode(png_bytes).decode("ascii"))
                if _is_tesseract_available():
                    try:
                        import pytesseract
                        ocr_txt = pytesseract.image_to_string(Image.open(io.BytesIO(png_bytes)))
                        if ocr_txt and ocr_txt.strip():
                            pages_text[p_idx] = ocr_txt
                    except Exception:
                        pass
            has_text = any(len(t.strip()) >= 15 for t in pages_text)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Could not read PDF: {exc}") from exc

    full_text = "\n\n".join(f"[Page {i+1}]\n{t}" for i, t in enumerate(pages_text))[:18000]
    if has_text:
        prompt = (
            f"Summarize this PDF clearly in concise bullet points:\n\n{full_text}"
            if mode == "summarize" or not question.strip()
            else f"Answer the user's question based strictly on this PDF.\nQuestion: {question}\n\nPDF Content:\n{full_text}"
        )
    else:
        prompt = (
            "Read the attached PDF page image(s) carefully and summarize what this document is about in concise bullet points."
            if mode == "summarize" or not question.strip()
            else f"Read the attached PDF page image(s) carefully and answer the user's question in the same language they asked.\nQuestion: {question}"
        )

    gemini_key = (api_key_override or settings.GEMINI_API_KEY).strip()
    if gemini_key:
        try:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key={gemini_key}"
            parts: List[Dict[str, Any]] = [{"text": prompt}]
            if not has_text and page_images_b64:
                for b64 in page_images_b64:
                    parts.append({"inline_data": {"mime_type": "image/png", "data": b64}})
            body = json.dumps({"contents": [{"parts": parts}]}).encode("utf-8")
            req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=30) as r:
                res = json.loads(r.read().decode("utf-8"))
                answer = res["candidates"][0]["content"]["parts"][0]["text"]
            eng_name = "gemini-vision" if (not has_text and page_images_b64) else "gemini"
            return {"pages": page_count, "engine": eng_name, "answer": answer, "summary": f"Answered via {eng_name} ({page_count} page(s))"}
        except Exception:
            pass  # gracefully fall back to Ollama or offline engine

    # Try Ollama (Cloud with API Key OR local Ollama server)
    if has_text and settings.OLLAMA_URL:
        try:
            url = f"{settings.OLLAMA_URL.rstrip('/')}/api/generate"
            body = json.dumps({"model": settings.OLLAMA_MODEL, "prompt": prompt, "stream": False}).encode("utf-8")
            headers = {"Content-Type": "application/json"}
            if settings.OLLAMA_API_KEY.strip():
                headers["Authorization"] = f"Bearer {settings.OLLAMA_API_KEY.strip()}"
            req = urllib.request.Request(url, data=body, headers=headers, method="POST")
            timeout_sec = 25 if settings.OLLAMA_API_KEY.strip() else 4
            with urllib.request.urlopen(req, timeout=timeout_sec) as r:
                res = json.loads(r.read().decode("utf-8"))
                answer = res.get("response", "").strip()
                if answer:
                    return {"pages": page_count, "engine": f"ollama:{settings.OLLAMA_MODEL}", "answer": answer, "summary": f"Answered via Ollama ({page_count} page(s))"}
        except Exception:
            pass

    if not has_text:
        return {
            "pages": page_count,
            "engine": "local-offline",
            "answer": (
                "এই PDF-টিতে কোনো সিলেক্টেবল টেক্সট নেই (এটি একটি স্ক্যান করা বা কালার-চেঞ্জ করা ইমেজ PDF)।\n\n"
                "সমাধান:\n"
                "• মূল PDF-টি আপলোড করে প্রশ্ন করুন, অথবা\n"
                "• Admin → 🔌 API & Keys ট্যাবে একটি ফ্রি Google Gemini API Key সেভ করুন — তাহলে Gemini Vision যেকোনো ইমেজ/স্ক্যান/এডিটেড PDF দেখেও বাংলা ও ইংরেজিতে উত্তর দিতে পারবে!"
            ),
            "summary": f"No text layer found in {page_count} page(s)",
        }

    # Always-available local offline extractive fallback
    answer = _local_extractive_qa(pages_text, question, mode)
    return {
        "pages": page_count,
        "engine": "local-offline",
        "answer": answer,
        "summary": f"Analyzed {page_count} page(s) locally offline",
    }


# ============================================================================
# PDF INVOICE / CV / CERTIFICATE GENERATOR
# ============================================================================


def _make_wave_png(width_px: int, height_px: int, top: bool = True) -> bytes:
    """Render a smooth anti-aliased coral->rose->pink curved wave PNG using pure Pillow (no numpy)."""
    import math
    from PIL import ImageDraw

    # Build horizontal coral (#f99d73) -> salmon (#f36871) -> magenta-pink (#e9246c) gradient
    grad_1d = Image.new("RGB", (width_px, 1))
    px_row = []
    for x in range(width_px):
        u = x / max(1, width_px - 1)
        px_row.append((int(249 - 16 * u), int(157 - 121 * u), int(115 - 7 * u)))
    grad_1d.putdata(px_row)
    img = grad_1d.resize((width_px, height_px), Image.Resampling.NEAREST).convert("RGBA")

    # Draw smooth high-res polygon mask (2x supersampled for silky anti-aliased edges)
    sw, sh = width_px * 2, height_px * 2
    mask = Image.new("L", (sw, sh), 0)
    draw = ImageDraw.Draw(mask)
    pts = []
    steps = 120
    if top:
        pts.append((0, 0))
        max_x = int(sw * 0.76)
        for i in range(steps + 1):
            t = i / steps
            x = int(t * max_x)
            y_norm = (1.0 - (3 * t * t - 2 * t * t * t)) * 0.90 + 0.06 * math.sin(t * math.pi)
            pts.append((x, int(y_norm * sh)))
        pts.append((max_x, 0))
        draw.polygon(pts, fill=255)
    else:
        pts.append((0, sh))
        for i in range(steps + 1):
            u = i / steps
            x = int(u * sw)
            y_norm = 0.48 + 0.34 * math.sin((u - 0.04) * math.pi * 1.75)
            pts.append((x, int(y_norm * sh)))
        pts.append((sw, sh))
        draw.polygon(pts, fill=255)

    mask = mask.resize((width_px, height_px), Image.Resampling.LANCZOS)
    img.putalpha(mask)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_gradient_pill_png(width_px: int, height_px: int, radius_px: int = 24) -> bytes:
    """Render a smooth pink->coral rounded gradient pill bar using pure Pillow (no numpy)."""
    from PIL import ImageDraw

    grad_1d = Image.new("RGB", (width_px, 1))
    px_row = []
    for x in range(width_px):
        u = x / max(1, width_px - 1)
        px_row.append((int(233 + 16 * u), int(36 + 118 * u), int(108 + 7 * u)))
    grad_1d.putdata(px_row)
    img = grad_1d.resize((width_px, height_px), Image.Resampling.NEAREST).convert("RGBA")

    mask = Image.new("L", (width_px, height_px), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle([(0, 0), (width_px - 1, height_px - 1)], radius=radius_px, fill=255)
    img.putalpha(mask)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def render_modern_wave_invoice_pdf(
    output_path: Optional[Path] = None,
    title: str = "INVOICE",
    recipient: str = "Valued Client",
    sender: str = "RimX PDF Suite",
    subtitle: str = "Thank you for your business",
    items: Optional[List[Dict[str, Any]]] = None,
    invoice_no: str = "",
    account_no: str = "0012254789",
    date_str: str = "",
    currency: str = "$",
    vat_rate: float = 0.0,
    terms_text: str = "Please complete payment within 7 days. Thank you for choosing our services.",
    qr_text: str = "",
) -> bytes:
    """Generate a modern Coral->Pink curved-wave Invoice PDF matching high-end studio invoice templates."""
    from datetime import datetime, timezone

    W, H = 595.0, 842.0
    doc = fitz.open()
    page = doc.new_page(width=W, height=H)

    # 1. Top-left curved Coral->Pink wave
    top_wave = _make_wave_png(1190, 420, top=True)
    page.insert_image(fitz.Rect(0, 0, W, 210), stream=top_wave)

    # 2. Bottom curved wave
    bot_wave = _make_wave_png(1190, 140, top=False)
    page.insert_image(fitz.Rect(0, H - 64, W, H), stream=bot_wave)

    # 3. Header Text on Top-Left Wave
    page.insert_text((44, 82), (title or "INVOICE").upper()[:22], fontsize=34, fontname="hebo", color=(1, 1, 1))
    page.insert_text((46, 104), f"Invoice to : {recipient[:42]}", fontsize=10, fontname="hebo", color=(0.12, 0.12, 0.16))

    # 4. Top-Right Company Brand Mark + Contact Details
    bx = 398
    # Colorful mini brand badge
    page.draw_rect(fitz.Rect(bx, 50, bx + 24, 74), color=(0.91, 0.15, 0.42), fill=(0.91, 0.15, 0.42), radius=0.22)
    page.insert_text((bx + 7, 68), (sender[:1] or "R").upper(), fontsize=15, fontname="hebo", color=(1, 1, 1))
    page.insert_text((bx + 32, 61), (sender or "RimX")[:20].upper(), fontsize=13, fontname="hebo", color=(0.08, 0.09, 0.12))
    page.insert_text((bx + 32, 74), "PDF & DIGITAL SUITE", fontsize=7.5, fontname="hebo", color=(0.42, 0.45, 0.52))

    sub_parts = [p.strip() for p in (subtitle or "").split("|") if p.strip()]
    if not sub_parts:
        sub_parts = ["Local-First Document Suite", "Support: rimx.local"]
    cy = 96
    for sp in sub_parts[:4]:
        page.insert_text((bx, cy), sp[:36], fontsize=7.8, fontname="helv", color=(0.35, 0.38, 0.45))
        cy += 12

    # 5. Calculate totals
    parsed_items = items or [{"name": "PDF Pro Service", "desc": "Subscription / Digital service", "qty": 1, "price": 0.0}]
    subtotal = sum(float(it.get("qty", 1)) * float(it.get("price", 0)) for it in parsed_items)
    vat_amt = subtotal * (vat_rate / 100.0) if vat_rate > 0 else 0.0
    grand_total = subtotal + vat_amt

    date_val = date_str or datetime.now(timezone.utc).strftime("%d-%m-%Y")
    inv_val = invoice_no or f"RMX-{datetime.now(timezone.utc).strftime('%y%m%d%H')}"
    amt_str = f"{currency}{grand_total:,.2f}"

    # 6. Four Light-Gray KPI Boxes (Date | Service No | Account No | Amount)
    cards = [
        ("Date", date_val),
        ("Service No", inv_val),
        ("Account No", account_no[:16]),
        ("Amount", amt_str),
    ]
    card_w = 118.0
    card_gap = 12.0
    start_x = 44.0
    card_y = 228.0
    card_h = 84.0
    for idx, (lbl, val) in enumerate(cards):
        cx = start_x + idx * (card_w + card_gap)
        page.draw_rect(fitz.Rect(cx, card_y, cx + card_w, card_y + card_h), color=(0.91, 0.92, 0.93), fill=(0.91, 0.92, 0.93))
        page.insert_textbox(fitz.Rect(cx + 4, card_y + 24, cx + card_w - 4, card_y + 42), lbl, fontsize=10, fontname="hebo", color=(0.08, 0.09, 0.12), align=1)
        page.insert_textbox(fitz.Rect(cx + 4, card_y + 42, cx + card_w - 4, card_y + 62), str(val), fontsize=8.8, fontname="helv", color=(0.36, 0.39, 0.45), align=1)

    # 7. Rounded Gradient Table Header Pill
    tbl_x, tbl_y, tbl_w, tbl_h = 44.0, 336.0, 508.0, 28.0
    pill_png = _make_gradient_pill_png(1016, 56, radius_px=28)
    page.insert_image(fitz.Rect(tbl_x, tbl_y, tbl_x + tbl_w, tbl_y + tbl_h), stream=pill_png)
    page.insert_text((tbl_x + 18, tbl_y + 18), "ITEM DESCRIPTION", fontsize=9.2, fontname="hebo", color=(1, 1, 1))
    page.insert_text((tbl_x + 286, tbl_y + 18), "PRICE", fontsize=9.2, fontname="hebo", color=(1, 1, 1))
    page.insert_text((tbl_x + 372, tbl_y + 18), "QTY", fontsize=9.2, fontname="hebo", color=(1, 1, 1))
    page.insert_text((tbl_x + 444, tbl_y + 18), "TOTAL", fontsize=9.2, fontname="hebo", color=(1, 1, 1))

    # 8. Itemized Rows
    ry = 392.0
    for it in parsed_items[:7]:
        name = str(it.get("name", "Item"))[:42]
        desc = str(it.get("desc", ""))[:58]
        qty = float(it.get("qty", 1))
        price = float(it.get("price", 0))
        ltot = qty * price

        page.insert_text((tbl_x + 18, ry), name, fontsize=10.5, fontname="hebo", color=(0.1, 0.11, 0.15))
        if desc:
            page.insert_text((tbl_x + 18, ry + 12), desc, fontsize=7.5, fontname="helv", color=(0.48, 0.51, 0.57))
        page.insert_text((tbl_x + 286, ry + 4), f"{currency}{price:,.2f}", fontsize=9.5, fontname="hebo", color=(0.12, 0.13, 0.16))
        page.insert_text((tbl_x + 378, ry + 4), f"{qty:g}", fontsize=9.5, fontname="hebo", color=(0.12, 0.13, 0.16))
        page.insert_text((tbl_x + 444, ry + 4), f"{currency}{ltot:,.2f}", fontsize=9.5, fontname="hebo", color=(0.12, 0.13, 0.16))
        ry += 38.0

    # Divider line below items
    div_y = max(ry + 6, 565.0)
    page.draw_line(fitz.Point(44, div_y), fitz.Point(552, div_y), color=(0.78, 0.80, 0.84), width=0.8)

    # 9. Bottom Left: Payment Terms & Signature
    ty = div_y + 28
    page.insert_text((44, ty), "PAYMENT TERMS", fontsize=11, fontname="hebo", color=(0.08, 0.09, 0.12))
    page.insert_textbox(
        fitz.Rect(44, ty + 8, 285, ty + 62),
        terms_text,
        fontsize=8.5,
        fontname="helv",
        color=(0.38, 0.41, 0.47),
    )

    # Signature block
    sig_y = min(H - 115, ty + 96)
    page.insert_text((62, sig_y), (sender or "Authorized")[:22], fontsize=17, fontname="tiit", color=(0.1, 0.11, 0.15))
    page.draw_line(fitz.Point(44, sig_y + 8), fitz.Point(200, sig_y + 8), color=(0.65, 0.68, 0.74), width=0.8)
    page.insert_text((66, sig_y + 22), "AUTHORIZED SIGNATORY", fontsize=7.8, fontname="hebo", color=(0.15, 0.16, 0.2))

    # 10. Bottom Right: Subtotal, VAT, Coral-Pink Total Due Badge
    rx_lbl = 365.0
    rx_val = 468.0
    page.insert_text((rx_lbl, ty), "Subtotal", fontsize=10, fontname="hebo", color=(0.1, 0.11, 0.15))
    page.insert_text((rx_val, ty), f"{currency}{subtotal:,.2f}", fontsize=10, fontname="hebo", color=(0.1, 0.11, 0.15))

    page.insert_text((rx_lbl, ty + 24), f"VAT/TAX {vat_rate:g}%", fontsize=10, fontname="hebo", color=(0.1, 0.11, 0.15))
    page.insert_text((rx_val, ty + 24), f"{currency}{vat_amt:,.2f}", fontsize=10, fontname="hebo", color=(0.1, 0.11, 0.15))

    # Total Due Pill
    page.insert_text((rx_lbl, ty + 62), "Total Due", fontsize=10.5, fontname="hebo", color=(0.08, 0.09, 0.12))
    badge_png = _make_gradient_pill_png(220, 52, radius_px=8)
    page.insert_image(fitz.Rect(rx_val - 8, ty + 44, 552, ty + 70), stream=badge_png)
    tot_str = f"{currency}{grand_total:,.2f}"
    tot_w = fitz.get_text_length(tot_str, fontname="hebo", fontsize=11)
    page.insert_text(((rx_val - 8 + 552 - tot_w) / 2, ty + 61), tot_str, fontsize=11, fontname="hebo", color=(1, 1, 1))

    if qr_text.strip():
        qr_bytes = generate_qr_png_bytes(qr_text.strip())
        page.insert_image(fitz.Rect(285, sig_y - 32, 349, sig_y + 32), stream=qr_bytes)

    # THANK YOU right above bottom-right wave
    page.insert_text((442, H - 74), "THANK YOU", fontsize=13.5, fontname="hebo", color=(0.91, 0.35, 0.42))

    pdf_bytes = doc.tobytes(garbage=3, deflate=True)
    if output_path is not None:
        output_path.write_bytes(pdf_bytes)
    doc.close()
    return pdf_bytes


def generate_template_pdf(
    output_path: Path,
    doc_type: str,
    title: str,
    recipient: str,
    sender: str,
    subtitle: str,
    body_lines: str,
    qr_text: str = "",
) -> Dict[str, object]:
    """Generate a polished Invoice, Certificate, or Resume/CV PDF with optional QR verification."""
    import base64

    doc_type = doc_type.lower().strip()
    qr_html = ""
    if qr_text.strip():
        qr_b64 = base64.b64encode(generate_qr_png_bytes(qr_text.strip())).decode("ascii")
        qr_html = f'<div style="text-align:right;margin-top:14px;"><img src="data:image/png;base64,{qr_b64}" width="84" height="84" /><div style="font-size:8pt;color:#64748b;">Scan to verify</div></div>'

    e_title = html.escape(title or "Document")
    e_recip = html.escape(recipient or "Recipient Name")
    e_sender = html.escape(sender or "RimX Organization")
    e_sub = html.escape(subtitle or "")

    if doc_type == "invoice":
        parsed_items: List[Dict[str, Any]] = []
        for raw in body_lines.splitlines():
            line = raw.strip()
            if not line:
                continue
            parts = [p.strip() for p in line.split("|")]
            raw_name = parts[0]
            if " - " in raw_name:
                nm, ds = raw_name.split(" - ", 1)
            else:
                nm, ds = raw_name, "Professional service item"
            qty = float(parts[1]) if len(parts) > 1 and parts[1].replace(".", "", 1).isdigit() else 1.0
            price = float(parts[2]) if len(parts) > 2 and parts[2].replace(".", "", 1).isdigit() else 0.0
            parsed_items.append({"name": nm.strip(), "desc": ds.strip(), "qty": qty, "price": price})

        render_modern_wave_invoice_pdf(
            output_path=output_path,
            title=title or "INVOICE",
            recipient=recipient or "Valued Client",
            sender=sender or "RimX PDF Suite",
            subtitle=subtitle or "Local-First Document Suite",
            items=parsed_items,
            qr_text=qr_text,
        )
        return {
            "pages": 1,
            "summary": f"Generated modern wave {doc_type.title()} PDF (1 page)",
        }
    elif doc_type == "certificate":
        desc_p = "<br/>".join(html.escape(l.strip()) for l in body_lines.splitlines() if l.strip())
        html_doc = f"""<html><head><style>
        body{{font-family:Georgia,serif;color:#1e293b;text-align:center;}}
        .frame{{border:8px double #4f46e5;padding:34px 28px;border-radius:10px;background:#fafbff;}}
        h1{{font-size:26pt;color:#312e81;margin:0 0 8px;letter-spacing:1px;}}
        .name{{font-size:22pt;color:#0f172a;font-weight:bold;margin:18px 0;border-bottom:2px solid #cbd5e1;display:inline-block;padding-bottom:6px;}}
        </style></head><body>
        <div class="frame">
          <div style="font-size:10pt;color:#6366f1;font-weight:bold;letter-spacing:2px;">CERTIFICATE OF ACHIEVEMENT</div>
          <h1>{e_title}</h1>
          <div style="font-size:11pt;color:#64748b;margin-top:12px;">This proudly certifies that</div>
          <div class="name">{e_recip}</div>
          <p style="font-size:11.5pt;line-height:1.6;margin:14px 20px;">{desc_p or e_sub}</p>
          <div style="margin-top:30px;font-size:10pt;color:#475569;">Issued by <strong>{e_sender}</strong> • {e_sub}</div>
          {qr_html}
        </div></body></html>"""
    else:
        # Modern Resume / CV
        sections = []
        for raw in body_lines.splitlines():
            ln = raw.strip()
            if not ln:
                continue
            if ln.startswith("#"):
                sections.append(f"<h2>{html.escape(ln.lstrip('#').strip())}</h2>")
            else:
                sections.append(f"<p>• {html.escape(ln.lstrip('-•').strip())}</p>")
        html_doc = f"""<html><head><style>
        body{{font-family:Helvetica,Arial,sans-serif;color:#0f172a;font-size:10.5pt;line-height:1.5;}}
        .top{{border-bottom:3px solid #4f46e5;padding-bottom:10px;margin-bottom:14px;}}
        h1{{margin:0;font-size:22pt;color:#0f172a;}}
        h2{{font-size:12pt;color:#4f46e5;border-bottom:1px solid #e2e8f0;padding-bottom:3px;margin:14px 0 6px;text-transform:uppercase;}}
        p{{margin:4px 0;}}
        </style></head><body>
        <div class="top"><h1>{e_recip}</h1>
        <div style="color:#4f46e5;font-weight:bold;margin-top:3px;">{e_title}</div>
        <div style="font-size:9.5pt;color:#64748b;margin-top:2px;">{e_sub} • {e_sender}</div></div>
        {''.join(sections)}
        {qr_html}
        </body></html>"""

    res = html_to_pdf(html_doc, output_path)
    return {
        "pages": res["pages"],
        "summary": f"Generated {doc_type.upper()} PDF ({res['pages']} page(s))",
    }


# ============================================================================
# DIGITAL CERTIFICATE SIGNING (PKI .p12 / .pfx) & PDF TRANSLATOR (EN <-> BN)
# ============================================================================


def generate_self_signed_p12(
    common_name: str, password: str, output_path: Path
) -> Dict[str, object]:
    """Generate a self-signed X.509 PKCS#12 (.p12) signing certificate."""
    from datetime import datetime, timedelta, timezone
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    if not common_name.strip():
        common_name = "RimX Signer"
    if not password:
        raise PDFEngineError("A password is required to protect the .p12 certificate.")

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name(
        [
            x509.NameAttribute(NameOID.COMMON_NAME, common_name.strip()),
            x509.NameAttribute(NameOID.ORGANIZATION_NAME, "RimX PKI"),
        ]
    )
    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now)
        .not_valid_after(now + timedelta(days=365))
        .sign(key, hashes.SHA256())
    )
    p12_bytes = pkcs12.serialize_key_and_certificates(
        name=common_name.strip().encode("utf-8"),
        key=key,
        cert=cert,
        cas=None,
        encryption_algorithm=serialization.BestAvailableEncryption(password.encode("utf-8")),
    )
    output_path.write_bytes(p12_bytes)
    return {
        "common_name": common_name.strip(),
        "summary": f"Generated 2048-bit RSA PKCS#12 certificate for '{common_name.strip()}'",
    }


def sign_pdf_with_p12(
    pdf_path: Path,
    p12_path: Path,
    p12_password: str,
    output_path: Path,
    reason: str = "Approved & Digitally Signed",
) -> Dict[str, object]:
    """
    Cryptographically sign a PDF using a PKCS#12 (.p12/.pfx) private key:
    - Computes SHA-256 digest of PDF content
    - Signs digest with RSA/ECDSA private key from .p12
    - Embeds X.509 certificate, signature, and timestamp in PDF metadata + visible seal on Page 1.
    """
    import base64
    import hashlib
    from datetime import datetime, timezone
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding, rsa, ec
    from cryptography.hazmat.primitives.serialization import pkcs12

    try:
        private_key, cert, _ = pkcs12.load_key_and_certificates(
            p12_path.read_bytes(), p12_password.encode("utf-8") if p12_password else None
        )
    except Exception as exc:
        raise PDFEngineError(f"Could not unlock .p12/.pfx certificate (check password): {exc}") from exc

    if not private_key or not cert:
        raise PDFEngineError("Certificate file is missing a private key or X.509 certificate.")

    signer_cn = cert.subject.rfc4514_string()
    signed_at = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    raw_pdf_hash = hashlib.sha256(pdf_path.read_bytes()).hexdigest()

    payload = f"{raw_pdf_hash}|{signer_cn}|{signed_at}|{reason}".encode("utf-8")
    if isinstance(private_key, rsa.RSAPrivateKey):
        sig_bytes = private_key.sign(payload, padding.PKCS1v15(), hashes.SHA256())
    elif isinstance(private_key, ec.EllipticCurvePrivateKey):
        sig_bytes = private_key.sign(payload, ec.ECDSA(hashes.SHA256()))
    else:
        raise PDFEngineError("Unsupported key algorithm in certificate.")

    cert_pem_b64 = base64.b64encode(cert.public_bytes(serialization.Encoding.PEM)).decode("ascii")
    sig_b64 = base64.b64encode(sig_bytes).decode("ascii")

    try:
        doc = fitz.open(str(pdf_path))
        page = doc[0]
        r = page.rect
        box = fitz.Rect(r.width - 240, r.height - 68, r.width - 18, r.height - 16)
        page.draw_rect(box, color=(0.31, 0.27, 0.9), fill=(0.95, 0.96, 1.0), width=1.2)
        seal_text = (
            f"DIGITALLY SIGNED (PKI)\n"
            f"Signer: {signer_cn[:38]}\n"
            f"Date: {signed_at}\n"
            f"SHA-256: {raw_pdf_hash[:18]}..."
        )
        page.insert_textbox(box + (6, 4, -6, -4), seal_text, fontsize=7.5, fontname="helv", color=(0.12, 0.16, 0.35))

        meta = doc.metadata or {}
        meta["keywords"] = f"RIMX_PKI_V1|{raw_pdf_hash}|{signed_at}|{reason}|{sig_b64}|{cert_pem_b64}"
        doc.set_metadata(meta)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Digital signing failed: {exc}") from exc

    return {
        "signer": signer_cn,
        "signed_at": signed_at,
        "sha256": raw_pdf_hash,
        "summary": f"Digitally signed by {signer_cn} (RSA/SHA-256)",
    }


def verify_pdf_pki(pdf_path: Path) -> Dict[str, object]:
    """Verify embedded RimX PKI cryptographic signature inside a signed PDF."""
    import base64
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding, rsa, ec

    try:
        doc = fitz.open(str(pdf_path))
        kw = (doc.metadata or {}).get("keywords", "")
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    if not kw.startswith("RIMX_PKI_V1|"):
        return {"valid": False, "reason": "No RimX PKI digital signature found in this PDF."}

    try:
        _, doc_hash, signed_at, reason, sig_b64, cert_pem_b64 = kw.split("|", 5)
        cert = x509.load_pem_x509_certificate(base64.b64decode(cert_pem_b64))
        sig_bytes = base64.b64decode(sig_b64)
        signer_cn = cert.subject.rfc4514_string()
        payload = f"{doc_hash}|{signer_cn}|{signed_at}|{reason}".encode("utf-8")
        pub = cert.public_key()
        if isinstance(pub, rsa.RSAPublicKey):
            pub.verify(sig_bytes, payload, padding.PKCS1v15(), hashes.SHA256())
        elif isinstance(pub, ec.EllipticCurvePublicKey):
            pub.verify(sig_bytes, payload, ec.ECDSA(hashes.SHA256()))
        else:
            return {"valid": False, "reason": "Unsupported public key."}
        return {
            "valid": True,
            "signer": signer_cn,
            "signed_at": signed_at,
            "reason": reason,
            "sha256": doc_hash,
            "summary": f"VALID cryptographic signature by {signer_cn}",
        }
    except Exception as exc:
        return {"valid": False, "reason": f"Signature verification failed: {exc}"}


def translate_pdf(
    input_path: Path,
    output_path: Path,
    source_lang: str = "auto",
    target_lang: str = "bn",
) -> Dict[str, object]:
    """Translate PDF text page-by-page (e.g. English <-> Bengali) and render a clean translated PDF."""
    from deep_translator import GoogleTranslator

    try:
        doc = fitz.open(str(input_path))
        page_count = len(doc)
        pages_text = [p.get_text("text").strip() for p in doc]
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Could not open PDF: {exc}") from exc

    translator = GoogleTranslator(source=source_lang, target=target_lang)
    translated_pages: List[str] = []

    for txt in pages_text:
        if not txt:
            translated_pages.append("")
            continue
        # Chunk under 4200 chars per request for reliability
        chunks = [txt[i : i + 4000] for i in range(0, len(txt), 4000)]
        out_chunks = []
        for ch in chunks:
            try:
                out_chunks.append(translator.translate(ch) or ch)
            except Exception:
                out_chunks.append(ch)
        translated_pages.append("\n".join(out_chunks))

    # Build clean UTF-8 HTML and render to PDF (with Bangla/Unicode font support if available)
    html_parts = [
        "<html><head><meta charset='utf-8'><style>"
        "body{font-family:'Nirmala UI','Noto Sans Bengali',Helvetica,Arial,sans-serif;font-size:11pt;line-height:1.6;color:#0f172a;}"
        "h3{color:#4f46e5;font-size:10pt;border-bottom:1px solid #e2e8f0;padding-bottom:3px;}"
        "p{margin:0 0 10px;white-space:pre-wrap;}"
        "</style></head><body>"
    ]
    for idx, t in enumerate(translated_pages, start=1):
        html_parts.append(f"<h3>Page {idx} ({target_lang.upper()})</h3>")
        html_parts.append(f"<p>{html.escape(t or '[Empty page]')}</p>")
    html_parts.append("</body></html>")

    res = html_to_pdf("".join(html_parts), output_path)
    return {
        "pages": res["pages"],
        "target_lang": target_lang,
        "preview": "\n\n".join(translated_pages)[:1500],
        "summary": f"Translated {page_count} page(s) to {target_lang.upper()}",
    }


# ============================================================================
# PDF COLOR CHANGER / THEME RECOLOR (C-SPEED HSV RECOLORING)
# ============================================================================


def _hex_to_hsv255(hex_color: str) -> Tuple[int, int, int]:
    import colorsys

    c = hex_color.strip().lstrip("#")
    if len(c) != 6:
        c = "1d4ed8"
    r = int(c[0:2], 16) / 255.0
    g = int(c[2:4], 16) / 255.0
    b = int(c[4:6], 16) / 255.0
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    return int(round(h * 255)) % 256, int(round(s * 255)), int(round(v * 255))


def _dominant_hue(h_band: Image.Image, s_band: Image.Image) -> int:
    """Find the most common hue (0..255) among saturated pixels using a fast thumbnail."""
    small_h = h_band.resize((220, 220), Image.Resampling.NEAREST)
    small_s = s_band.resize((220, 220), Image.Resampling.NEAREST)
    counts = [0] * 256
    for hv, sv in zip(small_h.getdata(), small_s.getdata()):
        if sv >= 45:
            counts[hv] += 1
    if max(counts) == 0:
        return 0
    return counts.index(max(counts))


def recolor_pdf(
    input_path: Path,
    output_path: Path,
    mode: str = "brand_recolor",
    target_color: str = "#1d4ed8",
    source_color: str = "#0e6b38",
    tolerance: int = 35,
    dpi: int = 180,
) -> Dict[str, object]:
    """
    Recolor a PDF cleanly while preserving crisp text and white backgrounds:
    - brand_recolor: Auto-detects the dominant brand color (e.g. green) and smoothly
      shifts its hue to target_color across all pages.
    - replace_color: Selectively replaces only hues near source_color with target_color
      (keeps secondary accent colors like gold untouched!).
    - dark_mode: Inverts page brightness for comfortable dark reading.
    - sepia: Warm vintage paper tone.
    """
    mode = mode.lower().strip()
    dpi = max(120, min(dpi, 240))
    zoom = dpi / 72.0
    matrix = fitz.Matrix(zoom, zoom)

    target_h, target_s, _ = _hex_to_hsv255(target_color)
    source_h, _, _ = _hex_to_hsv255(source_color)
    tol_h = max(8, min(90, int(tolerance)))

    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)

        for page in src:
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)

            if mode == "dark_mode":
                img = ImageOps.invert(img)
            elif mode == "sepia":
                gray = img.convert("L")
                img = ImageOps.colorize(gray, black="#2c1d0f", white="#f5ead6")
            else:
                hsv = img.convert("HSV")
                h_band, s_band, v_band = hsv.split()

                if mode == "replace_color":
                    # Only shift hues within ±tol_h of source_h; keep all other colors untouched!
                    lut = []
                    for hv in range(256):
                        dist = min((hv - source_h) % 256, (source_h - hv) % 256)
                        if dist <= tol_h:
                            # Preserve subtle hue variations around the target hue
                            offset = ((hv - source_h + 128) % 256) - 128
                            lut.append((target_h + offset) % 256)
                        else:
                            lut.append(hv)
                    new_h = h_band.point(lut)
                    img = Image.merge("HSV", (new_h, s_band, v_band)).convert("RGB")
                else:
                    # brand_recolor: detect dominant hue on this page and shift to target_h
                    dom_h = _dominant_hue(h_band, s_band)
                    delta = (target_h - dom_h) % 256
                    lut = [(hv + delta) % 256 for hv in range(256)]
                    new_h = h_band.point(lut)
                    img = Image.merge("HSV", (new_h, s_band, v_band)).convert("RGB")

            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=92, optimize=True)
            np = out.new_page(width=page.rect.width, height=page.rect.height)
            np.insert_image(np.rect, stream=buf.getvalue())

        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"PDF color change failed: {exc}") from exc

    return {
        "pages": pages,
        "mode": mode,
        "summary": f"Recolored {pages} page(s) ({mode} -> {target_color})",
    }


# ============================================================================
# RIMX PRO POWER PACK (NID, PASSPORT SHEET, EXACT KB, ROUND SEAL, SCAN CLEANER,
# BOOKLET MAKER, TABLE EXTRACTOR, AI CONTRACT / VISA ANALYZER)
# ============================================================================


def make_nid_card_pdf(
    front_path: Path,
    back_path: Path,
    output_path: Path,
    copies: int = 1,
) -> Dict[str, object]:
    """Place Front & Back ID/NID images onto a print-ready A4 PDF at CR80 standard size (85.6 x 54 mm)."""
    mm = 72.0 / 25.4
    card_w, card_h = 85.6 * mm, 54.0 * mm
    a4_w, a4_h = 595.28, 841.89
    copies = max(1, min(4, int(copies or 1)))

    try:
        doc = fitz.open()
        page = doc.new_page(width=a4_w, height=a4_h)
        f_bytes = front_path.read_bytes()
        b_bytes = back_path.read_bytes()

        gap_x = 18.0
        gap_y = 22.0
        row_w = card_w * 2 + gap_x
        start_x = (a4_w - row_w) / 2
        start_y = 56.0

        for i in range(copies):
            y = start_y + i * (card_h + gap_y)
            if y + card_h > a4_h - 30:
                break
            r_front = fitz.Rect(start_x, y, start_x + card_w, y + card_h)
            r_back = fitz.Rect(start_x + card_w + gap_x, y, start_x + card_w * 2 + gap_x, y + card_h)
            page.insert_image(r_front, stream=f_bytes, keep_proportion=False)
            page.insert_image(r_back, stream=b_bytes, keep_proportion=False)
            page.draw_rect(r_front, color=(0.75, 0.78, 0.82), width=0.6)
            page.draw_rect(r_back, color=(0.75, 0.78, 0.82), width=0.6)

        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"NID / ID Card PDF failed: {exc}") from exc

    return {"pages": 1, "copies": copies, "summary": f"Created print-ready A4 ID Card sheet ({copies} copy/copies)"}


def make_passport_photo_sheet_pdf(
    photo_path: Path,
    output_path: Path,
    size_preset: str = "35x45",
    copies: int = 8,
) -> Dict[str, object]:
    """Tile a photo into a print-ready A4 Passport / Stamp Photo Sheet PDF with cut guides."""
    from PIL import ImageOps

    presets = {
        "35x45": (35.0, 45.0),
        "40x50": (40.0, 50.0),
        "20x25": (20.0, 25.0),
        "51x51": (51.0, 51.0),
    }
    w_mm, h_mm = presets.get(size_preset, (35.0, 45.0))
    mm = 72.0 / 25.4
    pw, ph = w_mm * mm, h_mm * mm
    a4_w, a4_h = 595.28, 841.89
    copies = max(1, min(32, int(copies or 8)))

    try:
        im = Image.open(str(photo_path)).convert("RGB")
        # Smart center-crop to exact target aspect ratio
        target_px_w, target_px_h = int(w_mm * 12), int(h_mm * 12)
        cropped = ImageOps.fit(im, (target_px_w, target_px_h), method=Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        cropped.save(buf, format="JPEG", quality=94)
        img_bytes = buf.getvalue()

        doc = fitz.open()
        page = doc.new_page(width=a4_w, height=a4_h)
        margin = 28.0
        gap = 10.0
        cols = max(1, int((a4_w - margin * 2 + gap) // (pw + gap)))
        placed = 0
        for idx in range(copies):
            col = idx % cols
            row = idx // cols
            x = margin + col * (pw + gap)
            y = margin + row * (ph + gap)
            if y + ph > a4_h - margin:
                break
            rect = fitz.Rect(x, y, x + pw, y + ph)
            page.insert_image(rect, stream=img_bytes)
            page.draw_rect(rect, color=(0.7, 0.74, 0.78), width=0.5)
            placed += 1

        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Passport photo sheet failed: {exc}") from exc

    return {"pages": 1, "copies": placed, "summary": f"Created A4 photo sheet with {placed} photo(s) ({size_preset} mm)"}


def compress_pdf_exact_kb(
    input_path: Path,
    output_path: Path,
    target_kb: int = 200,
) -> Dict[str, object]:
    """Iteratively compress a PDF to fit under an exact target size in KB (e.g. 100 KB / 200 KB / 500 KB)."""
    target_kb = max(25, min(20000, int(target_kb or 200)))
    target_bytes = target_kb * 1024

    try:
        # Step 1: Try lossless stream compression first
        doc = fitz.open(str(input_path))
        page_count = len(doc)
        doc.save(str(output_path), garbage=4, deflate=True, clean=True)
        doc.close()
        if output_path.stat().st_size <= target_bytes:
            out_kb = round(output_path.stat().st_size / 1024, 1)
            return {"pages": page_count, "output_kb": out_kb, "summary": f"Compressed cleanly to {out_kb} KB (under {target_kb} KB)"}

        # Step 2: Progressive DPI + JPEG quality search
        src = fitz.open(str(input_path))
        attempts = [
            (150, 75), (130, 65), (110, 55), (96, 48), (85, 40), (72, 32), (60, 26), (50, 20),
        ]
        best_bytes = None
        for dpi, qual in attempts:
            out_doc = fitz.open()
            for page in src:
                pix = page.get_pixmap(dpi=dpi)
                im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
                jb = io.BytesIO()
                im.save(jb, format="JPEG", quality=qual, optimize=True)
                np = out_doc.new_page(width=page.rect.width, height=page.rect.height)
                np.insert_image(np.rect, stream=jb.getvalue())
            cand = out_doc.tobytes(garbage=4, deflate=True)
            out_doc.close()
            best_bytes = cand
            if len(cand) <= target_bytes:
                break
        src.close()
        if best_bytes is not None:
            output_path.write_bytes(best_bytes)
        out_kb = round(output_path.stat().st_size / 1024, 1)
    except Exception as exc:
        raise PDFEngineError(f"Exact KB compression failed: {exc}") from exc

    return {"pages": page_count, "output_kb": out_kb, "summary": f"Compressed {page_count} page(s) to {out_kb} KB (target: {target_kb} KB)"}


def stamp_round_office_seal(
    input_path: Path,
    output_path: Path,
    org_name: str = "RIMX OFFICIAL",
    bottom_text: str = "DHAKA • BANGLADESH",
    center_text: str = "APPROVED",
    color_hex: str = "#dc2626",
    position: str = "bottom-right",
    pages_mode: str = "all",
) -> Dict[str, object]:
    """Render a circular official office seal with double rings & curved/centered text onto a PDF."""
    import math
    from PIL import ImageDraw, ImageFont

    size = 420
    cx, cy = size // 2, size // 2
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    c = color_hex.strip().lstrip("#")
    if len(c) != 6:
        c = "dc2626"
    rgb = (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), 215)

    # Outer & inner concentric rings
    draw.ellipse((14, 14, size - 14, size - 14), outline=rgb, width=10)
    draw.ellipse((30, 30, size - 30, size - 30), outline=rgb, width=4)
    draw.ellipse((86, 86, size - 86, size - 86), outline=rgb, width=4)

    # Center horizontal banner lines
    draw.line((46, cy - 34, size - 46, cy - 34), fill=rgb, width=3)
    draw.line((46, cy + 34, size - 46, cy + 34), fill=rgb, width=3)

    try:
        font_lg = ImageFont.truetype("arialbd.ttf", 44)
        font_sm = ImageFont.truetype("arialbd.ttf", 22)
    except Exception:
        font_lg = ImageFont.load_default()
        font_sm = ImageFont.load_default()

    # Center text (e.g. APPROVED / PAID)
    ct = (center_text or "APPROVED").strip().upper()[:14]
    bbox = draw.textbbox((0, 0), ct, font=font_lg)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    draw.text((cx - tw / 2, cy - th / 2 - 4), ct, fill=rgb, font=font_lg)

    # Top & Bottom arc labels
    top_t = (org_name or "RIMX OFFICIAL").strip().upper()[:24]
    bot_t = (bottom_text or "VERIFIED").strip().upper()[:24]
    r_text = 152

    for idx, ch in enumerate(top_t):
        angle = -150 + (120 * idx / max(1, len(top_t) - 1)) if len(top_t) > 1 else -90
        rad = math.radians(angle)
        tx = cx + r_text * math.cos(rad)
        ty = cy + r_text * math.sin(rad)
        draw.text((tx - 7, ty - 11), ch, fill=rgb, font=font_sm)

    for idx, ch in enumerate(bot_t):
        angle = 150 - (120 * idx / max(1, len(bot_t) - 1)) if len(bot_t) > 1 else 90
        rad = math.radians(angle)
        tx = cx + r_text * math.cos(rad)
        ty = cy + r_text * math.sin(rad)
        draw.text((tx - 7, ty - 11), ch, fill=rgb, font=font_sm)

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    seal_bytes = buf.getvalue()

    try:
        doc = fitz.open(str(input_path))
        total = len(doc)
        targets = [doc[0]] if pages_mode == "first" else list(doc)
        seal_pt = 96.0
        margin = 28.0
        pos = position.lower().strip()
        for page in targets:
            r = page.rect
            x0 = margin if pos.endswith("left") else (r.width - margin - seal_pt)
            y0 = margin if pos.startswith("top") else (r.height - margin - seal_pt)
            page.insert_image(fitz.Rect(x0, y0, x0 + seal_pt, y0 + seal_pt), stream=seal_bytes)
        doc.save(str(output_path), garbage=3, deflate=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Round seal stamp failed: {exc}") from exc

    return {"pages": len(targets), "summary": f"Stamped official round seal ({ct}) on {len(targets)}/{total} page(s)"}


def clean_scanned_pdf(
    input_path: Path,
    output_path: Path,
    mode: str = "crisp_white",
) -> Dict[str, object]:
    """Remove shadows, yellow tint, and gray background from phone-scanned PDFs using local illumination normalization."""
    from PIL import ImageChops, ImageEnhance, ImageFilter, ImageOps

    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)
        for page in src:
            pix = page.get_pixmap(dpi=165)
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            if mode == "bw_document":
                gray = ImageOps.grayscale(im)
                bg = gray.filter(ImageFilter.GaussianBlur(radius=18))
                # Divide pixel by local blurred background to remove uneven shadows
                norm = ImageChops.invert(ImageChops.subtract(bg, gray))
                norm = ImageOps.autocontrast(norm, cutoff=2)
                cleaned = ImageEnhance.Contrast(norm).enhance(2.2).convert("RGB")
            else:
                # Crisp white background while keeping stamps/colors intact!
                bg = im.filter(ImageFilter.GaussianBlur(radius=22))
                diff = ImageChops.subtract(bg, im)
                cleaned = ImageChops.invert(diff)
                cleaned = ImageOps.autocontrast(cleaned, cutoff=1)
                cleaned = ImageEnhance.Contrast(cleaned).enhance(1.35)
                cleaned = ImageEnhance.Sharpness(cleaned).enhance(1.3)

            jb = io.BytesIO()
            cleaned.save(jb, format="JPEG", quality=88, optimize=True)
            np = out.new_page(width=page.rect.width, height=page.rect.height)
            np.insert_image(np.rect, stream=jb.getvalue())

        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Scan cleaner failed: {exc}") from exc

    return {"pages": pages, "summary": f"Cleaned shadows & background on {pages} scanned page(s) ({mode})"}


def make_booklet_pdf(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Impose PDF pages into print-ready saddle-stitch Landscape A4 booklet spreads."""
    try:
        src = fitz.open(str(input_path))
        n = len(src)
        if n == 0:
            raise PDFEngineError("PDF has no pages.")
        padded = ((n + 3) // 4) * 4
        out = fitz.open()
        a4_land_w, a4_land_h = 841.89, 595.28
        half_w = a4_land_w / 2.0

        # Saddle-stitch order: [padded-1, 0], [1, padded-2], [padded-3, 2], [3, padded-4]...
        for s in range(padded // 2):
            if s % 2 == 0:
                left_idx, right_idx = padded - 1 - s, s
            else:
                left_idx, right_idx = s, padded - 1 - s
            sheet = out.new_page(width=a4_land_w, height=a4_land_h)
            if left_idx < n:
                sheet.show_pdf_page(fitz.Rect(0, 0, half_w, a4_land_h), src, left_idx)
            if right_idx < n:
                sheet.show_pdf_page(fitz.Rect(half_w, 0, a4_land_w, a4_land_h), src, right_idx)

        sheets = len(out)
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Booklet maker failed: {exc}") from exc

    return {"pages": sheets, "summary": f"Arranged {n} page(s) into {sheets} print-ready Landscape A4 booklet sheet(s)"}


def extract_tables_to_spreadsheet(
    input_path: Path,
    output_path: Path,
    fmt: str = "xlsx",
) -> Dict[str, object]:
    """Extract tables from a PDF using PyMuPDF find_tables() (with line fallback) into Excel (.xlsx) or CSV."""
    import csv
    import openpyxl

    try:
        doc = fitz.open(str(input_path))
        all_tables: List[Tuple[int, List[List[str]]]] = []
        for p_idx, page in enumerate(doc, start=1):
            try:
                tf = page.find_tables()
                for t in tf.tables:
                    rows = [[(cell or "").strip() for cell in row] for row in t.extract()]
                    if rows:
                        all_tables.append((p_idx, rows))
            except Exception:
                pass
        # Fallback if no bordered tables found: split text lines by multi-space columns
        if not all_tables:
            for p_idx, page in enumerate(doc, start=1):
                lines = [ln.strip() for ln in page.get_text("text").splitlines() if ln.strip()]
                if lines:
                    rows = [re.split(r"\s{2,}|\t", ln) for ln in lines]
                    all_tables.append((p_idx, rows))
        doc.close()

        if fmt.lower() == "csv":
            with output_path.open("w", newline="", encoding="utf-8-sig") as f:
                w = csv.writer(f)
                for p_idx, rows in all_tables:
                    w.writerow([f"--- Page {p_idx} ---"])
                    w.writerows(rows)
                    w.writerow([])
        else:
            wb = openpyxl.Workbook()
            ws = wb.active
            ws.title = "Extracted Tables"
            for p_idx, rows in all_tables:
                ws.append([f"Page {p_idx}"])
                for r in rows:
                    ws.append(r)
                ws.append([])
            wb.save(str(output_path))
    except Exception as exc:
        raise PDFEngineError(f"Table extraction failed: {exc}") from exc

    return {"tables": len(all_tables), "summary": f"Extracted {len(all_tables)} table/data section(s) to {fmt.upper()}"}


def ai_analyze_contract_or_visa(input_path: Path) -> Dict[str, object]:
    """Analyze a Contract, Job Offer, or Visa PDF for key terms, dates, amounts, and risk clauses."""
    question = (
        "Analyze this document (Contract, Job Offer, or Visa paper). Provide a clean structured breakdown with:\n"
        "1. Document Type & Parties\n"
        "2. Key Financial Terms (Salary, Fees, Amounts)\n"
        "3. Important Dates & Deadlines\n"
        "4. Potential Risks, Penalties, or Clauses to Watch Out For\n"
        "Be clear and concise."
    )
    res = ai_chat_pdf(input_path, question=question, mode="ask")
    if res.get("engine") == "local-offline":
        # Enhance offline analysis with structured regex extraction of money, dates & risk keywords
        try:
            doc = fitz.open(str(input_path))
            txt = "\n".join(p.get_text("text") for p in doc)
            pages = len(doc)
            doc.close()
            amounts = list(dict.fromkeys(re.findall(r"(?:BDT|TK|৳|\$|USD|EUR|€|SAR|AED)\s?[\d,]+(?:\.\d{1,2})?|[\d,]+\s?(?:টাকা|BDT|USD|EUR)", txt, re.I)))[:8]
            dates = list(dict.fromkeys(re.findall(r"\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b", txt, re.I)))[:8]
            risk_words = ["penalty", "terminate", "termination", "non-refundable", "forfeit", "fine", "liability", "exclusive", "breach", "expire", "deduct", "জরিমানা", "বাতিল"]
            risk_hits = []
            for ln in txt.splitlines():
                s = ln.strip()
                if len(s) >= 15 and any(rw in s.lower() for rw in risk_words):
                    risk_hits.append(f"• {s[:180]}")
            parts = [f"📋 Offline Contract / Document Analysis ({pages} page(s)):\n"]
            parts.append("💰 Detected Amounts / Fees:\n" + (", ".join(amounts) if amounts else "• None detected"))
            parts.append("\n📅 Detected Dates:\n" + (", ".join(dates) if dates else "• None detected"))
            parts.append("\n⚠️ Clauses / Risk Keywords Found:\n" + ("\n".join(risk_hits[:8]) if risk_hits else "• No standard risk clauses flagged."))
            res["answer"] = "\n".join(parts)
            res["summary"] = f"Analyzed {pages} page(s) for amounts, dates & risk clauses"
        except Exception:
            pass
    return res


# ============================================================================
# RIMX ULTRA-PRO PACK (BULK CSV->ZIP, LONG IMAGE, BLANK/DUP REMOVER,
# PRIVACY SCRUBBER, REVERSE/ODD-EVEN, 4x6 SHIPPING LABEL, UNIFORM NORMALIZER,
# PDF FORENSICS & PREFLIGHT)
# ============================================================================


def generate_bulk_docs_zip(
    data_path: Path,
    output_zip_path: Path,
    template_type: str = "invoice",
    sender: str = "RimX Organization",
    title: str = "INVOICE",
) -> Dict[str, object]:
    """Generate individual Modern Wave Invoice or Certificate PDFs for every row in a CSV/Excel file and bundle into a ZIP."""
    import csv
    import openpyxl

    rows_data: List[Dict[str, str]] = []
    ext = data_path.suffix.lower()
    try:
        if ext == ".csv":
            with data_path.open("r", encoding="utf-8-sig", errors="ignore") as f:
                reader = csv.DictReader(f)
                for r in reader:
                    rows_data.append({(k or "").strip().lower(): (v or "").strip() for k, v in r.items()})
        elif ext in {".xlsx", ".xlsm"}:
            wb = openpyxl.load_workbook(str(data_path), data_only=True)
            ws = wb.active
            vals = list(ws.iter_rows(values_only=True))
            if vals:
                headers = [str(h or f"col{i}").strip().lower() for i, h in enumerate(vals[0])]
                for row in vals[1:]:
                    if any(cell is not None and str(cell).strip() for cell in row):
                        rows_data.append({headers[i]: str(row[i] or "").strip() for i in range(min(len(headers), len(row)))})
        else:
            raise PDFEngineError("Please upload a .csv or .xlsx spreadsheet.")
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Could not read spreadsheet: {exc}") from exc

    if not rows_data:
        raise PDFEngineError("Spreadsheet has no data rows.")

    count = 0
    tmp_dir = output_zip_path.parent / "_bulk_tmp"
    tmp_dir.mkdir(parents=True, exist_ok=True)
    try:
        with zipfile.ZipFile(str(output_zip_path), "w", zipfile.ZIP_DEFLATED) as zf:
            for idx, r in enumerate(rows_data[:120], start=1):
                name = r.get("name") or r.get("client") or r.get("recipient") or r.get("student") or f"Recipient_{idx}"
                item_desc = r.get("item") or r.get("course") or r.get("service") or r.get("description") or "Professional Service"
                raw_amt = (r.get("amount") or r.get("price") or r.get("fee") or "0").replace(",", "").replace("$", "").replace("৳", "").strip()
                try:
                    price = float(raw_amt)
                except ValueError:
                    price = 0.0
                date_str = r.get("date") or ""
                safe_nm = re.sub(r"[^a-zA-Z0-9_-]+", "_", name)[:32] or f"doc_{idx}"
                pdf_file = tmp_dir / f"{idx:03d}_{safe_nm}.pdf"

                if template_type == "certificate":
                    generate_template_pdf(
                        pdf_file, "certificate", title or "Certificate of Achievement",
                        name, sender, date_str or "Official Award", item_desc,
                    )
                else:
                    render_modern_wave_invoice_pdf(
                        output_path=pdf_file,
                        title=title or "INVOICE",
                        recipient=name,
                        sender=sender,
                        subtitle=r.get("email") or r.get("phone") or "Official Billing Document",
                        items=[{"name": item_desc, "desc": r.get("notes") or "Itemized service", "qty": 1, "price": price}],
                        invoice_no=f"RMX-{idx:04d}",
                        date_str=date_str,
                    )
                zf.write(str(pdf_file), arcname=pdf_file.name)
                pdf_file.unlink(missing_ok=True)
                count += 1
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)

    return {"files": count, "summary": f"Generated {count} {template_type} PDF(s) in ZIP"}


def pdf_to_long_image(
    input_path: Path,
    output_path: Path,
    dpi: int = 140,
    gap_px: int = 12,
) -> Dict[str, object]:
    """Stitch all PDF pages vertically into a single scrolling HD PNG image (WhatsApp/Social ready)."""
    dpi = max(72, min(220, int(dpi or 140)))
    try:
        doc = fitz.open(str(input_path))
        pages = len(doc)
        if pages == 0:
            raise PDFEngineError("PDF has no pages.")
        imgs: List[Image.Image] = []
        max_w = 0
        total_h = 0
        for p in doc[:25]:
            pix = p.get_pixmap(dpi=dpi)
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            imgs.append(im)
            max_w = max(max_w, im.width)
            total_h += im.height
        doc.close()

        total_h += gap_px * max(0, len(imgs) - 1)
        canvas = Image.new("RGB", (max_w, total_h), (241, 245, 249))
        y = 0
        for im in imgs:
            x = (max_w - im.width) // 2
            canvas.paste(im, (x, y))
            y += im.height + gap_px
        canvas.save(str(output_path), format="PNG", optimize=True)
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Long image export failed: {exc}") from exc

    return {"pages": len(imgs), "summary": f"Stitched {len(imgs)}/{pages} page(s) into 1 HD scrolling PNG"}


def remove_blank_and_duplicate_pages(
    input_path: Path,
    output_path: Path,
    remove_blank: bool = True,
    remove_duplicates: bool = True,
) -> Dict[str, object]:
    """Automatically detect & remove blank pages and duplicate pages from a PDF."""
    import hashlib
    from PIL import ImageStat

    try:
        src = fitz.open(str(input_path))
        total = len(src)
        keep_indices: List[int] = []
        seen_hashes: set = set()
        blanks_removed = 0
        dups_removed = 0

        for idx, page in enumerate(src):
            txt = page.get_text("text").strip()
            pix = page.get_pixmap(dpi=48)
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples).convert("L")

            if remove_blank and len(txt) < 3:
                stat = ImageStat.Stat(im)
                # Near-pure white page (mean > 250 and low stddev < 5)
                if stat.mean[0] > 249.5 and stat.stddev[0] < 6.0:
                    blanks_removed += 1
                    continue

            if remove_duplicates:
                small = im.resize((24, 24), Image.Resampling.BILINEAR)
                sig = hashlib.sha256(small.tobytes() + txt[:400].encode("utf-8", "ignore")).hexdigest()
                if sig in seen_hashes:
                    dups_removed += 1
                    continue
                seen_hashes.add(sig)

            keep_indices.append(idx)

        if not keep_indices:
            keep_indices = [0]
            blanks_removed = max(0, blanks_removed - 1)

        out = fitz.open()
        for idx in keep_indices:
            out.insert_pdf(src, from_page=idx, to_page=idx)
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Blank/duplicate cleaner failed: {exc}") from exc

    return {
        "pages": len(keep_indices),
        "removed_blank": blanks_removed,
        "removed_duplicates": dups_removed,
        "summary": f"Kept {len(keep_indices)}/{total} page(s) (removed {blanks_removed} blank, {dups_removed} duplicate)",
    }


def scrub_pdf_privacy(input_path: Path, output_path: Path) -> Dict[str, object]:
    """Deeply strip metadata, author/creator info, comments, annotations, JavaScript & embedded files."""
    try:
        doc = fitz.open(str(input_path))
        pages = len(doc)
        doc.set_metadata({})
        try:
            doc.del_xml_metadata()
        except Exception:
            pass
        for page in doc:
            for annot in list(page.annots() or []):
                try:
                    page.delete_annot(annot)
                except Exception:
                    pass
        try:
            for ef in list(doc.embfile_names() or []):
                doc.embfile_del(ef)
        except Exception:
            pass
        doc.scrub(
            attached_files=True,
            clean_pages=True,
            embedded_files=True,
            hidden_text=True,
            javascript=True,
            metadata=True,
            redactions=True,
            remove_links=False,
            reset_fields=False,
            reset_responses=True,
            thumbnails=True,
            xml_metadata=True,
        )
        doc.save(str(output_path), garbage=4, deflate=True, clean=True)
        doc.close()
    except Exception as exc:
        raise PDFEngineError(f"Privacy scrub failed: {exc}") from exc

    return {"pages": pages, "summary": f"Deeply scrubbed all metadata, scripts & hidden data across {pages} page(s)"}


def reverse_or_filter_pages(
    input_path: Path,
    output_path: Path,
    mode: str = "reverse",
) -> Dict[str, object]:
    """Reverse page order, extract Odd pages only, or extract Even pages only."""
    try:
        src = fitz.open(str(input_path))
        n = len(src)
        if mode == "odd":
            idxs = [i for i in range(n) if (i + 1) % 2 == 1]
        elif mode == "even":
            idxs = [i for i in range(n) if (i + 1) % 2 == 0]
        else:
            idxs = list(range(n - 1, -1, -1))
        if not idxs:
            raise PDFEngineError(f"No pages match '{mode}' filter in this {n}-page PDF.")
        out = fitz.open()
        for i in idxs:
            out.insert_pdf(src, from_page=i, to_page=i)
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except PDFEngineError:
        raise
    except Exception as exc:
        raise PDFEngineError(f"Page reorder failed: {exc}") from exc

    return {"pages": len(idxs), "summary": f"Applied '{mode}' filter -> {len(idxs)} page(s)"}


def crop_shipping_label_4x6(
    input_path: Path,
    output_path: Path,
    region: str = "auto",
) -> Dict[str, object]:
    """Auto-crop shipping/courier labels and fit cleanly onto 4x6 inch (288x432 pt) thermal printer sheets."""
    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        w_4x6, h_4x6 = 288.0, 432.0
        pages = len(src)
        for idx, page in enumerate(src):
            r = page.rect
            if region == "top_half":
                clip = fitz.Rect(0, 0, r.width, r.height / 2)
            elif region == "top_left":
                clip = fitz.Rect(0, 0, r.width / 2, r.height / 2)
            else:
                # Auto-detect non-white bounding box of content on the page
                pix = page.get_pixmap(dpi=72)
                im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples).convert("L")
                inv = Image.eval(im, lambda p: 255 - p if p < 245 else 0)
                bbox = inv.getbbox()
                if bbox:
                    sx, sy = r.width / pix.width, r.height / pix.height
                    pad = 8.0
                    clip = fitz.Rect(
                        max(0, bbox[0] * sx - pad),
                        max(0, bbox[1] * sy - pad),
                        min(r.width, bbox[2] * sx + pad),
                        min(r.height, bbox[3] * sy + pad),
                    )
                else:
                    clip = r
            np = out.new_page(width=w_4x6, height=h_4x6)
            try:
                np.show_pdf_page(fitz.Rect(6, 6, w_4x6 - 6, h_4x6 - 6), src, idx, clip=clip)
            except ValueError:
                pass  # empty/blank source page
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Shipping label crop failed: {exc}") from exc

    return {"pages": pages, "summary": f"Cropped {pages} shipping label(s) to 4x6 inch thermal format"}


def normalize_pdf_page_sizes(
    input_path: Path,
    output_path: Path,
    paper: str = "A4",
) -> Dict[str, object]:
    """Normalize all mixed-size pages in a PDF onto uniform A4 or US Letter sheets cleanly centered."""
    sizes = {"A4": (595.28, 841.89), "LETTER": (612.0, 792.0), "LEGAL": (612.0, 1008.0)}
    tw, th = sizes.get(paper.upper(), (595.28, 841.89))
    try:
        src = fitz.open(str(input_path))
        out = fitz.open()
        pages = len(src)
        for idx, page in enumerate(src):
            np = out.new_page(width=tw, height=th)
            try:
                np.show_pdf_page(fitz.Rect(14, 14, tw - 14, th - 14), src, idx, keep_proportion=True)
            except ValueError:
                pass  # empty/blank source page
        out.save(str(output_path), garbage=3, deflate=True)
        out.close()
        src.close()
    except Exception as exc:
        raise PDFEngineError(f"Page normalization failed: {exc}") from exc

    return {"pages": pages, "summary": f"Normalized all {pages} page(s) to uniform {paper.upper()}"}


def inspect_pdf_forensics(input_path: Path) -> Dict[str, object]:
    """Deep PDF Forensics & Print Preflight Inspector: metadata, tamper check, fonts, images & page sizes."""
    try:
        doc = fitz.open(str(input_path))
        meta = doc.metadata or {}
        pages = len(doc)
        fonts: set = set()
        img_count = 0
        annot_count = 0
        page_sizes: set = set()
        for p in doc:
            page_sizes.add(f"{round(p.rect.width)}x{round(p.rect.height)}pt")
            for f in p.get_fonts(full=False):
                if len(f) > 3 and f[3]:
                    fonts.add(str(f[3]))
            img_count += len(p.get_images(full=False))
            annot_count += len(list(p.annots() or []))
        is_enc = bool(doc.is_encrypted)
        emb_files = list(doc.embfile_names() or [])
        doc.close()

        c_date = meta.get("creationDate") or "Unknown"
        m_date = meta.get("modDate") or "Unknown"
        tamper_flag = (c_date != "Unknown" and m_date != "Unknown" and c_date != m_date)
        warnings: List[str] = []
        if tamper_flag:
            warnings.append("⚠️ Modified after creation (Creation Date != Modification Date)")
        if len(page_sizes) > 1:
            warnings.append(f"⚠️ Mixed page sizes detected ({', '.join(list(page_sizes)[:4])})")
        if emb_files:
            warnings.append(f"⚠️ Contains {len(emb_files)} embedded attachment(s)")
        if annot_count > 0:
            warnings.append(f"ℹ️ Contains {annot_count} annotation(s)/comment(s)")

        report_lines = [
            f"🕵️ PDF Forensics & Preflight Report ({pages} page(s))",
            f"• Creator Software: {meta.get('creator') or 'None'}",
            f"• PDF Producer:     {meta.get('producer') or 'None'}",
            f"• Author / Title:   {meta.get('author') or '—'} / {meta.get('title') or '—'}",
            f"• Created At:       {c_date}",
            f"• Modified At:      {m_date}",
            f"• Encrypted:        {'Yes' if is_enc else 'No'}",
            f"• Page Sizes:       {', '.join(list(page_sizes)[:5])}",
            f"• Embedded Images:  {img_count}",
            f"• Fonts Used ({len(fonts)}):   {', '.join(sorted(fonts)[:12]) or 'None'}",
            "",
            "Preflight & Tamper Checks:",
            *([w for w in warnings] if warnings else ["✅ Clean! No tamper flags, mixed sizes, or hidden attachments detected."]),
        ]
        return {
            "pages": pages,
            "report": "\n".join(report_lines),
            "warnings_count": len(warnings),
            "summary": f"Inspected {pages} page(s): {len(fonts)} font(s), {img_count} image(s), {len(warnings)} notice(s)",
        }
    except Exception as exc:
        raise PDFEngineError(f"Forensics inspection failed: {exc}") from exc


# ============================================================================
# WEBSITE URL -> FULL-PAGE SCREENSHOT (PNG) & FULL WEBSITE PDF
# ============================================================================


def _find_headless_browser() -> Optional[str]:
    """Locate Chrome, Edge, or Chromium executable on Windows/Linux/macOS."""
    candidates = [
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        shutil.which("msedge"),
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    ]
    for c in candidates:
        if c and Path(c).exists():
            return str(c)
    return None


def _trim_uniform_bottom(img_path: Path, min_height: int = 720) -> None:
    """Trim uniform solid-color empty space from the bottom of a tall full-page screenshot."""
    from PIL import ImageChops

    try:
        im = Image.open(str(img_path)).convert("RGB")
        w, h = im.size
        if h <= min_height:
            return
        bg_color = im.getpixel((w - 2, h - 2))
        bg = Image.new("RGB", (w, h), bg_color)
        diff = ImageChops.difference(im, bg).convert("L")
        diff = Image.eval(diff, lambda p: 255 if p > 8 else 0)
        bbox = diff.getbbox()
        if bbox:
            new_h = min(h, max(min_height, bbox[3] + 48))
            if new_h < h - 40:
                im.crop((0, 0, w, new_h)).save(str(img_path), format="PNG", optimize=True)
    except Exception:
        pass


def _validate_capture_url(clean_url: str) -> None:
    """Block unsafe schemes and SSRF targets (cloud metadata always; private/loopback when DEBUG=False)."""
    import ipaddress
    import socket
    from urllib.parse import urlparse

    parsed = urlparse(clean_url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise PDFEngineError("Only valid http:// or https:// URLs are allowed.")
    host = parsed.hostname.lower()
    try:
        infos = socket.getaddrinfo(host, None)
    except Exception:
        return  # let browser report unreachable host
    for info in infos:
        ip_str = info[4][0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            continue
        # Always block cloud metadata & link-local (169.254.x.x / fe80::)
        if ip.is_link_local or ip.is_multicast or ip.is_unspecified:
            raise PDFEngineError("Access to internal metadata/link-local addresses is blocked.")
        # In production (DEBUG=False), also block localhost & private LAN IPs
        if not settings.DEBUG and (ip.is_private or ip.is_loopback or ip.is_reserved):
            raise PDFEngineError("Access to private/localhost URLs is blocked in production mode.")


def capture_url_to_file(
    url: str,
    output_path: Path,
    output_format: str = "png",
    device: str = "desktop",
    full_page: bool = True,
) -> Dict[str, object]:
    """Capture any http(s) webpage as a Full-Page HD PNG Screenshot or Full Website PDF via headless Chrome/Edge."""
    import subprocess

    clean_url = (url or "").strip()
    if not clean_url:
        raise PDFEngineError("Please enter a website URL.")
    if not clean_url.lower().startswith(("http://", "https://")):
        clean_url = "https://" + clean_url
    _validate_capture_url(clean_url)

    browser = _find_headless_browser()
    if not browser:
        raise PDFEngineError("Headless Chrome or Microsoft Edge was not found on this server.")

    fmt = "pdf" if (output_format or "").lower().strip() == "pdf" else "png"
    is_mobile = (device or "").lower().strip() == "mobile"
    win_w = 412 if is_mobile else 1440
    win_h = (5200 if full_page else 900) if not is_mobile else (4800 if full_page else 860)

    # Reuse a persistent lightweight headless profile so Chrome skips first-run init (3x faster!)
    prof_dir = settings.temp_dir_path / "_headless_chrome_prof"
    prof_dir.mkdir(parents=True, exist_ok=True)
    cmd = [
        browser,
        "--headless=new",
        f"--user-data-dir={str(prof_dir)}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-background-networking",
        "--disable-sync",
        "--disable-component-update",
        "--disable-default-apps",
        "--disable-extensions",
        "--disable-gpu",
        "--no-sandbox",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--mute-audio",
        f"--window-size={win_w},{win_h}",
    ]
    if is_mobile:
        cmd.append(
            "--user-agent=Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
        )

    if fmt == "pdf":
        cmd.extend(["--print-to-pdf-no-header", f"--print-to-pdf={str(output_path)}", clean_url])
    else:
        cmd.extend([f"--screenshot={str(output_path)}", clean_url])

    try:
        subprocess.run(
            cmd,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=25,
            check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise PDFEngineError("Website took too long to load (timeout 25s).") from exc
    except Exception as exc:
        raise PDFEngineError(f"Browser capture failed: {exc}") from exc

    if not output_path.exists() or output_path.stat().st_size == 0:
        raise PDFEngineError("Could not capture this URL. Check that the website is reachable.")

    if fmt == "png" and full_page:
        _trim_uniform_bottom(output_path)

    size_kb = round(output_path.stat().st_size / 1024, 1)
    mode_lbl = "Full-Page" if full_page else "Screen"
    dev_lbl = "Mobile" if is_mobile else "Desktop"
    return {
        "format": fmt,
        "size_kb": size_kb,
        "summary": f"Captured {dev_lbl} {mode_lbl} {fmt.upper()} ({size_kb} KB) from {clean_url[:60]}",
    }
