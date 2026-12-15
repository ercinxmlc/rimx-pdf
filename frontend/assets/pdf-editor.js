/**
 * RimX Online PDF Editor (PDF.js + Fabric.js + pdf-lib).
 * Features:
 * - True click-to-edit existing PDF text (extracts text spans via PDF.js getTextContent,
 *   shows hover outlines in Text mode, auto-samples background color to mask original
 *   text seamlessly, and opens an inline Fabric IText with matching font size & bold weight).
 * - Click anywhere on empty space in Text mode to insert new text right at the cursor.
 * - Interactive Visual Crop System (per-page or apply-to-all-pages with live shaded preview).
 * - Find & Replace across all pages.
 * - Sticky top toolbar: Text, Crop, Links (real clickable PDF URI annotations), Forms, Images,
 *   Sign, Whiteout, Annotate, Shapes, Find & Replace, Select, Undo, Delete, Font/Bold/Size/Color.
 * - Keyboard shortcuts: Delete/Backspace (delete selected), Ctrl+Z (undo), Esc (cancel crop).
 * - Continuous vertical multi-page view with per-page controls (Crop, Delete, Zoom, Rotate, Insert).
 * - Sticky bottom "Apply changes ›" bar exporting the final edited/cropped PDF locally.
 */
(function () {
  const { downloadBlob, showToast, logClientEvent } = window.PDFSuiteUtils;

  const FABRIC_PROPS = ["linkUrl", "isMask", "isWhiteout", "maskSpanKey"];

  function mountEditorTool(root) {
    let pdfFile = null;
    let pdfBytes = null;
    let pdfJsDoc = null;
    let zoomScale = 1.25;
    let activePageId = null;
    let activeTool = "text"; // Defaults to Text mode so clicking existing text edits immediately
    let croppingPageId = null;
    let recolorConfig = null; // null or { mode, targetColor, sourceColor, tolerance }
    let pendingReplaceTarget = null; // { pageObj, box, hitDiv } when replacing an existing PDF image
    let pageSeq = 0;

    // Each entry: { id, sourcePageIndex, rotation, deleted, width, height, fabricCanvas, pdfCanvas,
    //               stageEl, shadeLayerEl, cropBadgeEl, textSpans, editedSpanKeys, crop, savedJson, savedScale, undoStack }
    let pages = [];

    root.innerHTML = `
      <div id="ed-root-shell" class="flex flex-col h-full min-h-[78vh] bg-[#e5e7eb]">
        <!-- Drop Zone -->
        <div id="ed-drop-wrap" class="p-8 bg-white flex-1 flex items-center justify-center">
          <div id="ed-drop" class="w-full max-w-xl border-2 border-dashed border-indigo-400 bg-indigo-50/50 rounded-2xl p-12 text-center cursor-pointer hover:bg-indigo-50 transition">
            <input id="ed-input" type="file" accept="application/pdf" class="hidden" />
            <div class="text-4xl mb-3">📄</div>
            <p class="font-bold text-lg text-slate-800">Upload PDF file to edit, crop, fill &amp; sign</p>
            <p class="text-xs text-slate-500 mt-1.5">Click any existing text to edit it • Interactive Visual Crop • Images, Signatures, Links, Forms, Whiteout &amp; Shapes</p>
            <span class="inline-block mt-5 px-5 py-2.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-sm font-semibold shadow-sm">Choose PDF file</span>
          </div>
        </div>

        <input id="ed-img-picker" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" />

        <!-- Full RimX Editor Workspace -->
        <div id="ed-workspace" class="hidden flex-1 flex flex-col min-h-0">
          <!-- Top Sticky Toolbar -->
          <div id="ed-toolbar" class="bg-[#e9ecef] border-b border-slate-300 px-3 py-2 flex flex-wrap items-center justify-center gap-1.5 select-none z-20">
            <button data-act="text" class="ed-tool-btn px-2.5 py-1.5 rounded bg-sky-600 text-white border border-sky-700 text-xs font-semibold flex items-center gap-1">
              <span>Tᴀ</span> Text
            </button>
            <button data-act="crop" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-indigo-50 border border-slate-300 text-xs font-semibold text-indigo-700 flex items-center gap-1" title="Crop page visually">
              <span>✂️</span> Crop
            </button>
            <button data-act="recolor" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-fuchsia-50 border border-slate-300 text-xs font-semibold text-fuchsia-700 flex items-center gap-1" title="Change PDF theme / colors live">
              <span>🎨</span> Color
            </button>
            <button data-act="link" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700 flex items-center gap-1">
              <span>🔗</span> Links
            </button>

            <!-- Forms Dropdown -->
            <div class="relative ed-dd">
              <button type="button" class="ed-dd-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700">
                Forms ▾
              </button>
              <div class="ed-dd-menu hidden absolute left-0 mt-1 w-40 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-30 text-xs">
                <button data-act="form_text" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">▭ Text Field</button>
                <button data-act="form_check" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">✓ Checkmark</button>
                <button data-act="form_cross" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">✕ Cross</button>
                <button data-act="form_radio" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">● Radio Dot</button>
                <button data-act="form_date" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">📅 Today's Date</button>
              </div>
            </div>

            <!-- Images Dropdown (Add New + Replace Existing PDF Image) -->
            <div class="relative ed-dd">
              <button type="button" class="ed-dd-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700">
                🖼️ Images ▾
              </button>
              <div class="ed-dd-menu hidden absolute left-0 mt-1 w-48 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-30 text-xs">
                <button data-act="replace_image" class="w-full text-left px-3 py-1.5 hover:bg-emerald-50 font-semibold text-emerald-700">🔄 Replace Existing Image</button>
                <button data-act="image" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">➕ Add New Image</button>
              </div>
            </div>

            <!-- Sign Dropdown -->
            <div class="relative ed-dd">
              <button type="button" class="ed-dd-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700">
                ✍️ Sign ▾
              </button>
              <div class="ed-dd-menu hidden absolute left-0 mt-1 w-52 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-30 text-xs">
                <button data-act="sign_library" class="w-full text-left px-3 py-1.5 hover:bg-indigo-50 font-semibold text-indigo-700">💾 Saved Signature Library</button>
                <button data-act="sign_draw" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">✎ Draw on Page</button>
                <button data-act="sign_type" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">𝒯 Type Signature</button>
                <button data-act="image" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">🖼️ Upload Signature</button>
              </div>
            </div>

            <button data-act="whiteout" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-rose-50 border border-slate-300 text-xs font-semibold text-rose-700">
              🧹 Erase / Whiteout
            </button>

            <!-- Annotate Dropdown -->
            <div class="relative ed-dd">
              <button type="button" class="ed-dd-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700">
                🖍 Annotate ▾
              </button>
              <div class="ed-dd-menu hidden absolute left-0 mt-1 w-40 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-30 text-xs">
                <button data-act="highlight" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">🟨 Highlight</button>
                <button data-act="strikethrough" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">S̶ Strikethrough</button>
                <button data-act="draw" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">✎ Freehand Draw</button>
                <button data-act="redact" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">⬛ Blackout Redact</button>
              </div>
            </div>

            <!-- Shapes Dropdown -->
            <div class="relative ed-dd">
              <button type="button" class="ed-dd-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700">
                ◯ Shapes ▾
              </button>
              <div class="ed-dd-menu hidden absolute left-0 mt-1 w-36 bg-white border border-slate-200 rounded-lg shadow-lg py-1 z-30 text-xs">
                <button data-act="shape_rect" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">▭ Rectangle</button>
                <button data-act="shape_circle" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">◯ Circle / Oval</button>
                <button data-act="shape_line" class="w-full text-left px-3 py-1.5 hover:bg-slate-100">╱ Line</button>
              </div>
            </div>

            <button data-act="find_replace" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700">
              🔎 Find &amp; Replace
            </button>

            <button data-act="select" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-xs font-semibold text-slate-700">
              ↖ Select
            </button>
            <button data-act="undo" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-slate-100 border border-slate-300 text-xs font-semibold text-sky-700" title="Undo (Ctrl+Z)">
              ↩ Undo
            </button>
            <button data-act="delete_obj" class="ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-rose-50 border border-slate-300 text-xs font-semibold text-rose-600" title="Delete selected object (Del)">
              🗑 Del
            </button>

            <!-- Typography controls -->
            <div class="flex items-center gap-1 ml-1 pl-2 border-l border-slate-300">
              <select id="ed-fontfamily" title="Font Family" class="px-1.5 py-1 rounded border border-slate-300 text-xs bg-white max-w-[125px]">
                <option value="'Noto Sans Bengali', 'Hind Siliguri', sans-serif">Noto Bengali (বাংলা)</option>
                <option value="'Hind Siliguri', 'Noto Sans Bengali', sans-serif">Hind Siliguri (বাংলা)</option>
                <option value="'Tiro Bangla', Georgia, serif">Tiro Bangla (বাংলা)</option>
                <option value="Inter, Helvetica, Arial, sans-serif" selected>Inter / Sans</option>
                <option value="Poppins, sans-serif">Poppins</option>
                <option value="Roboto, Arial, sans-serif">Roboto</option>
                <option value="Helvetica, Arial, sans-serif">Helvetica</option>
                <option value="'Times New Roman', serif">Times New Roman</option>
                <option value="'Courier New', monospace">Courier</option>
                <option value="Georgia, serif">Georgia</option>
              </select>
              <button id="ed-bold" type="button" title="Toggle Bold" class="px-2 py-1 rounded border border-slate-300 bg-white text-xs font-extrabold hover:bg-slate-100">B</button>
              <input id="ed-color" type="color" value="#111827" title="Text / Stroke Color" class="w-7 h-7 rounded border border-slate-300 cursor-pointer bg-white" />
              <button data-act="eyedropper" type="button" title="Pick Exact Color from PDF (Eyedropper)" class="ed-tool-btn px-2 py-1 rounded border border-slate-300 bg-white hover:bg-amber-50 text-xs font-semibold text-amber-700">💉</button>
              <select id="ed-fontsize" title="Font Size" class="px-1.5 py-1 rounded border border-slate-300 text-xs bg-white">
                <option value="9">9</option>
                <option value="11">11</option>
                <option value="13" selected>13</option>
                <option value="16">16</option>
                <option value="20">20</option>
                <option value="26">26</option>
                <option value="34">34</option>
              </select>
            </div>
          </div>

          <!-- Helpful Hint Strip -->
          <div id="ed-hint-strip" class="bg-sky-50 border-b border-sky-200/80 px-4 py-1 text-center text-[11px] text-sky-800">
            <strong>Tip:</strong> In <strong>Text</strong> mode, click any text to edit (auto-matches Bangla/English font &amp; color) • Use <strong>🧹 Erase</strong> to drag-remove any dot/line/box • <strong>💉</strong> picks exact PDF color • <strong>Ctrl+D</strong> duplicates • <strong>Arrow keys</strong> nudge 1px.
          </div>

          <!-- Interactive Crop Action Bar (Visible while cropping) -->
          <div id="ed-crop-bar" class="hidden bg-indigo-600 text-white px-4 py-2 flex flex-wrap items-center justify-center gap-2 text-xs shadow-sm z-20">
            <span id="ed-crop-info" class="font-semibold">✂️ Drag or resize the dashed frame to select the area to keep</span>
            <div class="flex items-center gap-1.5">
              <button id="ed-crop-apply-one" type="button" class="px-3 py-1 rounded bg-white text-indigo-700 font-bold hover:bg-indigo-50 transition">✓ Apply to This Page</button>
              <button id="ed-crop-apply-all" type="button" class="px-3 py-1 rounded bg-indigo-800 text-white font-semibold hover:bg-indigo-900 border border-indigo-400/50 transition">✓ Apply to All Pages</button>
              <button id="ed-crop-reset" type="button" class="px-2.5 py-1 rounded bg-rose-500/90 text-white font-semibold hover:bg-rose-600 transition">↺ Reset</button>
              <button id="ed-crop-cancel" type="button" class="px-2.5 py-1 rounded bg-white/15 text-white font-semibold hover:bg-white/25 transition">✕ Cancel</button>
            </div>
          </div>

          <!-- Interactive Live PDF Color Changer Bar -->
          <div id="ed-recolor-bar" class="hidden bg-gradient-to-r from-indigo-700 via-violet-700 to-fuchsia-700 text-white px-4 py-2 flex flex-wrap items-center justify-center gap-2.5 text-xs shadow-sm z-20">
            <span class="font-bold">🎨 PDF Color:</span>
            <select id="ed-rc-mode" class="px-2 py-1 rounded bg-white text-slate-900 text-xs font-semibold border-0">
              <option value="brand_recolor" selected>✨ Smart Brand Swap</option>
              <option value="replace_color">🎯 Replace Specific Color</option>
              <option value="dark_mode">🌙 Dark Mode PDF</option>
              <option value="sepia">📜 Warm Sepia</option>
              <option value="grayscale">⬛ Grayscale / B&amp;W</option>
            </select>
            <div id="ed-rc-target-wrap" class="flex items-center gap-1.5">
              <button type="button" data-ed-swatch="#1d4ed8" title="Royal Blue" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#1d4ed8"></button>
              <button type="button" data-ed-swatch="#4f46e5" title="Indigo" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#4f46e5"></button>
              <button type="button" data-ed-swatch="#be123c" title="Crimson Red" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#be123c"></button>
              <button type="button" data-ed-swatch="#7e22ce" title="Purple" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#7e22ce"></button>
              <button type="button" data-ed-swatch="#0f766e" title="Ocean Teal" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#0f766e"></button>
              <button type="button" data-ed-swatch="#b45309" title="Amber Gold" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#b45309"></button>
              <button type="button" data-ed-swatch="#059669" title="Emerald" class="w-5 h-5 rounded-full border-2 border-white shadow-xs hover:scale-110 transition" style="background:#059669"></button>
              <input id="ed-rc-target" type="color" value="#1d4ed8" title="Custom Target Color" class="w-6 h-6 rounded border border-white cursor-pointer bg-white" />
            </div>
            <div id="ed-rc-source-wrap" class="hidden flex items-center gap-1.5">
              <span class="opacity-90">From:</span>
              <input id="ed-rc-source" type="color" value="#0e6b38" title="Original Color to Replace" class="w-6 h-6 rounded border border-white cursor-pointer bg-white" />
              <span class="opacity-90">Tol:</span>
              <input id="ed-rc-tol" type="range" min="12" max="80" value="35" class="w-16 accent-white" />
            </div>
            <div class="flex items-center gap-1.5">
              <button id="ed-rc-done" type="button" class="px-3 py-1 rounded bg-white text-indigo-700 font-bold hover:bg-indigo-50 transition">✓ Keep Color</button>
              <button id="ed-rc-reset" type="button" class="px-2.5 py-1 rounded bg-rose-500/90 text-white font-semibold hover:bg-rose-600 transition">↺ Reset</button>
            </div>
          </div>

          <!-- Vertical Scrollable Pages Area -->
          <div id="ed-pages-scroll" class="relative flex-1 overflow-y-auto py-6 px-4 space-y-6"></div>

          <!-- Floating Inline Text Mini-Toolbar (appears right below selected text) -->
          <div id="ed-float-bar" class="hidden fixed z-40 items-center gap-1 px-2 py-1.5 rounded-xl bg-slate-900 text-white shadow-xl border border-slate-700 text-xs select-none">
            <button id="ed-fl-bold" type="button" title="Bold" class="w-6 h-6 rounded hover:bg-slate-700 font-extrabold">B</button>
            <button id="ed-fl-italic" type="button" title="Italic" class="w-6 h-6 rounded hover:bg-slate-700 italic font-serif">I</button>
            <select id="ed-fl-size" title="Font Size" class="px-1 py-0.5 rounded bg-slate-800 border border-slate-600 text-white text-[11px]">
              <option value="9">9</option>
              <option value="11">11</option>
              <option value="13">13</option>
              <option value="16">16</option>
              <option value="20">20</option>
              <option value="26">26</option>
              <option value="34">34</option>
            </select>
            <select id="ed-fl-font" title="Font Family" class="px-1 py-0.5 rounded bg-slate-800 border border-slate-600 text-white text-[11px] max-w-[115px]">
              <option value="'Noto Sans Bengali', 'Hind Siliguri', sans-serif">Noto Bengali</option>
              <option value="'Hind Siliguri', 'Noto Sans Bengali', sans-serif">Hind Siliguri</option>
              <option value="'Tiro Bangla', Georgia, serif">Tiro Bangla</option>
              <option value="Inter, Helvetica, Arial, sans-serif">Inter / Sans</option>
              <option value="Poppins, sans-serif">Poppins</option>
              <option value="Roboto, Arial, sans-serif">Roboto</option>
              <option value="Helvetica, Arial, sans-serif">Helvetica</option>
              <option value="'Times New Roman', serif">Times</option>
              <option value="'Courier New', monospace">Courier</option>
              <option value="Georgia, serif">Georgia</option>
            </select>
            <input id="ed-fl-color" type="color" value="#111827" title="Text Color" class="w-6 h-6 rounded border border-slate-600 cursor-pointer bg-transparent" />
            <button id="ed-fl-del" type="button" title="Delete text" class="w-6 h-6 rounded hover:bg-rose-600 text-rose-400 hover:text-white">🗑</button>
          </div>

          <!-- Bottom Sticky RimX Action Bar -->
          <div id="ed-bottom-bar" class="bg-[#e9ecef] border-t border-slate-300 px-6 py-3 flex items-center justify-center relative">
            <span id="ed-status-bar" class="hidden sm:block absolute left-6 text-xs text-slate-500"></span>
            <button id="ed-apply-btn" class="px-7 py-2.5 rounded-lg bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 text-white font-bold text-sm shadow-sm transition inline-flex items-center gap-2">
              Apply changes <span>›</span>
            </button>
          </div>
        </div>

        <!-- Saved Signature Pad & Library Overlay -->
        <div id="ed-sig-modal" class="hidden fixed inset-0 z-50 items-center justify-center bg-slate-950/60 p-4">
          <div class="bg-white rounded-2xl shadow-2xl w-full max-w-lg p-5 space-y-4">
            <div class="flex items-center justify-between">
              <h3 class="font-bold text-slate-900 text-sm">✍️ Signature Pad &amp; Saved Library</h3>
              <button id="ed-sig-close" type="button" class="w-7 h-7 rounded-full bg-slate-100 text-slate-500 font-bold text-xs">✕</button>
            </div>
            <div class="border-2 border-dashed border-indigo-200 rounded-xl bg-slate-50 p-2">
              <canvas id="ed-sig-pad" width="440" height="150" class="w-full bg-white rounded-lg cursor-crosshair touch-none"></canvas>
            </div>
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5 text-xs">
                <span class="text-slate-500">Ink:</span>
                <button type="button" data-sig-ink="#0f172a" class="w-5 h-5 rounded-full bg-slate-900 border-2 border-indigo-500"></button>
                <button type="button" data-sig-ink="#1d4ed8" class="w-5 h-5 rounded-full bg-blue-700"></button>
                <button type="button" data-sig-ink="#4f46e5" class="w-5 h-5 rounded-full bg-indigo-600"></button>
              </div>
              <div class="flex items-center gap-2">
                <button id="ed-sig-clear" type="button" class="px-3 py-1.5 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700">Clear</button>
                <button id="ed-sig-save" type="button" class="px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">Save &amp; Insert</button>
              </div>
            </div>
            <div class="border-t border-slate-200 pt-3">
              <div class="text-[11px] font-bold text-slate-500 uppercase mb-2">Saved Signatures (Click to stamp onto PDF)</div>
              <div id="ed-sig-list" class="grid grid-cols-3 gap-2 max-h-36 overflow-y-auto"></div>
            </div>
          </div>
        </div>
      </div>
    `;

    const dropWrap = root.querySelector("#ed-drop-wrap");
    const drop = root.querySelector("#ed-drop");
    const input = root.querySelector("#ed-input");
    const workspace = root.querySelector("#ed-workspace");
    const pagesScroll = root.querySelector("#ed-pages-scroll");
    const imgPicker = root.querySelector("#ed-img-picker");
    const colorInput = root.querySelector("#ed-color");
    const fontSizeInput = root.querySelector("#ed-fontsize");
    const fontFamilyInput = root.querySelector("#ed-fontfamily");
    const boldBtn = root.querySelector("#ed-bold");
    const statusBar = root.querySelector("#ed-status-bar");
    const cropBar = root.querySelector("#ed-crop-bar");
    const cropInfo = root.querySelector("#ed-crop-info");
    const recolorBar = root.querySelector("#ed-recolor-bar");
    const rcModeSel = root.querySelector("#ed-rc-mode");
    const rcTargetWrap = root.querySelector("#ed-rc-target-wrap");
    const rcSourceWrap = root.querySelector("#ed-rc-source-wrap");
    const rcTargetInp = root.querySelector("#ed-rc-target");
    const rcSourceInp = root.querySelector("#ed-rc-source");
    const rcTolInp = root.querySelector("#ed-rc-tol");
    const floatBar = root.querySelector("#ed-float-bar");
    const flBold = root.querySelector("#ed-fl-bold");
    const flItalic = root.querySelector("#ed-fl-italic");
    const flSize = root.querySelector("#ed-fl-size");
    const flFont = root.querySelector("#ed-fl-font");
    const flColor = root.querySelector("#ed-fl-color");
    const flDel = root.querySelector("#ed-fl-del");

    function hideFloatBar() {
      if (floatBar) {
        floatBar.classList.add("hidden");
        floatBar.classList.remove("flex");
      }
    }

    function positionFloatBarForObject(pageObj, obj) {
      if (!floatBar || !pageObj?.stageEl || !obj || (obj.type !== "i-text" && obj.type !== "text")) {
        hideFloatBar();
        return;
      }
      const stageRect = pageObj.stageEl.getBoundingClientRect();
      const b = obj.getBoundingRect(true);
      const barTop = Math.min(window.innerHeight - 54, Math.max(60, stageRect.top + b.top + b.height + 8));
      const barLeft = Math.min(window.innerWidth - 260, Math.max(12, stageRect.left + b.left));
      floatBar.style.top = `${barTop}px`;
      floatBar.style.left = `${barLeft}px`;
      floatBar.classList.remove("hidden");
      floatBar.classList.add("flex");

      // Sync controls
      const isBold = obj.fontWeight === "bold" || Number(obj.fontWeight) >= 700;
      const isItalic = obj.fontStyle === "italic";
      flBold.className = `w-6 h-6 rounded font-extrabold ${isBold ? "bg-indigo-600 text-white" : "hover:bg-slate-700"}`;
      flItalic.className = `w-6 h-6 rounded italic font-serif ${isItalic ? "bg-indigo-600 text-white" : "hover:bg-slate-700"}`;
      if (obj.fontSize) {
        const fs = String(Math.round(obj.fontSize));
        let opt = Array.from(flSize.options).find((o) => o.value === fs);
        if (!opt) {
          opt = document.createElement("option");
          opt.value = fs;
          opt.textContent = fs;
          flSize.appendChild(opt);
        }
        flSize.value = fs;
      }
      if (obj.fontFamily) {
        const m = Array.from(flFont.options).find((o) => o.value === obj.fontFamily);
        if (m) flFont.value = m.value;
      }
      if (obj.fill && typeof obj.fill === "string" && obj.fill.startsWith("#") && obj.fill.length === 7) {
        flColor.value = obj.fill;
      }
    }

      if (floatBar) {
      floatBar.addEventListener("mousedown", (e) => e.stopPropagation());
      flBold.addEventListener("mousedown", (e) => e.preventDefault());
      flItalic.addEventListener("mousedown", (e) => e.preventDefault());
      flBold.onclick = () => {
        const p = getActivePage();
        const a = p?.fabricCanvas?.getActiveObject();
        if (a && (a.type === "i-text" || a.type === "text")) {
          a.set("fontWeight", a.fontWeight === "bold" ? "normal" : "bold");
          if (a.initDimensions) a.initDimensions();
          a.setCoords();
          p.fabricCanvas.renderAll();
          syncTypographyFromObject(a);
          positionFloatBarForObject(p, a);
          pushUndo(p);
        }
      };
      flItalic.onclick = () => {
        const p = getActivePage();
        const a = p?.fabricCanvas?.getActiveObject();
        if (a && (a.type === "i-text" || a.type === "text")) {
          a.set("fontStyle", a.fontStyle === "italic" ? "normal" : "italic");
          if (a.initDimensions) a.initDimensions();
          a.setCoords();
          p.fabricCanvas.renderAll();
          positionFloatBarForObject(p, a);
          pushUndo(p);
        }
      };
      flSize.onchange = () => {
        const p = getActivePage();
        const a = p?.fabricCanvas?.getActiveObject();
        if (a && (a.type === "i-text" || a.type === "text")) {
          a.set("fontSize", parseInt(flSize.value, 10) || 13);
          if (a.initDimensions) a.initDimensions();
          a.setCoords();
          p.fabricCanvas.renderAll();
          syncTypographyFromObject(a);
          positionFloatBarForObject(p, a);
          pushUndo(p);
        }
      };
      flFont.onchange = () => {
        const p = getActivePage();
        const a = p?.fabricCanvas?.getActiveObject();
        if (a && (a.type === "i-text" || a.type === "text")) {
          a.set("fontFamily", flFont.value);
          if (a.initDimensions) a.initDimensions();
          a.setCoords();
          p.fabricCanvas.renderAll();
          syncTypographyFromObject(a);
          positionFloatBarForObject(p, a);
          pushUndo(p);
        }
      };
      flColor.oninput = () => {
        const p = getActivePage();
        const a = p?.fabricCanvas?.getActiveObject();
        if (a && (a.type === "i-text" || a.type === "text")) {
          a.set("fill", flColor.value);
          p.fabricCanvas.renderAll();
          syncTypographyFromObject(a);
        }
      };
      flDel.onclick = () => {
        hideFloatBar();
        handleAction("delete_obj");
      };
      pagesScroll.addEventListener("scroll", () => {
        const p = getActivePage();
        const a = p?.fabricCanvas?.getActiveObject();
        if (a && (a.type === "i-text" || a.type === "text")) positionFloatBarForObject(p, a);
      });
    }

    function closeAllDropdowns() {
      root.querySelectorAll(".ed-dd-menu").forEach((m) => m.classList.add("hidden"));
    }
    root.querySelectorAll(".ed-dd-btn").forEach((btn) => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const menu = btn.parentElement.querySelector(".ed-dd-menu");
        const isHidden = menu.classList.contains("hidden");
        closeAllDropdowns();
        if (isHidden) menu.classList.remove("hidden");
      };
    });
    root.addEventListener("click", closeAllDropdowns);

    function highlightActiveToolbarBtn(tool) {
      activeTool = tool;
      root.querySelectorAll(".ed-tool-btn").forEach((b) => {
        const isAct = b.dataset.act === tool;
        if (isAct && (tool === "text" || tool === "select" || tool === "crop" || tool === "recolor" || tool === "whiteout" || tool === "eyedropper")) {
          const activeBg =
            tool === "crop"
              ? "bg-indigo-600 border-indigo-700"
              : tool === "recolor"
              ? "bg-fuchsia-600 border-fuchsia-700"
              : tool === "whiteout"
              ? "bg-rose-600 border-rose-700"
              : tool === "eyedropper"
              ? "bg-amber-500 border-amber-600"
              : "bg-sky-600 border-sky-700";
          b.className = `ed-tool-btn px-2.5 py-1.5 rounded ${activeBg} text-white border text-xs font-semibold flex items-center gap-1`;
        } else if (b.dataset.act === "delete_obj") {
          b.className = "ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-rose-50 border border-slate-300 text-xs font-semibold text-rose-600";
        } else if (b.dataset.act === "crop") {
          b.className = "ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-indigo-50 border border-slate-300 text-xs font-semibold text-indigo-700 flex items-center gap-1";
        } else if (b.dataset.act === "recolor") {
          b.className = recolorConfig
            ? "ed-tool-btn px-2.5 py-1.5 rounded bg-fuchsia-100 hover:bg-fuchsia-200 border border-fuchsia-400 text-xs font-semibold text-fuchsia-800 flex items-center gap-1"
            : "ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-fuchsia-50 border border-slate-300 text-xs font-semibold text-fuchsia-700 flex items-center gap-1";
        } else {
          b.className = "ed-tool-btn px-2.5 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-xs font-semibold text-sky-700 flex items-center gap-1";
        }
      });
      // Toggle pointer-events on extracted text-hit layer only when Text tool is active
      root.querySelectorAll(".ed-text-hit-layer").forEach((layer) => {
        layer.style.pointerEvents = tool === "text" ? "auto" : "none";
      });
      // Toggle Drag-to-Erase / Eyedropper / Text mode evented behavior cleanly
      pages.forEach((p) => {
        if (!p.fabricCanvas) return;
        const isPick = tool === "whiteout" || tool === "eyedropper";
        if (p.clearSnapGuides) p.clearSnapGuides();
        p.fabricCanvas.selection = !isPick;
        p.fabricCanvas.defaultCursor = isPick ? "crosshair" : tool === "text" ? "text" : "default";
        p.fabricCanvas.hoverCursor = isPick ? "crosshair" : "move";
        p.fabricCanvas.forEachObject((o) => {
          if (o.isMask) {
            o.selectable = false;
            o.evented = false;
          } else if (o.isWhiteout) {
            // In Text mode, ignore whiteouts so clicking over erased areas adds new text directly!
            o.evented = tool === "select";
          } else if (!o.isCropBox) {
            o.evented = !isPick;
          }
        });
        if (isPick) p.fabricCanvas.discardActiveObject();
        p.fabricCanvas.renderAll();
      });
      // Toggle visibility & pointer-events on extracted image-hit layer only when Replace Image mode is active
      root.querySelectorAll(".ed-img-hit-layer").forEach((layer) => {
        const show = tool === "replace_image";
        layer.style.pointerEvents = show ? "auto" : "none";
        layer.classList.toggle("hidden", !show);
      });
      updateStatusBar();
    }

    function getActivePage() {
      const alive = pages.filter((p) => !p.deleted);
      if (!alive.length) return null;
      return alive.find((p) => p.id === activePageId) || alive[0];
    }

    function setDrawingMode(enabled, color, width = 2.5) {
      pages.forEach((p) => {
        if (p.fabricCanvas) {
          p.fabricCanvas.isDrawingMode = enabled;
          p.fabricCanvas.freeDrawingBrush.color = color || colorInput.value;
          p.fabricCanvas.freeDrawingBrush.width = width;
        }
      });
    }

    function pushUndo(pageObj) {
      if (!pageObj.fabricCanvas || pageObj._restoring) return;
      // Exclude temporary interactive crop frame from undo history
      const jsonObj = pageObj.fabricCanvas.toJSON(FABRIC_PROPS);
      if (Array.isArray(jsonObj.objects)) {
        jsonObj.objects = jsonObj.objects.filter((o) => !o.isCropBox);
      }
      const serialized = JSON.stringify(jsonObj);
      if (pageObj.undoStack[pageObj.undoStack.length - 1] === serialized) return;
      pageObj.undoStack.push(serialized);
      if (pageObj.undoStack.length > 35) pageObj.undoStack.shift();
    }

    function syncTypographyFromObject(obj) {
      if (!obj || (obj.type !== "i-text" && obj.type !== "text")) {
        boldBtn.classList.remove("bg-sky-600", "text-white", "border-sky-700");
        boldBtn.classList.add("bg-white");
        return;
      }
      if (obj.fill && typeof obj.fill === "string" && obj.fill.startsWith("#") && obj.fill.length === 7) {
        colorInput.value = obj.fill;
      }
      if (obj.fontSize) {
        const fs = String(Math.round(obj.fontSize));
        let opt = Array.from(fontSizeInput.options).find((o) => o.value === fs);
        if (!opt) {
          opt = document.createElement("option");
          opt.value = fs;
          opt.textContent = fs;
          fontSizeInput.appendChild(opt);
        }
        fontSizeInput.value = fs;
      }
      if (obj.fontFamily) {
        const match = Array.from(fontFamilyInput.options).find((o) => o.value === obj.fontFamily);
        if (match) fontFamilyInput.value = match.value;
      }
      const isBold = obj.fontWeight === "bold" || Number(obj.fontWeight) >= 700;
      if (isBold) {
        boldBtn.classList.add("bg-sky-600", "text-white", "border-sky-700");
        boldBtn.classList.remove("bg-white");
      } else {
        boldBtn.classList.remove("bg-sky-600", "text-white", "border-sky-700");
        boldBtn.classList.add("bg-white");
      }
    }

    // ---- Visual Crop Shade & Box Helpers ----
    function renderCropShade(pageObj, boxRectPx) {
      if (!pageObj.shadeLayerEl) return;
      const layer = pageObj.shadeLayerEl;
      if (!boxRectPx) {
        layer.innerHTML = "";
        layer.classList.add("hidden");
        return;
      }
      const W = pageObj.width;
      const H = pageObj.height;
      const left = Math.max(0, Math.min(W, boxRectPx.left));
      const top = Math.max(0, Math.min(H, boxRectPx.top));
      const right = Math.max(left, Math.min(W, boxRectPx.left + boxRectPx.width));
      const bottom = Math.max(top, Math.min(H, boxRectPx.top + boxRectPx.height));
      const isEditing = croppingPageId === pageObj.id;
      const shadeBg = isEditing ? "rgba(15, 23, 42, 0.45)" : "rgba(15, 23, 42, 0.35)";
      const borderStyle = isEditing ? "" : `border: 2px dashed #4f46e5;`;

      layer.classList.remove("hidden");
      layer.innerHTML = `
        <div style="position:absolute;left:0;top:0;width:${W}px;height:${top}px;background:${shadeBg};"></div>
        <div style="position:absolute;left:0;top:${bottom}px;width:${W}px;height:${Math.max(0, H - bottom)}px;background:${shadeBg};"></div>
        <div style="position:absolute;left:0;top:${top}px;width:${left}px;height:${Math.max(0, bottom - top)}px;background:${shadeBg};"></div>
        <div style="position:absolute;left:${right}px;top:${top}px;width:${Math.max(0, W - right)}px;height:${Math.max(0, bottom - top)}px;background:${shadeBg};"></div>
        ${!isEditing ? `<div style="position:absolute;left:${left}px;top:${top}px;width:${Math.max(0, right - left)}px;height:${Math.max(0, bottom - top)}px;${borderStyle}box-sizing:border-box;"></div>` : ""}
      `;
    }

    function updatePageCropBadge(pageObj) {
      if (!pageObj.cropBadgeEl) return;
      if (pageObj.crop) {
        const wPct = Math.round(pageObj.crop.wPct * 100);
        const hPct = Math.round(pageObj.crop.hPct * 100);
        pageObj.cropBadgeEl.textContent = `✂️ Cropped (${wPct}% × ${hPct}%)`;
        pageObj.cropBadgeEl.classList.remove("hidden");
      } else {
        pageObj.cropBadgeEl.classList.add("hidden");
      }
    }

    function restoreSavedCropVisual(pageObj) {
      if (pageObj.crop) {
        renderCropShade(pageObj, {
          left: pageObj.crop.xPct * pageObj.width,
          top: pageObj.crop.yPct * pageObj.height,
          width: pageObj.crop.wPct * pageObj.width,
          height: pageObj.crop.hPct * pageObj.height,
        });
      } else {
        renderCropShade(pageObj, null);
      }
      updatePageCropBadge(pageObj);
    }

    function getCropBoxObject(pageObj) {
      if (!pageObj || !pageObj.fabricCanvas) return null;
      return pageObj.fabricCanvas.getObjects().find((o) => o.isCropBox) || null;
    }

    function getClampedCropRectFromBox(pageObj, box) {
      const W = pageObj.width;
      const H = pageObj.height;
      let bw = box.getScaledWidth();
      let bh = box.getScaledHeight();
      let left = box.left;
      let top = box.top;

      if (left < 0) left = 0;
      if (top < 0) top = 0;
      if (bw > W) bw = W;
      if (bh > H) bh = H;
      if (left + bw > W) left = Math.max(0, W - bw);
      if (top + bh > H) top = Math.max(0, H - bh);

      bw = Math.max(24, bw);
      bh = Math.max(24, bh);
      return { left, top, width: bw, height: bh };
    }

    function updateCropInfoBanner(pageObj, rect) {
      const alive = pages.filter((p) => !p.deleted);
      const pNum = alive.findIndex((p) => p.id === pageObj.id) + 1;
      const wPct = Math.round((rect.width / pageObj.width) * 100);
      const hPct = Math.round((rect.height / pageObj.height) * 100);
      cropInfo.textContent = `✂️ Cropping Page ${pNum} (${wPct}% × ${hPct}%) — Drag or resize frame`;
    }

    function cancelCropMode(restoreTool = true) {
      if (!croppingPageId) return;
      const prevPage = pages.find((p) => p.id === croppingPageId);
      croppingPageId = null;
      cropBar.classList.add("hidden");
      if (prevPage && prevPage.fabricCanvas) {
        const box = getCropBoxObject(prevPage);
        if (box) {
          prevPage._restoring = true;
          prevPage.fabricCanvas.remove(box);
          prevPage.fabricCanvas.discardActiveObject().renderAll();
          prevPage._restoring = false;
        }
        restoreSavedCropVisual(prevPage);
      }
      if (restoreTool) highlightActiveToolbarBtn("select");
    }

    function startCropOnPage(pageObj) {
      if (!pageObj || !pageObj.fabricCanvas) return;
      if (croppingPageId && croppingPageId !== pageObj.id) {
        cancelCropMode(false);
      }
      activePageId = pageObj.id;
      croppingPageId = pageObj.id;
      setDrawingMode(false);
      highlightActiveToolbarBtn("crop");

      const fc = pageObj.fabricCanvas;
      const existing = getCropBoxObject(pageObj);
      if (existing) {
        fc.setActiveObject(existing);
        fc.renderAll();
        cropBar.classList.remove("hidden");
        return;
      }

      const initRect = pageObj.crop
        ? {
            left: pageObj.crop.xPct * pageObj.width,
            top: pageObj.crop.yPct * pageObj.height,
            width: pageObj.crop.wPct * pageObj.width,
            height: pageObj.crop.hPct * pageObj.height,
          }
        : {
            left: pageObj.width * 0.06,
            top: pageObj.height * 0.06,
            width: pageObj.width * 0.88,
            height: pageObj.height * 0.88,
          };

      const cropBox = new window.fabric.Rect({
        left: initRect.left,
        top: initRect.top,
        width: initRect.width,
        height: initRect.height,
        fill: "rgba(79, 70, 229, 0.05)",
        stroke: "#4f46e5",
        strokeWidth: 2,
        strokeDashArray: [6, 4],
        strokeUniform: true,
        cornerColor: "#4f46e5",
        cornerStrokeColor: "#ffffff",
        cornerSize: 10,
        transparentCorners: false,
        lockRotation: true,
        hasRotatingPoint: false,
        borderColor: "#4f46e5",
      });
      cropBox.set("isCropBox", true);
      cropBox.setControlVisible("mtr", false);

      pageObj._restoring = true;
      fc.add(cropBox);
      fc.setActiveObject(cropBox);
      fc.renderAll();
      pageObj._restoring = false;

      renderCropShade(pageObj, initRect);
      updateCropInfoBanner(pageObj, initRect);
      cropBar.classList.remove("hidden");

      if (pageObj.stageEl) {
        pageObj.stageEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }

    function commitCrop(applyToAll = false) {
      if (!croppingPageId) return;
      const pageObj = pages.find((p) => p.id === croppingPageId);
      if (!pageObj) return;
      const box = getCropBoxObject(pageObj);
      if (!box) {
        cancelCropMode(true);
        return;
      }
      const rect = getClampedCropRectFromBox(pageObj, box);
      const normCrop = {
        xPct: Math.max(0, Math.min(0.95, rect.left / pageObj.width)),
        yPct: Math.max(0, Math.min(0.95, rect.top / pageObj.height)),
        wPct: Math.max(0.05, Math.min(1, rect.width / pageObj.width)),
        hPct: Math.max(0.05, Math.min(1, rect.height / pageObj.height)),
      };

      if (applyToAll) {
        const alive = pages.filter((p) => !p.deleted);
        alive.forEach((p) => {
          p.crop = { ...normCrop };
        });
        cancelCropMode(true);
        alive.forEach((p) => restoreSavedCropVisual(p));
        showToast(`Crop applied to all ${alive.length} page(s)! Click "Apply changes" to save.`, "success");
      } else {
        pageObj.crop = normCrop;
        cancelCropMode(true);
        restoreSavedCropVisual(pageObj);
        showToast('Page crop set! Click "Apply changes" to export cropped PDF.', "success");
      }
    }

    root.querySelector("#ed-crop-apply-one").onclick = () => commitCrop(false);
    root.querySelector("#ed-crop-apply-all").onclick = () => commitCrop(true);
    root.querySelector("#ed-crop-reset").onclick = () => {
      const pageObj = pages.find((p) => p.id === croppingPageId) || getActivePage();
      if (pageObj) pageObj.crop = null;
      cancelCropMode(true);
      if (pageObj) restoreSavedCropVisual(pageObj);
      showToast("Page crop reset.", "info");
    };
    root.querySelector("#ed-crop-cancel").onclick = () => cancelCropMode(true);

    // ---- Live PDF Color Changer Engine (HSV Smart Brand Swap / Replace / Dark / Sepia / Grayscale) ----
    function hexToHsv(hex) {
      const c = (hex || "#1d4ed8").replace("#", "");
      const r = parseInt(c.slice(0, 2), 16) / 255;
      const g = parseInt(c.slice(2, 4), 16) / 255;
      const b = parseInt(c.slice(4, 6), 16) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h = (h * 60 + 360) % 360;
      }
      return [h, max === 0 ? 0 : d / max, max];
    }

    function rgbToHsv(r, g, b) {
      r /= 255; g /= 255; b /= 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h = (h * 60 + 360) % 360;
      }
      return [h, max === 0 ? 0 : d / max, max];
    }

    function hsvToRgb(h, s, v) {
      const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
      let r = 0, g = 0, b = 0;
      if (h < 60) [r, g, b] = [c, x, 0];
      else if (h < 120) [r, g, b] = [x, c, 0];
      else if (h < 180) [r, g, b] = [0, c, x];
      else if (h < 240) [r, g, b] = [0, x, c];
      else if (h < 300) [r, g, b] = [x, 0, c];
      else [r, g, b] = [c, 0, x];
      return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
    }

    function applyRecolorToImageData(srcImageData, cfg) {
      const out = new ImageData(new Uint8ClampedArray(srcImageData.data), srcImageData.width, srcImageData.height);
      if (!cfg) return out;
      const d = out.data;
      const mode = cfg.mode;
      const [tH] = hexToHsv(cfg.targetColor);
      const [sH] = hexToHsv(cfg.sourceColor);
      const tolDeg = ((cfg.tolerance || 35) / 255) * 360;

      let domH = 140;
      if (mode === "brand_recolor") {
        const bins = new Uint32Array(36);
        for (let i = 0; i < d.length; i += 16) {
          const [h, s] = rgbToHsv(d[i], d[i + 1], d[i + 2]);
          if (s > 0.2) bins[Math.floor(h / 10) % 36]++;
        }
        let best = 0;
        for (let b = 0; b < 36; b++) if (bins[b] > bins[best]) best = b;
        domH = best * 10 + 5;
      }

      for (let i = 0; i < d.length; i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        if (mode === "dark_mode") {
          d[i] = 255 - r; d[i + 1] = 255 - g; d[i + 2] = 255 - b;
        } else if (mode === "sepia") {
          const gr = 0.299 * r + 0.587 * g + 0.114 * b;
          d[i] = Math.min(255, gr * 0.96 + 20);
          d[i + 1] = Math.min(255, gr * 0.88 + 12);
          d[i + 2] = Math.min(255, gr * 0.74);
        } else if (mode === "grayscale") {
          const gr = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          d[i] = gr; d[i + 1] = gr; d[i + 2] = gr;
        } else {
          const [h, s, v] = rgbToHsv(r, g, b);
          if (s < 0.08) continue;
          let newH = h;
          if (mode === "replace_color") {
            const dist = Math.min((h - sH + 360) % 360, (sH - h + 360) % 360);
            if (dist <= tolDeg) {
              const offset = ((h - sH + 540) % 360) - 180;
              newH = (tH + offset + 360) % 360;
            } else {
              continue;
            }
          } else {
            newH = (h + (tH - domH) + 360) % 360;
          }
          const [nr, ng, nb] = hsvToRgb(newH, s, v);
          d[i] = nr; d[i + 1] = ng; d[i + 2] = nb;
        }
      }
      return out;
    }

    function applyRecolorToPageCanvas(pageObj) {
      if (!pageObj.pdfCanvas || !pageObj.origPdfImageData) return;
      const ctx = pageObj.pdfCanvas.getContext("2d");
      if (!recolorConfig) {
        ctx.putImageData(pageObj.origPdfImageData, 0, 0);
      } else {
        ctx.putImageData(applyRecolorToImageData(pageObj.origPdfImageData, recolorConfig), 0, 0);
      }
    }

    function applyLiveRecolorAllPages() {
      recolorConfig = {
        mode: rcModeSel.value,
        targetColor: rcTargetInp.value,
        sourceColor: rcSourceInp.value,
        tolerance: parseInt(rcTolInp.value, 10) || 35,
      };
      pages.forEach((p) => {
        if (!p.deleted) applyRecolorToPageCanvas(p);
      });
      updateStatusBar();
    }

    function syncRecolorBarControls() {
      const m = rcModeSel.value;
      rcTargetWrap.classList.toggle("hidden", m === "dark_mode" || m === "sepia" || m === "grayscale");
      rcSourceWrap.classList.toggle("hidden", m !== "replace_color");
    }

    rcModeSel.onchange = () => {
      syncRecolorBarControls();
      applyLiveRecolorAllPages();
    };
    root.querySelectorAll("[data-ed-swatch]").forEach((sw) => {
      sw.onclick = () => {
        rcTargetInp.value = sw.dataset.edSwatch;
        applyLiveRecolorAllPages();
      };
    });
    rcTargetInp.oninput = applyLiveRecolorAllPages;
    rcSourceInp.oninput = applyLiveRecolorAllPages;
    rcTolInp.oninput = applyLiveRecolorAllPages;

    root.querySelector("#ed-rc-done").onclick = () => {
      recolorBar.classList.add("hidden");
      highlightActiveToolbarBtn("text");
      showToast('PDF color updated! Click any text to edit, or "Apply changes" to download.', "success");
    };
    root.querySelector("#ed-rc-reset").onclick = () => {
      recolorConfig = null;
      pages.forEach((p) => {
        if (!p.deleted) applyRecolorToPageCanvas(p);
      });
      recolorBar.classList.add("hidden");
      highlightActiveToolbarBtn("text");
      showToast("Original PDF colors restored.", "info");
    };

    function rgbToHex(r, g, b) {
      const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
      return `#${h(r)}${h(g)}${h(b)}`;
    }

    /**
     * Sample the true background color around a box (mode of outer border pixels)
     * and the true foreground text color inside the box (highest-contrast pixels vs background).
     * Works seamlessly on dark banners (e.g. gold/white text on dark green) as well as white paper.
     */
    function sampleBoxColors(canvas, left, top, width, height) {
      try {
        const ctx = canvas.getContext("2d");
        const W = canvas.width;
        const H = canvas.height;
        const cssW = parseFloat(canvas.style.width) || W;
        const dprScale = W / cssW;
        const sLeft = left * dprScale;
        const sTop = top * dprScale;
        const sWidth = width * dprScale;
        const sHeight = height * dprScale;
        const pad = Math.round(4 * dprScale);
        const rx = Math.max(0, Math.floor(sLeft - pad));
        const ry = Math.max(0, Math.floor(sTop - pad));
        const rw = Math.min(W - rx, Math.ceil(sWidth + pad * 2));
        const rh = Math.min(H - ry, Math.ceil(sHeight + pad * 2));
        if (rw <= 2 || rh <= 2) return { bgColor: "#ffffff", textColor: "#111827" };

        const data = ctx.getImageData(rx, ry, rw, rh).data;
        const buckets = new Map();
        const addBorderPx = (lx, ly) => {
          if (lx < 0 || ly < 0 || lx >= rw || ly >= rh) return;
          const idx = (ly * rw + lx) * 4;
          const r = data[idx], g = data[idx + 1], b = data[idx + 2];
          const key = `${r >> 3},${g >> 3},${b >> 3}`;
          let entry = buckets.get(key);
          if (!entry) { entry = { count: 0, r: 0, g: 0, b: 0 }; buckets.set(key, entry); }
          entry.count++;
          entry.r += r; entry.g += g; entry.b += b;
        };

        // Sample all 4 outer edges of the padded rectangle
        for (let lx = 0; lx < rw; lx += 2) {
          addBorderPx(lx, 0);
          addBorderPx(lx, 1);
          addBorderPx(lx, rh - 1);
          addBorderPx(lx, rh - 2);
        }
        for (let ly = 0; ly < rh; ly += 2) {
          addBorderPx(0, ly);
          addBorderPx(1, ly);
          addBorderPx(rw - 1, ly);
          addBorderPx(rw - 2, ly);
        }

        let best = null;
        for (const entry of buckets.values()) {
          if (!best || entry.count > best.count) best = entry;
        }
        const bgR = best ? Math.round(best.r / best.count) : 255;
        const bgG = best ? Math.round(best.g / best.count) : 255;
        const bgB = best ? Math.round(best.b / best.count) : 255;
        const bgColor = rgbToHex(bgR, bgG, bgB);

        // Sample foreground ink color inside the box (pixels farthest from bgColor)
        const fgSamples = [];
        const stepX = Math.max(1, Math.floor(rw / 60));
        const stepY = Math.max(1, Math.floor(rh / 30));
        for (let ly = pad; ly < rh - pad; ly += stepY) {
          for (let lx = pad; lx < rw - pad; lx += stepX) {
            const idx = (ly * rw + lx) * 4;
            const r = data[idx], g = data[idx + 1], b = data[idx + 2];
            const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
            if (dist > 48) fgSamples.push({ dist, r, g, b });
          }
        }

        let textColor = (bgR * 0.299 + bgG * 0.587 + bgB * 0.114) < 130 ? "#ffffff" : "#111827";
        if (fgSamples.length >= 3) {
          fgSamples.sort((a, b) => b.dist - a.dist);
          const topN = fgSamples.slice(0, Math.max(3, Math.floor(fgSamples.length * 0.25)));
          const tr = topN.reduce((s, p) => s + p.r, 0) / topN.length;
          const tg = topN.reduce((s, p) => s + p.g, 0) / topN.length;
          const tb = topN.reduce((s, p) => s + p.b, 0) / topN.length;
          textColor = rgbToHex(tr, tg, tb);
        }

        return { bgColor, textColor };
      } catch {
        return { bgColor: "#ffffff", textColor: "#111827" };
      }
    }

    function sampleBackgroundColor(canvas, x, y, w = 20, h = 20) {
      return sampleBoxColors(canvas, x, y, w, h).bgColor;
    }

    function _dominantStripRgb(canvas, x, y, w, h) {
      try {
        const ctx = canvas.getContext("2d");
        const W = canvas.width, H = canvas.height;
        const cssW = parseFloat(canvas.style.width) || W;
        const sc = W / cssW;
        const sx = Math.max(0, Math.min(W - 1, Math.floor(x * sc)));
        const sy = Math.max(0, Math.min(H - 1, Math.floor(y * sc)));
        const sw = Math.max(1, Math.min(W - sx, Math.ceil(w * sc)));
        const sh = Math.max(1, Math.min(H - sy, Math.ceil(h * sc)));
        const d = ctx.getImageData(sx, sy, sw, sh).data;
        const buckets = new Map();
        let total = 0;
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i], g = d[i + 1], b = d[i + 2];
          const key = `${r >> 3},${g >> 3},${b >> 3}`;
          let e = buckets.get(key);
          if (!e) { e = { count: 0, r: 0, g: 0, b: 0 }; buckets.set(key, e); }
          e.count++; e.r += r; e.g += g; e.b += b; total++;
        }
        if (!total) return { rgb: [255, 255, 255], purity: 1 };
        let best = null;
        for (const e of buckets.values()) {
          if (!best || e.count > best.count) best = e;
        }
        return {
          rgb: [Math.round(best.r / best.count), Math.round(best.g / best.count), Math.round(best.b / best.count)],
          purity: best.count / total,
        };
      } catch {
        return { rgb: [255, 255, 255], purity: 1 };
      }
    }

    function _rgbToHex(rgb) {
      return "#" + rgb.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("");
    }

    /**
     * Gradient-aware fill sampler: ignores text ink via dominant-bucket mode sampling
     * and only uses a linear gradient on genuinely smooth, uniform gradient fills.
     */
    function sampleBoxFill(canvas, left, top, width, height) {
      const solid = sampleBackgroundColor(canvas, left, top, width, height);
      if (!canvas || width < 16 || height < 16) return solid;
      try {
        const cleanHex = solid.replace("#", "");
        const sr = parseInt(cleanHex.slice(0, 2), 16) || 255;
        const sg = parseInt(cleanHex.slice(2, 4), 16) || 255;
        const sb = parseInt(cleanHex.slice(4, 6), 16) || 255;
        const solidRgb = [sr, sg, sb];
        const topS = _dominantStripRgb(canvas, left, Math.max(0, top - 3), width, 3);
        const botS = _dominantStripRgb(canvas, left, top + height + 1, width, 3);
        const leftS = _dominantStripRgb(canvas, Math.max(0, left - 3), top, 3, height);
        const rightS = _dominantStripRgb(canvas, left + width + 1, top, 3, height);
        const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
        const vDiff = dist(topS.rgb, botS.rgb);
        const hDiff = dist(leftS.rgb, rightS.rgb);
        if (
          topS.purity >= 0.85 && botS.purity >= 0.85 &&
          vDiff >= 14 && vDiff <= 90 && vDiff >= hDiff &&
          dist(topS.rgb, solidRgb) <= 50 && dist(botS.rgb, solidRgb) <= 50
        ) {
          return new window.fabric.Gradient({
            type: "linear",
            gradientUnits: "percentage",
            coords: { x1: 0, y1: 0, x2: 0, y2: 1 },
            colorStops: [
              { offset: 0, color: _rgbToHex(topS.rgb) },
              { offset: 1, color: _rgbToHex(botS.rgb) },
            ],
          });
        }
        if (
          leftS.purity >= 0.85 && rightS.purity >= 0.85 &&
          hDiff >= 14 && hDiff <= 90 && hDiff > vDiff &&
          dist(leftS.rgb, solidRgb) <= 50 && dist(rightS.rgb, solidRgb) <= 50
        ) {
          return new window.fabric.Gradient({
            type: "linear",
            gradientUnits: "percentage",
            coords: { x1: 0, y1: 0, x2: 1, y2: 0 },
            colorStops: [
              { offset: 0, color: _rgbToHex(leftS.rgb) },
              { offset: 1, color: _rgbToHex(rightS.rgb) },
            ],
          });
        }
      } catch {}
      return solid;
    }

    function samplePixelHex(canvas, x, y) {
      return _rgbToHex(_dominantStripRgb(canvas, x, y, 2, 2).rgb);
    }

    function getSpanKey(sp) {
      return `${Math.round(sp.left / zoomScale)}_${Math.round(sp.top / zoomScale)}_${sp.str.slice(0, 14)}`;
    }

    function getImgBoxKey(box) {
      return `${Math.round(box.left / zoomScale)}_${Math.round(box.top / zoomScale)}_${Math.round(box.width / zoomScale)}_${Math.round(box.height / zoomScale)}`;
    }

    /**
     * Detect embedded images on a PDF.js page by walking its operator list CTM stack.
     */
    async function extractEditableImageBoxes(pdfPage, viewport) {
      const boxes = [];
      try {
        const opList = await pdfPage.getOperatorList();
        const OPS = window.pdfjsLib.OPS;
        const Util = window.pdfjsLib.Util;
        let ctm = [1, 0, 0, 1, 0, 0];
        const stack = [];

        for (let i = 0; i < opList.fnArray.length; i++) {
          const fn = opList.fnArray[i];
          const args = opList.argsArray[i];
          if (fn === OPS.save) {
            stack.push(ctm.slice());
          } else if (fn === OPS.restore) {
            ctm = stack.length ? stack.pop() : [1, 0, 0, 1, 0, 0];
          } else if (fn === OPS.transform) {
            ctm = Util.transform(ctm, args);
          } else if (
            fn === OPS.paintImageXObject ||
            fn === OPS.paintInlineImageXObject ||
            fn === OPS.paintImageXObjectRepeat ||
            fn === OPS.paintJpegXObject
          ) {
            const m = Util.transform(viewport.transform, ctm);
            const pts = [
              [m[4], m[5]],
              [m[0] + m[4], m[1] + m[5]],
              [m[2] + m[4], m[3] + m[5]],
              [m[0] + m[2] + m[4], m[1] + m[3] + m[5]],
            ];
            const xs = pts.map((p) => p[0]);
            const ys = pts.map((p) => p[1]);
            const left = Math.max(0, Math.min(...xs));
            const top = Math.max(0, Math.min(...ys));
            const right = Math.min(viewport.width, Math.max(...xs));
            const bottom = Math.min(viewport.height, Math.max(...ys));
            const width = right - left;
            const height = bottom - top;
            if (width >= 18 && height >= 18) {
              boxes.push({ left, top, width, height });
            }
          }
        }
      } catch {
        // Ignore operator list errors on malformed PDFs
      }

      const unique = [];
      for (const b of boxes) {
        const dup = unique.some(
          (u) =>
            Math.abs(u.left - b.left) < 4 &&
            Math.abs(u.top - b.top) < 4 &&
            Math.abs(u.width - b.width) < 4 &&
            Math.abs(u.height - b.height) < 4
        );
        if (!dup) unique.push(b);
      }
      // Larger images first in DOM so smaller foreground logos/photos remain clickable on top
      unique.sort((a, b) => b.width * b.height - a.width * a.height);
      return unique;
    }

    /**
     * Extract clickable text phrases from a PDF.js page so the user can click
     * any existing text to edit it in place.
     */
    async function extractEditableTextSpans(pdfPage, viewport) {
      const textContent = await pdfPage.getTextContent();
      const styles = textContent.styles || {};
      const rawItems = [];

      for (const item of textContent.items) {
        const str = (item.str || "").replace(/\s+/g, " ");
        if (!str.trim()) continue;
        const tx = window.pdfjsLib.Util.transform(viewport.transform, item.transform);
        const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(tx[0]) || 12;
        const left = tx[4];
        const top = tx[5] - fontHeight * 0.88;
        const width = Math.max((item.width || 0) * viewport.scale, fontHeight * 0.6);
        const height = fontHeight * 1.18;
        const fName = String(item.fontName || "");
        const fStyle = styles[fName] || {};
        const fFam = String(fStyle.fontFamily || "");
        const isBold = /bold|black|heavy|demi|semibold|600|700|800/i.test(fName + " " + fFam);
        const isItalic = /italic|oblique/i.test(fName + " " + fFam);
        const isMono = /mono|courier|consolas|code/i.test(fName + " " + fFam);
        const isSerif = !isMono && /serif|times|georgia|garamond|cambria/i.test(fFam) && !/sans/i.test(fFam);
        rawItems.push({ str, left, top, width, height, fontSize: fontHeight, isBold, isItalic, isMono, isSerif });
      }

      // Group adjacent spans on the same baseline into clean editable phrases
      rawItems.sort((a, b) => (Math.abs(a.top - b.top) < 4 ? a.left - b.left : a.top - b.top));
      const grouped = [];
      for (const it of rawItems) {
        const prev = grouped[grouped.length - 1];
        if (
          prev &&
          Math.abs(prev.top - it.top) < Math.max(4, it.fontSize * 0.35) &&
          it.left - (prev.left + prev.width) < Math.max(14, it.fontSize * 0.9) &&
          it.left >= prev.left - 4
        ) {
          const gap = it.left - (prev.left + prev.width);
          prev.str += (gap > 2 && !prev.str.endsWith(" ") && !it.str.startsWith(" ") ? " " : "") + it.str;
          prev.width = Math.max(prev.width, it.left + it.width - prev.left);
          prev.height = Math.max(prev.height, it.height);
          prev.fontSize = Math.max(prev.fontSize, it.fontSize);
          prev.isBold = prev.isBold || it.isBold;
        } else {
          grouped.push({ ...it });
        }
      }
      return grouped;
    }

    function openInlineEditForSpan(pageObj, span, hitDiv) {
      const fc = pageObj.fabricCanvas;
      if (!fc) return;
      activePageId = pageObj.id;

      // Remember this span was edited so zoom/rotate won't re-expose its hit-box
      const spanKey = getSpanKey(span);
      pageObj.editedSpanKeys.add(spanKey);

      // Sample true background & foreground text color around the span (works on dark banners too!)
      const { bgColor, textColor } = sampleBoxColors(pageObj.pdfCanvas, span.left, span.top, span.width, span.height);

      // Add seamless background mask covering original PDF text (including Bangla matra/descenders)
      const mask = new window.fabric.Rect({
        left: span.left - 4,
        top: span.top - 3,
        width: span.width + 10,
        height: span.height + 7,
        fill: bgColor,
        stroke: null,
        strokeWidth: 0,
        selectable: false,
        evented: false,
        hasControls: false,
        objectCaching: false,
      });
      mask.set("isMask", true);
      mask.set("maskSpanKey", spanKey);

      // Auto-select matching font family (Bangla / Serif / Monospace / Sans)
      const isBangla = /[\u0980-\u09FF]/.test(span.str || "");
      const autoFont = isBangla
        ? (span.isSerif ? "'Tiro Bangla', Georgia, serif" : "'Noto Sans Bengali', 'Hind Siliguri', sans-serif")
        : span.isMono
        ? "'Courier New', monospace"
        : span.isSerif
        ? "'Times New Roman', serif"
        : "Inter, Helvetica, Arial, sans-serif";

      // Add editable Fabric IText right on top with calibrated baseline, cap-height & sampled ink color
      const calibratedSize = Math.max(8, Math.round(span.fontSize * 0.96));
      const itext = new window.fabric.IText(span.str.trim(), {
        left: span.left,
        top: Math.max(0, span.top - Math.round(span.fontSize * 0.05)),
        fontSize: calibratedSize,
        fontFamily: autoFont,
        fontWeight: span.isBold ? "bold" : "normal",
        fontStyle: span.isItalic ? "italic" : "normal",
        fill: textColor,
        backgroundColor: "transparent",
      });
      itext.set("maskSpanKey", spanKey);

      // Add mask + text together as ONE undoable step
      pageObj._restoring = true;
      fc.add(mask);
      pageObj._restoring = false;
      fc.add(itext);
      fc.setActiveObject(itext);
      syncTypographyFromObject(itext);
      itext.enterEditing();
      itext.selectAll();
      fc.renderAll();

      // Hide the hover hit-box so it doesn't intercept clicks on the newly edited text
      if (hitDiv) hitDiv.style.display = "none";

      // Pause hitLayer only while this text box is active/editing; stay in Text mode
      // so clicking outside immediately lets you click & edit any other text!
      if (pageObj.hitLayerEl) pageObj.hitLayerEl.style.pointerEvents = "none";
      positionFloatBarForObject(pageObj, itext);
      updateStatusBar();
    }

    async function buildPageDOM(pageObj, displayNum) {
      const wrapper = document.createElement("div");
      wrapper.className = "flex flex-col items-center";
      wrapper.dataset.pageId = pageObj.id;

      // Per-page Control Bar
      const bar = document.createElement("div");
      bar.className = "ed-page-bar mb-2 flex flex-wrap items-center justify-center gap-1.5 text-xs";
      bar.innerHTML = `
        <span class="font-bold text-slate-500 mr-1">${displayNum}</span>
        <div class="inline-flex items-center bg-white border border-slate-300 rounded overflow-hidden shadow-2xs">
          <button data-p="crop" title="Crop this page" class="px-2 py-1 hover:bg-indigo-50 text-indigo-700 border-r border-slate-200 font-semibold">✂️</button>
          <button data-p="del" title="Delete page" class="px-2 py-1 hover:bg-rose-50 text-sky-700 hover:text-rose-600 border-r border-slate-200">🗑</button>
          <button data-p="zoom_out" title="Zoom out" class="px-2 py-1 hover:bg-slate-100 text-sky-700 border-r border-slate-200">🔍-</button>
          <button data-p="zoom_in" title="Zoom in" class="px-2 py-1 hover:bg-slate-100 text-sky-700 border-r border-slate-200">🔍+</button>
          <button data-p="rot_l" title="Rotate left 90°" class="px-2 py-1 hover:bg-slate-100 text-sky-700 border-r border-slate-200">↺</button>
          <button data-p="rot_r" title="Rotate right 90°" class="px-2 py-1 hover:bg-slate-100 text-sky-700">↻</button>
        </div>
        <button data-p="insert_before" class="ml-1 px-2.5 py-1 rounded bg-white hover:bg-sky-50 border border-slate-300 text-sky-700 font-medium shadow-2xs">
          ⊕ Insert page here
        </button>
        <span data-p="crop_badge" class="hidden ml-1 px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-semibold cursor-pointer" title="Click to adjust crop"></span>
      `;

      const stage = document.createElement("div");
      stage.className = "ed-page-stage relative bg-white shadow-md border border-slate-300 transition-all";
      const pdfCanvas = document.createElement("canvas");
      pdfCanvas.className = "block";
      const overlayWrap = document.createElement("div");
      overlayWrap.className = "absolute inset-0";
      const fabricEl = document.createElement("canvas");
      overlayWrap.appendChild(fabricEl);

      // Crop dim shade layer (non-interactive visual overlay)
      const shadeLayer = document.createElement("div");
      shadeLayer.className = "ed-crop-shade-layer hidden absolute inset-0 pointer-events-none z-[15]";

      // Interactive Existing-Text Hit Layer (active in Text mode)
      const hitLayer = document.createElement("div");
      hitLayer.className = "ed-text-hit-layer absolute inset-0 z-10";
      hitLayer.style.pointerEvents = activeTool === "text" ? "auto" : "none";

      // Interactive Existing-Image Hit Layer (active in Replace Image mode)
      const imgHitLayer = document.createElement("div");
      imgHitLayer.className = `ed-img-hit-layer absolute inset-0 z-[12] ${activeTool === "replace_image" ? "" : "hidden"}`;
      imgHitLayer.style.pointerEvents = activeTool === "replace_image" ? "auto" : "none";

      stage.append(pdfCanvas, overlayWrap, hitLayer, imgHitLayer, shadeLayer);
      wrapper.append(bar, stage);

      let width = 595 * zoomScale;
      let height = 842 * zoomScale;
      pageObj.textSpans = [];
      pageObj.imageBoxes = [];
      if (!pageObj.replacedImageKeys) pageObj.replacedImageKeys = new Set();
      pageObj.stageEl = stage;
      pageObj.hitLayerEl = hitLayer;
      pageObj.shadeLayerEl = shadeLayer;
      pageObj.cropBadgeEl = bar.querySelector('[data-p="crop_badge"]');

      const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2.25);

      if (pageObj.sourcePageIndex !== null) {
        const pdfPage = await pdfJsDoc.getPage(pageObj.sourcePageIndex + 1);
        const vp = pdfPage.getViewport({ scale: zoomScale, rotation: pageObj.rotation });
        const vpHi = pdfPage.getViewport({ scale: zoomScale * dpr, rotation: pageObj.rotation });
        width = vp.width;
        height = vp.height;
        pdfCanvas.width = Math.round(vpHi.width);
        pdfCanvas.height = Math.round(vpHi.height);
        pdfCanvas.style.width = `${width}px`;
        pdfCanvas.style.height = `${height}px`;
        await pdfPage.render({ canvasContext: pdfCanvas.getContext("2d"), viewport: vpHi }).promise;

        // Extract existing text spans for click-to-edit
        pageObj.textSpans = await extractEditableTextSpans(pdfPage, vp);
        for (const sp of pageObj.textSpans) {
          const key = getSpanKey(sp);
          sp._hitDiv = null;
          if (pageObj.editedSpanKeys.has(key)) continue;
          const hit = document.createElement("div");
          hit.title = `Click to edit: "${sp.str}"`;
          hit.className = "absolute cursor-text rounded-[2px] border border-transparent hover:border-sky-400 hover:bg-sky-200/25 transition-colors";
          hit.style.left = `${sp.left - 2}px`;
          hit.style.top = `${sp.top - 1}px`;
          hit.style.width = `${sp.width + 4}px`;
          hit.style.height = `${sp.height + 2}px`;
          hit.onclick = (e) => {
            e.stopPropagation();
            openInlineEditForSpan(pageObj, sp, hit);
          };
          sp._hitDiv = hit;
          hitLayer.appendChild(hit);
        }

        // Detect embedded PDF images for click-to-replace
        pageObj.imageBoxes = await extractEditableImageBoxes(pdfPage, vp);
        for (const box of pageObj.imageBoxes) {
          const ikey = getImgBoxKey(box);
          if (pageObj.replacedImageKeys.has(ikey)) continue;
          const imgHit = document.createElement("div");
          imgHit.title = `Click to replace this image (${Math.round(box.width)}×${Math.round(box.height)}px)`;
          imgHit.className =
            "ed-img-hit-box group absolute cursor-pointer border-2 border-dashed border-emerald-500 bg-emerald-400/15 hover:bg-emerald-500/25 transition flex items-center justify-center";
          imgHit.style.left = `${box.left}px`;
          imgHit.style.top = `${box.top}px`;
          imgHit.style.width = `${box.width}px`;
          imgHit.style.height = `${box.height}px`;
          imgHit.innerHTML = `<span class="px-2 py-0.5 rounded bg-emerald-600/90 text-white text-[10px] font-bold shadow-xs pointer-events-none">🔄 Replace Image</span>`;
          imgHit.onclick = (e) => {
            e.stopPropagation();
            activePageId = pageObj.id;
            pendingReplaceTarget = { pageObj, box, hitDiv: imgHit };
            imgPicker.click();
          };
          imgHitLayer.appendChild(imgHit);
        }
      } else {
        if (pageObj.rotation % 180 !== 0) [width, height] = [height, width];
        pdfCanvas.width = Math.round(width * dpr);
        pdfCanvas.height = Math.round(height * dpr);
        pdfCanvas.style.width = `${width}px`;
        pdfCanvas.style.height = `${height}px`;
        const ctx = pdfCanvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, pdfCanvas.width, pdfCanvas.height);
      }

      // Clicking in Text mode: re-edit an already-edited text box if clicked, or insert new text on empty space
      hitLayer.onclick = (e) => {
        if (e.target !== hitLayer) return;
        const rect = hitLayer.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        activePageId = pageObj.id;

        const fc = pageObj.fabricCanvas;
        if (fc) {
          // Only re-edit existing Fabric TEXT objects when clicking in Text mode;
          // ignore whiteout/erase rects & shapes so new text can be typed freely right on top!
          const objs = fc.getObjects();
          for (let i = objs.length - 1; i >= 0; i--) {
            const o = objs[i];
            if (!o.selectable || o.isMask || o.isWhiteout || o.isCropBox) continue;
            if (o.type !== "i-text" && o.type !== "text") continue;
            const b = o.getBoundingRect(true);
            if (x >= b.left - 4 && x <= b.left + b.width + 4 && y >= b.top - 4 && y <= b.top + b.height + 4) {
              hitLayer.style.pointerEvents = "none";
              fc.setActiveObject(o);
              if (o.type === "i-text") {
                o.enterEditing();
                o.selectAll();
              }
              fc.renderAll();
              syncTypographyFromObject(o);
              positionFloatBarForObject(pageObj, o);
              return;
            }
          }
        }

        const fsize = parseInt(fontSizeInput.value, 10) || 13;
        const t = new window.fabric.IText("Type text here", {
          left: x,
          top: Math.max(0, y - fsize / 2),
          fontSize: fsize,
          fontFamily: fontFamilyInput.value,
          fill: colorInput.value,
        });
        hitLayer.style.pointerEvents = "none";
        pageObj.fabricCanvas.add(t).setActiveObject(t);
        syncTypographyFromObject(t);
        t.enterEditing();
        t.selectAll();
        positionFloatBarForObject(pageObj, t);
      };

      pageObj.pdfCanvas = pdfCanvas;
      pageObj.origPdfImageData = pdfCanvas.getContext("2d").getImageData(0, 0, pdfCanvas.width, pdfCanvas.height);
      if (recolorConfig) applyRecolorToPageCanvas(pageObj);
      pageObj.width = width;
      pageObj.height = height;
      fabricEl.width = width;
      fabricEl.height = height;

      const fc = new window.fabric.Canvas(fabricEl, {
        width,
        height,
        selection: true,
        enableRetinaScaling: true,
      });
      fc.freeDrawingBrush.color = colorInput.value;
      fc.freeDrawingBrush.width = 2.5;

      if (pageObj.savedJson) {
        const scaleRatio = pageObj.savedScale ? zoomScale / pageObj.savedScale : 1;
        pageObj._restoring = true;
        await new Promise((resolve) => {
          fc.loadFromJSON(pageObj.savedJson, () => {
            fc.getObjects().forEach((o) => {
              if (scaleRatio !== 1) {
                o.left = (o.left || 0) * scaleRatio;
                o.top = (o.top || 0) * scaleRatio;
                o.scaleX = (o.scaleX || 1) * scaleRatio;
                o.scaleY = (o.scaleY || 1) * scaleRatio;
                o.setCoords();
              }
              if (o.isMask) {
                o.selectable = false;
                o.evented = false;
              }
            });
            fc.renderAll();
            resolve();
          });
        });
        pageObj._restoring = false;
      }

      let eraseStart = null;
      let erasePreview = null;
      let activeSnapGuides = [];

      const clearSnapGuides = () => {
        if (!activeSnapGuides.length) return;
        activeSnapGuides = [];
        fc.requestRenderAll();
      };
      pageObj.clearSnapGuides = clearSnapGuides;

      const finishEraseDrag = () => {
        if (!eraseStart || !erasePreview) return;
        const left = erasePreview.left || 0;
        const top = erasePreview.top || 0;
        const width = erasePreview.width || 0;
        const height = erasePreview.height || 0;
        pageObj._restoring = true;
        fc.remove(erasePreview);
        pageObj._restoring = false;
        eraseStart = null;
        erasePreview = null;

        if (width >= 4 && height >= 4) {
          const bg = pageObj.pdfCanvas
            ? sampleBoxFill(pageObj.pdfCanvas, left, top, width, height)
            : "#ffffff";
          const erased = new window.fabric.Rect({
            left,
            top,
            width,
            height,
            fill: bg,
            stroke: null,
            strokeWidth: 0,
            objectCaching: false,
            evented: activeTool === "select",
          });
          erased.set("isWhiteout", true);
          fc.add(erased);
          fc.requestRenderAll();
        }
      };
      pageObj._finishEraseDrag = finishEraseDrag;

      // Draw magnetic snap guides strictly as transient 2D canvas overlays (never Fabric objects!)
      fc.on("after:render", () => {
        if (!activeSnapGuides.length) return;
        const ctx = fc.getContext();
        const zoom = fc.getZoom() || 1;
        const ret = fc.getRetinaScaling ? fc.getRetinaScaling() : 1;
        ctx.save();
        ctx.scale(ret * zoom, ret * zoom);
        ctx.strokeStyle = "#e11d48";
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        activeSnapGuides.forEach((g) => {
          ctx.beginPath();
          ctx.moveTo(g.x1, g.y1);
          ctx.lineTo(g.x2, g.y2);
          ctx.stroke();
        });
        ctx.restore();
      });

      fc.on("mouse:down", (opt) => {
        activePageId = pageObj.id;
        updateStatusBar();
        if (activeTool === "eyedropper" && pageObj.pdfCanvas) {
          const ptr = fc.getPointer(opt.e);
          const hex = samplePixelHex(pageObj.pdfCanvas, ptr.x, ptr.y);
          colorInput.value = hex;
          fc.freeDrawingBrush.color = hex;
          highlightActiveToolbarBtn("select");
          showToast(`🎨 Picked exact PDF color: ${hex}`, "success");
          return;
        }
        if (activeTool === "whiteout") {
          const ptr = fc.getPointer(opt.e);
          eraseStart = { x: ptr.x, y: ptr.y };
          erasePreview = new window.fabric.Rect({
            left: ptr.x,
            top: ptr.y,
            width: 1,
            height: 1,
            fill: "rgba(244, 63, 94, 0.14)",
            stroke: "#e11d48",
            strokeWidth: 1.5,
            strokeDashArray: [4, 3],
            selectable: false,
            evented: false,
            objectCaching: false,
          });
          pageObj._restoring = true;
          fc.add(erasePreview);
          pageObj._restoring = false;
          return;
        }
        // In Text mode, if hitLayer was temporarily disabled while editing one text box and the user
        // directly clicks another existing PDF text span, jump right into editing that span in 1 click!
        if (activeTool === "text" && !opt.target && pageObj.textSpans?.length) {
          const ptr = fc.getPointer(opt.e);
          const hitSpan = pageObj.textSpans.find(
            (sp) =>
              !pageObj.editedSpanKeys.has(getSpanKey(sp)) &&
              ptr.x >= sp.left - 3 &&
              ptr.x <= sp.left + sp.width + 3 &&
              ptr.y >= sp.top - 2 &&
              ptr.y <= sp.top + sp.height + 2
          );
          if (hitSpan) {
            setTimeout(() => openInlineEditForSpan(pageObj, hitSpan, hitSpan._hitDiv), 0);
          }
        }
      });

      fc.on("mouse:move", (opt) => {
        if (!eraseStart || !erasePreview) return;
        const ptr = fc.getPointer(opt.e);
        const left = Math.min(eraseStart.x, ptr.x);
        const top = Math.min(eraseStart.y, ptr.y);
        const width = Math.abs(ptr.x - eraseStart.x);
        const height = Math.abs(ptr.y - eraseStart.y);
        erasePreview.set({ left, top, width, height, dirty: true });
        fc.requestRenderAll();
      });

      fc.on("mouse:up", () => {
        finishEraseDrag();
        clearSnapGuides();
      });
      fc.on("selection:created", (e) => {
        clearSnapGuides();
        const sel = e.selected?.[0] || fc.getActiveObject();
        syncTypographyFromObject(sel);
        positionFloatBarForObject(pageObj, sel);
      });
      fc.on("selection:updated", (e) => {
        clearSnapGuides();
        const sel = e.selected?.[0] || fc.getActiveObject();
        syncTypographyFromObject(sel);
        positionFloatBarForObject(pageObj, sel);
      });
      fc.on("selection:cleared", () => {
        clearSnapGuides();
        syncTypographyFromObject(null);
        hideFloatBar();
        if (activeTool === "text" && pageObj.hitLayerEl) {
          pageObj.hitLayerEl.style.pointerEvents = "auto";
        }
      });
      fc.on("object:added", (e) => {
        if (!pageObj._restoring && !e.target?.isCropBox) pushUndo(pageObj);
      });
      fc.on("object:modified", (e) => {
        clearSnapGuides();
        if (e.target && e.target.isWhiteout && pageObj.pdfCanvas) {
          const bg = sampleBoxFill(
            pageObj.pdfCanvas,
            e.target.left || 0,
            e.target.top || 0,
            e.target.getScaledWidth(),
            e.target.getScaledHeight()
          );
          e.target.set({ fill: bg, stroke: null, strokeWidth: 0, dirty: true });
          fc.requestRenderAll();
        }
        if (!pageObj._restoring && !e.target?.isCropBox) pushUndo(pageObj);
        if (e.target && (e.target.type === "i-text" || e.target.type === "text")) {
          positionFloatBarForObject(pageObj, e.target);
        }
      });
      fc.on("object:moving", (e) => {
        if (e.target && e.target.isCropBox) {
          const rect = getClampedCropRectFromBox(pageObj, e.target);
          e.target.set({ left: rect.left, top: rect.top });
          renderCropShade(pageObj, rect);
          updateCropInfoBanner(pageObj, rect);
          return;
        }
        if (e.target && !e.target.isMask) {
          activeSnapGuides = [];
          const t = e.target;
          const tw = t.getScaledWidth();
          const SNAP = 5;
          const vTargets = [pageObj.width / 2];
          const hTargets = [pageObj.height / 2];
          fc.getObjects().forEach((o) => {
            if (o === t || o.isMask || o.isWhiteout || o.isCropBox) return;
            vTargets.push(o.left || 0);
            hTargets.push(o.top || 0);
          });
          (pageObj.textSpans || []).slice(0, 60).forEach((sp) => {
            vTargets.push(sp.left);
            hTargets.push(sp.top);
          });
          const curL = t.left || 0;
          const curT = t.top || 0;
          const curCX = curL + tw / 2;
          for (const vx of vTargets) {
            if (Math.abs(curL - vx) <= SNAP) {
              t.set("left", vx);
              activeSnapGuides.push({ x1: vx, y1: 0, x2: vx, y2: pageObj.height });
              break;
            }
            if (vx === pageObj.width / 2 && Math.abs(curCX - vx) <= SNAP) {
              t.set("left", vx - tw / 2);
              activeSnapGuides.push({ x1: vx, y1: 0, x2: vx, y2: pageObj.height });
              break;
            }
          }
          for (const hy of hTargets) {
            if (Math.abs(curT - hy) <= SNAP) {
              t.set("top", hy);
              activeSnapGuides.push({ x1: 0, y1: hy, x2: pageObj.width, y2: hy });
              break;
            }
          }
          if (t.type === "i-text" || t.type === "text") {
            positionFloatBarForObject(pageObj, t);
          }
        }
      });
      fc.on("object:scaling", (e) => {
        if (e.target && e.target.isCropBox) {
          const rect = getClampedCropRectFromBox(pageObj, e.target);
          renderCropShade(pageObj, rect);
          updateCropInfoBanner(pageObj, rect);
        }
      });

      pageObj.fabricCanvas = fc;
      if (pageObj.undoStack.length === 0) pushUndo(pageObj);
      restoreSavedCropVisual(pageObj);

      bar.querySelector('[data-p="crop"]').onclick = () => startCropOnPage(pageObj);
      pageObj.cropBadgeEl.onclick = () => startCropOnPage(pageObj);

      bar.querySelector('[data-p="del"]').onclick = () => {
        if (pages.filter((p) => !p.deleted).length <= 1) {
          return showToast("Cannot delete the last remaining page.", "warning");
        }
        cancelCropMode(false);
        pageObj.deleted = true;
        renderAllPages();
      };
      bar.querySelector('[data-p="zoom_in"]').onclick = () => {
        cancelCropMode(false);
        zoomScale = Math.min(2.2, +(zoomScale + 0.2).toFixed(2));
        renderAllPages();
      };
      bar.querySelector('[data-p="zoom_out"]').onclick = () => {
        cancelCropMode(false);
        zoomScale = Math.max(0.6, +(zoomScale - 0.2).toFixed(2));
        renderAllPages();
      };
      bar.querySelector('[data-p="rot_r"]').onclick = () => {
        cancelCropMode(false);
        pageObj.rotation = (pageObj.rotation + 90) % 360;
        renderAllPages();
      };
      bar.querySelector('[data-p="rot_l"]').onclick = () => {
        cancelCropMode(false);
        pageObj.rotation = (pageObj.rotation + 270) % 360;
        renderAllPages();
      };
      bar.querySelector('[data-p="insert_before"]').onclick = () => {
        cancelCropMode(false);
        const idx = pages.indexOf(pageObj);
        pages.splice(idx, 0, {
          id: `pg_${++pageSeq}`,
          sourcePageIndex: null,
          rotation: 0,
          deleted: false,
          savedJson: null,
          undoStack: [],
          editedSpanKeys: new Set(),
          crop: null,
        });
        renderAllPages();
      };

      return wrapper;
    }

    function snapshotAllCanvases() {
      cancelCropMode(false);
      pages.forEach((p) => {
        if (p.fabricCanvas) {
          const json = p.fabricCanvas.toJSON(FABRIC_PROPS);
          if (Array.isArray(json.objects)) {
            json.objects = json.objects.filter((o) => !o.isCropBox);
          }
          p.savedJson = json;
          p.savedScale = zoomScale;
          p.fabricCanvas.dispose();
          p.fabricCanvas = null;
        }
      });
    }

    function updateStatusBar() {
      const alive = pages.filter((p) => !p.deleted);
      const activeIdx = alive.findIndex((p) => p.id === activePageId) + 1;
      const croppedCount = alive.filter((p) => p.crop).length;
      const cropText = croppedCount ? ` • ${croppedCount} cropped` : "";
      const colorText = recolorConfig ? ` • 🎨 ${recolorConfig.mode.replace("_", " ")}` : "";
      statusBar.textContent = `${alive.length} page(s)${cropText}${colorText} • Active: Page ${activeIdx || 1} • Zoom ${Math.round(zoomScale * 100)}% • Mode: ${activeTool}`;
    }

    async function renderAllPages() {
      snapshotAllCanvases();
      pagesScroll.innerHTML = "";
      const alive = pages.filter((p) => !p.deleted);
      if (!activePageId || !alive.some((p) => p.id === activePageId)) {
        activePageId = alive[0]?.id || null;
      }

      for (let i = 0; i < alive.length; i++) {
        const dom = await buildPageDOM(alive[i], i + 1);
        pagesScroll.appendChild(dom);
      }

      const endBtnWrap = document.createElement("div");
      endBtnWrap.className = "flex justify-center pt-1 pb-4";
      endBtnWrap.innerHTML = `<button class="ed-insert-end-btn px-3 py-1.5 rounded bg-white hover:bg-sky-50 border border-slate-300 text-sky-700 text-xs font-medium shadow-2xs">⊕ Insert page here</button>`;
      endBtnWrap.querySelector("button").onclick = () => {
        pages.push({
          id: `pg_${++pageSeq}`,
          sourcePageIndex: null,
          rotation: 0,
          deleted: false,
          savedJson: null,
          undoStack: [],
          editedSpanKeys: new Set(),
          crop: null,
        });
        renderAllPages();
      };
      pagesScroll.appendChild(endBtnWrap);
      highlightActiveToolbarBtn(activeTool === "crop" ? "select" : activeTool);
      updateStatusBar();
    }

    async function loadPdf(file) {
      if (!file) return;
      if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc =
          "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      }
      pdfFile = file;
      pdfBytes = await file.arrayBuffer();
      pdfJsDoc = await window.pdfjsLib.getDocument({ data: pdfBytes.slice(0) }).promise;
      pages = [];
      for (let i = 0; i < pdfJsDoc.numPages; i++) {
        pages.push({
          id: `pg_${++pageSeq}`,
          sourcePageIndex: i,
          rotation: 0,
          deleted: false,
          savedJson: null,
          undoStack: [],
          editedSpanKeys: new Set(),
          crop: null,
        });
      }
      activeTool = "text";
      dropWrap.classList.add("hidden");
      workspace.classList.remove("hidden");
      await renderAllPages();
      showToast("PDF loaded! Click any text to edit, or use ✂️ Crop to trim pages.", "success");
    }

    drop.onclick = () => input.click();
    input.onchange = () => loadPdf(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); loadPdf(e.dataTransfer.files[0]); };

    function runFindAndReplace() {
      const findStr = prompt("Find text across all pages:");
      if (!findStr || !findStr.trim()) return;
      const replaceStr = prompt(`Replace "${findStr}" with:`, "");
      if (replaceStr === null) return;

      let replacedCount = 0;
      const regex = new RegExp(findStr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");

      for (const pObj of pages) {
        if (pObj.deleted || !pObj.fabricCanvas || !pObj.textSpans) continue;
        for (const sp of pObj.textSpans) {
          if (regex.test(sp.str)) {
            regex.lastIndex = 0;
            const newText = sp.str.replace(regex, replaceStr);
            pObj.editedSpanKeys.add(getSpanKey(sp));
            const { bgColor, textColor } = sampleBoxColors(pObj.pdfCanvas, sp.left, sp.top, sp.width, sp.height);
            const mask = new window.fabric.Rect({
              left: sp.left - 4,
              top: sp.top - 3,
              width: sp.width + 10,
              height: sp.height + 7,
              fill: bgColor,
              stroke: null,
              strokeWidth: 0,
              selectable: false,
              evented: false,
              objectCaching: false,
            });
            mask.set("isMask", true);
            const isBangla = /[\u0980-\u09FF]/.test(newText || "");
            const itext = new window.fabric.IText(newText, {
              left: sp.left,
              top: Math.max(0, sp.top - Math.round(sp.fontSize * 0.05)),
              fontSize: Math.max(8, Math.round(sp.fontSize * 0.96)),
              fontFamily: isBangla ? "'Noto Sans Bengali', 'Hind Siliguri', sans-serif" : fontFamilyInput.value,
              fontWeight: sp.isBold ? "bold" : "normal",
              fill: textColor,
            });
            pObj.fabricCanvas.add(mask, itext);
            sp.str = newText;
            replacedCount++;
          }
        }
        pObj.fabricCanvas.renderAll();
      }

      if (replacedCount > 0) {
        showToast(`Replaced ${replacedCount} matching text block(s)!`, "success");
        highlightActiveToolbarBtn("select");
      } else {
        showToast(`No matches found for "${findStr}".`, "warning");
      }
    }

    function handleAction(act) {
      closeAllDropdowns();
      const pageObj = getActivePage();
      if (!pageObj || !pageObj.fabricCanvas) return;
      const fc = pageObj.fabricCanvas;
      const color = colorInput.value;
      const fsize = parseInt(fontSizeInput.value, 10) || 13;

      setDrawingMode(false);

      if (act === "crop") {
        recolorBar.classList.add("hidden");
        if (croppingPageId === pageObj.id) {
          cancelCropMode(true);
        } else {
          startCropOnPage(pageObj);
        }
        return;
      }

      if (act === "recolor") {
        if (croppingPageId) cancelCropMode(false);
        const isHidden = recolorBar.classList.contains("hidden");
        if (isHidden) {
          recolorBar.classList.remove("hidden");
          syncRecolorBarControls();
          applyLiveRecolorAllPages();
          highlightActiveToolbarBtn("recolor");
        } else {
          recolorBar.classList.add("hidden");
          highlightActiveToolbarBtn("select");
        }
        return;
      }

      // Leaving crop mode if another tool is chosen
      if (croppingPageId) cancelCropMode(false);

      if (act === "text") {
        highlightActiveToolbarBtn("text");
        showToast("Text mode: Click any existing PDF text to edit, or click blank space to add text.", "info");
        return;
      }
      if (act === "select") {
        highlightActiveToolbarBtn("select");
        return;
      }
      if (act === "eyedropper") {
        if (activeTool === "eyedropper") {
          highlightActiveToolbarBtn("select");
        } else {
          highlightActiveToolbarBtn("eyedropper");
          showToast("💉 Click anywhere on the PDF to pick its exact color!", "info");
        }
        return;
      }
      if (act === "whiteout") {
        if (activeTool === "whiteout") {
          highlightActiveToolbarBtn("text");
          showToast("Erase mode exited (back to Text mode).", "info");
        } else {
          highlightActiveToolbarBtn("whiteout");
          showToast("Erase mode: Drag over ANY text, dot, line, or box to remove it seamlessly! Click Erase again or Text to exit.", "info");
        }
        return;
      }
      if (act === "find_replace") {
        runFindAndReplace();
        return;
      }
      if (act === "replace_image") {
        // If user already selected a Fabric image they placed, replace it directly
        const activeObj = fc.getActiveObject();
        if (activeObj && activeObj.type === "image") {
          const b = activeObj.getBoundingRect();
          pendingReplaceTarget = { pageObj, fabricImage: activeObj, box: { left: b.left, top: b.top, width: b.width, height: b.height } };
          imgPicker.click();
          return;
        }
        highlightActiveToolbarBtn("replace_image");
        const totalImgs = pages
          .filter((p) => !p.deleted)
          .reduce((sum, p) => sum + (p.imageBoxes ? p.imageBoxes.length : 0), 0);
        if (totalImgs > 0) {
          showToast(`Found ${totalImgs} image(s) in PDF! Click any green dashed box to replace it.`, "success");
        } else {
          showToast("No separate embedded images detected. Use 'Add New Image' or Whiteout to cover & place.", "info");
        }
        return;
      }

      highlightActiveToolbarBtn("select");

      if (act === "link") {
        const url = prompt("Enter hyperlink URL (e.g. https://example.com):", "https://");
        if (!url || !url.trim()) return;
        const linkRect = new window.fabric.Rect({
          left: 80, top: 110, width: 190, height: 28,
          fill: "rgba(56, 189, 248, 0.22)",
          stroke: "#0284c7",
          strokeDashArray: [4, 3],
          strokeWidth: 1.5,
        });
        linkRect.set("linkUrl", url.trim());
        fc.add(linkRect).setActiveObject(linkRect);
        showToast(`Link box added (${url.trim()}). Drag over text.`, "info");
      } else if (act === "form_text") {
        const box = new window.fabric.IText("Form input...", {
          left: 80, top: 120, fontSize: fsize, fontFamily: fontFamilyInput.value,
          fill: "#0f172a", backgroundColor: "rgba(219, 234, 254, 0.7)", padding: 4,
        });
        fc.add(box).setActiveObject(box);
      } else if (act === "form_check") {
        const mk = new window.fabric.IText("✓", { left: 100, top: 100, fontSize: 24, fill: "#059669" });
        fc.add(mk).setActiveObject(mk);
      } else if (act === "form_cross") {
        const mk = new window.fabric.IText("✕", { left: 100, top: 100, fontSize: 22, fill: "#dc2626" });
        fc.add(mk).setActiveObject(mk);
      } else if (act === "form_radio") {
        const dot = new window.fabric.Circle({ left: 100, top: 100, radius: 6, fill: "#0f172a" });
        fc.add(dot).setActiveObject(dot);
      } else if (act === "form_date") {
        const dt = new window.fabric.IText(new Date().toISOString().slice(0, 10), {
          left: 100, top: 100, fontSize: fsize, fontFamily: fontFamilyInput.value, fill: color,
        });
        fc.add(dt).setActiveObject(dt);
      } else if (act === "image") {
        pendingReplaceTarget = null;
        imgPicker.click();
      } else if (act === "sign_library") {
        openSignatureLibrary();
      } else if (act === "sign_draw") {
        setDrawingMode(true, "#0f172a", 2.8);
        showToast("Draw your signature directly on any page!", "info");
      } else if (act === "sign_type") {
        const sigText = prompt("Type your signature:", "John Doe");
        if (!sigText) return;
        const sig = new window.fabric.IText(sigText, {
          left: 100, top: 140, fontSize: 30, fontStyle: "italic", fontFamily: "Georgia, serif", fill: "#1e3a8a",
        });
        fc.add(sig).setActiveObject(sig);
      } else if (act === "highlight") {
        const rect = new window.fabric.Rect({
          left: 80, top: 120, width: 220, height: 22, fill: "rgba(250, 204, 21, 0.42)",
        });
        fc.add(rect).setActiveObject(rect);
      } else if (act === "strikethrough") {
        const line = new window.fabric.Line([80, 130, 280, 130], { stroke: "#ef4444", strokeWidth: 2.5 });
        fc.add(line).setActiveObject(line);
      } else if (act === "draw") {
        setDrawingMode(true, color, 2.5);
        showToast("Freehand drawing enabled", "info");
      } else if (act === "redact") {
        const rect = new window.fabric.Rect({
          left: 80, top: 120, width: 200, height: 24, fill: "#0f172a",
        });
        fc.add(rect).setActiveObject(rect);
      } else if (act === "shape_rect") {
        const rect = new window.fabric.Rect({
          left: 90, top: 110, width: 160, height: 90, fill: "transparent", stroke: color, strokeWidth: 2,
        });
        fc.add(rect).setActiveObject(rect);
      } else if (act === "shape_circle") {
        const circ = new window.fabric.Ellipse({
          left: 100, top: 110, rx: 60, ry: 40, fill: "transparent", stroke: color, strokeWidth: 2,
        });
        fc.add(circ).setActiveObject(circ);
      } else if (act === "shape_line") {
        const line = new window.fabric.Line([80, 120, 260, 120], { stroke: color, strokeWidth: 2.5 });
        fc.add(line).setActiveObject(line);
      } else if (act === "undo") {
        if (pageObj.undoStack.length > 1) {
          pageObj.undoStack.pop();
          const prev = pageObj.undoStack[pageObj.undoStack.length - 1];
          pageObj._restoring = true;
          fc.loadFromJSON(prev, () => {
            const activeSpanMasks = new Set();
            fc.getObjects().forEach((o) => {
              if (o.isMask) {
                o.selectable = false;
                o.evented = false;
                if (o.maskSpanKey) activeSpanMasks.add(o.maskSpanKey);
              } else if (o.isWhiteout) {
                o.evented = activeTool === "select";
              }
            });
            // Re-enable click-to-edit hitboxes for any spans whose edit was undone
            if (pageObj.textSpans && pageObj.editedSpanKeys) {
              for (const k of Array.from(pageObj.editedSpanKeys)) {
                if (!activeSpanMasks.has(k)) pageObj.editedSpanKeys.delete(k);
              }
              pageObj.textSpans.forEach((sp) => {
                if (sp._hitDiv && !pageObj.editedSpanKeys.has(getSpanKey(sp))) {
                  sp._hitDiv.style.display = "";
                }
              });
            }
            fc.renderAll();
            pageObj._restoring = false;
          });
        } else {
          showToast("Nothing left to undo on this page.", "info");
        }
      } else if (act === "delete_obj") {
        const selected = fc.getActiveObjects().filter((o) => !o.isCropBox);
        if (selected.length) {
          selected.forEach((o) => fc.remove(o));
          fc.discardActiveObject().renderAll();
          pushUndo(pageObj);
        }
      }
    }

    root.querySelectorAll("[data-act]").forEach((btn) => {
      btn.onclick = () => handleAction(btn.dataset.act);
    });

    // Global mouseup safety net so Erase drag & snap guides never get stuck if mouse releases outside canvas
    function onEditorWindowMouseUp() {
      if (!document.body.contains(root)) {
        window.removeEventListener("mouseup", onEditorWindowMouseUp);
        return;
      }
      pages.forEach((p) => {
        if (p._finishEraseDrag) p._finishEraseDrag();
        if (p.clearSnapGuides) p.clearSnapGuides();
      });
    }
    window.addEventListener("mouseup", onEditorWindowMouseUp);

    // Keyboard Shortcuts (Delete/Backspace, Ctrl+Z, Escape to exit crop) — self-cleaning
    function onEditorKeyDown(e) {
      if (!document.body.contains(root)) {
        document.removeEventListener("keydown", onEditorKeyDown);
        return;
      }
      if (workspace.classList.contains("hidden")) return;
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.key === "Escape") {
        if (croppingPageId) {
          e.preventDefault();
          e.stopPropagation();
          cancelCropMode(true);
          return;
        }
        if (activeTool === "whiteout" || activeTool === "eyedropper") {
          e.preventDefault();
          highlightActiveToolbarBtn("select");
          return;
        }
      }

      const pageObj = getActivePage();
      const fc = pageObj?.fabricCanvas;
      if (!fc) return;
      const activeObj = fc.getActiveObject();
      if (activeObj && activeObj.isEditing) return;

      if ((e.key === "Delete" || e.key === "Backspace") && activeObj && !activeObj.isCropBox) {
        e.preventDefault();
        handleAction("delete_obj");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        handleAction("undo");
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" && activeObj && !activeObj.isCropBox) {
        e.preventDefault();
        activeObj.clone((cloned) => {
          cloned.set({
            left: (activeObj.left || 0) + 12,
            top: (activeObj.top || 0) + 12,
            evented: true,
          });
          fc.add(cloned).setActiveObject(cloned);
          fc.requestRenderAll();
          pushUndo(pageObj);
          showToast("Duplicated element (Ctrl+D)", "info");
        }, FABRIC_PROPS);
      } else if (activeObj && !activeObj.isCropBox && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        if (e.key === "ArrowUp") activeObj.set("top", (activeObj.top || 0) - step);
        if (e.key === "ArrowDown") activeObj.set("top", (activeObj.top || 0) + step);
        if (e.key === "ArrowLeft") activeObj.set("left", (activeObj.left || 0) - step);
        if (e.key === "ArrowRight") activeObj.set("left", (activeObj.left || 0) + step);
        activeObj.setCoords();
        fc.requestRenderAll();
        if (activeObj.type === "i-text" || activeObj.type === "text") {
          positionFloatBarForObject(pageObj, activeObj);
        }
      }
    }
    document.addEventListener("keydown", onEditorKeyDown);

    // Saved Signature Pad & Library Controller (Pointer Events — zero window leaks)
    const SIG_STORAGE_KEY = "rimx_saved_signatures";
    const sigModal = root.querySelector("#ed-sig-modal");
    const sigPad = root.querySelector("#ed-sig-pad");
    const sigList = root.querySelector("#ed-sig-list");
    let sigInk = "#0f172a";
    let sigDrawing = false;

    function getSavedSigs() {
      try { return JSON.parse(localStorage.getItem(SIG_STORAGE_KEY) || "[]"); } catch { return []; }
    }
    function setSavedSigs(arr) {
      try { localStorage.setItem(SIG_STORAGE_KEY, JSON.stringify(arr.slice(0, 12))); } catch {}
    }

    function placeSignatureDataUrl(dataUrl) {
      const pageObj = getActivePage();
      if (!pageObj || !pageObj.fabricCanvas) return;
      window.fabric.Image.fromURL(dataUrl, (img) => {
        img.scaleToWidth(Math.min(180, pageObj.width * 0.35));
        img.set({ left: 90, top: 120 });
        pageObj.fabricCanvas.add(img).setActiveObject(img);
        pageObj.fabricCanvas.renderAll();
      });
      sigModal.classList.add("hidden");
      sigModal.classList.remove("flex");
      showToast("Signature placed on page!", "success");
    }

    function renderSavedSigs() {
      const sigs = getSavedSigs();
      if (!sigs.length) {
        sigList.innerHTML = `<div class="col-span-3 text-center py-4 text-xs text-slate-400">No saved signatures yet. Draw one above and click Save &amp; Insert.</div>`;
        return;
      }
      sigList.innerHTML = sigs
        .map(
          (url, i) => `
          <div class="relative group border border-slate-200 rounded-lg p-1.5 bg-slate-50 hover:border-indigo-500 cursor-pointer">
            <img src="${url}" data-use-sig="${i}" class="w-full h-12 object-contain" />
            <button type="button" data-del-sig="${i}" class="hidden group-hover:flex absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-500 text-white text-[10px] items-center justify-center">✕</button>
          </div>`
        )
        .join("");
      sigList.querySelectorAll("[data-use-sig]").forEach((img) => {
        img.onclick = () => placeSignatureDataUrl(sigs[parseInt(img.dataset.useSig, 10)]);
      });
      sigList.querySelectorAll("[data-del-sig]").forEach((b) => {
        b.onclick = (e) => {
          e.stopPropagation();
          const next = getSavedSigs();
          next.splice(parseInt(b.dataset.delSig, 10), 1);
          setSavedSigs(next);
          renderSavedSigs();
        };
      });
    }

    function openSignatureLibrary() {
      const ctx = sigPad.getContext("2d");
      ctx.clearRect(0, 0, sigPad.width, sigPad.height);
      renderSavedSigs();
      sigModal.classList.remove("hidden");
      sigModal.classList.add("flex");
    }

    if (sigPad) {
      const ctx = sigPad.getContext("2d");
      const getPos = (e) => {
        const r = sigPad.getBoundingClientRect();
        return { x: (e.clientX - r.left) * (sigPad.width / r.width), y: (e.clientY - r.top) * (sigPad.height / r.height) };
      };
      sigPad.addEventListener("pointerdown", (e) => {
        sigDrawing = true;
        sigPad.setPointerCapture(e.pointerId);
        const p = getPos(e);
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
      });
      sigPad.addEventListener("pointermove", (e) => {
        if (!sigDrawing) return;
        const p = getPos(e);
        ctx.lineTo(p.x, p.y);
        ctx.strokeStyle = sigInk;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.stroke();
      });
      const endDraw = () => { sigDrawing = false; };
      sigPad.addEventListener("pointerup", endDraw);
      sigPad.addEventListener("pointercancel", endDraw);

      root.querySelectorAll("[data-sig-ink]").forEach((b) => {
        b.onclick = () => { sigInk = b.dataset.sigInk; };
      });
      root.querySelector("#ed-sig-clear").onclick = () => ctx.clearRect(0, 0, sigPad.width, sigPad.height);
      root.querySelector("#ed-sig-close").onclick = () => { sigModal.classList.add("hidden"); sigModal.classList.remove("flex"); };
      root.querySelector("#ed-sig-save").onclick = () => {
        const dataUrl = sigPad.toDataURL("image/png");
        const next = [dataUrl, ...getSavedSigs()];
        setSavedSigs(next);
        placeSignatureDataUrl(dataUrl);
      };
    }

    imgPicker.onchange = () => {
      const f = imgPicker.files[0];
      imgPicker.value = "";
      if (!f) {
        pendingReplaceTarget = null;
        return;
      }
      const target = pendingReplaceTarget;
      pendingReplaceTarget = null;
      const pageObj = target ? target.pageObj : getActivePage();
      if (!pageObj || !pageObj.fabricCanvas) return;

      const reader = new FileReader();
      reader.onload = (ev) => {
        window.fabric.Image.fromURL(ev.target.result, (img) => {
          const fc = pageObj.fabricCanvas;
          if (target && target.box) {
            const box = target.box;
            if (target.fabricImage) {
              fc.remove(target.fabricImage);
            } else {
              // Mask the old embedded PDF image cleanly using surrounding background color
              const bgColor = sampleBackgroundColor(pageObj.pdfCanvas, box.left, box.top, box.width, box.height);
              const mask = new window.fabric.Rect({
                left: box.left - 1,
                top: box.top - 1,
                width: box.width + 2,
                height: box.height + 2,
                fill: bgColor,
                selectable: false,
                evented: false,
                hasControls: false,
              });
              mask.set("isMask", true);
              fc.add(mask);
              if (target.hitDiv) target.hitDiv.style.display = "none";
              if (!pageObj.replacedImageKeys) pageObj.replacedImageKeys = new Set();
              pageObj.replacedImageKeys.add(getImgBoxKey(box));
            }

            // Fit new image cleanly inside the old image's exact bounding box (preserving aspect ratio)
            const scale = Math.min(box.width / img.width, box.height / img.height);
            const scaledW = img.width * scale;
            const scaledH = img.height * scale;
            img.set({
              left: box.left + (box.width - scaledW) / 2,
              top: box.top + (box.height - scaledH) / 2,
              scaleX: scale,
              scaleY: scale,
            });
            fc.add(img).setActiveObject(img);
            fc.renderAll();
            highlightActiveToolbarBtn("select");
            showToast("Image replaced! You can drag or resize it freely.", "success");
          } else {
            img.scaleToWidth(Math.min(200, pageObj.width * 0.4));
            img.set({ left: 80, top: 80 });
            fc.add(img).setActiveObject(img);
            fc.renderAll();
          }
        });
      };
      reader.readAsDataURL(f);
    };

    // Live style updates for selected object
    colorInput.oninput = () => {
      const p = getActivePage();
      if (!p || !p.fabricCanvas) return;
      p.fabricCanvas.freeDrawingBrush.color = colorInput.value;
      const active = p.fabricCanvas.getActiveObject();
      if (active && !active.isCropBox) {
        if (active.type === "i-text" || active.type === "text") active.set("fill", colorInput.value);
        else if (active.stroke) active.set("stroke", colorInput.value);
        p.fabricCanvas.renderAll();
      }
    };
    boldBtn.addEventListener("mousedown", (e) => e.preventDefault());
    fontSizeInput.onchange = () => {
      const p = getActivePage();
      const active = p?.fabricCanvas?.getActiveObject();
      if (active && (active.type === "i-text" || active.type === "text")) {
        active.set("fontSize", parseInt(fontSizeInput.value, 10) || 13);
        if (active.initDimensions) active.initDimensions();
        active.setCoords();
        p.fabricCanvas.renderAll();
        pushUndo(p);
      }
    };
    fontFamilyInput.onchange = () => {
      const p = getActivePage();
      const active = p?.fabricCanvas?.getActiveObject();
      if (active && (active.type === "i-text" || active.type === "text")) {
        active.set("fontFamily", fontFamilyInput.value);
        if (active.initDimensions) active.initDimensions();
        active.setCoords();
        p.fabricCanvas.renderAll();
        pushUndo(p);
      }
    };
    boldBtn.onclick = () => {
      const p = getActivePage();
      const active = p?.fabricCanvas?.getActiveObject();
      if (active && (active.type === "i-text" || active.type === "text")) {
        active.set("fontWeight", active.fontWeight === "bold" ? "normal" : "bold");
        if (active.initDimensions) active.initDimensions();
        active.setCoords();
        syncTypographyFromObject(active);
        p.fabricCanvas.renderAll();
        pushUndo(p);
      }
    };

    /**
     * Render a rotated+annotated/cropped page cleanly at high-DPI so overlay
     * coordinates and crops align 100% accurately regardless of PDF rotation.
     */
    async function exportCompositePage(outDoc, pObj, overlayPngUrl) {
      const renderScale = 3.0;
      let baseW = pObj.width * (renderScale / zoomScale);
      let baseH = pObj.height * (renderScale / zoomScale);

      const comp = document.createElement("canvas");
      const baseCanvas = document.createElement("canvas");

      if (pObj.sourcePageIndex !== null) {
        const pdfPage = await pdfJsDoc.getPage(pObj.sourcePageIndex + 1);
        const vp = pdfPage.getViewport({ scale: renderScale, rotation: pObj.rotation });
        baseW = vp.width;
        baseH = vp.height;
        baseCanvas.width = baseW;
        baseCanvas.height = baseH;
        await pdfPage.render({ canvasContext: baseCanvas.getContext("2d"), viewport: vp }).promise;
      } else {
        baseCanvas.width = baseW;
        baseCanvas.height = baseH;
        const bctx = baseCanvas.getContext("2d");
        bctx.fillStyle = "#ffffff";
        bctx.fillRect(0, 0, baseW, baseH);
      }

      // Apply live PDF Color Change at high-DPI before drawing user annotations
      if (recolorConfig) {
        const bctx = baseCanvas.getContext("2d");
        const srcData = bctx.getImageData(0, 0, baseW, baseH);
        bctx.putImageData(applyRecolorToImageData(srcData, recolorConfig), 0, 0);
      }

          // Draw Fabric overlay onto baseCanvas with high-quality smoothing
          if (overlayPngUrl) {
            await new Promise((resolve) => {
              const img = new Image();
              img.onload = () => {
                const bctx = baseCanvas.getContext("2d");
                bctx.imageSmoothingEnabled = true;
                bctx.imageSmoothingQuality = "high";
                bctx.drawImage(img, 0, 0, baseW, baseH);
                resolve();
              };
              img.onerror = resolve;
              img.src = overlayPngUrl;
            });
          }

      // Slice to crop box if cropped
      const sx = pObj.crop ? Math.round(pObj.crop.xPct * baseW) : 0;
      const sy = pObj.crop ? Math.round(pObj.crop.yPct * baseH) : 0;
      const sw = pObj.crop ? Math.max(10, Math.round(pObj.crop.wPct * baseW)) : baseW;
      const sh = pObj.crop ? Math.max(10, Math.round(pObj.crop.hPct * baseH)) : baseH;

      comp.width = sw;
      comp.height = sh;
      comp.getContext("2d").drawImage(baseCanvas, sx, sy, sw, sh, 0, 0, sw, sh);

      const finalUrl = comp.toDataURL("image/png");
      const pngImg = await outDoc.embedPng(finalUrl);
      const ptW = (sw / renderScale);
      const ptH = (sh / renderScale);
      const pdfPage = outDoc.addPage([ptW, ptH]);
      pdfPage.drawImage(pngImg, { x: 0, y: 0, width: ptW, height: ptH });
      return pdfPage;
    }

    // Export & Flatten Edited/Cropped PDF
    root.querySelector("#ed-apply-btn").onclick = async () => {
      // Auto-commit any active crop frame before exporting
      if (croppingPageId) commitCrop(false);

      const btn = root.querySelector("#ed-apply-btn");
      btn.disabled = true;
      btn.textContent = "Applying changes...";
      const t0 = performance.now();

      try {
        const srcDoc = await window.PDFLib.PDFDocument.load(pdfBytes.slice(0));
        const outDoc = await window.PDFLib.PDFDocument.create();
        const alive = pages.filter((p) => !p.deleted);

        const hexToPdfRgb = (hexStr) => {
          const clean = String(hexStr || "#ffffff").replace("#", "").trim();
          const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "f");
          const r = parseInt(full.slice(0, 2), 16);
          const g = parseInt(full.slice(2, 4), 16);
          const b = parseInt(full.slice(4, 6), 16);
          return window.PDFLib.rgb(
            (Number.isNaN(r) ? 255 : r) / 255,
            (Number.isNaN(g) ? 255 : g) / 255,
            (Number.isNaN(b) ? 255 : b) / 255
          );
        };

        const parseHexBytes = (hexStr) => {
          const clean = String(hexStr || "#ffffff").replace("#", "").trim();
          const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean.padEnd(6, "f");
          const r = parseInt(full.slice(0, 2), 16);
          const g = parseInt(full.slice(2, 4), 16);
          const b = parseInt(full.slice(4, 6), 16);
          return [
            Number.isNaN(r) ? 255 : r,
            Number.isNaN(g) ? 255 : g,
            Number.isNaN(b) ? 255 : b,
          ];
        };

        for (const pObj of alive) {
          const fc = pObj.fabricCanvas;
          if (pObj.clearSnapGuides) pObj.clearSnapGuides();
          const allObjs = fc ? fc.getObjects().filter((o) => !o.isCropBox) : [];
          const linkObjs = allObjs.filter((o) => o.linkUrl);
          const whiteoutObjs = allObjs.filter((o) => o.isWhiteout);
          const maskObjs = allObjs.filter((o) => o.isMask);
          const vectorPatchObjs = [...maskObjs, ...whiteoutObjs];

          // Determine if page has rotation (user-applied or embedded in source PDF)
          let sourceRot = 0;
          let copiedPage = null;
          if (pObj.sourcePageIndex !== null) {
            const [copied] = await outDoc.copyPages(srcDoc, [pObj.sourcePageIndex]);
            copiedPage = copied;
            sourceRot = ((copied.getRotation().angle || 0) % 360 + 360) % 360;
          }
          const totalRot = (sourceRot + (pObj.rotation || 0)) % 360;
          const hasAnyVisual = allObjs.filter((o) => !o.linkUrl).length > 0;
          const needsComposite = Boolean(recolorConfig) || (totalRot !== 0 && (hasAnyVisual || Boolean(pObj.crop)));

          // Re-sample exact background fills for all whiteout/erase patches
          whiteoutObjs.forEach((wo) => {
            wo._savedStroke = wo.stroke;
            wo._savedStrokeWidth = wo.strokeWidth;
            wo._savedDash = wo.strokeDashArray;
            const autoBg = pObj.pdfCanvas
              ? sampleBoxFill(
                  pObj.pdfCanvas,
                  wo.left || 0,
                  wo.top || 0,
                  wo.getScaledWidth(),
                  wo.getScaledHeight()
                )
              : (wo.fill || "#ffffff");
            wo.set({
              fill: autoBg,
              stroke: null,
              strokeWidth: 0,
              strokeDashArray: null,
              objectCaching: false,
              dirty: true,
            });
          });
          maskObjs.forEach((m) => {
            m.set({ stroke: null, strokeWidth: 0, objectCaching: false, dirty: true });
          });

          // Hide link guides always; on vector PDF pages ALSO hide whiteout/mask rects from the transparent PNG
          // so PDFium/Acrobat NEVER produces a 1px dark alpha-fringe outline around erased areas!
          linkObjs.forEach((lo) => lo.set({ visible: false, dirty: true }));
          if (!needsComposite) {
            vectorPatchObjs.forEach((po) => po.set({ visible: false, dirty: true }));
          }

          const visualObjs = allObjs.filter((o) => o.visible !== false);
          let overlayPngUrl = null;
          if (fc && visualObjs.length > 0) {
            fc.getObjects().forEach((o) => {
              if (o.isEditing && typeof o.exitEditing === "function") o.exitEditing();
            });
            fc.discardActiveObject().renderAll();
            // Export overlay at 300+ DPI print sharpness regardless of zoom level
            const exportMult = Math.max(3, Math.ceil(4.2 / zoomScale));
            overlayPngUrl = fc.toDataURL({ format: "png", multiplier: exportMult });
          }

          if (needsComposite) {
            // High-DPI composite guarantees 100% accurate alignment for rotated + annotated/cropped pages
            await exportCompositePage(outDoc, pObj, overlayPngUrl);
          } else {
            let pdfPage;
            if (copiedPage) {
              if (pObj.rotation) {
                copiedPage.setRotation(window.PDFLib.degrees(totalRot));
              }
              pdfPage = outDoc.addPage(copiedPage);
            } else {
              const blankSize = pObj.rotation % 180 !== 0 ? [841.89, 595.28] : [595.28, 841.89];
              pdfPage = outDoc.addPage(blankSize);
            }

            const cb = typeof pdfPage.getCropBox === "function" ? pdfPage.getCropBox() : null;
            const sizeBox = pdfPage.getSize();
            const originX = cb ? cb.x || 0 : 0;
            const originY = cb ? cb.y || 0 : 0;
            const pdfW = cb && cb.width ? cb.width : sizeBox.width;
            const pdfH = cb && cb.height ? cb.height : sizeBox.height;
            const scaleX = pdfW / pObj.width;
            const scaleY = pdfH / pObj.height;

            // Draw ALL whiteout/erase & text-mask patches as 100% NATIVE PDF vector rectangles (ZERO border, ZERO alpha halo!)
            vectorPatchObjs.forEach((po) => {
              const left = originX + (po.left || 0) * scaleX;
              const top = (po.top || 0) * scaleY;
              const w = Math.max(1, po.getScaledWidth() * scaleX);
              const h = Math.max(1, po.getScaledHeight() * scaleY);
              const pdfY = originY + pdfH - top - h;
              const fill = po.fill;

              if (fill && typeof fill === "object" && Array.isArray(fill.colorStops) && fill.colorStops.length >= 2) {
                const c0 = parseHexBytes(fill.colorStops[0].color);
                const c1 = parseHexBytes(fill.colorStops[fill.colorStops.length - 1].color);
                const isHorizontal = fill.coords && Math.abs((fill.coords.x2 || 0) - (fill.coords.x1 || 0)) > Math.abs((fill.coords.y2 || 0) - (fill.coords.y1 || 0));
                const steps = 28;
                for (let s = 0; s < steps; s++) {
                  const t = s / (steps - 1);
                  const rr = (c0[0] + (c1[0] - c0[0]) * t) / 255;
                  const gg = (c0[1] + (c1[1] - c0[1]) * t) / 255;
                  const bb = (c0[2] + (c1[2] - c0[2]) * t) / 255;
                  const col = window.PDFLib.rgb(rr, gg, bb);
                  if (isHorizontal) {
                    const sw = w / steps;
                    pdfPage.drawRectangle({ x: left + s * sw, y: pdfY, width: sw + 0.4, height: h, color: col, borderWidth: 0 });
                  } else {
                    const sh = h / steps;
                    pdfPage.drawRectangle({ x: left, y: pdfY + h - (s + 1) * sh, width: w, height: sh + 0.4, color: col, borderWidth: 0 });
                  }
                }
              } else {
                pdfPage.drawRectangle({
                  x: left,
                  y: pdfY,
                  width: w,
                  height: h,
                  color: hexToPdfRgb(typeof fill === "string" ? fill : "#ffffff"),
                  borderWidth: 0,
                });
              }
            });

            // Add real clickable PDF URI annotations
            linkObjs.forEach((lo) => {
              const bound = lo.getBoundingRect();
              const x1 = originX + bound.left * scaleX;
              const x2 = originX + (bound.left + bound.width) * scaleX;
              const y2 = originY + pdfH - bound.top * scaleY;
              const y1 = originY + pdfH - (bound.top + bound.height) * scaleY;

              const linkAnnot = outDoc.context.register(
                outDoc.context.obj({
                  Type: "Annot",
                  Subtype: "Link",
                  Rect: [x1, y1, x2, y2],
                  Border: [0, 0, 0],
                  A: {
                    Type: "Action",
                    S: "URI",
                    URI: window.PDFLib.PDFString.of(lo.linkUrl),
                  },
                })
              );
              const existingAnnots = pdfPage.node.lookup(window.PDFLib.PDFName.of("Annots"));
              if (existingAnnots && existingAnnots.push) existingAnnots.push(linkAnnot);
              else pdfPage.node.set(window.PDFLib.PDFName.of("Annots"), outDoc.context.obj([linkAnnot]));
            });

            if (overlayPngUrl) {
              const pngImg = await outDoc.embedPng(overlayPngUrl);
              pdfPage.drawImage(pngImg, { x: originX, y: originY, width: pdfW, height: pdfH });
            }

            // Apply lossless vector CropBox + MediaBox
            if (pObj.crop) {
              const cropX = originX + pObj.crop.xPct * pdfW;
              const cropW = Math.max(10, pObj.crop.wPct * pdfW);
              const cropH = Math.max(10, pObj.crop.hPct * pdfH);
              const cropY = originY + Math.max(0, pdfH - (pObj.crop.yPct + pObj.crop.hPct) * pdfH);
              pdfPage.setCropBox(cropX, cropY, cropW, cropH);
              pdfPage.setMediaBox(cropX, cropY, cropW, cropH);
            }
          }

          // Restore editor guides & visibility (keep whiteouts clean/borderless WYSIWYG)
          linkObjs.forEach((lo) => lo.set({ visible: true, dirty: true }));
          vectorPatchObjs.forEach((po) => po.set({ visible: true, dirty: true }));
          if (fc) fc.renderAll();
        }

        const outBytes = await outDoc.save();
        const outName = pdfFile.name.replace(/\.pdf$/i, "") + "_edited.pdf";
        downloadBlob(new Blob([outBytes], { type: "application/pdf" }), outName);
        showToast("Edited PDF saved & downloaded!", "success");
        const croppedCount = alive.filter((p) => p.crop).length;
        logClientEvent({
          tool: "editor",
          original_filename: pdfFile.name,
          output_filename: outName,
          input_size_bytes: pdfFile.size,
          output_size_bytes: outBytes.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Edited ${alive.length}-page PDF locally${croppedCount ? ` (${croppedCount} cropped)` : ""}`,
        });
      } catch (err) {
        showToast(`Failed saving PDF: ${err.message}`, "error");
      } finally {
        btn.disabled = false;
        btn.innerHTML = `Apply changes <span>›</span>`;
      }
    };
  }

  window.PDFEditorTool = { mount: mountEditorTool };
})();
