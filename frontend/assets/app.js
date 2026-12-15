/**
 * RimX PDF Tools Hub UI controller — 41-tool catalog.
 */
(function () {
  const { apiUrl } = window.PDFSuiteUtils;

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeHref(url) {
    const u = String(url ?? "").trim();
    if (!u) return "";
    if (u.startsWith("/") || /^https?:\/\//i.test(u)) return u;
    return "";
  }

  const TOOLS_BY_ID = {
    editor: {
      id: "editor", name: "PDF Editor", mode: "client", icon: "✏️", color: "text-sky-600 bg-sky-50",
      desc: "Edit PDF files for free. Fill & sign PDF. Add text, links, images and shapes. Whiteout & annotate PDF.",
    },
    fill_sign: {
      id: "fill_sign", name: "Fill & Sign", mode: "client", icon: "✍️", color: "text-sky-600 bg-sky-50",
      desc: "Add signature to PDF. Fill out PDF forms with text, checkmarks, crosses & dates.",
      handler: "editor",
    },
    create_forms: {
      id: "create_forms", name: "Create Forms", mode: "server", icon: "📋", color: "text-sky-600 bg-sky-50",
      desc: "Free PDF forms creator. Make existing PDF documents fillable with text & checkbox fields.",
    },
    delete_pages: {
      id: "delete_pages", name: "Delete Pages", mode: "client", icon: "🗑️", color: "text-sky-600 bg-sky-50",
      desc: "Remove pages from a PDF document visually in your browser.",
      handler: "organize",
    },
    compress: {
      id: "compress", name: "Compress", mode: "server", icon: "🗜️", color: "text-rose-500 bg-rose-50",
      desc: "Reduce the size of your PDF with lossless, balanced, or strong optimization.",
    },
    deskew: {
      id: "deskew", name: "Deskew", mode: "server", icon: "📐", color: "text-rose-500 bg-rose-50",
      desc: "Automatically straighten and deskew scanned PDF pages.",
    },
    ocr: {
      id: "ocr", name: "OCR", mode: "server", icon: "🔍", color: "text-rose-500 bg-rose-50",
      desc: "Convert PDF scans to searchable text and PDFs. Extract text from scans.",
    },
    alternate_mix: {
      id: "alternate_mix", name: "Alternate & Mix", mode: "server", icon: "🔀", color: "text-emerald-600 bg-emerald-50",
      desc: "Mixes pages from 2 or more documents, alternating between them.",
    },
    merge: {
      id: "merge", name: "Merge", mode: "client", icon: "📑", color: "text-emerald-600 bg-emerald-50",
      desc: "Combine multiple PDFs into one document locally in your browser.",
    },
    organize: {
      id: "organize", name: "Organize", mode: "client", icon: "🧩", color: "text-emerald-600 bg-emerald-50",
      desc: "Arrange, rotate, and delete PDF pages visually.",
    },
    extract_pages: {
      id: "extract_pages", name: "Extract Pages", mode: "client", icon: "📤", color: "text-lime-600 bg-lime-50",
      desc: "Get a new document containing only the desired pages.",
      handler: "split",
    },
    split_by_pages: {
      id: "split_by_pages", name: "Split By Pages", mode: "server", icon: "✂️", color: "text-lime-600 bg-lime-50",
      desc: "Split specific page ranges or extract every page into a separate document.",
    },
    split_by_bookmarks: {
      id: "split_by_bookmarks", name: "Split By Bookmarks", mode: "server", icon: "🔖", color: "text-lime-600 bg-lime-50",
      desc: "Extract chapters to separate documents based on the bookmarks in the table of contents.",
    },
    split_in_half: {
      id: "split_in_half", name: "Split In Half", mode: "server", icon: "📖", color: "text-lime-600 bg-lime-50",
      desc: "Split two page layout scans, A3 to double A4 or A4 to double A5.",
    },
    split_by_size: {
      id: "split_by_size", name: "Split By Size", mode: "server", icon: "⚖️", color: "text-lime-600 bg-lime-50",
      desc: "Get multiple smaller documents with specific file sizes.",
    },
    split_by_text: {
      id: "split_by_text", name: "Split By Text", mode: "server", icon: "🔤", color: "text-lime-600 bg-lime-50",
      desc: "Extract separate documents when specific text appears from page to page.",
    },
    lock: {
      id: "lock", name: "Protect", mode: "server", icon: "🔒", color: "text-cyan-600 bg-cyan-50",
      desc: "Protect file with AES-256 password and printing/copying permissions.",
    },
    unlock: {
      id: "unlock", name: "Unlock", mode: "server", icon: "🔓", color: "text-cyan-600 bg-cyan-50",
      desc: "Remove restrictions and password from PDF files.",
    },
    watermark: {
      id: "watermark", name: "Watermark", mode: "client", icon: "💧", color: "text-cyan-600 bg-cyan-50",
      desc: "Add text watermark to PDF documents with custom opacity & size.",
    },
    flatten: {
      id: "flatten", name: "Flatten", mode: "server", icon: "📄", color: "text-cyan-600 bg-cyan-50",
      desc: "Makes fillable PDFs read-only. Print & scan in one step.",
    },
    pdf_to_excel: {
      id: "pdf_to_excel", name: "PDF To Excel", mode: "server", icon: "📊", color: "text-amber-600 bg-amber-50",
      desc: "Convert PDF to Excel (.xlsx) or CSV for free. Extract table data from PDF.",
    },
    pdf_to_images: {
      id: "pdf_to_images", name: "PDF To JPG", mode: "server", icon: "🖼️", color: "text-amber-600 bg-amber-50",
      desc: "Get PDF pages converted to JPG, PNG or TIFF images.",
    },
    pdf_to_ppt: {
      id: "pdf_to_ppt", name: "PDF To PPT", mode: "server", icon: "📽️", color: "text-amber-600 bg-amber-50",
      desc: "Convert PDF pages into a PowerPoint (.pptx) presentation.",
    },
    pdf_to_text: {
      id: "pdf_to_text", name: "PDF To Text", mode: "server", icon: "📃", color: "text-amber-600 bg-amber-50",
      desc: "Copies all text from the PDF document and extracts it to a separate text file.",
    },
    pdf_to_docx: {
      id: "pdf_to_docx", name: "PDF To Word", mode: "server", icon: "📝", color: "text-amber-600 bg-amber-50",
      desc: "Convert from PDF to editable Word (.docx) document.",
    },
    html_to_pdf: {
      id: "html_to_pdf", name: "HTML To PDF", mode: "server", icon: "🌐", color: "text-purple-600 bg-purple-50",
      desc: "Convert HTML code or .html files to clean A4 PDF documents.",
    },
    images_to_pdf: {
      id: "images_to_pdf", name: "JPG To PDF", mode: "client", icon: "📸", color: "text-purple-600 bg-purple-50",
      desc: "Convert JPG & PNG images to PDF locally in your browser.",
    },
    word_to_pdf: {
      id: "word_to_pdf", name: "Word To PDF", mode: "server", icon: "📘", color: "text-purple-600 bg-purple-50",
      desc: "Creates a PDF document from Microsoft Word .docx.",
    },
    bates_numbering: {
      id: "bates_numbering", name: "Bates Numbering", mode: "server", icon: "🏷️", color: "text-pink-600 bg-pink-50",
      desc: "Bates stamp multiple files at once with sequential prefixes.",
    },
    create_bookmarks: {
      id: "create_bookmarks", name: "Create Bookmarks", mode: "server", icon: "📑", color: "text-pink-600 bg-pink-50",
      desc: "Create PDF outline bookmarks & table of contents.",
    },
    crop: {
      id: "crop", name: "Crop", mode: "server", icon: "✂️", color: "text-pink-600 bg-pink-50",
      desc: "Trim PDF margins and change visible PDF page area.",
    },
    edit_metadata: {
      id: "edit_metadata", name: "Edit Metadata", mode: "server", icon: "ℹ️", color: "text-pink-600 bg-pink-50",
      desc: "Change PDF Author, Title, Keywords, Subject and other metadata fields.",
    },
    extract_images: {
      id: "extract_images", name: "Extract Images", mode: "server", icon: "🏞️", color: "text-pink-600 bg-pink-50",
      desc: "Extract all embedded images from a PDF into a ZIP archive.",
    },
    flip: {
      id: "flip", name: "Flip", mode: "server", icon: "🪞", color: "text-pink-600 bg-pink-50",
      desc: "Mirror pages horizontally or vertically.",
    },
    grayscale: {
      id: "grayscale", name: "Grayscale", mode: "server", icon: "🌗", color: "text-pink-600 bg-pink-50",
      desc: "Make a PDF text and images grayscale.",
    },
    header_footer: {
      id: "header_footer", name: "Header & Footer", mode: "server", icon: "📰", color: "text-pink-600 bg-pink-50",
      desc: "Apply page numbers or custom text labels to PDF headers & footers.",
    },
    nup: {
      id: "nup", name: "N-Up", mode: "server", icon: "⊞", color: "text-pink-600 bg-pink-50",
      desc: "Print multiple pages per sheet per paper: 2-up, 4-up, 6-up, or 9-up.",
    },
    page_numbers: {
      id: "page_numbers", name: "Page Numbers", mode: "server", icon: "#️⃣", color: "text-pink-600 bg-pink-50",
      desc: "Add customizable PDF page numbers to any corner.",
    },
    rename: {
      id: "rename", name: "Rename", mode: "server", icon: "🔤", color: "text-pink-600 bg-pink-50",
      desc: "Change document filename automatically based on text from the PDF pages.",
    },
    repair: {
      id: "repair", name: "Repair", mode: "server", icon: "🔧", color: "text-pink-600 bg-pink-50",
      desc: "Recover data from a corrupted or damaged PDF document.",
    },
    resize: {
      id: "resize", name: "Resize", mode: "server", icon: "📐", color: "text-pink-600 bg-pink-50",
      desc: "Add page margins and padding. Change PDF page size (A4, Letter, Legal, A3, A5).",
    },
    rotate: {
      id: "rotate", name: "Rotate", mode: "client", icon: "🔄", color: "text-pink-600 bg-pink-50",
      desc: "Rotate and save PDF pages permanently in your browser.",
      handler: "organize",
    },
    remove_annotations: {
      id: "remove_annotations", name: "Remove Annotations", mode: "server", icon: "🧹", color: "text-pink-600 bg-pink-50",
      desc: "Batch remove highlights, strikeouts or any other annotations from a PDF document.",
    },
    workflows: {
      id: "workflows", name: "Workflows", mode: "server", icon: "⚙️", color: "text-slate-700 bg-slate-100",
      desc: "Chain multiple PDF steps automatically (e.g. Compress → Grayscale → Page Numbers).",
    },
    compare_pdf: {
      id: "compare_pdf", name: "Compare PDF", mode: "server", icon: "⚖️", color: "text-indigo-600 bg-indigo-50",
      desc: "Compare two PDFs side by side and highlight added or removed lines in green & red.",
    },
    pdf_to_audio: {
      id: "pdf_to_audio", name: "PDF to Audio", mode: "client", icon: "🎧", color: "text-indigo-600 bg-indigo-50",
      desc: "Listen to any PDF read aloud with adjustable speed and voice selection.",
    },
    qr_stamper: {
      id: "qr_stamper", name: "QR / Barcode Stamp", mode: "server", icon: "📱", color: "text-indigo-600 bg-indigo-50",
      desc: "Generate & stamp custom QR codes or Code128 barcodes onto any corner of your PDF.",
    },
    pdf_redact: {
      id: "pdf_redact", name: "Permanent Redact", mode: "server", icon: "🕶️", color: "text-rose-600 bg-rose-50",
      desc: "Irreversibly erase sensitive words from the PDF text layer so copy-paste cannot recover them.",
    },
    office_to_pdf: {
      id: "office_to_pdf", name: "Excel / PPT / MD → PDF", mode: "server", icon: "📂", color: "text-purple-600 bg-purple-50",
      desc: "Convert Excel (.xlsx), PowerPoint (.pptx), or Markdown (.md) directly to PDF.",
    },
    batch_process: {
      id: "batch_process", name: "Batch Process (ZIP)", mode: "server", icon: "📦", color: "text-emerald-600 bg-emerald-50",
      desc: "Upload 2–50 PDFs at once and compress, lock, grayscale, or number them into one ZIP.",
    },
    ai_pdf_chat: {
      id: "ai_pdf_chat", name: "AI PDF Chat & Summary", mode: "server", icon: "🤖", color: "text-indigo-600 bg-indigo-50",
      desc: "Summarize long PDFs or ask questions (works offline, plus optional Ollama / Gemini).",
    },
    doc_generator: {
      id: "doc_generator", name: "Invoice / CV / Cert", mode: "server", icon: "🏆", color: "text-amber-600 bg-amber-50",
      desc: "Generate ready-to-print Invoices, Certificates, or Resumes with QR verification.",
    },
    recent_history: {
      id: "recent_history", name: "Recent Files History", mode: "client", icon: "🕘", color: "text-sky-600 bg-sky-50",
      desc: "Re-download your last 10 browser-processed PDFs saved safely in local IndexedDB.",
    },
    digital_sign: {
      id: "digital_sign", name: "Digital Sign (PKI)", mode: "server", icon: "🛡️", color: "text-cyan-600 bg-cyan-50",
      desc: "Sign & verify PDFs with X.509 .p12/.pfx cryptographic certificates or generate a .p12 cert.",
    },
    pdf_translator: {
      id: "pdf_translator", name: "PDF Translator (EN↔বাং)", mode: "server", icon: "🌐", color: "text-emerald-600 bg-emerald-50",
      desc: "Translate PDF documents between English, বাংলা, Hindi, Arabic, Spanish & French.",
    },
    camera_scanner: {
      id: "camera_scanner", name: "Camera Scanner", mode: "client", icon: "📷", color: "text-violet-600 bg-violet-50",
      desc: "Scan physical papers with your webcam or phone camera with auto B&W enhancement.",
    },
    recolor_pdf: {
      id: "recolor_pdf", name: "PDF Color Changer", mode: "server", icon: "🎨", color: "text-pink-600 bg-pink-50",
      desc: "Change flyer, circular, or brand colors in any PDF with live preview — keeps white & black text crisp.",
    },
    nid_card_maker: {
      id: "nid_card_maker", name: "NID / ID Card 2-in-1", mode: "server", icon: "🪪", color: "text-emerald-600 bg-emerald-50",
      desc: "Upload Front & Back ID/NID images to create a standard CR80 print-ready A4 PDF sheet.",
    },
    passport_photo_sheet: {
      id: "passport_photo_sheet", name: "Passport Photo Sheet", mode: "server", icon: "📸", color: "text-sky-600 bg-sky-50",
      desc: "Turn 1 photo into 4, 8, 12, or 16 print-ready Passport / Visa / Stamp photos on an A4 PDF.",
    },
    compress_exact_kb: {
      id: "compress_exact_kb", name: "Exact KB Compressor", mode: "server", icon: "🎯", color: "text-rose-500 bg-rose-50",
      desc: "Compress any PDF under an exact size limit (e.g. 100 KB, 200 KB, 500 KB) for forms & portals.",
    },
    round_seal_stamp: {
      id: "round_seal_stamp", name: "Round Office Seal", mode: "server", icon: "🔴", color: "text-rose-600 bg-rose-50",
      desc: "Generate & stamp an official circular company seal (APPROVED / PAID / VERIFIED) onto any PDF.",
    },
    scan_cleaner: {
      id: "scan_cleaner", name: "Smart Scan Cleaner", mode: "server", icon: "🧹", color: "text-cyan-600 bg-cyan-50",
      desc: "Remove shadows, yellow tint & dark backgrounds from phone-scanned PDFs in 1 click.",
    },
    booklet_maker: {
      id: "booklet_maker", name: "Auto Booklet Maker", mode: "server", icon: "📐", color: "text-violet-600 bg-violet-50",
      desc: "Arrange PDF pages into saddle-stitch Landscape A4 spreads — print double-sided & fold into a book.",
    },
    table_extractor: {
      id: "table_extractor", name: "Smart Table → Excel", mode: "server", icon: "📊", color: "text-amber-600 bg-amber-50",
      desc: "Auto-detect & extract tables from invoices, bank statements & marksheets into Excel or CSV.",
    },
    ai_contract_analyzer: {
      id: "ai_contract_analyzer", name: "AI Contract & Visa Analyzer", mode: "server", icon: "⚖️", color: "text-indigo-600 bg-indigo-50",
      desc: "Scan contracts, job offers & visa PDFs for fees, dates, deadlines & hidden risk clauses.",
    },
    voice_to_pdf: {
      id: "voice_to_pdf", name: "Voice-to-PDF (বাং/EN)", mode: "client", icon: "🎙️", color: "text-rose-500 bg-rose-50",
      desc: "Speak in বাংলা or English using your microphone and export directly to a formatted PDF.",
    },
    pdf_flipbook: {
      id: "pdf_flipbook", name: "PDF Flipbook Reader", mode: "client", icon: "📖", color: "text-purple-600 bg-purple-50",
      desc: "Read any PDF as an interactive 2-page magazine flipbook right inside your browser.",
    },
    bulk_doc_zip: {
      id: "bulk_doc_zip", name: "Bulk Invoices / Certs (ZIP)", mode: "server", icon: "📦", color: "text-indigo-600 bg-indigo-50",
      desc: "Upload a CSV or Excel sheet to auto-generate 100+ Modern Invoices or Certificates in 1 ZIP.",
    },
    multi_pdf_search: {
      id: "multi_pdf_search", name: "Multi-PDF Global Search", mode: "client", icon: "🔎", color: "text-sky-600 bg-sky-50",
      desc: "Search any keyword, name, or roll number across 2–50 PDFs at once with exact page hits.",
    },
    pdf_long_image: {
      id: "pdf_long_image", name: "PDF to Long Image (PNG)", mode: "server", icon: "🖼️", color: "text-emerald-600 bg-emerald-50",
      desc: "Stitch all PDF pages vertically into 1 HD scrolling PNG image for WhatsApp & Facebook.",
    },
    blank_dup_remover: {
      id: "blank_dup_remover", name: "Blank & Duplicate Cleaner", mode: "server", icon: "🧹", color: "text-amber-600 bg-amber-50",
      desc: "Auto-detect and remove empty blank pages and duplicate scanned pages in 1 click.",
    },
    privacy_scrubber: {
      id: "privacy_scrubber", name: "PDF Privacy Scrubber", mode: "server", icon: "🧼", color: "text-cyan-600 bg-cyan-50",
      desc: "Deeply wipe hidden metadata, author info, comments, scripts & attachments before sharing.",
    },
    reverse_odd_even: {
      id: "reverse_odd_even", name: "Reverse / Odd-Even Pages", mode: "server", icon: "🔀", color: "text-violet-600 bg-violet-50",
      desc: "Reverse upside-down scanned PDFs or extract only Odd / Even pages in 1 click.",
    },
    shipping_label_crop: {
      id: "shipping_label_crop", name: "Shipping Label 4×6 Crop", mode: "server", icon: "🏷️", color: "text-rose-600 bg-rose-50",
      desc: "Auto-crop Daraz/courier A4 shipping labels into 4×6 inch thermal printer-ready PDFs.",
    },
    page_size_normalizer: {
      id: "page_size_normalizer", name: "Uniform Page Normalizer", mode: "server", icon: "📏", color: "text-indigo-600 bg-indigo-50",
      desc: "Normalize mixed-size PDF pages cleanly onto uniform A4, Letter, or Legal sheets.",
    },
    pdf_forensics: {
      id: "pdf_forensics", name: "PDF Forensics & Preflight", mode: "server", icon: "🕵️", color: "text-purple-600 bg-purple-50",
      desc: "Inspect PDF tamper/modification dates, creator software, fonts, images & print preflight.",
    },
    pdf_slideshow: {
      id: "pdf_slideshow", name: "PDF Slideshow & Laser", mode: "client", icon: "🎬", color: "text-rose-500 bg-rose-50",
      desc: "Present any PDF fullscreen like PowerPoint with a live Red Laser Pointer & drawing pen.",
    },
    url_screenshot: {
      id: "url_screenshot", name: "URL → Full Screenshot / PDF", mode: "server", icon: "🌐", color: "text-cyan-600 bg-cyan-50",
      desc: "Enter any website link to capture a full-page HD PNG screenshot or full multi-page PDF (Desktop/Mobile).",
    },
  };

  const SECTIONS = [
    {
      title: "PRO & SMART TOOLS",
      color: "text-indigo-600",
      ids: ["url_screenshot", "recolor_pdf", "ai_pdf_chat", "ai_contract_analyzer", "bulk_doc_zip", "multi_pdf_search", "nid_card_maker", "passport_photo_sheet", "compress_exact_kb", "round_seal_stamp", "scan_cleaner", "pdf_long_image", "blank_dup_remover", "privacy_scrubber", "shipping_label_crop", "page_size_normalizer", "reverse_odd_even", "pdf_forensics", "pdf_slideshow", "voice_to_pdf", "pdf_flipbook", "booklet_maker", "table_extractor", "pdf_translator", "digital_sign", "camera_scanner", "doc_generator", "compare_pdf", "pdf_to_audio", "qr_stamper", "pdf_redact", "office_to_pdf", "batch_process", "recent_history", "workflows"],
    },
    {
      title: "MOST POPULAR",
      color: "text-sky-600",
      ids: ["editor", "compress", "delete_pages", "merge", "split_by_pages", "crop", "fill_sign", "pdf_to_docx", "extract_pages"],
    },
    {
      title: "MERGE",
      color: "text-emerald-600",
      ids: ["alternate_mix", "merge", "organize"],
    },
    {
      title: "SPLIT",
      color: "text-lime-600",
      ids: ["extract_pages", "split_by_pages", "split_by_bookmarks", "split_in_half", "split_by_size", "split_by_text"],
    },
    {
      title: "EDIT & SIGN",
      color: "text-sky-600",
      ids: ["editor", "fill_sign", "create_forms", "delete_pages"],
    },
    {
      title: "COMPRESS & SCANS",
      color: "text-rose-500",
      ids: ["compress", "deskew", "ocr"],
    },
    {
      title: "SECURITY",
      color: "text-cyan-600",
      ids: ["lock", "unlock", "watermark", "flatten"],
    },
    {
      title: "CONVERT FROM PDF",
      color: "text-amber-600",
      ids: ["pdf_to_excel", "pdf_to_images", "pdf_to_ppt", "pdf_to_text", "pdf_to_docx"],
    },
    {
      title: "CONVERT TO PDF",
      color: "text-purple-600",
      ids: ["html_to_pdf", "images_to_pdf", "word_to_pdf"],
    },
    {
      title: "OTHERS",
      color: "text-pink-600",
      ids: [
        "bates_numbering", "create_bookmarks", "crop", "edit_metadata",
        "extract_images", "flip", "grayscale", "header_footer",
        "nup", "page_numbers", "rename", "repair",
        "resize", "rotate", "remove_annotations", "workflows",
      ],
    },
  ];

  const SPIN_TOOLS = new Set(["rotate", "workflows", "alternate_mix", "repair", "deskew"]);
  const WIGGLE_TOOLS = new Set(["editor", "fill_sign", "lock", "unlock", "crop", "flip", "watermark", "remove_annotations", "split_by_pages", "delete_pages", "ocr"]);

  function iconAnimClass(id) {
    if (SPIN_TOOLS.has(id)) return "anim-spin";
    if (WIGGLE_TOOLS.has(id)) return "anim-wiggle";
    return "anim-pop";
  }

  function iconBadgeGradient(colorStr) {
    if (colorStr.includes("sky")) return "bg-gradient-to-br from-sky-500/20 to-blue-600/25 border border-sky-400/30";
    if (colorStr.includes("emerald")) return "bg-gradient-to-br from-emerald-500/20 to-teal-600/25 border border-emerald-400/30";
    if (colorStr.includes("lime")) return "bg-gradient-to-br from-lime-500/20 to-emerald-600/25 border border-lime-400/30";
    if (colorStr.includes("rose")) return "bg-gradient-to-br from-rose-500/20 to-pink-600/25 border border-rose-400/30";
    if (colorStr.includes("cyan")) return "bg-gradient-to-br from-cyan-500/20 to-sky-600/25 border border-cyan-400/30";
    if (colorStr.includes("amber")) return "bg-gradient-to-br from-amber-500/20 to-orange-600/25 border border-amber-400/30";
    if (colorStr.includes("purple")) return "bg-gradient-to-br from-purple-500/20 to-indigo-600/25 border border-purple-400/30";
    if (colorStr.includes("pink")) return "bg-gradient-to-br from-pink-500/20 to-fuchsia-600/25 border border-pink-400/30";
    return "bg-gradient-to-br from-indigo-500/20 to-violet-600/25 border border-indigo-400/30";
  }

  function renderCard(t, idx = 0) {
    const anim = iconAnimClass(t.id);
    const delay = ((idx % 8) * 0.22).toFixed(2);
    const badgeCls = iconBadgeGradient(t.color);
    return `
      <button data-tool="${t.id}" class="rimx-card group text-left bg-white hover:bg-white rounded-xl p-4 shadow-xs hover:shadow-lg hover:-translate-y-0.5 border border-slate-200/80 hover:border-indigo-400 transition-all flex flex-col gap-2.5">
        <div class="flex items-center justify-between gap-2 w-full">
          <div class="flex items-center gap-2.5 min-w-0">
            <span style="animation-delay:${delay}s" class="rimx-tool-icon w-8 h-8 rounded-lg flex items-center justify-center text-base shrink-0 ${badgeCls}">
              <span class="rimx-icon-glyph ${anim}">${t.icon}</span>
            </span>
            <h3 class="font-bold text-sm text-slate-800 group-hover:text-indigo-500 truncate">${t.name}</h3>
          </div>
        </div>
        <p class="text-[12px] text-slate-500 leading-relaxed line-clamp-3">${t.desc}</p>
      </button>
    `;
  }

  function renderSections(query = "") {
    const container = document.getElementById("sections-container");
    const q = query.trim().toLowerCase();

    if (q) {
      const matches = Object.values(TOOLS_BY_ID).filter(
        (t) => t.name.toLowerCase().includes(q) || t.desc.toLowerCase().includes(q)
      );
      if (!matches.length) {
        container.innerHTML = `<div class="text-center py-14 text-slate-500 text-sm">No PDF tools match "${query}".</div>`;
        return;
      }
      container.innerHTML = `
        <section class="space-y-3">
          <h2 class="text-xs font-extrabold tracking-wider uppercase text-emerald-700">SEARCH RESULTS (${matches.length})</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            ${matches.map(renderCard).join("")}
          </div>
        </section>
      `;
    } else {
      container.innerHTML = SECTIONS.map(
        (sec) => `
        <section id="sec-${sec.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}" class="space-y-3">
          <h2 class="text-xs font-extrabold tracking-wider uppercase ${sec.color}">${sec.title}</h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            ${sec.ids.map((id, i) => renderCard(TOOLS_BY_ID[id], i)).join("")}
          </div>
        </section>
      `
      ).join("");
    }

    container.querySelectorAll("[data-tool]").forEach((btn) => {
      btn.onclick = () => openToolModal(btn.dataset.tool);
    });
  }

  let disabledToolsSet = new Set();
  let proOnlyToolsSet = new Set();
  let planSettings = {
    free_daily_limit: 20,
    enforce_quota: false,
    pro_only_tools: [],
    pro_price_label: "৳299 / month",
    upgrade_instructions: "",
  };
  let currentUser = null;

  function openAccountModal() {
    const am = document.getElementById("account-modal");
    if (am) {
      am.classList.remove("hidden");
      am.classList.add("flex");
    }
  }

  function openToolModal(toolId) {
    const tool = TOOLS_BY_ID[toolId];
    if (!tool) return;
    if (disabledToolsSet.has(toolId)) {
      window.PDFSuiteUtils.showToast(`${tool.name} is currently paused by the administrator.`, "warning");
      return;
    }
    const isPaidUser = currentUser && (currentUser.plan === "pro" || currentUser.plan === "enterprise");
    if (proOnlyToolsSet.has(toolId) && !isPaidUser) {
      window.PDFSuiteUtils.showToast(`⭐ ${tool.name} is a Pro tool. Sign in or upgrade to Pro to unlock!`, "warning");
      openAccountModal();
      return;
    }
    if (
      planSettings.enforce_quota &&
      currentUser &&
      !isPaidUser &&
      currentUser.daily_limit &&
      currentUser.daily_used >= currentUser.daily_limit
    ) {
      window.PDFSuiteUtils.showToast(`Daily free limit (${currentUser.daily_limit} tasks) reached! Upgrade to Pro for unlimited tasks.`, "warning");
      openAccountModal();
      return;
    }
    // Track usage quota for logged-in users
    if (currentUser) {
      const tok = localStorage.getItem("rimx_user_token");
      if (tok) {
        fetch(apiUrl("/api/auth/consume-quota"), {
          method: "POST",
          headers: { Authorization: `Bearer ${tok}` },
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((u) => {
            if (u) {
              currentUser = u;
              if (window._rimxApplyUserUI) window._rimxApplyUserUI(u);
            }
          })
          .catch(() => {});
      }
    }
    const modal = document.getElementById("tool-modal");
    document.getElementById("modal-icon").textContent = tool.icon;
    document.getElementById("modal-title").textContent = tool.name;
    document.getElementById("modal-subtitle").textContent = tool.desc;
    const badge = document.getElementById("modal-badge");
    if (badge) {
      badge.textContent = "";
      badge.className = "hidden";
    }

    const body = document.getElementById("modal-body");
    const dialog = document.getElementById("tool-modal-dialog");
    body.innerHTML = "";
    const handlerKey = tool.handler || tool.id;
    recordRecentTool(tool.id);

    if (dialog) {
      dialog.classList.toggle("max-w-7xl", handlerKey === "editor");
      dialog.classList.toggle("max-w-4xl", handlerKey !== "editor");
    }
    body.className = handlerKey === "editor" ? "p-0 overflow-hidden flex-1 flex flex-col" : "p-6 overflow-y-auto flex-1";

    if (handlerKey === "editor") {
      window.PDFEditorTool.mount(body);
    } else if (handlerKey === "workflows") {
      mountWorkflowTool(body);
    } else if (window.PDFProTools && window.PDFProTools[handlerKey]) {
      window.PDFProTools[handlerKey](body);
    } else if (tool.mode === "client" && window.PDFClientTools[handlerKey]) {
      window.PDFClientTools[handlerKey](body);
    } else {
      window.PDFServerTools.mount(handlerKey, body);
    }

    modal.classList.remove("hidden");
    modal.classList.add("flex");
  }

  function closeToolModal() {
    const modal = document.getElementById("tool-modal");
    modal.classList.add("hidden");
    modal.classList.remove("flex");
    document.getElementById("modal-body").innerHTML = "";
  }

  async function checkBackendHealth() {
    const dot = document.getElementById("health-dot");
    const text = document.getElementById("health-text");
    const pill = document.getElementById("health-pill");
    try {
      const res = await fetch(apiUrl("/api/health"));
      if (!res.ok) throw new Error();
      const data = await res.json();
      const msg = `Local Engine Ready • ${data.retention_minutes}m auto-clean`;
      dot.className = "w-2.5 h-2.5 rounded-full bg-emerald-500";
      text.textContent = msg;
      if (pill) pill.title = msg;

      // Apply live Admin Maintenance Mode
      if (data.maintenance && data.maintenance.enabled) {
        const mEl = document.getElementById("rimx-maintenance");
        const mTxt = document.getElementById("rimx-maintenance-msg");
        if (mEl && mTxt) {
          mTxt.textContent = data.maintenance.message || "Scheduled maintenance in progress.";
          mEl.classList.remove("hidden");
        }
      }

      // Apply live White-Label Branding & Accent Theme
      if (data.branding) {
        const b = data.branding;
        const activeLang = (() => { try { return localStorage.getItem("rimx_lang") || "en"; } catch { return "en"; } })();
        if (b.brand_name) {
          document.title = `${b.brand_name} — PDF Suite`;
          document.querySelectorAll(".rimx-logo-text").forEach((el) => (el.textContent = b.brand_name));
          document.querySelectorAll(".rimx-logo-icon").forEach((el) => (el.textContent = b.brand_name.charAt(0).toUpperCase()));
        }
        if (b.hero_title && activeLang === "en") {
          const h1 = document.querySelector("[data-i18n='hero_title']");
          if (h1) h1.textContent = b.hero_title;
        }
        if (b.hero_subtitle && activeLang === "en") {
          const sub = document.querySelector("[data-i18n='hero_sub']");
          if (sub) sub.textContent = b.hero_subtitle;
        }
        if (b.footer_text) {
          const ft = document.getElementById("rimx-footer");
          if (ft) ft.textContent = b.footer_text;
        }
        const ACCENTS = {
          indigo: ["#4f46e5", "#7c3aed"],
          crimson: ["#e11d48", "#be123c"],
          ocean: ["#0284c7", "#06b6d4"],
          emerald: ["#059669", "#10b981"],
        };
        if (b.accent_theme && ACCENTS[b.accent_theme] && b.accent_theme !== "indigo") {
          const [c1, c2] = ACCENTS[b.accent_theme];
          let st = document.getElementById("rimx-dynamic-accent");
          if (!st) { st = document.createElement("style"); st.id = "rimx-dynamic-accent"; document.head.appendChild(st); }
          st.textContent = `
            .from-indigo-600 { --tw-gradient-from: ${c1} !important; }
            .to-violet-600 { --tw-gradient-to: ${c2} !important; }
            .bg-indigo-600 { background-color: ${c1} !important; }
            .text-indigo-600 { color: ${c1} !important; }
          `;
        }
      }

      // Apply live Site Feature Flags (ON/OFF toggles from Admin)
      if (data.feature_flags) {
        const f = data.feature_flags;
        window.__RIMX_FLAGS__ = f;
        if (f.doyel_bird === false) {
          document.getElementById("rimx-bird")?.remove();
          document.getElementById("rimx-nest")?.remove();
          document.getElementById("bird-sound-toggle")?.classList.add("hidden");
        }
        if (f.neon_trail === false) {
          document.getElementById("rimx-trail-canvas")?.classList.add("hidden");
        }
        if (f.user_accounts === false) {
          document.getElementById("user-account-btn")?.classList.add("hidden");
        }
        if (f.lang_toggle === false) {
          document.getElementById("lang-toggle")?.classList.add("hidden");
        }
        if (f.cmd_palette === false) {
          document.getElementById("cmdk-trigger")?.classList.add("hidden");
        }
      }

      // Apply live Admin Custom Tools (No-Code cards)
      if (Array.isArray(data.custom_tools) && data.custom_tools.length) {
        const enabledCustom = data.custom_tools.filter((ct) => ct.enabled !== false);
        if (enabledCustom.length) {
          const container = document.getElementById("sections-container");
          const existing = document.getElementById("sec-custom-tools");
          if (existing) existing.remove();
          const sec = document.createElement("section");
          sec.id = "sec-custom-tools";
          sec.className = "space-y-3";
          sec.innerHTML = `
            <h2 class="text-xs font-extrabold tracking-wider uppercase text-indigo-500">CUSTOM TOOLS</h2>
            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              ${enabledCustom
                .map(
                  (ct, i) => `
                  <button data-custom-idx="${i}" class="rimx-card group text-left bg-white rounded-xl p-4 shadow-xs hover:shadow-lg border border-slate-200/80 hover:border-indigo-400 transition-all flex flex-col gap-2.5">
                    <div class="flex items-center justify-between gap-2 w-full">
                      <div class="flex items-center gap-2.5 min-w-0">
                        <span class="rimx-tool-icon w-8 h-8 rounded-lg flex items-center justify-center text-base shrink-0 bg-gradient-to-br from-indigo-500/20 to-cyan-500/25 border border-indigo-400/30">${ct.icon || "🚀"}</span>
                        <h3 class="font-bold text-sm text-slate-800 group-hover:text-indigo-500 truncate">${ct.name}</h3>
                      </div>
                      <span class="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700">${ct.type === "link" ? "Link" : "Flow"}</span>
                    </div>
                    <p class="text-[12px] text-slate-500 leading-relaxed line-clamp-3">${ct.desc || ""}</p>
                  </button>`
                )
                .join("")}
            </div>`;
          container?.prepend(sec);
          sec.querySelectorAll("[data-custom-idx]").forEach((btn) => {
            btn.onclick = () => {
              const ct = enabledCustom[parseInt(btn.dataset.customIdx, 10)];
              if (!ct) return;
              if (ct.type === "link") {
                window.open(ct.target, "_blank", "noopener,noreferrer");
              } else {
                openToolModal("workflows");
              }
            };
          });
        }
      }

      // Apply live Admin Custom Announcement Banner (XSS-safe + URL-validated)
      const ann = data.announcement;
      const annBar = document.getElementById("rimx-announcement");
      const annTxt = document.getElementById("rimx-announcement-text");
      if (ann && ann.enabled && (ann.text || ann.image_url) && annBar && annTxt) {
        const cleanLink = safeHref(ann.link_url);
        const cleanImg = String(ann.image_url || "").trim();
        const isSafeImg = cleanImg && (cleanImg.startsWith("/") || /^https?:\/\//i.test(cleanImg) || /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(cleanImg));
        if (isSafeImg) {
          annBar.className = "relative w-full text-center bg-slate-950 overflow-hidden";
          const imgHtml = `<img src="${escapeHtml(cleanImg)}" alt="Announcement Banner" class="w-full max-h-24 object-cover mx-auto block" />`;
          annTxt.innerHTML = cleanLink
            ? `<a href="${escapeHtml(cleanLink)}" class="block">${imgHtml}</a>`
            : imgHtml;
        } else {
          if (ann.bg_color) annBar.style.background = ann.bg_color;
          if (ann.text_color) annBar.style.color = ann.text_color;
          let html = `<span>${escapeHtml(ann.text)}</span>`;
          if (ann.cta_text && cleanLink) {
            html += ` <a href="${escapeHtml(cleanLink)}" class="ml-2 inline-block px-2.5 py-0.5 rounded-full bg-white/20 hover:bg-white/30 font-extrabold underline-offset-2 transition">${escapeHtml(ann.cta_text)}</a>`;
          } else if (cleanLink) {
            html = `<a href="${escapeHtml(cleanLink)}" class="hover:underline">${html}</a>`;
          }
          annTxt.innerHTML = html;
        }
        annBar.classList.remove("hidden");
        const closeBtn = document.getElementById("rimx-announcement-close");
        if (closeBtn) closeBtn.onclick = () => annBar.classList.add("hidden");
      }

      // Apply live Admin Tool ON/OFF Switchboard
      if (Array.isArray(data.disabled_tools) && data.disabled_tools.length) {
        disabledToolsSet = new Set(data.disabled_tools);
        document.querySelectorAll("[data-tool]").forEach((card) => {
          const isOff = disabledToolsSet.has(card.dataset.tool);
          card.classList.toggle("opacity-45", isOff);
        });
      }

      // Apply live Admin SaaS Plan Settings & Pro-Only Tool badges
      if (data.plan_settings) {
        planSettings = data.plan_settings;
        proOnlyToolsSet = new Set(planSettings.pro_only_tools || []);
        const priceEl = document.getElementById("acc-pro-price");
        const instrEl = document.getElementById("acc-upgrade-instr");
        if (priceEl && planSettings.pro_price_label) priceEl.textContent = planSettings.pro_price_label;
        if (instrEl) instrEl.textContent = planSettings.upgrade_instructions || "Submit your payment Transaction ID below to upgrade.";
        document.querySelectorAll("[data-tool]").forEach((card) => {
          if (proOnlyToolsSet.has(card.dataset.tool) && !card.querySelector(".rimx-pro-pill")) {
            const topRow = card.querySelector("div");
            if (topRow) {
              const pill = document.createElement("span");
              pill.className = "rimx-pro-pill text-[9px] font-extrabold px-1.5 py-0.5 rounded-full bg-amber-500 text-white shrink-0";
              pill.textContent = "PRO";
              topRow.appendChild(pill);
            }
          }
        });
      }

      // Apply live Admin Growth Config (Offer Popup, Sponsor Ad Banner, WhatsApp, SEO)
      if (data.growth_config) {
        const gc = data.growth_config;
        if (gc.seo_title) document.title = gc.seo_title;
        if (gc.seo_description) {
          let meta = document.querySelector('meta[name="description"]');
          if (!meta) {
            meta = document.createElement("meta");
            meta.name = "description";
            document.head.appendChild(meta);
          }
          meta.content = gc.seo_description;
        }
        const isPaid = currentUser && (currentUser.plan === "pro" || currentUser.plan === "enterprise");
        const adWrap = document.getElementById("rimx-ad-banner");
        const adLink = document.getElementById("rimx-ad-link");
        if (adWrap && adLink && gc.ad_enabled && gc.ad_text && !isPaid) {
          adLink.textContent = gc.ad_text;
          adLink.href = gc.ad_link || "/pricing";
          adWrap.classList.remove("hidden");
        }
        const waBtn = document.getElementById("rimx-wa-float");
        if (waBtn && gc.whatsapp_enabled && gc.whatsapp_number) {
          const cleanNum = gc.whatsapp_number.replace(/[^0-9]/g, "");
          waBtn.href = `https://wa.me/${cleanNum}`;
          waBtn.classList.remove("hidden");
        }
        const popModal = document.getElementById("rimx-offer-modal");
        if (popModal && gc.popup_enabled && gc.popup_title && !sessionStorage.getItem("rimx_offer_seen")) {
          sessionStorage.setItem("rimx_offer_seen", "1");
          document.getElementById("rimx-offer-title").textContent = gc.popup_title;
          document.getElementById("rimx-offer-msg").textContent = gc.popup_message || "";
          const pBtn = document.getElementById("rimx-offer-btn");
          pBtn.textContent = gc.popup_btn_text || "View Plans →";
          pBtn.href = gc.popup_btn_url || "/pricing";
          popModal.classList.remove("hidden");
          popModal.classList.add("flex");
        }
      }
    } catch {
      const msg = "Server Offline (Browser tools active)";
      dot.className = "w-2.5 h-2.5 rounded-full bg-amber-500";
      text.textContent = msg;
      if (pill) pill.title = msg;
    }
  }

  const RECENT_KEY = "rimx_recent_tools";
  const DEFAULT_RECENT = ["editor", "edit_metadata", "crop", "delete_pages", "fill_sign", "compress", "extract_pages", "merge"];

  function getRecentTools() {
    try {
      const saved = JSON.parse(localStorage.getItem(RECENT_KEY) || "null");
      if (Array.isArray(saved) && saved.length) return saved.filter((id) => TOOLS_BY_ID[id]).slice(0, 8);
    } catch {}
    return DEFAULT_RECENT;
  }

  function recordRecentTool(id) {
    if (!TOOLS_BY_ID[id]) return;
    const list = [id, ...getRecentTools().filter((x) => x !== id)].slice(0, 8);
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {}
    renderMegaMenu();
  }

  function renderMegaMenu() {
    const grid = document.getElementById("mega-menu-grid");
    if (!grid) return;

    const itemHtml = (id, badge = "") => {
      const t = TOOLS_BY_ID[id];
      if (!t) return "";
      const anim = iconAnimClass(t.id);
      const badgeCls = iconBadgeGradient(t.color);
      return `
        <button data-mega-tool="${t.id}" class="rimx-mega-item w-full text-left flex items-center gap-2 py-1 px-1.5 rounded-md hover:bg-indigo-500/10 text-slate-700 dark:text-slate-200 hover:text-indigo-500 transition">
          <span class="rimx-tool-icon w-6 h-6 rounded-md flex items-center justify-center text-xs shrink-0 ${badgeCls}">
            <span class="rimx-icon-glyph ${anim}">${t.icon}</span>
          </span>
          <span class="truncate font-medium">${t.name}</span>
          ${badge ? `<span class="px-1 py-0.5 rounded bg-indigo-500/15 text-indigo-500 text-[9px] font-bold">${badge}</span>` : ""}
        </button>`;
    };

    const groupHtml = (title, ids, badges = {}) => `
      <div class="mb-4 last:mb-0">
        <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5 px-1.5">${title}</div>
        <div class="space-y-0.5">${ids.map((id) => itemHtml(id, badges[id] || "")).join("")}</div>
      </div>`;

    const col1 = groupHtml("RECENT ↺", getRecentTools());
    const col2 =
      groupHtml("MERGE", ["alternate_mix", "merge", "organize"]) +
      groupHtml("SPLIT", ["extract_pages", "split_by_pages", "split_by_bookmarks", "split_in_half", "split_by_size", "split_by_text"]);
    const col3 =
      groupHtml("EDIT & SIGN", ["editor", "fill_sign", "create_forms", "delete_pages"]) +
      groupHtml("COMPRESS", ["compress"]) +
      groupHtml("SECURITY", ["lock", "unlock", "watermark", "flatten"]);
    const col4 =
      groupHtml("CONVERT FROM PDF", ["pdf_to_excel", "pdf_to_images", "pdf_to_ppt", "pdf_to_text", "pdf_to_docx"]) +
      groupHtml("CONVERT TO PDF", ["html_to_pdf", "images_to_pdf", "word_to_pdf"]);
    const col5 = groupHtml(
      "OTHER",
      ["bates_numbering", "create_bookmarks", "crop", "edit_metadata", "extract_images", "flip", "grayscale", "header_footer", "nup", "page_numbers"],
      { flip: "New" }
    );
    const col6 =
      groupHtml(" ", ["rename", "repair", "resize", "rotate", "remove_annotations"], { remove_annotations: "New" }) +
      groupHtml("SCANS", ["deskew", "ocr"]) +
      groupHtml("PRO & AUTOMATE", ["recolor_pdf", "ai_pdf_chat", "pdf_translator", "digital_sign", "camera_scanner", "doc_generator", "compare_pdf", "pdf_to_audio", "qr_stamper", "pdf_redact", "office_to_pdf", "batch_process", "recent_history", "workflows"], { recolor_pdf: "New", ai_pdf_chat: "New", pdf_translator: "New" });

    grid.innerHTML = [col1, col2, col3, col4, col5, col6].map((c) => `<div>${c}</div>`).join("");

    grid.querySelectorAll("[data-mega-tool]").forEach((btn) => {
      btn.onclick = () => {
        closeMegaMenu();
        openToolModal(btn.dataset.megaTool);
      };
    });
  }

  function openMegaMenu() {
    renderMegaMenu();
    document.getElementById("mega-menu-backdrop")?.classList.remove("hidden");
  }

  function closeMegaMenu() {
    document.getElementById("mega-menu-backdrop")?.classList.add("hidden");
  }

  function mountWorkflowTool(root) {
    const { apiUrl, downloadBlob, showToast } = window.PDFSuiteUtils;
    let file = null;
    root.innerHTML = `
      <div class="space-y-4">
        <div id="wf-drop" class="border-2 border-dashed border-emerald-300 bg-emerald-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition">
          <input id="wf-file" type="file" accept="application/pdf" class="hidden" />
          <p id="wf-label" class="font-semibold text-slate-800">Drop a PDF file to run an automated multi-step pipeline</p>
          <p class="text-xs text-slate-500 mt-1">Each step feeds its output automatically into the next step</p>
        </div>
        <div class="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2 text-xs font-medium text-slate-700">
          <div class="font-bold text-slate-500 uppercase text-[10px] mb-1">Select Pipeline Steps (executed in order)</div>
          <label class="flex items-center gap-2"><input type="checkbox" class="wf-step" value="remove_annotations" /> 1. Remove Annotations</label>
          <label class="flex items-center gap-2"><input type="checkbox" class="wf-step" value="grayscale" /> 2. Convert to Grayscale</label>
          <label class="flex items-center gap-2"><input type="checkbox" class="wf-step" value="page_numbers" checked /> 3. Add Page Numbers</label>
          <label class="flex items-center gap-2"><input type="checkbox" class="wf-step" value="compress" checked /> 4. Compress PDF (Medium)</label>
        </div>
        <div class="flex items-center justify-between">
          <span id="wf-status" class="text-xs text-slate-500">Ready</span>
          <button id="wf-run" disabled class="px-5 py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700 disabled:opacity-40">Run Workflow</button>
        </div>
      </div>
    `;
    const drop = root.querySelector("#wf-drop");
    const input = root.querySelector("#wf-file");
    const label = root.querySelector("#wf-label");
    const status = root.querySelector("#wf-status");
    const runBtn = root.querySelector("#wf-run");

    const setFile = (f) => { if (!f) return; file = f; label.textContent = `Selected: ${f.name}`; runBtn.disabled = false; };
    drop.onclick = () => input.click();
    input.onchange = () => setFile(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); setFile(e.dataTransfer.files[0]); };

    const ENDPOINTS = {
      remove_annotations: ["/api/tools/remove-annotations", {}],
      grayscale: ["/api/tools/grayscale", { dpi: "150" }],
      page_numbers: ["/api/tools/page-numbers", { position: "bottom-center", fmt: "Page {page} of {total}", start_num: "1" }],
      compress: ["/api/tools/compress", { level: "medium" }],
    };

    runBtn.onclick = async () => {
      const steps = Array.from(root.querySelectorAll(".wf-step:checked")).map((c) => c.value);
      if (!steps.length) return showToast("Select at least one workflow step.", "warning");
      runBtn.disabled = true;
      try {
        let currentBlob = file;
        let currentName = file.name;
        for (let i = 0; i < steps.length; i++) {
          const st = steps[i];
          const [ep, extras] = ENDPOINTS[st];
          status.textContent = `Running step ${i + 1}/${steps.length}: ${st}...`;
          const fd = new FormData();
          fd.append("file", currentBlob, currentName);
          Object.entries(extras).forEach(([k, v]) => fd.append(k, v));
          const res = await fetch(apiUrl(ep), { method: "POST", body: fd });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || `Step ${st} failed`);
          const dlRes = await fetch(apiUrl(data.download_url));
          currentBlob = await dlRes.blob();
          currentName = data.output_filename;
        }
        downloadBlob(currentBlob, currentName);
        status.textContent = `Workflow finished (${steps.length} steps)!`;
        showToast("Workflow completed & downloaded!", "success");
      } catch (err) {
        status.textContent = err.message;
        showToast(err.message, "error");
      } finally {
        runBtn.disabled = false;
      }
    };
  }

  window.openPDFTool = openToolModal;

  document.addEventListener("DOMContentLoaded", () => {
    // Theme toggle (RimX Light / Midnight Dark)
    const themeBtn = document.getElementById("theme-toggle");
    const applyTheme = (mode) => {
      document.documentElement.classList.toggle("dark", mode === "dark");
      if (themeBtn) themeBtn.textContent = mode === "dark" ? "☀️" : "🌙";
      try { localStorage.setItem("rimx_theme", mode); } catch {}
    };
    const savedTheme = (() => { try { return localStorage.getItem("rimx_theme"); } catch { return null; } })();
    if (savedTheme === "dark") applyTheme("dark");
    if (themeBtn) {
      themeBtn.onclick = () => applyTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
    }

    // 1. Modern Raycast-style 3D Card Tilt + Spotlight
    let tiltedCard = null;
    document.addEventListener("mousemove", (e) => {
      const card = e.target.closest(".rimx-card");
      if (tiltedCard && tiltedCard !== card) {
        tiltedCard.style.transform = "";
        tiltedCard = null;
      }
      if (!card) return;
      tiltedCard = card;
      const r = card.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      card.style.setProperty("--mx", `${x}px`);
      card.style.setProperty("--my", `${y}px`);
      const rotY = ((x / r.width) - 0.5) * 7;
      const rotX = ((y / r.height) - 0.5) * -7;
      card.style.transform = `perspective(700px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) translateY(-2px)`;
    });
    document.addEventListener("mouseleave", () => {
      if (tiltedCard) {
        tiltedCard.style.transform = "";
        tiltedCard = null;
      }
    });

    // 2. Smooth Modern Silk Neon Comet Trail (60fps canvas, auto-hides in PDF Editor)
    (function initSilkTrail() {
      if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) return;
      const canvas = document.getElementById("rimx-trail-canvas");
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      let dpr = Math.min(window.devicePixelRatio || 1, 2);

      function resize() {
        canvas.width = window.innerWidth * dpr;
        canvas.height = window.innerHeight * dpr;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      resize();
      window.addEventListener("resize", resize);

      const points = [];
      const MAX_AGE = 240; // ms — snappy fade-out
      let rafRunning = false;

      function startLoop() {
        if (!rafRunning) {
          rafRunning = true;
          requestAnimationFrame(render);
        }
      }

      document.addEventListener("mousemove", (e) => {
        if (e.target.closest("#ed-workspace")) {
          points.length = 0;
          return;
        }
        points.push({ x: e.clientX, y: e.clientY, t: performance.now() });
        if (points.length > 20) points.shift();
        startLoop();
      }, { passive: true });

      function render(now) {
        ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
        while (points.length && now - points[0].t > MAX_AGE) {
          points.shift();
        }
        if (points.length >= 2) {
          const isDark = document.documentElement.classList.contains("dark");
          for (let i = 1; i < points.length; i++) {
            const p0 = points[i - 1];
            const p1 = points[i];
            const life = 1 - (now - p1.t) / MAX_AGE;
            if (life <= 0) continue;
            const ratio = i / points.length;
            const alpha = life * ratio * (isDark ? 0.85 : 0.55);
            const width = Math.max(0.8, ratio * life * 4.0);

            const grad = ctx.createLinearGradient(p0.x, p0.y, p1.x, p1.y);
            grad.addColorStop(0, `rgba(99, 102, 241, ${alpha * 0.7})`);
            grad.addColorStop(1, `rgba(6, 182, 212, ${alpha})`);

            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.strokeStyle = grad;
            ctx.lineWidth = width;
            ctx.lineCap = "round";
            ctx.stroke();
          }
        }
        if (points.length > 0) {
          requestAnimationFrame(render);
        } else {
          rafRunning = false; // 0% CPU/GPU usage when mouse is idle!
        }
      }
    })();

    renderSections();
    renderMegaMenu();
    checkBackendHealth();

    // 1. Multi-Language Toggle (English / বাংলা)
    const I18N = {
      en: {
        hero_title: "We help with your PDF tasks",
        hero_sub: "Easy, pleasant and productive PDF editor — 100% Local-First",
        hero_cta: "Edit a PDF document — it's free",
        hero_or: "or choose one of our 47 PDF tools (or press Ctrl+K / drop a PDF anywhere) ⌄",
        admin_logs: "Admin Logs",
        search_ph: "Search all 47 PDF tools (e.g. compare, qr, redact, audio, batch, ocr)...",
      },
      bn: {
        hero_title: "আপনার সব PDF কাজের সহজ সমাধান",
        hero_sub: "দ্রুত, নিরাপদ ও স্মার্ট PDF এডিটর — ১০০% লোকাল-ফার্স্ট",
        hero_cta: "ফ্রিতে PDF এডিট করুন",
        hero_or: "অথবা ৪৭টি PDF টুল থেকে বাছুন (Ctrl+K চাপুন বা যেকোনো জায়গায় PDF ড্রপ করুন) ⌄",
        admin_logs: "অ্যাডমিন লগ",
        search_ph: "৪৭টি PDF টুল খুঁজুন (যেমন: compress, merge, qr, redact, audio)...",
      },
    };
    const langBtn = document.getElementById("lang-toggle");
    let currentLang = (() => { try { return localStorage.getItem("rimx_lang") || "en"; } catch { return "en"; } })();
    function applyLang(lang) {
      currentLang = lang;
      const dict = I18N[lang] || I18N.en;
      document.querySelectorAll("[data-i18n]").forEach((el) => {
        const key = el.getAttribute("data-i18n");
        if (dict[key]) el.textContent = dict[key];
      });
      const sInput = document.getElementById("tool-search");
      if (sInput) sInput.placeholder = dict.search_ph;
      if (langBtn) langBtn.textContent = lang === "bn" ? "EN" : "বাং";
      try { localStorage.setItem("rimx_lang", lang); } catch {}
    }
    applyLang(currentLang);
    if (langBtn) langBtn.onclick = () => applyLang(currentLang === "en" ? "bn" : "en");

    // 2. Command Palette (Ctrl+K / Cmd+K)
    const cmdkModal = document.getElementById("cmdk-modal");
    const cmdkInput = document.getElementById("cmdk-input");
    const cmdkList = document.getElementById("cmdk-list");
    const cmdkTrigger = document.getElementById("cmdk-trigger");
    let cmdkIndex = 0;
    let cmdkMatches = [];

    function renderCmdk(q = "") {
      const term = q.trim().toLowerCase();
      cmdkMatches = Object.values(TOOLS_BY_ID).filter(
        (t) => !term || t.name.toLowerCase().includes(term) || t.desc.toLowerCase().includes(term)
      );
      cmdkIndex = 0;
      cmdkList.innerHTML = cmdkMatches.length
        ? cmdkMatches
            .slice(0, 14)
            .map(
              (t, idx) => `
            <button data-cmdk="${t.id}" class="cmdk-row w-full text-left flex items-center gap-3 px-3 py-2 rounded-xl text-xs transition ${
                idx === 0 ? "bg-indigo-600 text-white" : "hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
              }">
              <span class="text-base">${t.icon}</span>
              <div class="min-w-0 flex-1">
                <div class="font-bold truncate">${t.name}</div>
                <div class="text-[11px] opacity-75 truncate">${t.desc}</div>
              </div>
              <span class="text-[10px] uppercase font-semibold opacity-70">${t.mode}</span>
            </button>`
            )
            .join("")
        : `<div class="py-8 text-center text-xs text-slate-400">No matching PDF tool found.</div>`;

      cmdkList.querySelectorAll("[data-cmdk]").forEach((b) => {
        b.onclick = () => {
          closeCmdk();
          openToolModal(b.dataset.cmdk);
        };
      });
    }

    function openCmdk() {
      if (!cmdkModal) return;
      cmdkModal.classList.remove("hidden");
      cmdkModal.classList.add("flex");
      cmdkInput.value = "";
      renderCmdk("");
      setTimeout(() => cmdkInput.focus(), 30);
    }

    function closeCmdk() {
      if (!cmdkModal) return;
      cmdkModal.classList.add("hidden");
      cmdkModal.classList.remove("flex");
    }

    if (cmdkTrigger) cmdkTrigger.onclick = openCmdk;
    if (cmdkModal) {
      cmdkModal.addEventListener("click", (e) => { if (e.target === cmdkModal) closeCmdk(); });
      cmdkInput.addEventListener("input", (e) => renderCmdk(e.target.value));
      cmdkInput.addEventListener("keydown", (e) => {
        const rows = cmdkList.querySelectorAll(".cmdk-row");
        if (!rows.length) return;
        if (e.key === "ArrowDown") {
          e.preventDefault();
          cmdkIndex = (cmdkIndex + 1) % rows.length;
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          cmdkIndex = (cmdkIndex - 1 + rows.length) % rows.length;
        } else if (e.key === "Enter") {
          e.preventDefault();
          const chosen = rows[cmdkIndex];
          if (chosen) chosen.click();
          return;
        } else {
          return;
        }
        rows.forEach((r, i) => {
          r.className = `cmdk-row w-full text-left flex items-center gap-3 px-3 py-2 rounded-xl text-xs transition ${
            i === cmdkIndex ? "bg-indigo-600 text-white" : "hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
          }`;
        });
        rows[cmdkIndex].scrollIntoView({ block: "nearest" });
      });
    }

    document.addEventListener("keydown", (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (cmdkModal && cmdkModal.classList.contains("hidden")) openCmdk();
        else closeCmdk();
      }
    });

    // 3. Drag & Drop Anywhere on Homepage -> Smart Quick-Action Picker
    const dropOverlay = document.getElementById("global-drop-overlay");
    const dropPicker = document.getElementById("drop-picker-modal");
    const dropFilename = document.getElementById("drop-picker-filename");
    const dropActions = document.getElementById("drop-picker-actions");
    const dropClose = document.getElementById("drop-picker-close");
    let dragDepth = 0;

    function openDropPicker(file) {
      if (!dropPicker) return;
      dropFilename.textContent = `${file.name} (${window.PDFSuiteUtils.formatBytes(file.size)})`;
      const quickIds = ["editor", "compress", "lock", "pdf_to_docx", "qr_stamper", "pdf_redact", "pdf_to_audio", "split_by_pages", "crop"];
      dropActions.innerHTML = quickIds
        .map((id) => {
          const t = TOOLS_BY_ID[id];
          return `<button data-pick="${id}" class="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-indigo-500 hover:bg-indigo-50/60 dark:hover:bg-indigo-950/50 text-left transition flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100"><span>${t.icon}</span><span class="truncate">${t.name}</span></button>`;
        })
        .join("");
      dropActions.querySelectorAll("[data-pick]").forEach((b) => {
        b.onclick = () => {
          dropPicker.classList.add("hidden");
          dropPicker.classList.remove("flex");
          openToolModal(b.dataset.pick);
          // Auto-inject dropped file into the opened tool's file input!
          setTimeout(() => {
            const modalInput = document.querySelector("#modal-body input[type='file']");
            if (modalInput) {
              const dt = new DataTransfer();
              dt.items.add(file);
              modalInput.files = dt.files;
              modalInput.dispatchEvent(new Event("change", { bubbles: true }));
            }
          }, 80);
        };
      });
      dropPicker.classList.remove("hidden");
      dropPicker.classList.add("flex");
    }

    if (dropClose) dropClose.onclick = () => { dropPicker.classList.add("hidden"); dropPicker.classList.remove("flex"); };
    window.addEventListener("dragenter", (e) => {
      if (document.getElementById("tool-modal")?.classList.contains("flex")) return;
      if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) {
        dragDepth++;
        dropOverlay?.classList.remove("hidden");
        dropOverlay?.classList.add("flex");
      }
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        dropOverlay?.classList.add("hidden");
        dropOverlay?.classList.remove("flex");
      }
    });
    window.addEventListener("dragover", (e) => {
      if (!document.getElementById("tool-modal")?.classList.contains("flex")) e.preventDefault();
    });
    window.addEventListener("drop", (e) => {
      if (document.getElementById("tool-modal")?.classList.contains("flex")) return;
      e.preventDefault();
      dragDepth = 0;
      dropOverlay?.classList.add("hidden");
      dropOverlay?.classList.remove("flex");
      const f = e.dataTransfer?.files?.[0];
      if (f) openDropPicker(f);
    });

    // 4. PWA Service Worker & Install Button
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    let deferredInstall = null;
    const installBtn = document.getElementById("pwa-install-btn");
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstall = e;
      installBtn?.classList.remove("hidden");
    });
    if (installBtn) {
      installBtn.onclick = async () => {
        if (!deferredInstall) return;
        deferredInstall.prompt();
        await deferredInstall.userChoice;
        deferredInstall = null;
        installBtn.classList.add("hidden");
      };
    }

    // 5. User Accounts & SaaS Plan Modal
    const USER_TOK_KEY = "rimx_user_token";
    const accBtn = document.getElementById("user-account-btn");
    const accModal = document.getElementById("account-modal");
    const accClose = document.getElementById("account-close");
    const accGuest = document.getElementById("account-guest");
    const accSigned = document.getElementById("account-signed-in");
    const accTabLogin = document.getElementById("acc-tab-login");
    const accTabReg = document.getElementById("acc-tab-reg");
    const accName = document.getElementById("acc-name");
    const accForm = document.getElementById("acc-form");
    const accSubmit = document.getElementById("acc-submit");
    let isRegMode = false;

    function applyUserUI(u) {
      currentUser = u;
      accBtn.textContent = `👤 ${u.name.split(" ")[0]} (${u.plan.toUpperCase()})`;
      accGuest.classList.add("hidden");
      accSigned.classList.remove("hidden");
      document.getElementById("acc-user-name").textContent = u.name;
      document.getElementById("acc-user-email").textContent = u.email;
      document.getElementById("acc-user-plan").textContent = `${u.plan} plan`;
      document.getElementById("acc-user-quota").textContent = u.daily_limit
        ? `${u.daily_used} / ${u.daily_limit} tasks today`
        : `${u.daily_used} tasks today (Unlimited)`;

      const expEl = document.getElementById("acc-user-expiry");
      if (expEl) {
        if (u.plan === "free") expEl.textContent = "";
        else if (!u.plan_expires_at) expEl.textContent = "∞ Lifetime";
        else {
          const days = Math.max(0, Math.ceil((new Date(u.plan_expires_at).getTime() - Date.now()) / 86400000));
          expEl.textContent = `⏳ ${days}d left`;
        }
      }
      const bar = document.getElementById("acc-quota-bar");
      if (bar) {
        const pct = u.daily_limit ? Math.min(100, Math.round((u.daily_used / u.daily_limit) * 100)) : 100;
        bar.style.width = `${pct}%`;
      }
      const upgBox = document.getElementById("acc-upgrade-box");
      if (upgBox) upgBox.classList.toggle("hidden", u.plan !== "free");

      // Populate Referral Link & count + hide ads for Pro users
      const refUrlEl = document.getElementById("acc-ref-url");
      const refCntEl = document.getElementById("acc-ref-count");
      if (refUrlEl && u.referral_code) {
        refUrlEl.value = `${window.location.origin}/?ref=${u.referral_code}`;
      }
      if (refCntEl) refCntEl.textContent = String(u.referral_count || 0);
      if (u.plan === "pro" || u.plan === "enterprise") {
        document.getElementById("rimx-ad-banner")?.classList.add("hidden");
      }

      // Populate Last Login, Edit Name, Login Alert toggle & 2FA status
      const llEl = document.getElementById("acc-last-login");
      if (llEl) {
        llEl.textContent = u.last_login_at
          ? `Last sign-in: ${new Date(u.last_login_at).toLocaleString()}${u.last_login_ip ? ` (${u.last_login_ip})` : ""}`
          : "";
      }
      const editNameEl = document.getElementById("acc-edit-name");
      if (editNameEl) editNameEl.value = u.name || "";
      const alertEl = document.getElementById("acc-alert-toggle");
      if (alertEl) alertEl.checked = u.login_alert_enabled !== false;
      const tfaBadge = document.getElementById("acc-2fa-badge");
      const tfaStart = document.getElementById("acc-2fa-start");
      const tfaDisBox = document.getElementById("acc-2fa-disable-box");
      if (tfaBadge) {
        tfaBadge.textContent = u.totp_enabled ? "ON ✓" : "OFF";
        tfaBadge.className = u.totp_enabled
          ? "px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-700 text-[10px] font-bold"
          : "px-2 py-0.5 rounded-full bg-slate-200 text-slate-600 text-[10px] font-bold";
      }
      tfaStart?.classList.toggle("hidden", !!u.totp_enabled);
      tfaDisBox?.classList.toggle("hidden", !u.totp_enabled);
    }
    window._rimxApplyUserUI = applyUserUI;

    const getUserTok = () => localStorage.getItem(USER_TOK_KEY) || sessionStorage.getItem(USER_TOK_KEY) || "";
    const saveUserTok = (tok, remember = true) => {
      localStorage.removeItem(USER_TOK_KEY);
      sessionStorage.removeItem(USER_TOK_KEY);
      (remember ? localStorage : sessionStorage).setItem(USER_TOK_KEY, tok);
    };
    const clearUserTok = () => {
      localStorage.removeItem(USER_TOK_KEY);
      sessionStorage.removeItem(USER_TOK_KEY);
    };

    async function refreshUserBadge() {
      const tok = getUserTok();
      if (!tok || !accBtn) return;
      try {
        const res = await fetch(apiUrl("/api/auth/me"), { headers: { Authorization: `Bearer ${tok}` } });
        if (!res.ok) throw new Error();
        const u = await res.json();
        applyUserUI(u);
      } catch {
        currentUser = null;
        clearUserTok();
        accBtn.textContent = "👤 Account";
        accGuest.classList.remove("hidden");
        accSigned.classList.add("hidden");
      }
    }
    refreshUserBadge();

    if (accBtn && accModal) {
      accBtn.onclick = () => { accModal.classList.remove("hidden"); accModal.classList.add("flex"); };
      accClose.onclick = () => { accModal.classList.add("hidden"); accModal.classList.remove("flex"); };
      const accPassEl = document.getElementById("acc-pass");
      const accStrengthBox = document.getElementById("acc-pass-strength");
      const accPassBar = document.getElementById("acc-pass-bar");
      const accPassHint = document.getElementById("acc-pass-hint");
      const updatePassStrength = () => {
        if (!accStrengthBox || !accPassEl) return;
        if (!isRegMode) { accStrengthBox.classList.add("hidden"); return; }
        accStrengthBox.classList.remove("hidden");
        const v = accPassEl.value || "";
        let score = 0;
        if (v.length >= 8) score++;
        if (/[A-Za-z]/.test(v) && /\d/.test(v)) score++;
        if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score++;
        if (/[^A-Za-z0-9]/.test(v) || v.length >= 12) score++;
        const levels = [
          { w: "10%", c: "#ef4444", t: "Weak — use 8+ chars with a letter & number" },
          { w: "35%", c: "#f97316", t: "Weak — add a letter & number (min 8 chars)" },
          { w: "65%", c: "#eab308", t: "Medium — add uppercase or symbol to strengthen" },
          { w: "85%", c: "#22c55e", t: "Strong password" },
          { w: "100%", c: "#10b981", t: "Very strong password ✓" },
        ];
        const lv = levels[Math.min(score, levels.length - 1)];
        if (accPassBar) { accPassBar.style.width = v ? lv.w : "0%"; accPassBar.style.backgroundColor = lv.c; }
        if (accPassHint) { accPassHint.textContent = v ? lv.t : "Use 8+ chars with a letter & number"; accPassHint.style.color = v ? lv.c : ""; }
      };
      accPassEl?.addEventListener("input", updatePassStrength);

      const accForgotWrap = document.getElementById("acc-forgot-wrap");
      const accOtpBox = document.getElementById("acc-otp-box");
      const accResetBox = document.getElementById("acc-reset-box");
      const accOtpLoginBox = document.getElementById("acc-otplogin-box");
      const accPassConfirm = document.getElementById("acc-pass-confirm");
      const accRememberWrap = document.getElementById("acc-remember-wrap");
      const accTermsWrap = document.getElementById("acc-terms-wrap");
      const acc2faInput = document.getElementById("acc-2fa-code");
      let pendingVerifyEmail = "";
      let turnstileToken = "";

      document.getElementById("acc-pass-eye")?.addEventListener("click", () => {
        if (!accPassEl) return;
        const show = accPassEl.type === "password";
        accPassEl.type = show ? "text" : "password";
        if (accPassConfirm) accPassConfirm.type = show ? "text" : "password";
      });

      const showAuthPane = (pane) => {
        accForm.classList.toggle("hidden", pane !== "form");
        accOtpBox?.classList.toggle("hidden", pane !== "otp");
        accResetBox?.classList.toggle("hidden", pane !== "reset");
        accOtpLoginBox?.classList.toggle("hidden", pane !== "otplogin");
      };

      accTabLogin.onclick = () => {
        isRegMode = false;
        showAuthPane("form");
        accName.classList.add("hidden");
        accName.required = false;
        accPassConfirm?.classList.add("hidden");
        if (accPassConfirm) accPassConfirm.required = false;
        accRememberWrap?.classList.remove("hidden");
        accTermsWrap?.classList.add("hidden");
        acc2faInput?.classList.add("hidden");
        accSubmit.textContent = "Sign In";
        accForgotWrap?.classList.remove("hidden");
        accTabLogin.className = "flex-1 py-1.5 rounded-lg bg-indigo-600 text-white";
        accTabReg.className = "flex-1 py-1.5 rounded-lg bg-slate-100 text-slate-700";
        updatePassStrength();
      };
      accTabReg.onclick = () => {
        isRegMode = true;
        showAuthPane("form");
        accName.classList.remove("hidden");
        accName.required = true;
        accPassConfirm?.classList.remove("hidden");
        if (accPassConfirm) accPassConfirm.required = true;
        accRememberWrap?.classList.add("hidden");
        accTermsWrap?.classList.remove("hidden");
        acc2faInput?.classList.add("hidden");
        accSubmit.textContent = "Create Free Account";
        accForgotWrap?.classList.add("hidden");
        accTabReg.className = "flex-1 py-1.5 rounded-lg bg-indigo-600 text-white";
        accTabLogin.className = "flex-1 py-1.5 rounded-lg bg-slate-100 text-slate-700";
        updatePassStrength();
      };
      // Capture ?ref= referral code from URL
      const urlRef = new URLSearchParams(window.location.search).get("ref");
      if (urlRef) {
        try { localStorage.setItem("rimx_pending_ref", urlRef.trim().toUpperCase()); } catch {}
      }

      // Initialize Google Sign-In (GIS), Email OTP Login & Cloudflare Turnstile if enabled
      (async function initAuthProviders() {
        try {
          const r = await fetch(apiUrl("/api/auth/providers"));
          if (!r.ok) return;
          const prov = await r.json();

          if (prov.otp_login_enabled) {
            document.getElementById("acc-otplogin-link")?.classList.remove("hidden");
          }

          if (prov.turnstile_enabled && prov.turnstile_site_key) {
            const tsSlot = document.getElementById("acc-turnstile-slot");
            if (tsSlot) {
              tsSlot.classList.remove("hidden");
              const renderTs = () => {
                if (!window.turnstile) return;
                tsSlot.innerHTML = "";
                window.turnstile.render(tsSlot, {
                  sitekey: prov.turnstile_site_key,
                  callback: (tok) => { turnstileToken = tok; },
                  "expired-callback": () => { turnstileToken = ""; },
                });
              };
              if (window.turnstile) renderTs();
              else {
                const s = document.createElement("script");
                s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
                s.async = true;
                s.onload = renderTs;
                document.head.appendChild(s);
              }
            }
          }

          if (!prov.google_enabled || !prov.google_client_id) return;
          const wrap = document.getElementById("acc-google-wrap");
          const slot = document.getElementById("acc-google-btn-slot");
          if (!wrap || !slot) return;
          wrap.classList.remove("hidden");

          const ensureGoogleGsi = () => {
            if (ensureGoogleGsi._done) return;
            ensureGoogleGsi._done = true;
            const renderGis = () => {
              if (!window.google?.accounts?.id) return;
              window.google.accounts.id.initialize({
                client_id: prov.google_client_id,
                callback: async (resp) => {
                  try {
                    const pendingRef = (() => { try { return localStorage.getItem("rimx_pending_ref") || ""; } catch { return ""; } })();
                    const res = await fetch(apiUrl("/api/auth/google"), {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ credential: resp.credential, ref: pendingRef || undefined }),
                    });
                    const data = await res.json();
                    if (!res.ok) throw new Error(data.detail || "Google sign-in failed");
                    saveUserTok(data.access_token, true);
                    await refreshUserBadge();
                    window.PDFSuiteUtils.showToast(`Welcome, ${data.user.name}!`, "success");
                  } catch (err) {
                    window.PDFSuiteUtils.showToast(err.message, "error");
                  }
                },
              });
              slot.innerHTML = "";
              window.google.accounts.id.renderButton(slot, {
                theme: document.documentElement.classList.contains("dark") ? "filled_black" : "outline",
                size: "large",
                shape: "pill",
                text: "continue_with",
                width: 320,
              });
            };
            if (window.google?.accounts?.id) {
              renderGis();
            } else {
              const sc = document.createElement("script");
              sc.src = "https://accounts.google.com/gsi/client";
              sc.async = true;
              sc.defer = true;
              sc.onload = renderGis;
              document.head.appendChild(sc);
            }
          };
          accBtn?.addEventListener("click", ensureGoogleGsi, { once: true });
        } catch {}
      })();

      accForm.onsubmit = async (e) => {
        e.preventDefault();
        try {
          if (isRegMode) {
            if (accPassConfirm && accPassConfirm.value !== document.getElementById("acc-pass").value) {
              throw new Error("Passwords do not match.");
            }
            const termsChk = document.getElementById("acc-terms");
            if (termsChk && !termsChk.checked) {
              throw new Error("Please agree to the Terms of Service & Privacy Policy.");
            }
          }
          const rememberMe = document.getElementById("acc-remember")?.checked !== false;
          const ep = isRegMode ? "/api/auth/register" : "/api/auth/login";
          const pendingRef = (() => { try { return localStorage.getItem("rimx_pending_ref") || ""; } catch { return ""; } })();
          const payload = isRegMode
            ? {
                name: accName.value.trim(),
                email: document.getElementById("acc-email").value.trim(),
                password: document.getElementById("acc-pass").value,
                ref: pendingRef || undefined,
                website: document.getElementById("acc-hp")?.value || "",
                turnstile_token: turnstileToken || undefined,
              }
            : {
                email: document.getElementById("acc-email").value.trim(),
                password: document.getElementById("acc-pass").value,
                totp_code: (acc2faInput?.value || "").trim() || undefined,
                remember_me: rememberMe,
                turnstile_token: turnstileToken || undefined,
              };
          const res = await fetch(apiUrl(ep), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (!res.ok) {
            if (res.status === 403 && String(data.detail || "").includes("EMAIL_NOT_VERIFIED")) {
              pendingVerifyEmail = document.getElementById("acc-email").value.trim().toLowerCase();
              const lbl = document.getElementById("acc-otp-email-label");
              if (lbl) lbl.textContent = pendingVerifyEmail;
              showAuthPane("otp");
            }
            throw new Error(String(data.detail || "Auth failed").replace("EMAIL_NOT_VERIFIED: ", ""));
          }
          if (data.requires_2fa) {
            acc2faInput?.classList.remove("hidden");
            acc2faInput?.focus();
            window.PDFSuiteUtils.showToast(data.message || "Enter your 6-digit Authenticator App code.", "info");
            return;
          }
          if (data.requires_verification) {
            pendingVerifyEmail = data.email || document.getElementById("acc-email").value.trim().toLowerCase();
            const lbl = document.getElementById("acc-otp-email-label");
            if (lbl) lbl.textContent = pendingVerifyEmail;
            showAuthPane("otp");
            window.PDFSuiteUtils.showToast(data.message || "Verification code sent to your email!", "success");
            return;
          }
          if (acc2faInput) { acc2faInput.value = ""; acc2faInput.classList.add("hidden"); }
          saveUserTok(data.access_token, rememberMe);
          await refreshUserBadge();
          window.PDFSuiteUtils.showToast(`Welcome, ${data.user.name}!`, "success");
        } catch (err) {
          window.PDFSuiteUtils.showToast(err.message, "error");
        }
      };

      // Passwordless Email OTP Login handlers
      document.getElementById("acc-otplogin-link")?.addEventListener("click", () => {
        const em = document.getElementById("acc-email")?.value?.trim() || "";
        const lEm = document.getElementById("acc-lotp-email");
        if (lEm && em) lEm.value = em;
        showAuthPane("otplogin");
      });
      document.getElementById("acc-lotp-back")?.addEventListener("click", () => showAuthPane("form"));
      document.getElementById("acc-lotp-send")?.addEventListener("click", async () => {
        const email = (document.getElementById("acc-lotp-email")?.value || "").trim();
        if (!email) { window.PDFSuiteUtils.showToast("Enter your email address.", "warning"); return; }
        try {
          const res = await fetch(apiUrl("/api/auth/login-otp/request"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Could not send login code");
          document.getElementById("acc-lotp-step2")?.classList.remove("hidden");
          window.PDFSuiteUtils.showToast(data.message || "Login code sent!", "success");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });
      document.getElementById("acc-lotp-verify")?.addEventListener("click", async () => {
        const email = (document.getElementById("acc-lotp-email")?.value || "").trim();
        const otp = (document.getElementById("acc-lotp-code")?.value || "").trim();
        try {
          const res = await fetch(apiUrl("/api/auth/login-otp/verify"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, otp, remember_me: true }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Invalid login code");
          saveUserTok(data.access_token, true);
          document.getElementById("acc-lotp-code").value = "";
          showAuthPane("form");
          await refreshUserBadge();
          window.PDFSuiteUtils.showToast(`Welcome back, ${data.user.name}!`, "success");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      // Email OTP Verification handlers
      document.getElementById("acc-otp-back")?.addEventListener("click", () => showAuthPane("form"));
      document.getElementById("acc-otp-verify")?.addEventListener("click", async () => {
        const otp = (document.getElementById("acc-otp-code")?.value || "").trim();
        if (!pendingVerifyEmail || otp.length < 6) {
          window.PDFSuiteUtils.showToast("Please enter the 6-digit code.", "warning");
          return;
        }
        try {
          const res = await fetch(apiUrl("/api/auth/verify-email"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: pendingVerifyEmail, otp }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Verification failed");
          localStorage.setItem(USER_TOK_KEY, data.access_token);
          document.getElementById("acc-otp-code").value = "";
          showAuthPane("form");
          await refreshUserBadge();
          window.PDFSuiteUtils.showToast(data.message || "Email verified!", "success");
        } catch (err) {
          window.PDFSuiteUtils.showToast(err.message, "error");
        }
      });
      document.getElementById("acc-otp-resend")?.addEventListener("click", async () => {
        if (!pendingVerifyEmail) return;
        try {
          const res = await fetch(apiUrl("/api/auth/resend-otp"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: pendingVerifyEmail }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Could not resend code");
          window.PDFSuiteUtils.showToast(data.message || "New code sent!", "success");
        } catch (err) {
          window.PDFSuiteUtils.showToast(err.message, "error");
        }
      });

      // Forgot Password & OTP Reset handlers
      document.getElementById("acc-forgot-link")?.addEventListener("click", () => {
        const em = document.getElementById("acc-email")?.value?.trim() || "";
        const rEm = document.getElementById("acc-reset-email");
        if (rEm && em) rEm.value = em;
        showAuthPane("reset");
      });
      document.getElementById("acc-reset-back")?.addEventListener("click", () => showAuthPane("form"));
      document.getElementById("acc-reset-send")?.addEventListener("click", async () => {
        const email = (document.getElementById("acc-reset-email")?.value || "").trim();
        if (!email) { window.PDFSuiteUtils.showToast("Enter your email address.", "warning"); return; }
        try {
          const res = await fetch(apiUrl("/api/auth/forgot-password"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Failed to send reset code");
          document.getElementById("acc-reset-step2")?.classList.remove("hidden");
          window.PDFSuiteUtils.showToast(data.message || "Reset code sent!", "success");
        } catch (err) {
          window.PDFSuiteUtils.showToast(err.message, "error");
        }
      });
      document.getElementById("acc-reset-submit")?.addEventListener("click", async () => {
        const email = (document.getElementById("acc-reset-email")?.value || "").trim();
        const otp = (document.getElementById("acc-reset-otp")?.value || "").trim();
        const new_password = document.getElementById("acc-reset-newpass")?.value || "";
        try {
          const res = await fetch(apiUrl("/api/auth/reset-password"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, otp, new_password }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Reset failed");
          document.getElementById("acc-reset-otp").value = "";
          document.getElementById("acc-reset-newpass").value = "";
          document.getElementById("acc-reset-step2")?.classList.add("hidden");
          showAuthPane("form");
          window.PDFSuiteUtils.showToast(data.message || "Password reset! Please sign in.", "success");
        } catch (err) {
          window.PDFSuiteUtils.showToast(err.message, "error");
        }
      });
      // Profile Update, Login Alert Toggle, 2FA Setup/Disable, Logout All & Delete Account
      document.getElementById("acc-save-profile")?.addEventListener("click", async () => {
        const tok = getUserTok();
        if (!tok) return;
        try {
          const res = await fetch(apiUrl("/api/auth/profile"), {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
            body: JSON.stringify({
              name: (document.getElementById("acc-edit-name")?.value || "").trim(),
              login_alert_enabled: !!document.getElementById("acc-alert-toggle")?.checked,
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Profile update failed");
          if (data.user) applyUserUI(data.user);
          window.PDFSuiteUtils.showToast(data.message || "Profile saved!", "success");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      document.getElementById("acc-alert-toggle")?.addEventListener("change", async (e) => {
        const tok = getUserTok();
        if (!tok) return;
        try {
          await fetch(apiUrl("/api/auth/profile"), {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
            body: JSON.stringify({ login_alert_enabled: !!e.target.checked }),
          });
          window.PDFSuiteUtils.showToast(e.target.checked ? "Login security alerts ON" : "Login security alerts OFF", "info");
        } catch {}
      });

      document.getElementById("acc-2fa-start")?.addEventListener("click", async () => {
        const tok = getUserTok();
        if (!tok) return;
        try {
          const res = await fetch(apiUrl("/api/auth/2fa/setup"), {
            method: "POST",
            headers: { Authorization: `Bearer ${tok}` },
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "2FA setup failed");
          const qrImg = document.getElementById("acc-2fa-qr");
          if (qrImg) qrImg.src = data.qr_data_url || "";
          const secEl = document.getElementById("acc-2fa-secret");
          if (secEl) secEl.textContent = data.secret || "";
          document.getElementById("acc-2fa-setup-box")?.classList.remove("hidden");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      document.getElementById("acc-2fa-confirm-btn")?.addEventListener("click", async () => {
        const tok = getUserTok();
        const code = (document.getElementById("acc-2fa-confirm-code")?.value || "").trim();
        if (!tok || code.length < 6) { window.PDFSuiteUtils.showToast("Enter the 6-digit code from Authenticator app.", "warning"); return; }
        try {
          const res = await fetch(apiUrl("/api/auth/2fa/enable"), {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
            body: JSON.stringify({ code }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Invalid 2FA code");
          document.getElementById("acc-2fa-setup-box")?.classList.add("hidden");
          document.getElementById("acc-2fa-confirm-code").value = "";
          await refreshUserBadge();
          window.PDFSuiteUtils.showToast(data.message || "2FA Enabled!", "success");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      document.getElementById("acc-2fa-disable-btn")?.addEventListener("click", async () => {
        const tok = getUserTok();
        const password = document.getElementById("acc-2fa-dis-pass")?.value || "";
        if (!tok || !password) { window.PDFSuiteUtils.showToast("Enter your password to disable 2FA.", "warning"); return; }
        try {
          const res = await fetch(apiUrl("/api/auth/2fa/disable"), {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
            body: JSON.stringify({ password }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Could not disable 2FA");
          document.getElementById("acc-2fa-dis-pass").value = "";
          await refreshUserBadge();
          window.PDFSuiteUtils.showToast(data.message || "2FA Disabled", "info");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      document.getElementById("acc-logout-all")?.addEventListener("click", async () => {
        const tok = getUserTok();
        if (!tok || !confirm("Log out from ALL devices including this browser?")) return;
        try {
          await fetch(apiUrl("/api/auth/logout-all"), { method: "POST", headers: { Authorization: `Bearer ${tok}` } });
          currentUser = null;
          clearUserTok();
          accBtn.textContent = "👤 Account";
          accGuest.classList.remove("hidden");
          accSigned.classList.add("hidden");
          window.PDFSuiteUtils.showToast("Logged out from all devices!", "success");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      document.getElementById("acc-delete-btn")?.addEventListener("click", async () => {
        const tok = getUserTok();
        if (!tok) return;
        const ans = prompt('⚠️ Permanently delete your account?\nType "DELETE" (or your password) to confirm:');
        if (!ans) return;
        try {
          const res = await fetch(apiUrl("/api/auth/delete-account"), {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
            body: JSON.stringify({ password: ans, confirm_text: ans }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Could not delete account");
          currentUser = null;
          clearUserTok();
          accBtn.textContent = "👤 Account";
          accGuest.classList.remove("hidden");
          accSigned.classList.add("hidden");
          window.PDFSuiteUtils.showToast(data.message || "Account deleted.", "info");
        } catch (err) { window.PDFSuiteUtils.showToast(err.message, "error"); }
      });

      const chpwForm = document.getElementById("acc-chpw-form");
      if (chpwForm) {
        chpwForm.onsubmit = async (e) => {
          e.preventDefault();
          const tok = getUserTok();
          if (!tok) return;
          try {
            const res = await fetch(apiUrl("/api/auth/change-password"), {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
              body: JSON.stringify({
                current_password: document.getElementById("acc-old-pass").value,
                new_password: document.getElementById("acc-new-pass").value,
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Password update failed");
            if (data.access_token) saveUserTok(data.access_token, !!localStorage.getItem(USER_TOK_KEY));
            chpwForm.reset();
            window.PDFSuiteUtils.showToast(data.message || "Password updated!", "success");
          } catch (err) {
            window.PDFSuiteUtils.showToast(err.message, "error");
          }
        };
      }

      document.getElementById("acc-logout").onclick = () => {
        currentUser = null;
        clearUserTok();
        accBtn.textContent = "👤 Account";
        accGuest.classList.remove("hidden");
        accSigned.classList.add("hidden");
        window.PDFSuiteUtils.showToast("Signed out", "info");
      };
      const copyRefBtn = document.getElementById("acc-copy-ref");
      if (copyRefBtn) {
        copyRefBtn.onclick = () => {
          const val = document.getElementById("acc-ref-url")?.value;
          if (val) {
            navigator.clipboard?.writeText(val);
            window.PDFSuiteUtils.showToast("Referral link copied! Share to earn Pro days.", "success");
          }
        };
      }
      const redeemBtn = document.getElementById("acc-redeem-btn");
      if (redeemBtn) {
        redeemBtn.onclick = async () => {
          const code = document.getElementById("acc-promo-code")?.value?.trim().toUpperCase();
          const tok = localStorage.getItem(USER_TOK_KEY);
          if (!code || !tok) return;
          try {
            const res = await fetch(apiUrl("/api/auth/redeem-promo"), {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
              body: JSON.stringify({ code }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Invalid promo code");
            document.getElementById("acc-promo-code").value = "";
            if (data.user) applyUserUI(data.user);
            window.PDFSuiteUtils.showToast(data.message || "Promo code redeemed!", "success");
          } catch (err) {
            window.PDFSuiteUtils.showToast(err.message, "error");
          }
        };
      }

      // Offer Popup & Feedback / Bug Report Modal handlers
      document.getElementById("rimx-offer-close")?.addEventListener("click", () => {
        const pm = document.getElementById("rimx-offer-modal");
        pm?.classList.add("hidden");
        pm?.classList.remove("flex");
      });
      const fbModal = document.getElementById("rimx-fb-modal");
      document.getElementById("rimx-fb-trigger")?.addEventListener("click", () => {
        fbModal?.classList.remove("hidden");
        fbModal?.classList.add("flex");
      });
      document.getElementById("rimx-fb-close")?.addEventListener("click", () => {
        fbModal?.classList.add("hidden");
        fbModal?.classList.remove("flex");
      });
      document.getElementById("rimx-fb-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const res = await fetch(apiUrl("/api/feedback"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: document.getElementById("fb-name").value.trim() || currentUser?.name || "Anonymous",
              email: document.getElementById("fb-email").value.trim() || currentUser?.email || "",
              category: document.getElementById("fb-cat").value,
              message: document.getElementById("fb-msg").value.trim(),
            }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Failed");
          e.target.reset();
          fbModal?.classList.add("hidden");
          fbModal?.classList.remove("flex");
          window.PDFSuiteUtils.showToast(data.message || "Feedback sent!", "success");
        } catch (err) {
          window.PDFSuiteUtils.showToast(err.message, "error");
        }
      });

      const upgForm = document.getElementById("acc-upgrade-form");
      if (upgForm) {
        upgForm.onsubmit = async (e) => {
          e.preventDefault();
          const tok = localStorage.getItem(USER_TOK_KEY);
          if (!tok) return;
          try {
            const res = await fetch(apiUrl("/api/auth/upgrade-request"), {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Authorization: `Bearer ${tok}`,
              },
              body: JSON.stringify({
                requested_plan: "pro",
                payment_method: document.getElementById("acc-pay-method").value,
                tx_id: document.getElementById("acc-tx-id").value.trim(),
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.detail || "Request failed");
            upgForm.reset();
            window.PDFSuiteUtils.showToast(data.message || "Upgrade request submitted!", "success");
          } catch (err) {
            window.PDFSuiteUtils.showToast(err.message, "error");
          }
        };
      }
    }

    const allToolsBtn = document.getElementById("all-tools-btn");
    const megaBackdrop = document.getElementById("mega-menu-backdrop");
    const megaClose = document.getElementById("mega-menu-close");
    if (allToolsBtn && megaBackdrop) {
      allToolsBtn.onclick = () => {
        if (megaBackdrop.classList.contains("hidden")) openMegaMenu();
        else closeMegaMenu();
      };
      megaClose.onclick = closeMegaMenu;
      megaBackdrop.addEventListener("click", (e) => {
        if (e.target === megaBackdrop) closeMegaMenu();
      });
    }

    const searchInput = document.getElementById("tool-search");
    searchInput.addEventListener("input", (e) => renderSections(e.target.value));

    document.querySelectorAll("[data-open-tool]").forEach((el) => {
      el.onclick = (e) => {
        e.preventDefault();
        closeMegaMenu();
        openToolModal(el.dataset.openTool);
      };
    });

    document.getElementById("modal-close").onclick = closeToolModal;
    document.getElementById("tool-modal").addEventListener("click", (e) => {
      if (e.target.id === "tool-modal") closeToolModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeToolModal();
        closeMegaMenu();
        closeCmdk();
        const am = document.getElementById("account-modal");
        if (am) { am.classList.add("hidden"); am.classList.remove("flex"); }
      }
    });
  });
})();
