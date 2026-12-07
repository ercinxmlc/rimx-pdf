/**
 * Local-First Client-Side PDF Tools using pdf-lib and PDF.js.
 * Files never leave the user's browser.
 */
(function () {
  const { formatBytes, downloadBlob, showToast, logClientEvent, parsePageRanges } =
    window.PDFSuiteUtils;

  function ensurePdfJsWorker() {
    if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc =
        "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
    }
  }

  async function renderPdfThumbnails(arrayBuffer, container, options = {}) {
    ensurePdfJsWorker();
    const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer.slice(0) }).promise;
    const total = pdf.numPages;
    container.innerHTML = "";

    const pageStates = [];
    for (let i = 1; i <= total; i++) {
      pageStates.push({ pageNum: i, selected: true, rotation: 0, deleted: false });
    }

    for (let i = 1; i <= total; i++) {
      const page = await pdf.getPage(i);
      const viewport = page.getViewport({ scale: 0.35 });
      const card = document.createElement("div");
      card.className =
        "relative group border-2 rounded-xl p-2 bg-white flex flex-col items-center gap-2 transition cursor-pointer select-none border-emerald-500 shadow-sm";
      card.dataset.page = String(i);

      const canvasWrap = document.createElement("div");
      canvasWrap.className = "w-full flex items-center justify-center overflow-hidden rounded bg-slate-50 min-h-[140px]";
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.className = "max-w-full h-auto transition-transform duration-200";
      const ctx = canvas.getContext("2d");
      await page.render({ canvasContext: ctx, viewport }).promise;
      canvasWrap.appendChild(canvas);

      const footer = document.createElement("div");
      footer.className = "w-full flex items-center justify-between text-xs text-slate-600 px-1";
      footer.innerHTML = `<span class="font-semibold">Page ${i}</span>`;

      if (options.mode === "organize") {
        const controls = document.createElement("div");
        controls.className = "flex items-center gap-1";

        const rotBtn = document.createElement("button");
        rotBtn.type = "button";
        rotBtn.className = "px-2 py-1 rounded bg-slate-100 hover:bg-emerald-100 text-slate-700 font-medium";
        rotBtn.textContent = "↻ 90°";
        rotBtn.onclick = (e) => {
          e.stopPropagation();
          const st = pageStates[i - 1];
          st.rotation = (st.rotation + 90) % 360;
          canvas.style.transform = `rotate(${st.rotation}deg)`;
        };

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "px-2 py-1 rounded bg-slate-100 hover:bg-rose-100 text-rose-600 font-medium";
        delBtn.textContent = "✕";
        delBtn.title = "Toggle delete page";
        delBtn.onclick = (e) => {
          e.stopPropagation();
          const st = pageStates[i - 1];
          st.deleted = !st.deleted;
          card.classList.toggle("opacity-40", st.deleted);
          card.classList.toggle("border-rose-400", st.deleted);
          card.classList.toggle("border-emerald-500", !st.deleted);
        };

        controls.append(rotBtn, delBtn);
        footer.appendChild(controls);
      } else if (options.mode === "split") {
        const badge = document.createElement("span");
        badge.className = "px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium";
        badge.textContent = "Keep";
        footer.appendChild(badge);

        card.onclick = () => {
          const st = pageStates[i - 1];
          st.selected = !st.selected;
          card.classList.toggle("border-emerald-500", st.selected);
          card.classList.toggle("border-slate-200", !st.selected);
          card.classList.toggle("opacity-50", !st.selected);
          badge.textContent = st.selected ? "Keep" : "Skip";
          badge.className = st.selected
            ? "px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-medium"
            : "px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-medium";
          if (options.onSelectionChange) options.onSelectionChange(pageStates);
        };
      }

      card.append(canvasWrap, footer);
      container.appendChild(card);
    }

    return { total, pageStates };
  }

  /* -------------------- 1. MERGE PDF -------------------- */
  function mountMergeTool(root) {
    const files = [];
    root.innerHTML = `
      <div class="space-y-4">
        <div id="merge-drop" class="border-2 border-dashed border-emerald-300 bg-emerald-50/50 rounded-2xl p-8 text-center cursor-pointer hover:bg-emerald-50 transition">
          <input id="merge-input" type="file" accept="application/pdf" multiple class="hidden" />
          <div class="text-3xl mb-2">📑</div>
          <p class="font-semibold text-slate-800">Drop multiple PDF files here or click to browse</p>
          <p class="text-xs text-slate-500 mt-1">100% local in your browser — instant & private</p>
        </div>
        <ul id="merge-list" class="space-y-2"></ul>
        <div class="flex items-center justify-between pt-2">
          <span id="merge-meta" class="text-xs text-slate-500">Add at least 2 PDFs to merge.</span>
          <button id="merge-run" disabled class="px-5 py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700 disabled:opacity-40 transition">
            Merge PDFs
          </button>
        </div>
      </div>
    `;

    const drop = root.querySelector("#merge-drop");
    const input = root.querySelector("#merge-input");
    const listEl = root.querySelector("#merge-list");
    const metaEl = root.querySelector("#merge-meta");
    const runBtn = root.querySelector("#merge-run");

    function renderList() {
      listEl.innerHTML = "";
      files.forEach((f, idx) => {
        const li = document.createElement("li");
        li.className = "flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5";
        li.innerHTML = `
          <div class="flex items-center gap-3 min-w-0">
            <span class="w-6 h-6 rounded-full bg-emerald-100 text-emerald-700 text-xs font-bold flex items-center justify-center">${idx + 1}</span>
            <div class="truncate">
              <div class="text-sm font-medium text-slate-800 truncate">${f.name}</div>
              <div class="text-xs text-slate-500">${formatBytes(f.size)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button data-act="up" class="px-2 py-1 text-xs rounded bg-white border hover:bg-slate-100">↑</button>
            <button data-act="down" class="px-2 py-1 text-xs rounded bg-white border hover:bg-slate-100">↓</button>
            <button data-act="del" class="px-2 py-1 text-xs rounded bg-white border text-rose-600 hover:bg-rose-50">✕</button>
          </div>
        `;
        li.querySelector('[data-act="up"]').onclick = () => {
          if (idx > 0) {
            [files[idx - 1], files[idx]] = [files[idx], files[idx - 1]];
            renderList();
          }
        };
        li.querySelector('[data-act="down"]').onclick = () => {
          if (idx < files.length - 1) {
            [files[idx + 1], files[idx]] = [files[idx], files[idx + 1]];
            renderList();
          }
        };
        li.querySelector('[data-act="del"]').onclick = () => {
          files.splice(idx, 1);
          renderList();
        };
        listEl.appendChild(li);
      });
      runBtn.disabled = files.length < 2;
      const totalSize = files.reduce((acc, f) => acc + f.size, 0);
      metaEl.textContent = files.length
        ? `${files.length} file(s) • ${formatBytes(totalSize)}`
        : "Add at least 2 PDFs to merge.";
    }

    function addFiles(newFiles) {
      for (const f of newFiles) {
        if (f.name.toLowerCase().endsWith(".pdf")) files.push(f);
      }
      renderList();
    }

    drop.onclick = () => input.click();
    input.onchange = () => { addFiles(input.files); input.value = ""; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("bg-emerald-100/60"); };
    drop.ondragleave = () => drop.classList.remove("bg-emerald-100/60");
    drop.ondrop = (e) => {
      e.preventDefault();
      drop.classList.remove("bg-emerald-100/60");
      addFiles(e.dataTransfer.files);
    };

    runBtn.onclick = async () => {
      runBtn.disabled = true;
      runBtn.textContent = "Merging...";
      const t0 = performance.now();
      try {
        const merged = await window.PDFLib.PDFDocument.create();
        let totalIn = 0;
        for (const f of files) {
          totalIn += f.size;
          const bytes = await f.arrayBuffer();
          const doc = await window.PDFLib.PDFDocument.load(bytes);
          const copied = await merged.copyPages(doc, doc.getPageIndices());
          copied.forEach((p) => merged.addPage(p));
        }
        const outBytes = await merged.save();
        const blob = new Blob([outBytes], { type: "application/pdf" });
        const outName = "merged_document.pdf";
        downloadBlob(blob, outName);
        showToast(`Merged ${files.length} PDFs (${merged.getPageCount()} pages)!`, "success");
        logClientEvent({
          tool: "merge",
          original_filename: files.map((f) => f.name).join(", ").slice(0, 200),
          output_filename: outName,
          input_size_bytes: totalIn,
          output_size_bytes: outBytes.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Merged ${files.length} PDFs (${merged.getPageCount()} pages) locally`,
        });
      } catch (err) {
        showToast(`Merge failed: ${err.message}`, "error");
      } finally {
        runBtn.disabled = files.length < 2;
        runBtn.textContent = "Merge PDFs";
      }
    };
  }

  /* -------------------- 2. SPLIT / EXTRACT PAGES -------------------- */
  function mountSplitTool(root) {
    let currentFile = null;
    let currentBuffer = null;
    let totalPages = 0;
    let states = [];

    root.innerHTML = `
      <div class="space-y-4">
        <div id="split-drop" class="border-2 border-dashed border-emerald-300 bg-emerald-50/50 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition">
          <input id="split-input" type="file" accept="application/pdf" class="hidden" />
          <p class="font-semibold text-slate-800">Select or drop a PDF to split / extract pages</p>
          <p class="text-xs text-slate-500 mt-1">Click thumbnails to toggle pages or type ranges below</p>
        </div>
        <div id="split-controls" class="hidden space-y-4">
          <div class="flex flex-wrap items-center gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
            <label class="text-xs font-semibold text-slate-600">Page Range (optional):</label>
            <input id="split-range" type="text" placeholder="e.g. 1-3, 5" class="px-3 py-1.5 text-sm border rounded-lg bg-white w-48 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
            <button id="split-apply-range" class="px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 text-white hover:bg-slate-700">Apply Range</button>
            <div class="ml-auto flex items-center gap-2">
              <button id="split-run" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700">Extract Selected Pages</button>
            </div>
          </div>
          <div id="split-grid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3 max-h-[420px] overflow-y-auto p-1"></div>
        </div>
      </div>
    `;

    const drop = root.querySelector("#split-drop");
    const input = root.querySelector("#split-input");
    const controls = root.querySelector("#split-controls");
    const grid = root.querySelector("#split-grid");
    const rangeInput = root.querySelector("#split-range");
    const applyBtn = root.querySelector("#split-apply-range");
    const runBtn = root.querySelector("#split-run");

    async function loadFile(file) {
      if (!file) return;
      currentFile = file;
      currentBuffer = await file.arrayBuffer();
      controls.classList.remove("hidden");
      grid.innerHTML = `<div class="col-span-full text-center py-8 text-sm text-slate-500">Rendering page previews...</div>`;
      const res = await renderPdfThumbnails(currentBuffer, grid, { mode: "split" });
      totalPages = res.total;
      states = res.pageStates;
      rangeInput.value = `1-${totalPages}`;
    }

    drop.onclick = () => input.click();
    input.onchange = () => loadFile(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); };

    applyBtn.onclick = () => {
      const picked = new Set(parsePageRanges(rangeInput.value, totalPages));
      if (!picked.size) return showToast("Enter a valid page range (e.g. 1-2, 4).", "warning");
      states.forEach((st) => {
        st.selected = picked.has(st.pageNum);
        const card = grid.querySelector(`[data-page="${st.pageNum}"]`);
        if (card) {
          card.classList.toggle("border-emerald-500", st.selected);
          card.classList.toggle("border-slate-200", !st.selected);
          card.classList.toggle("opacity-50", !st.selected);
          const badge = card.querySelector("span:last-child");
          if (badge) badge.textContent = st.selected ? "Keep" : "Skip";
        }
      });
    };

    runBtn.onclick = async () => {
      const selectedIndices = states.filter((s) => s.selected).map((s) => s.pageNum - 1);
      if (!selectedIndices.length) return showToast("Select at least one page.", "warning");
      const t0 = performance.now();
      try {
        const srcDoc = await window.PDFLib.PDFDocument.load(currentBuffer.slice(0));
        const outDoc = await window.PDFLib.PDFDocument.create();
        const copied = await outDoc.copyPages(srcDoc, selectedIndices);
        copied.forEach((p) => outDoc.addPage(p));
        const outBytes = await outDoc.save();
        const outName = currentFile.name.replace(/\.pdf$/i, "") + "_extracted.pdf";
        downloadBlob(new Blob([outBytes], { type: "application/pdf" }), outName);
        showToast(`Extracted ${selectedIndices.length} page(s)!`, "success");
        logClientEvent({
          tool: "split",
          original_filename: currentFile.name,
          output_filename: outName,
          input_size_bytes: currentFile.size,
          output_size_bytes: outBytes.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Extracted ${selectedIndices.length}/${totalPages} pages locally`,
        });
      } catch (err) {
        showToast(`Split failed: ${err.message}`, "error");
      }
    };
  }

  /* -------------------- 3. ROTATE & ORGANIZE -------------------- */
  function mountOrganizeTool(root) {
    let currentFile = null;
    let currentBuffer = null;
    let states = [];

    root.innerHTML = `
      <div class="space-y-4">
        <div id="org-drop" class="border-2 border-dashed border-emerald-300 bg-emerald-50/50 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition">
          <input id="org-input" type="file" accept="application/pdf" class="hidden" />
          <p class="font-semibold text-slate-800">Select or drop a PDF to rotate or delete pages</p>
        </div>
        <div id="org-controls" class="hidden space-y-4">
          <div class="flex items-center justify-between bg-slate-50 p-3 rounded-xl border border-slate-200">
            <span class="text-xs text-slate-600">Rotate individual pages 90° or mark pages for deletion.</span>
            <button id="org-run" class="px-4 py-2 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700">Apply & Download</button>
          </div>
          <div id="org-grid" class="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-5 gap-3 max-h-[420px] overflow-y-auto p-1"></div>
        </div>
      </div>
    `;

    const drop = root.querySelector("#org-drop");
    const input = root.querySelector("#org-input");
    const controls = root.querySelector("#org-controls");
    const grid = root.querySelector("#org-grid");
    const runBtn = root.querySelector("#org-run");

    async function loadFile(file) {
      if (!file) return;
      currentFile = file;
      currentBuffer = await file.arrayBuffer();
      controls.classList.remove("hidden");
      grid.innerHTML = `<div class="col-span-full text-center py-8 text-sm text-slate-500">Rendering page previews...</div>`;
      const res = await renderPdfThumbnails(currentBuffer, grid, { mode: "organize" });
      states = res.pageStates;
    }

    drop.onclick = () => input.click();
    input.onchange = () => loadFile(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); };

    runBtn.onclick = async () => {
      const kept = states.filter((s) => !s.deleted);
      if (!kept.length) return showToast("You cannot delete every page.", "warning");
      const t0 = performance.now();
      try {
        const srcDoc = await window.PDFLib.PDFDocument.load(currentBuffer.slice(0));
        const outDoc = await window.PDFLib.PDFDocument.create();
        for (const st of kept) {
          const [page] = await outDoc.copyPages(srcDoc, [st.pageNum - 1]);
          if (st.rotation) {
            const currentRot = page.getRotation().angle || 0;
            page.setRotation(window.PDFLib.degrees((currentRot + st.rotation) % 360));
          }
          outDoc.addPage(page);
        }
        const outBytes = await outDoc.save();
        const outName = currentFile.name.replace(/\.pdf$/i, "") + "_organized.pdf";
        downloadBlob(new Blob([outBytes], { type: "application/pdf" }), outName);
        showToast("Saved organized PDF!", "success");
        logClientEvent({
          tool: "organize",
          original_filename: currentFile.name,
          output_filename: outName,
          input_size_bytes: currentFile.size,
          output_size_bytes: outBytes.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Kept ${kept.length}/${states.length} pages with rotations locally`,
        });
      } catch (err) {
        showToast(`Failed: ${err.message}`, "error");
      }
    };
  }

  /* -------------------- 4. WATERMARK PDF -------------------- */
  function mountWatermarkTool(root) {
    let currentFile = null;
    root.innerHTML = `
      <div class="space-y-4">
        <div id="wm-drop" class="border-2 border-dashed border-emerald-300 bg-emerald-50/50 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition">
          <input id="wm-input" type="file" accept="application/pdf" class="hidden" />
          <p id="wm-label" class="font-semibold text-slate-800">Select or drop a PDF to add a text watermark</p>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Watermark Text</label>
            <input id="wm-text" type="text" value="CONFIDENTIAL" class="w-full px-3 py-2 text-sm border rounded-xl" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Font Size</label>
            <input id="wm-size" type="number" value="48" min="12" max="120" class="w-full px-3 py-2 text-sm border rounded-xl" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Opacity (0.1 - 1.0)</label>
            <input id="wm-opacity" type="number" value="0.25" step="0.05" min="0.05" max="1" class="w-full px-3 py-2 text-sm border rounded-xl" />
          </div>
        </div>
        <div class="flex justify-end">
          <button id="wm-run" disabled class="px-5 py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700 disabled:opacity-40">
            Add Watermark & Download
          </button>
        </div>
      </div>
    `;
    const drop = root.querySelector("#wm-drop");
    const input = root.querySelector("#wm-input");
    const label = root.querySelector("#wm-label");
    const runBtn = root.querySelector("#wm-run");

    function setFile(f) {
      if (!f) return;
      currentFile = f;
      label.textContent = `Selected: ${f.name} (${formatBytes(f.size)})`;
      runBtn.disabled = false;
    }

    drop.onclick = () => input.click();
    input.onchange = () => setFile(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); setFile(e.dataTransfer.files[0]); };

    runBtn.onclick = async () => {
      const text = root.querySelector("#wm-text").value.trim() || "CONFIDENTIAL";
      const size = parseInt(root.querySelector("#wm-size").value, 10) || 48;
      const opacity = Math.min(1, Math.max(0.05, parseFloat(root.querySelector("#wm-opacity").value) || 0.25));
      const t0 = performance.now();
      try {
        const bytes = await currentFile.arrayBuffer();
        const doc = await window.PDFLib.PDFDocument.load(bytes);
        const font = await doc.embedFont(window.PDFLib.StandardFonts.HelveticaBold);
        for (const page of doc.getPages()) {
          const { width, height } = page.getSize();
          const textWidth = font.widthOfTextAtSize(text, size);
          page.drawText(text, {
            x: (width - textWidth * 0.7) / 2,
            y: height / 2,
            size,
            font,
            color: window.PDFLib.rgb(0.4, 0.45, 0.5),
            opacity,
            rotate: window.PDFLib.degrees(35),
          });
        }
        const outBytes = await doc.save();
        const outName = currentFile.name.replace(/\.pdf$/i, "") + "_watermarked.pdf";
        downloadBlob(new Blob([outBytes], { type: "application/pdf" }), outName);
        showToast("Watermark applied!", "success");
        logClientEvent({
          tool: "watermark",
          original_filename: currentFile.name,
          output_filename: outName,
          input_size_bytes: currentFile.size,
          output_size_bytes: outBytes.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Added "${text}" watermark locally`,
        });
      } catch (err) {
        showToast(`Watermark failed: ${err.message}`, "error");
      }
    };
  }

  /* -------------------- 5. IMAGES TO PDF -------------------- */
  function mountImagesToPdfTool(root) {
    const images = [];
    root.innerHTML = `
      <div class="space-y-4">
        <div id="img-drop" class="border-2 border-dashed border-emerald-300 bg-emerald-50/50 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition">
          <input id="img-input" type="file" accept="image/png,image/jpeg" multiple class="hidden" />
          <p class="font-semibold text-slate-800">Drop PNG or JPG images here</p>
          <p class="text-xs text-slate-500 mt-1">Each image becomes a clean PDF page locally in your browser</p>
        </div>
        <div id="img-list" class="flex flex-wrap gap-2"></div>
        <div class="flex justify-end">
          <button id="img-run" disabled class="px-5 py-2.5 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-700 disabled:opacity-40">
            Create PDF
          </button>
        </div>
      </div>
    `;
    const drop = root.querySelector("#img-drop");
    const input = root.querySelector("#img-input");
    const listEl = root.querySelector("#img-list");
    const runBtn = root.querySelector("#img-run");

    function render() {
      listEl.innerHTML = images
        .map(
          (f, i) =>
            `<span class="px-3 py-1.5 rounded-full bg-slate-100 text-xs font-medium text-slate-700">${i + 1}. ${f.name}</span>`
        )
        .join("");
      runBtn.disabled = images.length === 0;
    }

    function add(fileList) {
      for (const f of fileList) {
        if (f.type === "image/png" || f.type === "image/jpeg") images.push(f);
      }
      render();
    }

    drop.onclick = () => input.click();
    input.onchange = () => { add(input.files); input.value = ""; };
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); add(e.dataTransfer.files); };

    runBtn.onclick = async () => {
      const t0 = performance.now();
      try {
        const doc = await window.PDFLib.PDFDocument.create();
        let totalIn = 0;
        for (const f of images) {
          totalIn += f.size;
          const bytes = await f.arrayBuffer();
          const img = f.type === "image/png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
          const page = doc.addPage([img.width, img.height]);
          page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
        }
        const outBytes = await doc.save();
        downloadBlob(new Blob([outBytes], { type: "application/pdf" }), "images_combined.pdf");
        showToast(`Created PDF from ${images.length} image(s)!`, "success");
        logClientEvent({
          tool: "images_to_pdf",
          original_filename: `${images.length}_images`,
          output_filename: "images_combined.pdf",
          input_size_bytes: totalIn,
          output_size_bytes: outBytes.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Combined ${images.length} images into PDF locally`,
        });
      } catch (err) {
        showToast(`Failed: ${err.message}`, "error");
      }
    };
  }

  window.PDFClientTools = {
    merge: mountMergeTool,
    split: mountSplitTool,
    organize: mountOrganizeTool,
    watermark: mountWatermarkTool,
    images_to_pdf: mountImagesToPdfTool,
  };
})();
