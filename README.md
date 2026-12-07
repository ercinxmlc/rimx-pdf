# RimX — Local-First PDF Suite

A private, local-first PDF workspace built with **FastAPI + SQLite** on the backend and **Tailwind CSS + Vanilla JS (`PDF.js`, `pdf-lib`, `Fabric.js`)** on the frontend, complete with a **protected Admin Dashboard**, **live SSE job logs**, **admin file downloads**, and **automatic temp-file cleanup**.

## Folder Structure

```text
pdf-suite/
├── backend/
│   ├── app/
│   │   ├── main.py              # FastAPI app, CORS, static/API routes
│   │   ├── config.py            # Paths, limits, admin credentials via .env
│   │   ├── database.py          # SQLite connection, schema & SSE broadcaster
│   │   ├── models.py            # Pydantic request/response schemas
│   │   ├── pdf_engine.py        # Server-side PDF tools (Compress, Convert, OCR, Lock/Unlock)
│   │   ├── admin_routes.py      # Admin auth, live SSE logs, file download, cleanup
│   │   └── cleanup.py           # Auto-delete expired temp files & sync DB state
│   ├── temp_files/              # Temporary uploaded & processed files (gitignored)
│   ├── app.db                   # SQLite database file (auto-created on startup)
│   ├── requirements.txt
│   └── .env
├── frontend/
│   ├── index.html               # Main PDF tools hub & workspace
│   ├── admin.html               # Protected Admin Dashboard
│   └── assets/                  # config.js, pdf-client-tools.js, pdf-editor.js, pdf-server-tools.js, app.js, admin.js
└── README.md
```

## Included PDF Tools

### Browser-Local Tools (Zero Upload — `pdf-lib`, `PDF.js`, `Fabric.js`)
- **PDF Editor & Sign**: Add text, freehand signatures, highlights, and redactions, then flatten onto the real PDF.
- **Merge PDF**: Combine multiple PDFs with drag/reorder controls.
- **Split & Extract**: Visual page thumbnails with click selection and range input (`1-3, 5`).
- **Rotate & Delete Pages**: Visually rotate individual pages 90° and remove unwanted pages.
- **Watermark PDF**: Stamp customizable text watermarks across every page.
- **Images to PDF**: Combine PNG/JPG images into a multi-page PDF.

### Server-Side Tools (Local FastAPI + PyMuPDF + pikepdf + python-docx)
- **Compress PDF**: Low (lossless), Medium (balanced), and High (strong image recompression).
- **PDF to Word (`.docx`)**: Extracts structured text blocks into an editable Word file.
- **PDF to Images**: Renders PNG or JPG at configurable DPI (single image or ZIP archive).
- **PDF to Text (`.txt`)**: Clean page-separated text extraction.
- **OCR PDF**: Searchable PDF or text extraction via Tesseract OCR (gracefully falls back to embedded text in Text mode if Tesseract isn't installed).
- **Protect (Lock) PDF**: AES-256 encryption with print/copy permissions.
- **Unlock PDF**: Removes password protection given the valid password.

## Quick Start (Local PC)

```bash
cd pdf-suite/backend
python -m venv .venv
# Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# Linux / macOS:
# source .venv/bin/activate

pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

Then open:
- **PDF Tools Hub**: http://127.0.0.1:8000/
- **Admin Dashboard**: http://127.0.0.1:8000/admin (default credentials in `backend/.env`: `admin` / `admin123`)
- **API Docs**: http://127.0.0.1:8000/docs

## Deploying to Linux VPS + Static/Edge Frontend

No core logic changes are needed:
1. On your Linux VPS, set absolute paths and production secrets in `backend/.env`:
   ```env
   APP_HOST=0.0.0.0
   APP_PORT=8000
   TEMP_DIR=/var/data/pdf-suite/temp_files
   DATABASE_PATH=/var/data/pdf-suite/app.db
   CORS_ORIGINS=https://pdf.yourdomain.com
   ADMIN_PASSWORD=your-strong-password
   ADMIN_SECRET_KEY=your-64-char-random-secret
   ```
2. Run behind Nginx/Caddy with `uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1` (keep 1 worker for in-memory SSE broadcasting, or pair with Redis pub/sub if scaling horizontally).
3. If hosting `frontend/` on Cloudflare Pages / Vercel / Netlify, inject your API URL before `config.js`:
   ```html
   <script>window.__PDF_SUITE_CONFIG__ = { API_BASE_URL: "https://api.yourdomain.com" };</script>
   ```
