/**
 * Server-Side PDF Tools powered by the FastAPI backend.
 * Supports single PDF, multi-PDF, DOCX, and HTML-to-PDF workflows.
 */
(function () {
  const { apiUrl, formatBytes, showToast } = window.PDFSuiteUtils;

  const SERVER_TOOL_CONFIGS = {
    compress: {
      endpoint: "/api/tools/compress",
      buttonLabel: "Compress PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Compression Level</label>
          <select name="level" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="low">Low (Lossless stream optimization)</option>
            <option value="medium" selected>Medium (Balanced — recommended)</option>
            <option value="high">High (Smallest file size)</option>
          </select>
        </div>`,
    },
    deskew: {
      endpoint: "/api/tools/deskew",
      buttonLabel: "Deskew Scanned PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Scan Render DPI</label>
          <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="120">120 DPI (Fast)</option>
            <option value="150" selected>150 DPI (Standard)</option>
            <option value="200">200 DPI (High Quality)</option>
          </select>
        </div>`,
    },
    ocr: {
      endpoint: "/api/tools/ocr",
      buttonLabel: "Run OCR",
      fieldsHtml: `
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Output Mode</label>
            <select name="output_mode" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="pdf">Searchable PDF (Requires Tesseract)</option>
              <option value="text">Extracted Text (.txt)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Language Code</label>
            <input name="lang" type="text" value="eng" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>`,
    },
    alternate_mix: {
      endpoint: "/api/tools/alternate-mix",
      multiple: true,
      buttonLabel: "Alternate & Mix PDFs",
      fieldsHtml: `
        <label class="inline-flex items-center gap-2 text-xs font-medium text-slate-700">
          <input type="checkbox" name="reverse_second" value="true" class="rounded" />
          Reverse page order of 2nd document (ideal for duplex scans)
        </label>`,
    },
    split_by_pages: {
      endpoint: "/api/tools/split-by-pages",
      buttonLabel: "Split PDF into ZIP",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Split Every N Pages</label>
            <input name="every_n" type="number" value="1" min="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Or Custom Ranges (overrides N)</label>
            <input name="ranges" type="text" placeholder="e.g. 1-2, 3-5, 6" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>`,
    },
    split_by_bookmarks: {
      endpoint: "/api/tools/split-by-bookmarks",
      buttonLabel: "Split by Bookmarks",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Bookmark Depth Level</label>
          <select name="level" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="1" selected>Level 1 (Top chapters)</option>
            <option value="2">Level 1 & 2 (Sub-chapters)</option>
          </select>
        </div>`,
    },
    split_in_half: {
      endpoint: "/api/tools/split-in-half",
      buttonLabel: "Split Pages in Half",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Split Direction</label>
          <select name="direction" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="vertical" selected>Vertical (Left & Right — book spreads / A3→A4)</option>
            <option value="horizontal">Horizontal (Top & Bottom)</option>
          </select>
        </div>`,
    },
    split_by_size: {
      endpoint: "/api/tools/split-by-size",
      buttonLabel: "Split by Max Size",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Max Size per Output PDF (MB)</label>
          <input name="max_mb" type="number" step="0.5" min="0.2" value="2" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
        </div>`,
    },
    split_by_text: {
      endpoint: "/api/tools/split-by-text",
      buttonLabel: "Split by Text Match",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Start New PDF When Page Contains Text *</label>
          <input name="keyword" type="text" required placeholder="e.g. Invoice #, Chapter, Statement" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
        </div>`,
    },
    create_forms: {
      endpoint: "/api/tools/create-forms",
      buttonLabel: "Add Fillable Form Fields",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Form Fields Spec (one per line: page, text|checkbox, name, x, y, width, height)</label>
          <textarea name="fields_spec" rows="4" required class="w-full px-3 py-2 text-xs font-mono border rounded-xl bg-white">1, text, Full Name, 72, 120, 240, 24
1, text, Email Address, 72, 160, 240, 24
1, checkbox, Agree Terms, 72, 200, 18, 18</textarea>
        </div>`,
    },
    lock: {
      endpoint: "/api/tools/lock",
      buttonLabel: "Protect PDF (AES-256)",
      fieldsHtml: `
        <div class="space-y-3">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Open Password *</label>
              <input name="password" type="password" required placeholder="Enter strong password" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Owner Password (optional)</label>
              <input name="owner_password" type="password" placeholder="Defaults to open password" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
            </div>
          </div>
          <div class="flex items-center gap-5 text-xs text-slate-700">
            <label class="inline-flex items-center gap-1.5"><input type="checkbox" name="allow_printing" value="true" checked class="rounded" /> Allow Printing</label>
            <label class="inline-flex items-center gap-1.5"><input type="checkbox" name="allow_copying" value="true" class="rounded" /> Allow Copying Text</label>
          </div>
        </div>`,
    },
    unlock: {
      endpoint: "/api/tools/unlock",
      buttonLabel: "Unlock PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Current PDF Password *</label>
          <input name="password" type="password" required placeholder="Enter current PDF password" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
        </div>`,
    },
    flatten: {
      endpoint: "/api/tools/flatten",
      buttonLabel: "Flatten PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Render Quality (DPI)</label>
          <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="120">120 DPI (Compact)</option>
            <option value="150" selected>150 DPI (Standard)</option>
            <option value="200">200 DPI (Crisp)</option>
          </select>
        </div>`,
    },
    pdf_to_excel: {
      endpoint: "/api/tools/convert/excel",
      buttonLabel: "Convert to Excel / CSV",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Output Format</label>
          <select name="fmt" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="xlsx" selected>Excel Workbook (.xlsx)</option>
            <option value="csv">Comma-Separated (.csv)</option>
          </select>
        </div>`,
    },
    pdf_to_images: {
      endpoint: "/api/tools/convert/images",
      buttonLabel: "Convert PDF to Images",
      fieldsHtml: `
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Image Format</label>
            <select name="fmt" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="jpg" selected>JPG</option>
              <option value="png">PNG</option>
              <option value="tiff">TIFF</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Resolution (DPI)</label>
            <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="100">100 DPI</option>
              <option value="150" selected>150 DPI</option>
              <option value="220">220 DPI</option>
            </select>
          </div>
        </div>`,
    },
    pdf_to_ppt: {
      endpoint: "/api/tools/convert/ppt",
      buttonLabel: "Convert to PowerPoint (.pptx)",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Slide Render DPI</label>
          <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="120">120 DPI</option>
            <option value="150" selected>150 DPI</option>
            <option value="200">200 DPI</option>
          </select>
        </div>`,
    },
    pdf_to_text: {
      endpoint: "/api/tools/convert/text",
      buttonLabel: "Extract Text (.txt)",
      fieldsHtml: `<p class="text-xs text-slate-500">Extracts all text from every PDF page into a clean UTF-8 .txt file.</p>`,
    },
    pdf_to_docx: {
      endpoint: "/api/tools/convert/docx",
      buttonLabel: "Convert to Word (.docx)",
      fieldsHtml: `<p class="text-xs text-slate-500">Converts PDF text blocks and pages into an editable Microsoft Word (.docx) document.</p>`,
    },
    html_to_pdf: {
      endpoint: "/api/tools/convert/html-to-pdf",
      optionalFile: true,
      accept: ".html,.htm,text/html",
      dropLabel: "Optional: Drop an .html file here, or paste HTML code below",
      buttonLabel: "Convert HTML to PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">HTML Code</label>
          <textarea name="html_code" rows="6" class="w-full px-3 py-2 text-xs font-mono border rounded-xl bg-white"><h1>Invoice #1042</h1>
<p>Generated locally with <strong>RimX PDF Suite</strong>.</p>
<ul><li>Item A — $40.00</li><li>Item B — $25.00</li></ul></textarea>
        </div>`,
    },
    word_to_pdf: {
      endpoint: "/api/tools/convert/word-to-pdf",
      accept: ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      dropLabel: "Drop a Microsoft Word (.docx) file here or click to browse",
      buttonLabel: "Convert Word to PDF",
      fieldsHtml: `<p class="text-xs text-slate-500">Converts .docx headings, paragraphs, and tables into a clean A4 PDF locally.</p>`,
    },
    bates_numbering: {
      endpoint: "/api/tools/bates-numbering",
      multiple: true,
      buttonLabel: "Apply Bates Numbering",
      fieldsHtml: `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Prefix</label>
            <input name="prefix" type="text" value="CASE-" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Start #</label>
            <input name="start" type="number" value="1" min="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Digits</label>
            <input name="digits" type="number" value="6" min="1" max="10" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Position</label>
            <select name="position" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="bottom-right" selected>Bottom Right</option>
              <option value="bottom-left">Bottom Left</option>
              <option value="top-right">Top Right</option>
              <option value="top-left">Top Left</option>
            </select>
          </div>
        </div>`,
    },
    create_bookmarks: {
      endpoint: "/api/tools/create-bookmarks",
      buttonLabel: "Save Bookmarks to PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Bookmarks (one per line: Title | PageNumber; prefix with '-' for sub-level)</label>
          <textarea name="bookmarks_text" rows="4" required class="w-full px-3 py-2 text-xs font-mono border rounded-xl bg-white">Cover & Summary | 1
- Key Highlights | 1
Chapter 1 | 2</textarea>
        </div>`,
    },
    crop: {
      endpoint: "/api/tools/crop",
      buttonLabel: "Crop PDF Margins",
      fieldsHtml: `
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Top (mm)</label><input name="top_mm" type="number" value="10" min="0" step="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Right (mm)</label><input name="right_mm" type="number" value="10" min="0" step="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Bottom (mm)</label><input name="bottom_mm" type="number" value="10" min="0" step="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Left (mm)</label><input name="left_mm" type="number" value="10" min="0" step="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
        </div>`,
    },
    edit_metadata: {
      endpoint: "/api/tools/edit-metadata",
      buttonLabel: "Update PDF Metadata",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Title</label><input name="title" type="text" placeholder="Document Title" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Author</label><input name="author" type="text" placeholder="Author Name" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Subject</label><input name="subject" type="text" placeholder="Subject" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Keywords</label><input name="keywords" type="text" placeholder="pdf, report, finance" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
        </div>`,
    },
    extract_images: {
      endpoint: "/api/tools/extract-images",
      buttonLabel: "Extract All Images (ZIP)",
      fieldsHtml: `<p class="text-xs text-slate-500">Extracts all embedded photos and graphics from the PDF into a ZIP archive.</p>`,
    },
    flip: {
      endpoint: "/api/tools/flip",
      buttonLabel: "Flip PDF Pages",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Mirror Direction</label>
          <select name="direction" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="horizontal" selected>Horizontal (Left ↔ Right)</option>
            <option value="vertical">Vertical (Top ↕ Bottom)</option>
          </select>
        </div>`,
    },
    grayscale: {
      endpoint: "/api/tools/grayscale",
      buttonLabel: "Convert to Grayscale",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Output DPI</label>
          <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="120">120 DPI</option>
            <option value="150" selected>150 DPI</option>
            <option value="200">200 DPI</option>
          </select>
        </div>`,
    },
    header_footer: {
      endpoint: "/api/tools/header-footer",
      buttonLabel: "Apply Header & Footer",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Header Text</label><input name="header_text" type="text" placeholder="e.g. Confidential — {filename}" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Footer Text</label><input name="footer_text" type="text" value="Page {page} of {total}" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Font Size</label><input name="font_size" type="number" value="10" min="7" max="24" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
        </div>`,
    },
    nup: {
      endpoint: "/api/tools/nup",
      buttonLabel: "Create N-Up PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Pages Per Sheet</label>
          <select name="pages_per_sheet" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="2">2-up (2 pages per sheet)</option>
            <option value="4" selected>4-up (4 pages per sheet)</option>
            <option value="6">6-up (6 pages per sheet)</option>
            <option value="9">9-up (9 pages per sheet)</option>
          </select>
        </div>`,
    },
    passport_photo_sheet: {
      endpoint: "/api/tools/passport-photo-sheet",
      accept: "image/png,image/jpeg,image/webp",
      dropHint: "Upload 1 portrait photo (JPG / PNG / WebP)",
      buttonLabel: "Create Print-Ready Photo Sheet PDF",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Photo Size</label>
            <select name="size_preset" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="35x45" selected>35 × 45 mm (Standard Passport)</option>
              <option value="40x50">40 × 50 mm (Bangladesh Passport)</option>
              <option value="51x51">51 × 51 mm (US Visa 2×2 in)</option>
              <option value="20x25">20 × 25 mm (Stamp Size)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Copies on A4 Sheet</label>
            <select name="copies" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="4">4 Copies</option>
              <option value="8" selected>8 Copies</option>
              <option value="12">12 Copies</option>
              <option value="16">16 Copies</option>
              <option value="24">24 Copies</option>
            </select>
          </div>
        </div>`,
    },
    compress_exact_kb: {
      endpoint: "/api/tools/compress-exact-kb",
      buttonLabel: "Compress Under Target KB",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Target Maximum Size (KB)</label>
          <div class="flex gap-2">
            <input name="target_kb" type="number" min="25" max="20000" value="200" class="flex-1 px-3 py-2 text-sm border rounded-xl bg-white" />
            <span class="px-3 py-2 rounded-xl bg-slate-100 text-xs font-bold text-slate-600 flex items-center">KB</span>
          </div>
          <p class="text-[11px] text-slate-400 mt-1">Great for job portals, visa uploads &amp; university forms (e.g. 100 KB, 200 KB, 500 KB).</p>
        </div>`,
    },
    round_seal_stamp: {
      endpoint: "/api/tools/round-seal-stamp",
      buttonLabel: "Stamp Official Round Seal",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Top Arc (Company Name)</label><input name="org_name" type="text" value="RIMX OFFICIAL" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Center Stamp Text</label><input name="center_text" type="text" value="APPROVED" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Bottom Arc (Location)</label><input name="bottom_text" type="text" value="DHAKA • BANGLADESH" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-2">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Seal Ink Color</label>
            <select name="color_hex" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="#dc2626" selected>🔴 Official Red</option>
              <option value="#1d4ed8">🔵 Royal Blue</option>
              <option value="#4f46e5">🟣 Indigo</option>
              <option value="#059669">🟢 Emerald Green</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Position</label>
            <select name="position" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="bottom-right" selected>Bottom Right</option>
              <option value="bottom-left">Bottom Left</option>
              <option value="top-right">Top Right</option>
              <option value="top-left">Top Left</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Apply To</label>
            <select name="pages_mode" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="all" selected>All Pages</option>
              <option value="first">First Page Only</option>
            </select>
          </div>
        </div>`,
    },
    scan_cleaner: {
      endpoint: "/api/tools/scan-cleaner",
      buttonLabel: "Clean Shadows & Whiten Scan",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Cleaning Mode</label>
          <select name="mode" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="crisp_white" selected>✨ Crisp White Paper (Keep Stamps &amp; Color)</option>
            <option value="bw_document">⬛ High-Contrast B&amp;W Document</option>
          </select>
        </div>`,
    },
    booklet_maker: {
      endpoint: "/api/tools/booklet-maker",
      buttonLabel: "Create Print-Ready Booklet PDF",
      fieldsHtml: `<p class="text-xs text-slate-500">Automatically arranges pages into saddle-stitch Landscape A4 spreads — just print double-sided and fold in half!</p>`,
    },
    table_extractor: {
      endpoint: "/api/tools/table-extractor",
      buttonLabel: "Extract Tables to Spreadsheet",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Output Format</label>
          <select name="fmt" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="xlsx" selected>Excel (.xlsx)</option>
            <option value="csv">CSV (.csv)</option>
          </select>
        </div>`,
    },
    bulk_doc_zip: {
      endpoint: "/api/tools/bulk-doc-zip",
      accept: ".csv,.xlsx,.xlsm",
      dropHint: "Upload a .CSV or .XLSX spreadsheet (Columns: Name, Item, Amount, Date)",
      buttonLabel: "Generate Bulk PDFs (ZIP)",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Template</label>
            <select name="template_type" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="invoice" selected>Modern Wave Invoice</option>
              <option value="certificate">Achievement Certificate</option>
            </select>
          </div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Organization / Sender</label><input name="sender" type="text" value="RimX Studio" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Document Title</label><input name="title" type="text" value="INVOICE" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
        </div>`,
    },
    pdf_long_image: {
      endpoint: "/api/tools/pdf-long-image",
      buttonLabel: "Create Single Long PNG Image",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Image Quality (DPI)</label>
          <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="110">110 DPI (Light — WhatsApp)</option>
            <option value="140" selected>140 DPI (HD — Recommended)</option>
            <option value="180">180 DPI (Ultra Sharp)</option>
          </select>
        </div>`,
    },
    blank_dup_remover: {
      endpoint: "/api/tools/blank-dup-remover",
      buttonLabel: "Remove Blank & Duplicate Pages",
      fieldsHtml: `
        <div class="flex flex-wrap gap-4 text-xs font-semibold">
          <label class="inline-flex items-center gap-2 cursor-pointer"><input name="remove_blank" type="checkbox" value="true" checked class="w-4 h-4 accent-indigo-600" /><span>Remove Blank Pages</span></label>
          <label class="inline-flex items-center gap-2 cursor-pointer"><input name="remove_duplicates" type="checkbox" value="true" checked class="w-4 h-4 accent-indigo-600" /><span>Remove Duplicate Pages</span></label>
        </div>`,
    },
    privacy_scrubber: {
      endpoint: "/api/tools/privacy-scrubber",
      buttonLabel: "Scrub All Metadata & Hidden Data",
      fieldsHtml: `<p class="text-xs text-slate-500">Permanently strips author name, creator software, comments, hidden text, JavaScript &amp; embedded attachments.</p>`,
    },
    reverse_odd_even: {
      endpoint: "/api/tools/reverse-odd-even",
      buttonLabel: "Apply Page Order Filter",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Action</label>
          <select name="mode" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="reverse" selected>🔀 Reverse Page Order (Last → First)</option>
            <option value="odd">1, 3, 5... Odd Pages Only</option>
            <option value="even">2, 4, 6... Even Pages Only</option>
          </select>
        </div>`,
    },
    shipping_label_crop: {
      endpoint: "/api/tools/shipping-label-crop",
      buttonLabel: "Crop to 4×6 Thermal Label PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Label Region</label>
          <select name="region" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="auto" selected>✨ Auto-Detect Label Bounds</option>
            <option value="top_half">Top Half of Page</option>
            <option value="top_left">Top-Left Quarter</option>
          </select>
        </div>`,
    },
    page_size_normalizer: {
      endpoint: "/api/tools/page-size-normalizer",
      buttonLabel: "Normalize All Pages",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Target Uniform Paper Size</label>
          <select name="paper" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="A4" selected>A4 (Standard)</option>
            <option value="LETTER">US Letter</option>
            <option value="LEGAL">US Legal</option>
          </select>
        </div>`,
    },
    page_numbers: {
      endpoint: "/api/tools/page-numbers",
      buttonLabel: "Add Page Numbers",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Position</label>
            <select name="position" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="bottom-center" selected>Bottom Center</option>
              <option value="bottom-right">Bottom Right</option>
              <option value="bottom-left">Bottom Left</option>
              <option value="top-center">Top Center</option>
              <option value="top-right">Top Right</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Format</label>
            <input name="fmt" type="text" value="Page {page} of {total}" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Start At</label>
            <input name="start_num" type="number" value="1" min="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>`,
    },
    rename: {
      endpoint: "/api/tools/rename",
      buttonLabel: "Auto-Rename from Page Text",
      fieldsHtml: `
        <div class="grid grid-cols-2 gap-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Extract Title from Page #</label><input name="page_num" type="number" value="1" min="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Optional Prefix</label><input name="prefix" type="text" placeholder="e.g. 2026_" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
        </div>`,
    },
    repair: {
      endpoint: "/api/tools/repair",
      buttonLabel: "Repair PDF",
      fieldsHtml: `<p class="text-xs text-slate-500">Rebuilds damaged xref tables and object streams to recover unreadable PDFs.</p>`,
    },
    resize: {
      endpoint: "/api/tools/resize",
      buttonLabel: "Resize PDF Pages",
      fieldsHtml: `
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Target Page Size</label>
            <select name="page_size" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="A4" selected>A4 (210 × 297 mm)</option>
              <option value="LETTER">US Letter (8.5 × 11 in)</option>
              <option value="LEGAL">US Legal (8.5 × 14 in)</option>
              <option value="A3">A3 (297 × 420 mm)</option>
              <option value="A5">A5 (148 × 210 mm)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Margin Padding (mm)</label>
            <input name="margin_mm" type="number" value="10" min="0" step="1" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>`,
    },
    remove_annotations: {
      endpoint: "/api/tools/remove-annotations",
      buttonLabel: "Remove All Annotations",
      fieldsHtml: `<p class="text-xs text-slate-500">Batch removes highlights, strikeouts, sticky notes, and markup annotations from every page.</p>`,
    },
    qr_stamper: {
      endpoint: "/api/tools/qr-stamp",
      buttonLabel: "Stamp QR / Barcode",
      fieldsHtml: `
        <div class="space-y-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Text, URL, or Verification ID *</label>
            <input name="content" type="text" required placeholder="e.g. https://rimx.local/verify/1042 or ID-88291" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Type</label>
              <select name="code_type" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
                <option value="qr" selected>QR Code</option>
                <option value="barcode">Barcode (Code128)</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Corner</label>
              <select name="position" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
                <option value="bottom-right" selected>Bottom Right</option>
                <option value="top-right">Top Right</option>
                <option value="bottom-left">Bottom Left</option>
                <option value="top-left">Top Left</option>
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Size (mm)</label>
              <input name="size_mm" type="number" value="28" min="14" max="80" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Pages</label>
              <select name="pages_mode" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
                <option value="all" selected>All Pages</option>
                <option value="first">First Page Only</option>
              </select>
            </div>
          </div>
        </div>`,
    },
    pdf_redact: {
      endpoint: "/api/tools/redact",
      buttonLabel: "Permanently Redact PDF",
      fieldsHtml: `
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Words / Phrases to Permanently Destroy (comma or newline separated) *</label>
          <textarea name="terms_text" rows="3" required placeholder="e.g. A16372620, Confidential, john@example.com" class="w-full px-3 py-2 text-xs font-mono border rounded-xl bg-white"></textarea>
          <p class="text-[11px] text-rose-600 mt-1">Truly erases the underlying PDF text layer — copy-paste cannot recover redacted text.</p>
        </div>`,
    },
    office_to_pdf: {
      endpoint: "/api/tools/convert/office-to-pdf",
      accept: ".xlsx,.pptx,.md",
      dropLabel: "Drop an Excel (.xlsx), PowerPoint (.pptx), or Markdown (.md) file",
      buttonLabel: "Convert to PDF",
      fieldsHtml: `<p class="text-xs text-slate-500">Supports Microsoft Excel (.xlsx), PowerPoint (.pptx), and Markdown (.md) documents.</p>`,
    },
    batch_process: {
      endpoint: "/api/tools/batch",
      multiple: true,
      dropLabel: "Drop 2 to 50 PDF files here for one-click batch processing",
      buttonLabel: "Run Batch & Download ZIP",
      fieldsHtml: `
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Batch Operation</label>
            <select name="action" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="compress" selected>Compress All</option>
              <option value="grayscale">Grayscale All</option>
              <option value="page_numbers">Add Page Numbers</option>
              <option value="remove_annotations">Remove Annotations</option>
              <option value="lock">Password Protect All</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Compression Level</label>
            <select name="level" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="low">Low</option>
              <option value="medium" selected>Medium</option>
              <option value="high">High</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Password (if Lock selected)</label>
            <input name="password" type="password" placeholder="Optional" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>`,
    },
    pdf_translator: {
      endpoint: "/api/tools/translate",
      buttonLabel: "Translate PDF",
      fieldsHtml: `
        <div class="grid grid-cols-2 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Source Language</label>
            <select name="source_lang" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="auto" selected>Auto Detect</option>
              <option value="en">English</option>
              <option value="bn">বাংলা (Bengali)</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Translate To</label>
            <select name="target_lang" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="bn" selected>বাংলা (Bengali)</option>
              <option value="en">English</option>
              <option value="hi">हिन्दी (Hindi)</option>
              <option value="ar">العربية (Arabic)</option>
              <option value="es">Español (Spanish)</option>
              <option value="fr">Français (French)</option>
            </select>
          </div>
        </div>`,
    },
  };

  function mountServerTool(toolKey, root) {
    const cfg = SERVER_TOOL_CONFIGS[toolKey];
    if (!cfg) return;
    let selectedFiles = [];

    const acceptAttr = cfg.accept || "application/pdf";
    const multiAttr = cfg.multiple ? "multiple" : "";
    const dropLabel =
      cfg.dropLabel ||
      (cfg.multiple
        ? "Drop 2 or more PDF files here or click to browse"
        : "Drop a PDF file here or click to browse");

    root.innerHTML = `
      <form id="srv-form" class="space-y-4">
        <div id="srv-drop" class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-7 text-center cursor-pointer hover:bg-indigo-50 transition">
          <input id="srv-file" type="file" accept="${acceptAttr}" ${multiAttr} class="hidden" />
          <div class="text-3xl mb-2">📄</div>
          <p id="srv-file-label" class="font-semibold text-slate-800">${dropLabel}</p>
          <p class="text-xs text-slate-500 mt-1">Processed on your local FastAPI server • Auto-deleted after retention window</p>
        </div>

        <div class="bg-slate-50 border border-slate-200 rounded-xl p-4">
          ${cfg.fieldsHtml}
        </div>

        <div class="flex items-center justify-between">
          <span id="srv-status" class="text-xs text-slate-500">Ready</span>
          <button id="srv-submit" type="submit" ${cfg.optionalFile ? "" : "disabled"} class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold text-sm hover:from-indigo-700 hover:to-violet-700 disabled:opacity-40 transition">
            ${cfg.buttonLabel}
          </button>
        </div>
      </form>

      <div id="srv-result" class="hidden mt-5 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5 space-y-3">
        <div class="flex items-start justify-between gap-3">
          <div>
            <div class="text-sm font-bold text-emerald-900" id="res-title">Task Complete</div>
            <div class="text-xs text-emerald-800 mt-0.5" id="res-details"></div>
          </div>
          <span class="px-2.5 py-1 rounded-full bg-white text-emerald-700 text-xs font-semibold border border-emerald-200" id="res-time"></span>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-emerald-200/80">
          <div class="text-xs text-slate-600" id="res-sizes"></div>
          <div class="flex items-center gap-2">
            <button type="button" id="res-share-btn" class="px-3.5 py-2 rounded-xl bg-white border border-emerald-300 text-emerald-800 font-semibold text-xs hover:bg-emerald-50 transition">
              🔗 Share Link &amp; QR
            </button>
            <a id="res-download" href="#" download class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700 transition">
              ⬇ Download Output
            </a>
          </div>
        </div>
        <div id="res-share-panel" class="hidden pt-3 border-t border-emerald-200/80 flex flex-col sm:flex-row items-center gap-4">
          <img id="res-qr-img" alt="Download QR" class="w-28 h-28 rounded-xl border border-emerald-200 bg-white p-1" />
          <div class="flex-1 space-y-2 w-full">
            <div class="text-xs font-bold text-emerald-900">Expiring Shareable Download Link</div>
            <div class="flex gap-2">
              <input id="res-share-url" type="text" readonly class="flex-1 px-2.5 py-1.5 text-xs font-mono bg-white border border-emerald-200 rounded-lg" />
              <button type="button" id="res-copy-url" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">Copy</button>
            </div>
            <div class="text-[11px] text-slate-500" id="res-expiry-note"></div>
          </div>
        </div>
      </div>
    `;

    const form = root.querySelector("#srv-form");
    const drop = root.querySelector("#srv-drop");
    const fileInput = root.querySelector("#srv-file");
    const fileLabel = root.querySelector("#srv-file-label");
    const statusEl = root.querySelector("#srv-status");
    const submitBtn = root.querySelector("#srv-submit");
    const resultBox = root.querySelector("#srv-result");

    function pickFiles(fileList) {
      const arr = Array.from(fileList || []);
      if (!arr.length) return;
      selectedFiles = cfg.multiple ? [...selectedFiles, ...arr] : [arr[0]];
      const totalSz = selectedFiles.reduce((s, f) => s + f.size, 0);
      fileLabel.textContent =
        selectedFiles.length === 1
          ? `${selectedFiles[0].name} (${formatBytes(totalSz)})`
          : `${selectedFiles.length} files selected (${formatBytes(totalSz)}): ${selectedFiles.map((f) => f.name).join(", ")}`;
      submitBtn.disabled = false;
      resultBox.classList.add("hidden");
    }

    drop.onclick = () => fileInput.click();
    fileInput.onchange = () => pickFiles(fileInput.files);
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("bg-emerald-100/60"); };
    drop.ondragleave = () => drop.classList.remove("bg-emerald-100/60");
    drop.ondrop = (e) => {
      e.preventDefault();
      drop.classList.remove("bg-emerald-100/60");
      pickFiles(e.dataTransfer.files);
    };

    form.onsubmit = async (e) => {
      e.preventDefault();
      if (!cfg.optionalFile && !selectedFiles.length) return;

      const fd = new FormData(form);
      if (cfg.multiple) {
        fd.delete("files");
        selectedFiles.forEach((f) => fd.append("files", f));
      } else if (selectedFiles[0]) {
        fd.set("file", selectedFiles[0]);
      }
      form.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
        fd.set(cb.name, cb.checked ? "true" : "false");
      });

      submitBtn.disabled = true;
      submitBtn.textContent = "Processing...";
      statusEl.textContent = "Uploading and processing on server...";
      resultBox.classList.add("hidden");

      try {
        const res = await fetch(apiUrl(cfg.endpoint), {
          method: "POST",
          body: fd,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || `Server error (${res.status})`);

        resultBox.classList.remove("hidden");
        root.querySelector("#res-title").textContent = data.output_filename;
        root.querySelector("#res-details").textContent = data.details || "Processed successfully.";
        root.querySelector("#res-time").textContent = `${data.duration_ms} ms`;
        root.querySelector("#res-sizes").textContent = `Input: ${formatBytes(
          data.input_size_bytes
        )} → Output: ${formatBytes(data.output_size_bytes)} • Job #${data.job_id}`;
        const dl = root.querySelector("#res-download");
        const fullDlUrl = new URL(apiUrl(data.download_url), window.location.origin).href;
        dl.href = apiUrl(data.download_url);
        dl.download = data.output_filename;

        // Shareable expiring link + scannable QR code
        const shareBtn = root.querySelector("#res-share-btn");
        const sharePanel = root.querySelector("#res-share-panel");
        const shareUrlInput = root.querySelector("#res-share-url");
        const qrImg = root.querySelector("#res-qr-img");
        const expiryNote = root.querySelector("#res-expiry-note");
        const copyBtn = root.querySelector("#res-copy-url");

        sharePanel.classList.add("hidden");
        shareUrlInput.value = fullDlUrl;
        qrImg.src = apiUrl(`/api/files/${data.job_id}/qr`);
        expiryNote.textContent = `Auto-expires at ${new Date(data.expires_at).toLocaleTimeString()}`;
        shareBtn.onclick = () => sharePanel.classList.toggle("hidden");
        copyBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(fullDlUrl);
            showToast("Shareable download link copied!", "success");
          } catch {
            shareUrlInput.select();
            document.execCommand("copy");
            showToast("Link copied!", "success");
          }
        };

        statusEl.textContent = "Completed!";
        showToast("File ready to download!", "success");
        if (window.RimxDoyel && window.RimxDoyel.onTaskComplete) {
          window.RimxDoyel.onTaskComplete();
        }
      } catch (err) {
        statusEl.textContent = err.message;
        showToast(err.message, "error");
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = cfg.buttonLabel;
      }
    };
  }

  window.PDFServerTools = { mount: mountServerTool };
})();
