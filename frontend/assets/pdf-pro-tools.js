/**
 * RimX Pro Tools UI:
 * - Compare PDF (Visual Red/Green Diff Viewer)
 * - PDF to Audio (Text-to-Speech Reader with Play/Pause/Stop/Speed/Voice)
 */
(function () {
  const { apiUrl, formatBytes, showToast, logClientEvent } = window.PDFSuiteUtils;

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  /* -------------------- 1. COMPARE PDF (DIFF VIEWER) -------------------- */
  function mountCompareTool(root) {
    let fileA = null;
    let fileB = null;

    root.innerHTML = `
      <div class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div id="cmp-drop-a" class="border-2 border-dashed border-rose-300 bg-rose-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-rose-50 transition">
            <input id="cmp-in-a" type="file" accept="application/pdf" class="hidden" />
            <div class="text-2xl mb-1">📄</div>
            <div id="cmp-lbl-a" class="text-xs font-bold text-slate-700">Original PDF (Version A)</div>
            <div class="text-[11px] text-slate-500 mt-0.5">Click or drop first PDF</div>
          </div>
          <div id="cmp-drop-b" class="border-2 border-dashed border-emerald-300 bg-emerald-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition">
            <input id="cmp-in-b" type="file" accept="application/pdf" class="hidden" />
            <div class="text-2xl mb-1">📑</div>
            <div id="cmp-lbl-b" class="text-xs font-bold text-slate-700">Modified PDF (Version B)</div>
            <div class="text-[11px] text-slate-500 mt-0.5">Click or drop second PDF</div>
          </div>
        </div>

        <div class="flex items-center justify-between">
          <span id="cmp-status" class="text-xs text-slate-500">Select two PDFs to highlight differences.</span>
          <button id="cmp-run" disabled class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold text-sm disabled:opacity-40 transition">
            Compare PDFs
          </button>
        </div>

        <div id="cmp-out" class="hidden space-y-3 max-h-[420px] overflow-y-auto pr-1"></div>
      </div>
    `;

    const dropA = root.querySelector("#cmp-drop-a");
    const dropB = root.querySelector("#cmp-drop-b");
    const inA = root.querySelector("#cmp-in-a");
    const inB = root.querySelector("#cmp-in-b");
    const lblA = root.querySelector("#cmp-lbl-a");
    const lblB = root.querySelector("#cmp-lbl-b");
    const runBtn = root.querySelector("#cmp-run");
    const status = root.querySelector("#cmp-status");
    const out = root.querySelector("#cmp-out");

    const checkReady = () => { runBtn.disabled = !(fileA && fileB); };
    const setA = (f) => { if (!f) return; fileA = f; lblA.textContent = `${f.name} (${formatBytes(f.size)})`; checkReady(); };
    const setB = (f) => { if (!f) return; fileB = f; lblB.textContent = `${f.name} (${formatBytes(f.size)})`; checkReady(); };

    dropA.onclick = () => inA.click();
    dropB.onclick = () => inB.click();
    inA.onchange = () => setA(inA.files[0]);
    inB.onchange = () => setB(inB.files[0]);
    dropA.ondragover = (e) => e.preventDefault();
    dropB.ondragover = (e) => e.preventDefault();
    dropA.ondrop = (e) => { e.preventDefault(); setA(e.dataTransfer.files[0]); };
    dropB.ondrop = (e) => { e.preventDefault(); setB(e.dataTransfer.files[0]); };

    runBtn.onclick = async () => {
      runBtn.disabled = true;
      runBtn.textContent = "Comparing...";
      status.textContent = "Analyzing text differences page by page...";
      out.classList.add("hidden");

      try {
        const fd = new FormData();
        fd.append("file_a", fileA);
        fd.append("file_b", fileB);
        const res = await fetch(apiUrl("/api/tools/compare"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Compare failed");

        status.textContent = data.summary;
        out.classList.remove("hidden");
        out.innerHTML = `
          <div class="flex items-center gap-3 text-xs font-semibold bg-slate-100 rounded-xl px-4 py-2.5">
            <span class="text-emerald-700">+${data.total_added} added</span>
            <span class="text-rose-700">-${data.total_removed} removed</span>
            <span class="text-slate-500 ml-auto">${data.duration_ms} ms</span>
          </div>
          ${data.page_diffs
            .map(
              (p) => `
            <div class="border border-slate-200 rounded-xl overflow-hidden bg-white">
              <div class="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-bold">
                <span>Page ${p.page}</span>
                ${
                  p.identical
                    ? `<span class="text-emerald-600">✓ Identical</span>`
                    : `<span class="text-slate-600"><span class="text-emerald-600">+${p.added}</span> / <span class="text-rose-600">-${p.removed}</span></span>`
                }
              </div>
              ${
                p.identical
                  ? `<div class="px-3.5 py-2.5 text-xs text-slate-400">No text differences detected on this page.</div>`
                  : `<div class="font-mono text-[11px] divide-y divide-slate-100">${p.lines
                      .map((ln) => {
                        const cls =
                          ln.type === "add"
                            ? "bg-emerald-50 text-emerald-900"
                            : ln.type === "del"
                            ? "bg-rose-50 text-rose-900 line-through"
                            : "bg-white text-slate-500";
                        const prefix = ln.type === "add" ? "+ " : ln.type === "del" ? "- " : "  ";
                        return `<div class="px-3 py-1 whitespace-pre-wrap ${cls}">${prefix}${escapeHtml(ln.text)}</div>`;
                      })
                      .join("")}</div>`
              }
            </div>`
            )
            .join("")}
        `;
        showToast("PDF comparison complete!", "success");
      } catch (err) {
        status.textContent = err.message;
        showToast(err.message, "error");
      } finally {
        runBtn.disabled = false;
        runBtn.textContent = "Compare PDFs";
      }
    };
  }

  /* -------------------- 2. PDF TO AUDIO (TEXT-TO-SPEECH) -------------------- */
  function mountAudioTool(root) {
    let extractedText = "";
    let currentFile = null;

    root.innerHTML = `
      <div class="space-y-4">
        <div id="aud-drop" class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-indigo-50 transition">
          <input id="aud-in" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">🎧</div>
          <p id="aud-lbl" class="font-semibold text-slate-800">Drop a PDF to listen with Text-to-Speech</p>
          <p class="text-xs text-slate-500 mt-1">100% private in-browser reader with speed &amp; voice controls</p>
        </div>

        <div id="aud-controls" class="hidden space-y-3">
          <div class="flex flex-wrap items-center gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3">
            <button id="aud-play" class="px-4 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">▶ Play</button>
            <button id="aud-pause" class="px-3 py-1.5 rounded-lg bg-white border text-xs font-semibold hover:bg-slate-100">⏸ Pause / Resume</button>
            <button id="aud-stop" class="px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold hover:bg-rose-100">⏹ Stop</button>
            <select id="aud-rate" class="px-2 py-1.5 rounded-lg border text-xs bg-white ml-auto">
              <option value="0.8">0.8× Slow</option>
              <option value="1" selected>1.0× Normal</option>
              <option value="1.25">1.25× Fast</option>
              <option value="1.5">1.5× Faster</option>
            </select>
            <select id="aud-voice" class="px-2 py-1.5 rounded-lg border text-xs bg-white max-w-[200px]"></select>
          </div>
          <textarea id="aud-text" rows="8" class="w-full px-3.5 py-2.5 text-xs border border-slate-200 rounded-xl bg-white leading-relaxed"></textarea>
        </div>
      </div>
    `;

    const drop = root.querySelector("#aud-drop");
    const input = root.querySelector("#aud-in");
    const lbl = root.querySelector("#aud-lbl");
    const controls = root.querySelector("#aud-controls");
    const textArea = root.querySelector("#aud-text");
    const voiceSel = root.querySelector("#aud-voice");
    const rateSel = root.querySelector("#aud-rate");

    function populateVoices() {
      const voices = window.speechSynthesis ? window.speechSynthesis.getVoices() : [];
      voiceSel.innerHTML = voices.length
        ? voices.map((v, i) => `<option value="${i}">${v.name} (${v.lang})</option>`).join("")
        : `<option value="">Default System Voice</option>`;
    }
    populateVoices();
    if (window.speechSynthesis) window.speechSynthesis.onvoiceschanged = populateVoices;

    async function loadPdf(file) {
      if (!file) return;
      currentFile = file;
      lbl.textContent = `Extracting text from ${file.name}...`;
      const t0 = performance.now();
      try {
        if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        }
        const buf = await file.arrayBuffer();
        const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
        const parts = [];
        for (let i = 1; i <= pdf.numPages; i++) {
          const page = await pdf.getPage(i);
          const tc = await page.getTextContent();
          parts.push(tc.items.map((it) => it.str).join(" "));
        }
        extractedText = parts.join("\n\n").trim();
        textArea.value = extractedText || "No selectable text found in this PDF (try OCR first).";
        lbl.textContent = `${file.name} (${pdf.numPages} page(s) ready to read)`;
        controls.classList.remove("hidden");
        logClientEvent({
          tool: "pdf_to_audio",
          original_filename: file.name,
          output_filename: "speech_playback",
          input_size_bytes: file.size,
          output_size_bytes: extractedText.length,
          duration_ms: Math.round(performance.now() - t0),
          details: `Loaded ${extractedText.length} chars for Text-to-Speech`,
        });
      } catch (err) {
        showToast(`Failed reading PDF: ${err.message}`, "error");
      }
    }

    drop.onclick = () => input.click();
    input.onchange = () => loadPdf(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); loadPdf(e.dataTransfer.files[0]); };

    root.querySelector("#aud-play").onclick = () => {
      if (!window.speechSynthesis) return showToast("SpeechSynthesis is not supported in this browser.", "error");
      const txt = textArea.value.trim();
      if (!txt) return;
      window.speechSynthesis.cancel();
      const utt = new SpeechSynthesisUtterance(txt);
      utt.rate = parseFloat(rateSel.value) || 1.0;
      const voices = window.speechSynthesis.getVoices();
      const vIdx = parseInt(voiceSel.value, 10);
      if (!isNaN(vIdx) && voices[vIdx]) utt.voice = voices[vIdx];
      window.speechSynthesis.speak(utt);
      showToast("Reading PDF aloud...", "info");
    };

    root.querySelector("#aud-pause").onclick = () => {
      if (!window.speechSynthesis) return;
      if (window.speechSynthesis.paused) window.speechSynthesis.resume();
      else window.speechSynthesis.pause();
    };

    root.querySelector("#aud-stop").onclick = () => {
      if (window.speechSynthesis) window.speechSynthesis.cancel();
    };
  }

  /* -------------------- 3. AI PDF CHAT & SUMMARIZER -------------------- */
  function mountAiChatTool(root) {
    let selectedFile = null;
    root.innerHTML = `
      <div class="space-y-4">
        <div id="ai-drop" class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-indigo-50 transition">
          <input id="ai-in" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">🤖</div>
          <p id="ai-lbl" class="font-semibold text-slate-800">Drop a PDF to Summarize or Ask Questions</p>
          <p class="text-xs text-slate-500 mt-1">Works offline automatically • Optionally connects to local Ollama or Gemini API</p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input id="ai-question" type="text" placeholder="Ask anything about this PDF (leave blank for 1-click summary)..." class="sm:col-span-2 px-3.5 py-2.5 text-sm border rounded-xl bg-white" />
          <div class="flex gap-2">
            <button id="ai-sum-btn" disabled class="flex-1 px-3 py-2.5 rounded-xl bg-slate-800 text-white text-xs font-semibold hover:bg-slate-700 disabled:opacity-40">Summarize</button>
            <button id="ai-ask-btn" disabled class="flex-1 px-3 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-xs font-semibold disabled:opacity-40">Ask PDF</button>
          </div>
        </div>

        <div id="ai-answer-box" class="hidden rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-2">
          <div class="flex items-center justify-between text-[11px] font-semibold text-indigo-700">
            <span id="ai-engine-badge">Engine</span>
            <span id="ai-time"></span>
          </div>
          <div id="ai-answer" class="text-xs text-slate-800 whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto"></div>
        </div>
      </div>
    `;

    const drop = root.querySelector("#ai-drop");
    const input = root.querySelector("#ai-in");
    const lbl = root.querySelector("#ai-lbl");
    const qInput = root.querySelector("#ai-question");
    const sumBtn = root.querySelector("#ai-sum-btn");
    const askBtn = root.querySelector("#ai-ask-btn");
    const ansBox = root.querySelector("#ai-answer-box");

    const setFile = (f) => {
      if (!f) return;
      selectedFile = f;
      lbl.textContent = `${f.name} (${formatBytes(f.size)})`;
      sumBtn.disabled = false;
      askBtn.disabled = false;
    };
    drop.onclick = () => input.click();
    input.onchange = () => setFile(input.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); setFile(e.dataTransfer.files[0]); };

    async function runAi(mode) {
      if (!selectedFile) return;
      sumBtn.disabled = true;
      askBtn.disabled = true;
      ansBox.classList.remove("hidden");
      root.querySelector("#ai-answer").textContent = "Analyzing PDF...";
      try {
        const fd = new FormData();
        fd.append("file", selectedFile);
        fd.append("mode", mode);
        fd.append("question", qInput.value.trim());
        const res = await fetch(apiUrl("/api/tools/ai-chat"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Analysis failed");
        root.querySelector("#ai-engine-badge").textContent = `Engine: ${data.engine} • ${data.pages} page(s)`;
        root.querySelector("#ai-time").textContent = `${data.duration_ms} ms`;
        root.querySelector("#ai-answer").textContent = data.answer;
        if (window.RimxDoyel?.onTaskComplete) window.RimxDoyel.onTaskComplete();
      } catch (err) {
        root.querySelector("#ai-answer").textContent = err.message;
        showToast(err.message, "error");
      } finally {
        sumBtn.disabled = false;
        askBtn.disabled = false;
      }
    }

    sumBtn.onclick = () => runAi("summarize");
    askBtn.onclick = () => runAi("ask");
  }

  /* -------------------- 4. INVOICE / CV / CERTIFICATE GENERATOR -------------------- */
  function mountDocGeneratorTool(root) {
    const PRESETS = {
      invoice: {
        title: "INVOICE #1042",
        recipient: "Acme Corporation",
        sender: "RimX Studio",
        subtitle: "Date: 2026-12-07 • Due on Receipt",
        body: "UI/UX Design Package | 1 | 450\nPDF Suite Deployment | 2 | 125\nPriority Support | 1 | 80",
        qr: "https://rimx.local/invoice/1042",
      },
      certificate: {
        title: "Excellence in Engineering",
        recipient: "Arafat Yeasin",
        sender: "RimX Academy",
        subtitle: "Awarded on December 7, 2026",
        body: "For successfully completing the Advanced Software Architecture & PDF Systems program with distinction.",
        qr: "https://rimx.local/cert/CERT-2026-01",
      },
      cv: {
        title: "Full-Stack Software Engineer",
        recipient: "Arafat Yeasin",
        sender: "Dhaka, Bangladesh",
        subtitle: "arafat@example.com • github.com/rimx",
        body: "# Summary\nResults-driven engineer building fast Python FastAPI & modern web apps.\n# Experience\nLead Developer — Built RimX Local-First PDF Suite (49 tools)\n# Skills\nPython, FastAPI, SQLite, JavaScript, Tailwind CSS, Docker, Linux VPS",
        qr: "https://github.com/rimx",
      },
    };

    root.innerHTML = `
      <form id="gen-form" class="space-y-3.5">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Template Type</label>
            <select id="gen-type" name="doc_type" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
              <option value="invoice" selected>🧾 Invoice (Auto Totals)</option>
              <option value="certificate">🏆 Certificate</option>
              <option value="cv">👤 Resume / CV</option>
            </select>
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Document Title / Role</label>
            <input id="gen-title" name="title" type="text" required class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Recipient / Full Name</label>
            <input id="gen-recipient" name="recipient" type="text" required class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Sender / Issuer / Location</label>
            <input id="gen-sender" name="sender" type="text" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Subtitle / Date / Contact</label>
            <input id="gen-sub" name="subtitle" type="text" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
          <div>
            <label class="block text-xs font-semibold text-slate-600 mb-1">Verification QR URL (optional)</label>
            <input id="gen-qr" name="qr_text" type="text" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" />
          </div>
        </div>
        <div>
          <label class="block text-xs font-semibold text-slate-600 mb-1">Items / Details (Invoice: Item | Qty | Price • CV: # Heading + bullets)</label>
          <textarea id="gen-body" name="body_lines" rows="5" class="w-full px-3 py-2 text-xs font-mono border rounded-xl bg-white"></textarea>
        </div>
        <div class="flex items-center justify-between">
          <span id="gen-status" class="text-xs text-slate-500">Ready to generate PDF</span>
          <button id="gen-btn" type="submit" class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold text-sm">Generate PDF</button>
        </div>
      </form>
      <div id="gen-res" class="hidden mt-4 rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 flex items-center justify-between">
        <span id="gen-res-txt" class="text-xs font-semibold text-emerald-900"></span>
        <a id="gen-dl" href="#" download class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700">⬇ Download PDF</a>
      </div>
    `;

    const applyPreset = (key) => {
      const p = PRESETS[key] || PRESETS.invoice;
      root.querySelector("#gen-title").value = p.title;
      root.querySelector("#gen-recipient").value = p.recipient;
      root.querySelector("#gen-sender").value = p.sender;
      root.querySelector("#gen-sub").value = p.subtitle;
      root.querySelector("#gen-body").value = p.body;
      root.querySelector("#gen-qr").value = p.qr;
    };
    applyPreset("invoice");
    root.querySelector("#gen-type").onchange = (e) => applyPreset(e.target.value);

    root.querySelector("#gen-form").onsubmit = async (e) => {
      e.preventDefault();
      const btn = root.querySelector("#gen-btn");
      btn.disabled = true;
      btn.textContent = "Generating...";
      try {
        const fd = new FormData(e.target);
        const res = await fetch(apiUrl("/api/tools/generate-doc"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Generation failed");
        root.querySelector("#gen-res").classList.remove("hidden");
        root.querySelector("#gen-res-txt").textContent = `${data.output_filename} • ${data.details}`;
        const dl = root.querySelector("#gen-dl");
        dl.href = apiUrl(data.download_url);
        dl.download = data.output_filename;
        showToast("PDF generated!", "success");
        if (window.RimxDoyel?.onTaskComplete) window.RimxDoyel.onTaskComplete();
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Generate PDF";
      }
    };
  }

  /* -------------------- 5. RECENT FILES HISTORY (INDEXEDDB) -------------------- */
  function mountRecentHistoryTool(root) {
    root.innerHTML = `
      <div class="space-y-4">
        <div class="flex items-center justify-between">
          <p class="text-xs text-slate-500">Your last 10 browser-processed PDFs are safely stored locally in IndexedDB.</p>
          <button id="hist-clear" class="px-3 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 text-xs font-semibold hover:bg-rose-100">Clear History</button>
        </div>
        <div id="hist-list" class="space-y-2"></div>
      </div>
    `;

    const listEl = root.querySelector("#hist-list");
    async function refresh() {
      if (!window.RimxHistory) return;
      const items = await window.RimxHistory.list();
      if (!items.length) {
        listEl.innerHTML = `<div class="text-center py-10 text-xs text-slate-400">No recent local PDFs saved yet. Run Merge, Editor, Split, or Watermark and they will appear here automatically!</div>`;
        return;
      }
      listEl.innerHTML = items
        .map(
          (it) => `
          <div class="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5">
            <div class="min-w-0">
              <div class="text-xs font-bold text-slate-800 truncate">${escapeHtml(it.filename)}</div>
              <div class="text-[11px] text-slate-500">${formatBytes(it.size)} • ${new Date(it.createdAt).toLocaleString()}</div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button data-dl="${it.id}" class="px-3 py-1 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">⬇ Download</button>
              <button data-rm="${it.id}" class="px-2 py-1 rounded-lg bg-white border text-rose-600 text-xs hover:bg-rose-50">✕</button>
            </div>
          </div>`
        )
        .join("");

      listEl.querySelectorAll("[data-dl]").forEach((b) => {
        b.onclick = () => {
          const item = items.find((x) => x.id === b.dataset.dl);
          if (item) window.PDFSuiteUtils.downloadBlob(item.blob, item.filename, true);
        };
      });
      listEl.querySelectorAll("[data-rm]").forEach((b) => {
        b.onclick = async () => {
          await window.RimxHistory.remove(b.dataset.rm);
          refresh();
        };
      });
    }

    root.querySelector("#hist-clear").onclick = async () => {
      await window.RimxHistory.clear();
      refresh();
      showToast("Local history cleared", "info");
    };
    refresh();
  }

  /* -------------------- 6. DIGITAL CERTIFICATE SIGNING (PKI .p12/.pfx) -------------------- */
  function mountDigitalSignTool(root) {
    root.innerHTML = `
      <div class="space-y-4">
        <div class="flex gap-2 border-b border-slate-200 pb-2 text-xs font-semibold">
          <button data-ptab="sign" class="pki-tab px-3 py-1.5 rounded-lg bg-indigo-600 text-white">Sign PDF (.p12)</button>
          <button data-ptab="verify" class="pki-tab px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700">Verify Signature</button>
          <button data-ptab="gen" class="pki-tab px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700">Generate .p12 Cert</button>
        </div>

        <!-- Tab 1: Sign -->
        <form id="pki-sign-form" class="space-y-3">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label class="block text-xs font-semibold text-slate-600 mb-1">PDF File *</label><input name="file" type="file" accept="application/pdf" required class="w-full text-xs border rounded-xl p-2 bg-white" /></div>
            <div><label class="block text-xs font-semibold text-slate-600 mb-1">Certificate (.p12 / .pfx) *</label><input name="cert_file" type="file" accept=".p12,.pfx" required class="w-full text-xs border rounded-xl p-2 bg-white" /></div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label class="block text-xs font-semibold text-slate-600 mb-1">Certificate Password *</label><input name="cert_password" type="password" required class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
            <div><label class="block text-xs font-semibold text-slate-600 mb-1">Signing Reason</label><input name="reason" type="text" value="Approved & Digitally Signed" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          </div>
          <div class="flex justify-end"><button type="submit" class="px-5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">Cryptographically Sign PDF</button></div>
          <div id="pki-sign-res" class="hidden p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-xs">
            <span id="pki-sign-msg" class="font-semibold text-emerald-900"></span>
            <a id="pki-sign-dl" href="#" download class="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold">⬇ Download Signed PDF</a>
          </div>
        </form>

        <!-- Tab 2: Verify -->
        <form id="pki-verify-form" class="hidden space-y-3">
          <div><label class="block text-xs font-semibold text-slate-600 mb-1">Upload Signed PDF to Verify *</label><input name="file" type="file" accept="application/pdf" required class="w-full text-xs border rounded-xl p-2 bg-white" /></div>
          <div class="flex justify-end"><button type="submit" class="px-5 py-2 rounded-xl bg-slate-900 text-white text-xs font-semibold">Verify PKI Signature</button></div>
          <div id="pki-verify-res" class="hidden p-4 rounded-xl border text-xs space-y-1"></div>
        </form>

        <!-- Tab 3: Generate .p12 -->
        <form id="pki-gen-form" class="hidden space-y-3">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div><label class="block text-xs font-semibold text-slate-600 mb-1">Signer Full Name / CN *</label><input name="common_name" type="text" required value="RimX Signer" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
            <div><label class="block text-xs font-semibold text-slate-600 mb-1">Certificate Password *</label><input name="password" type="password" required placeholder="Choose password" class="w-full px-3 py-2 text-sm border rounded-xl bg-white" /></div>
          </div>
          <div class="flex justify-end"><button type="submit" class="px-5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold">Generate &amp; Download .p12</button></div>
        </form>
      </div>
    `;

    const tabs = { sign: root.querySelector("#pki-sign-form"), verify: root.querySelector("#pki-verify-form"), gen: root.querySelector("#pki-gen-form") };
    root.querySelectorAll(".pki-tab").forEach((b) => {
      b.onclick = () => {
        Object.entries(tabs).forEach(([k, el]) => el.classList.toggle("hidden", k !== b.dataset.ptab));
        root.querySelectorAll(".pki-tab").forEach((x) => {
          x.className = x === b ? "pki-tab px-3 py-1.5 rounded-lg bg-indigo-600 text-white" : "pki-tab px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700";
        });
      };
    });

    tabs.sign.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await fetch(apiUrl("/api/tools/sign-pki"), { method: "POST", body: new FormData(e.target) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Signing failed");
        root.querySelector("#pki-sign-res").classList.remove("hidden");
        root.querySelector("#pki-sign-msg").textContent = data.details;
        const dl = root.querySelector("#pki-sign-dl");
        dl.href = apiUrl(data.download_url);
        dl.download = data.output_filename;
        showToast("PDF digitally signed!", "success");
        if (window.RimxDoyel?.onTaskComplete) window.RimxDoyel.onTaskComplete();
      } catch (err) {
        showToast(err.message, "error");
      }
    };

    tabs.verify.onsubmit = async (e) => {
      e.preventDefault();
      const box = root.querySelector("#pki-verify-res");
      try {
        const res = await fetch(apiUrl("/api/tools/verify-pki"), { method: "POST", body: new FormData(e.target) });
        const d = await res.json();
        box.classList.remove("hidden");
        if (d.valid) {
          box.className = "p-4 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-900 text-xs space-y-1";
          box.innerHTML = `<div class="font-bold">✓ VALID CRYPTOGRAPHIC SIGNATURE</div><div>Signer: ${escapeHtml(d.signer)}</div><div>Date: ${escapeHtml(d.signed_at)}</div><div>Reason: ${escapeHtml(d.reason)}</div><div class="font-mono text-[10px]">SHA-256: ${escapeHtml(d.sha256)}</div>`;
        } else {
          box.className = "p-4 rounded-xl border border-rose-300 bg-rose-50 text-rose-900 text-xs";
          box.textContent = `✕ ${d.reason || "Invalid signature"}`;
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    };

    tabs.gen.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const res = await fetch(apiUrl("/api/tools/generate-p12"), { method: "POST", body: new FormData(e.target) });
        if (!res.ok) throw new Error((await res.json()).detail || "Failed");
        const blob = await res.blob();
        window.PDFSuiteUtils.downloadBlob(blob, "rimx_certificate.p12", true);
        showToast("Downloaded rimx_certificate.p12!", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    };
  }

  /* -------------------- 7. CAMERA DOCUMENT SCANNER (WEBRTC) -------------------- */
  function mountCameraScannerTool(root) {
    let stream = null;
    const scannedDataUrls = [];

    root.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center gap-2">
          <button id="cam-start" class="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700">📷 Start Camera</button>
          <button id="cam-snap" disabled class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-40">📸 Capture Page</button>
          <button id="cam-stop" disabled class="px-3 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold disabled:opacity-40">Stop</button>
          <label class="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 ml-2">
            <input id="cam-enhance" type="checkbox" checked class="rounded" /> Auto-Enhance B&amp;W Scan Filter
          </label>
          <label class="ml-auto px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer hover:bg-slate-50">
            + Upload Photo
            <input id="cam-file" type="file" accept="image/*" class="hidden" />
          </label>
        </div>

        <div class="bg-slate-900 rounded-2xl overflow-hidden flex items-center justify-center min-h-[220px] relative">
          <video id="cam-video" autoplay playsinline class="max-h-[300px] hidden"></video>
          <div id="cam-placeholder" class="text-slate-400 text-xs p-8 text-center">Click "Start Camera" to scan physical documents with your webcam/phone, or upload a photo to auto-enhance.</div>
        </div>

        <div id="cam-thumbs" class="grid grid-cols-3 sm:grid-cols-5 gap-2"></div>

        <div class="flex justify-end">
          <button id="cam-export" disabled class="px-5 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white text-sm font-semibold disabled:opacity-40">
            Save Scanned Pages as PDF
          </button>
        </div>
      </div>
    `;

    const video = root.querySelector("#cam-video");
    const placeholder = root.querySelector("#cam-placeholder");
    const startBtn = root.querySelector("#cam-start");
    const snapBtn = root.querySelector("#cam-snap");
    const stopBtn = root.querySelector("#cam-stop");
    const enhanceCb = root.querySelector("#cam-enhance");
    const thumbs = root.querySelector("#cam-thumbs");
    const exportBtn = root.querySelector("#cam-export");

    function enhanceCanvas(canvas) {
      if (!enhanceCb.checked) return;
      const ctx = canvas.getContext("2d");
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      // High-contrast clean document scan filter
      for (let i = 0; i < d.length; i += 4) {
        const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const boosted = Math.max(0, Math.min(255, (gray - 128) * 1.65 + 140));
        d[i] = d[i + 1] = d[i + 2] = boosted;
      }
      ctx.putImageData(imgData, 0, 0);
    }

    function renderThumbs() {
      thumbs.innerHTML = scannedDataUrls
        .map(
          (u, i) => `
          <div class="relative border rounded-lg overflow-hidden bg-white p-1">
            <img src="${u}" class="w-full h-24 object-cover rounded" />
            <button data-rm-scan="${i}" class="absolute top-1 right-1 w-5 h-5 rounded-full bg-rose-600 text-white text-[10px]">✕</button>
          </div>`
        )
        .join("");
      thumbs.querySelectorAll("[data-rm-scan]").forEach((b) => {
        b.onclick = () => { scannedDataUrls.splice(parseInt(b.dataset.rmScan, 10), 1); renderThumbs(); };
      });
      exportBtn.disabled = scannedDataUrls.length === 0;
    }

    startBtn.onclick = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        video.srcObject = stream;
        video.classList.remove("hidden");
        placeholder.classList.add("hidden");
        snapBtn.disabled = false;
        stopBtn.disabled = false;
      } catch (err) {
        showToast(`Camera unavailable: ${err.message}. Use "+ Upload Photo" instead.`, "warning");
      }
    };

    const stopCam = () => {
      if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
      video.classList.add("hidden");
      placeholder.classList.remove("hidden");
      snapBtn.disabled = true;
      stopBtn.disabled = true;
    };
    stopBtn.onclick = stopCam;

    snapBtn.onclick = () => {
      if (!video.videoWidth) return;
      const c = document.createElement("canvas");
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext("2d").drawImage(video, 0, 0);
      enhanceCanvas(c);
      scannedDataUrls.push(c.toDataURL("image/jpeg", 0.9));
      renderThumbs();
      showToast(`Captured page ${scannedDataUrls.length}`, "success");
    };

    root.querySelector("#cam-file").onchange = (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = Math.min(1600, img.width);
        c.height = Math.round((c.width / img.width) * img.height);
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        enhanceCanvas(c);
        scannedDataUrls.push(c.toDataURL("image/jpeg", 0.9));
        renderThumbs();
      };
      img.src = URL.createObjectURL(f);
    };

    exportBtn.onclick = async () => {
      stopCam();
      const t0 = performance.now();
      try {
        const doc = await window.PDFLib.PDFDocument.create();
        for (const dataUrl of scannedDataUrls) {
          const jpg = await doc.embedJpg(dataUrl);
          const p = doc.addPage([jpg.width, jpg.height]);
          p.drawImage(jpg, { x: 0, y: 0, width: jpg.width, height: jpg.height });
        }
        const out = await doc.save();
        window.PDFSuiteUtils.downloadBlob(new Blob([out], { type: "application/pdf" }), "rimx_scanned_document.pdf");
        showToast(`Saved ${scannedDataUrls.length}-page scanned PDF!`, "success");
        logClientEvent({
          tool: "camera_scanner",
          original_filename: `${scannedDataUrls.length}_camera_scans`,
          output_filename: "rimx_scanned_document.pdf",
          input_size_bytes: out.byteLength,
          output_size_bytes: out.byteLength,
          duration_ms: Math.round(performance.now() - t0),
          details: `Scanned ${scannedDataUrls.length} page(s) via camera`,
        });
      } catch (err) {
        showToast(`Export failed: ${err.message}`, "error");
      }
    };
  }

  /* -------------------- 8. PDF COLOR CHANGER / THEME RECOLOR -------------------- */
  function mountRecolorTool(root) {
    let selectedFile = null;
    let origImageData = null;

    const SWATCHES = [
      { name: "Royal Blue", hex: "#1d4ed8" },
      { name: "Indigo", hex: "#4f46e5" },
      { name: "Crimson Red", hex: "#be123c" },
      { name: "Royal Purple", hex: "#7e22ce" },
      { name: "Ocean Teal", hex: "#0f766e" },
      { name: "Amber Gold", hex: "#b45309" },
      { name: "Emerald", hex: "#059669" },
      { name: "Magenta", hex: "#be185d" },
    ];

    root.innerHTML = `
      <div class="space-y-4">
        <div id="rc-drop" class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-indigo-50 transition">
          <input id="rc-file" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">🎨</div>
          <p id="rc-lbl" class="font-semibold text-slate-800">Drop a PDF flyer, brochure, or circular to change its colors</p>
          <p class="text-xs text-slate-500 mt-1">Keeps white backgrounds &amp; crisp black text intact while recoloring brand colors</p>
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <!-- Controls -->
          <form id="rc-form" class="space-y-3.5 bg-slate-50 border border-slate-200 rounded-2xl p-4">
            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Recolor Mode</label>
              <select id="rc-mode" name="mode" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
                <option value="brand_recolor" selected>✨ Smart Brand Color Swap (Recommended)</option>
                <option value="replace_color">🎯 Replace Specific Color (Keep Gold/Accents)</option>
                <option value="dark_mode">🌙 Dark Mode PDF</option>
                <option value="sepia">📜 Warm Sepia Paper</option>
              </select>
            </div>

            <div id="rc-target-wrap" class="space-y-2">
              <label class="block text-xs font-semibold text-slate-600">Pick New Brand Color</label>
              <div class="flex flex-wrap gap-2">
                ${SWATCHES.map(
                  (s) =>
                    `<button type="button" data-swatch="${s.hex}" title="${s.name}" class="w-7 h-7 rounded-full border-2 border-white shadow-sm hover:scale-110 transition" style="background:${s.hex}"></button>`
                ).join("")}
                <input id="rc-target" name="target_color" type="color" value="#1d4ed8" title="Custom Target Color" class="w-8 h-7 rounded border cursor-pointer bg-white" />
              </div>
            </div>

            <div id="rc-source-wrap" class="hidden grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Original Color to Replace</label>
                <input id="rc-source" name="source_color" type="color" value="#0e6b38" class="w-full h-9 rounded-lg border cursor-pointer bg-white" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-slate-600 mb-1">Tolerance (<span id="rc-tol-val">35</span>)</label>
                <input id="rc-tol" name="tolerance" type="range" min="12" max="80" value="35" class="w-full mt-2 accent-indigo-600" />
              </div>
            </div>

            <div>
              <label class="block text-xs font-semibold text-slate-600 mb-1">Output Print Quality (DPI)</label>
              <select name="dpi" class="w-full px-3 py-2 text-sm border rounded-xl bg-white">
                <option value="150">150 DPI (Fast)</option>
                <option value="180" selected>180 DPI (Sharp — Recommended)</option>
                <option value="220">220 DPI (High Print Quality)</option>
              </select>
            </div>

            <button id="rc-submit" type="submit" disabled class="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-semibold text-sm disabled:opacity-40 transition">
              Apply Color &amp; Create PDF
            </button>

            <div id="rc-res" class="hidden rounded-xl border border-emerald-200 bg-emerald-50 p-3 flex items-center justify-between gap-2">
              <span id="rc-res-msg" class="text-xs font-semibold text-emerald-900 truncate"></span>
              <a id="rc-dl" href="#" download class="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold shrink-0 hover:bg-emerald-700">⬇ Download</a>
            </div>
          </form>

          <!-- Live Page 1 Preview -->
          <div class="bg-slate-200/70 rounded-2xl p-3 flex flex-col items-center justify-center min-h-[280px]">
            <div class="text-[11px] font-semibold text-slate-500 mb-2">Live Page 1 Preview</div>
            <canvas id="rc-preview" class="max-w-full max-h-[340px] rounded-lg shadow-md bg-white hidden"></canvas>
            <div id="rc-preview-ph" class="text-xs text-slate-400">Upload a PDF to preview colors live</div>
          </div>
        </div>
      </div>
    `;

    const drop = root.querySelector("#rc-drop");
    const fileIn = root.querySelector("#rc-file");
    const lbl = root.querySelector("#rc-lbl");
    const modeSel = root.querySelector("#rc-mode");
    const targetWrap = root.querySelector("#rc-target-wrap");
    const sourceWrap = root.querySelector("#rc-source-wrap");
    const targetInp = root.querySelector("#rc-target");
    const sourceInp = root.querySelector("#rc-source");
    const tolInp = root.querySelector("#rc-tol");
    const tolVal = root.querySelector("#rc-tol-val");
    const submitBtn = root.querySelector("#rc-submit");
    const canvas = root.querySelector("#rc-preview");
    const ph = root.querySelector("#rc-preview-ph");

    function hexToHsv(hex) {
      const c = hex.replace("#", "");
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

    function updatePreview() {
      if (!origImageData) return;
      const ctx = canvas.getContext("2d");
      const out = new ImageData(new Uint8ClampedArray(origImageData.data), origImageData.width, origImageData.height);
      const d = out.data;
      const mode = modeSel.value;
      const [tH] = hexToHsv(targetInp.value);
      const [sH] = hexToHsv(sourceInp.value);
      const tolDeg = (parseInt(tolInp.value, 10) / 255) * 360;

      // Estimate dominant hue on preview for brand_recolor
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
      ctx.putImageData(out, 0, 0);
    }

    async function loadFile(f) {
      if (!f) return;
      selectedFile = f;
      lbl.textContent = `${f.name} (${formatBytes(f.size)})`;
      submitBtn.disabled = false;
      root.querySelector("#rc-res").classList.add("hidden");
      try {
        if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc =
            "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
        }
        const buf = await f.arrayBuffer();
        const pdf = await window.pdfjsLib.getDocument({ data: buf }).promise;
        const page = await pdf.getPage(1);
        const vp = page.getViewport({ scale: 0.55 });
        canvas.width = vp.width;
        canvas.height = vp.height;
        const ctx = canvas.getContext("2d");
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        origImageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
        canvas.classList.remove("hidden");
        ph.classList.add("hidden");
        updatePreview();
      } catch {}
    }

    drop.onclick = () => fileIn.click();
    fileIn.onchange = () => loadFile(fileIn.files[0]);
    drop.ondragover = (e) => e.preventDefault();
    drop.ondrop = (e) => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); };

    modeSel.onchange = () => {
      const m = modeSel.value;
      targetWrap.classList.toggle("hidden", m === "dark_mode" || m === "sepia");
      sourceWrap.classList.toggle("hidden", m !== "replace_color");
      updatePreview();
    };
    root.querySelectorAll("[data-swatch]").forEach((b) => {
      b.onclick = () => { targetInp.value = b.dataset.swatch; updatePreview(); };
    });
    targetInp.oninput = updatePreview;
    sourceInp.oninput = updatePreview;
    tolInp.oninput = () => { tolVal.textContent = tolInp.value; updatePreview(); };

    root.querySelector("#rc-form").onsubmit = async (e) => {
      e.preventDefault();
      if (!selectedFile) return;
      submitBtn.disabled = true;
      submitBtn.textContent = "Recoloring PDF...";
      try {
        const fd = new FormData(e.target);
        fd.set("file", selectedFile);
        const res = await fetch(apiUrl("/api/tools/recolor"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Recolor failed");
        root.querySelector("#rc-res").classList.remove("hidden");
        root.querySelector("#rc-res-msg").textContent = data.details;
        const dl = root.querySelector("#rc-dl");
        dl.href = apiUrl(data.download_url);
        dl.download = data.output_filename;
        showToast("PDF color changed & ready to download!", "success");
        if (window.RimxDoyel?.onTaskComplete) window.RimxDoyel.onTaskComplete();
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = "Apply Color & Create PDF";
      }
    };
  }

  /* -------------------- 9. NID / ID CARD 2-IN-1 MAKER -------------------- */
  function mountNidCardTool(root) {
    let frontFile = null;
    let backFile = null;
    root.innerHTML = `
      <form id="nid-form" class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-indigo-50 transition block">
            <input id="nid-front" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" />
            <div class="text-2xl mb-1">🪪</div>
            <div id="nid-front-lbl" class="text-xs font-bold text-slate-700">Upload NID / ID Card FRONT</div>
          </label>
          <label class="border-2 border-dashed border-emerald-300 bg-emerald-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-emerald-50 transition block">
            <input id="nid-back" type="file" accept="image/png,image/jpeg,image/webp" class="hidden" />
            <div class="text-2xl mb-1">🔄</div>
            <div id="nid-back-lbl" class="text-xs font-bold text-slate-700">Upload NID / ID Card BACK</div>
          </label>
        </div>
        <div class="flex items-center gap-3">
          <label class="text-xs font-semibold text-slate-600">Copies on A4 Sheet:</label>
          <select id="nid-copies" class="px-3 py-2 text-sm border rounded-xl bg-white">
            <option value="1" selected>1 Copy (Front + Back)</option>
            <option value="2">2 Copies</option>
            <option value="3">3 Copies</option>
            <option value="4">4 Copies</option>
          </select>
        </div>
        <button id="nid-btn" type="submit" disabled class="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold text-sm disabled:opacity-40">Create A4 ID Card Print PDF</button>
        <div id="nid-res" class="hidden p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
          <span id="nid-msg" class="text-xs font-semibold text-emerald-900"></span>
          <a id="nid-dl" href="#" download class="px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold">⬇ Download PDF</a>
        </div>
      </form>
    `;
    const btn = root.querySelector("#nid-btn");
    const sync = () => { btn.disabled = !(frontFile && backFile); };
    root.querySelector("#nid-front").onchange = (e) => {
      frontFile = e.target.files[0] || null;
      root.querySelector("#nid-front-lbl").textContent = frontFile ? `✓ ${frontFile.name}` : "Upload NID / ID Card FRONT";
      sync();
    };
    root.querySelector("#nid-back").onchange = (e) => {
      backFile = e.target.files[0] || null;
      root.querySelector("#nid-back-lbl").textContent = backFile ? `✓ ${backFile.name}` : "Upload NID / ID Card BACK";
      sync();
    };
    root.querySelector("#nid-form").onsubmit = async (e) => {
      e.preventDefault();
      btn.disabled = true; btn.textContent = "Generating A4 ID Sheet...";
      try {
        const fd = new FormData();
        fd.append("front_file", frontFile);
        fd.append("back_file", backFile);
        fd.append("copies", root.querySelector("#nid-copies").value);
        const res = await fetch(apiUrl("/api/tools/nid-card-maker"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Failed");
        root.querySelector("#nid-msg").textContent = data.details;
        const dl = root.querySelector("#nid-dl");
        dl.href = apiUrl(data.download_url); dl.download = data.output_filename;
        root.querySelector("#nid-res").classList.remove("hidden");
        showToast("Print-ready NID/ID Card PDF created!", "success");
      } catch (err) { showToast(err.message, "error"); }
      finally { btn.disabled = false; btn.textContent = "Create A4 ID Card Print PDF"; }
    };
  }

  /* -------------------- 10. AI CONTRACT / VISA ANALYZER -------------------- */
  function mountContractAnalyzerTool(root) {
    let file = null;
    root.innerHTML = `
      <div class="space-y-4">
        <label class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-7 text-center cursor-pointer hover:bg-indigo-50 transition block">
          <input id="ca-file" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">⚖️</div>
          <div id="ca-lbl" class="text-sm font-bold text-slate-800">Upload Contract, Job Offer, or Visa PDF</div>
          <p class="text-xs text-slate-500 mt-1">Extracts key amounts, dates, deadlines &amp; risk clauses (works offline + Gemini / Ollama AI)</p>
        </label>
        <button id="ca-btn" type="button" disabled class="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold text-sm disabled:opacity-40">Analyze Document Risks &amp; Key Terms</button>
        <div id="ca-out" class="hidden p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
          <div id="ca-meta" class="text-[11px] font-bold text-indigo-600"></div>
          <pre id="ca-text" class="whitespace-pre-wrap text-xs leading-relaxed font-sans text-slate-800 max-h-80 overflow-y-auto"></pre>
        </div>
      </div>
    `;
    const btn = root.querySelector("#ca-btn");
    root.querySelector("#ca-file").onchange = (e) => {
      file = e.target.files[0] || null;
      if (file) { root.querySelector("#ca-lbl").textContent = `${file.name} (${formatBytes(file.size)})`; btn.disabled = false; }
    };
    btn.onclick = async () => {
      if (!file) return;
      btn.disabled = true; btn.textContent = "Analyzing document...";
      try {
        const fd = new FormData(); fd.append("file", file);
        const res = await fetch(apiUrl("/api/tools/ai-contract-analyzer"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Analysis failed");
        root.querySelector("#ca-meta").textContent = `Engine: ${data.engine} • ${data.pages} page(s) • ${data.duration_ms} ms`;
        root.querySelector("#ca-text").textContent = data.answer || "";
        root.querySelector("#ca-out").classList.remove("hidden");
      } catch (err) { showToast(err.message, "error"); }
      finally { btn.disabled = false; btn.textContent = "Analyze Document Risks & Key Terms"; }
    };
  }

  /* -------------------- 11. VOICE-TO-PDF (BANGLA / ENGLISH) -------------------- */
  function mountVoiceToPdfTool(root) {
    let recog = null;
    let listening = false;
    root.innerHTML = `
      <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <select id="vp-lang" class="px-3 py-2 text-xs font-bold border rounded-xl bg-white">
              <option value="bn-BD" selected>🇧🇩 বাংলা (Bangla)</option>
              <option value="en-US">🇺🇸 English</option>
              <option value="hi-IN">🇮🇳 Hindi</option>
              <option value="ar-SA">🇸🇦 Arabic</option>
            </select>
            <button id="vp-mic" type="button" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold">🎙️ Start Speaking</button>
          </div>
          <span id="vp-status" class="text-xs font-semibold text-slate-500">Ready</span>
        </div>
        <input id="vp-title" type="text" value="Voice Document" placeholder="Document Title" class="w-full px-3.5 py-2 text-sm font-bold border rounded-xl bg-white" />
        <textarea id="vp-body" rows="8" placeholder="Click 'Start Speaking' and talk in Bangla or English — or type/edit here..." class="w-full p-3.5 text-sm border rounded-xl bg-white leading-relaxed"></textarea>
        <div class="flex gap-2">
          <button id="vp-export" type="button" class="flex-1 py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold text-sm">📄 Export / Save as PDF</button>
          <button id="vp-clear" type="button" class="px-4 py-2.5 rounded-xl bg-slate-200 text-slate-700 text-xs font-bold">Clear</button>
        </div>
      </div>
    `;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micBtn = root.querySelector("#vp-mic");
    const statusEl = root.querySelector("#vp-status");
    const bodyEl = root.querySelector("#vp-body");

    micBtn.onclick = () => {
      if (!SR) return showToast("Speech Recognition requires Chrome / Edge browser.", "warning");
      if (listening && recog) {
        recog.stop();
        return;
      }
      recog = new SR();
      recog.lang = root.querySelector("#vp-lang").value;
      recog.continuous = true;
      recog.interimResults = false;
      recog.onstart = () => {
        listening = true;
        micBtn.textContent = "⏹ Stop Mic";
        statusEl.textContent = "🔴 Listening...";
      };
      recog.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) {
            bodyEl.value += (bodyEl.value ? " " : "") + e.results[i][0].transcript.trim();
          }
        }
      };
      recog.onerror = () => { statusEl.textContent = "Mic error / permission denied"; };
      recog.onend = () => {
        listening = false;
        micBtn.textContent = "🎙️ Start Speaking";
        statusEl.textContent = "Paused";
      };
      recog.start();
    };
    root.querySelector("#vp-clear").onclick = () => { bodyEl.value = ""; };
    root.querySelector("#vp-export").onclick = async () => {
      const text = bodyEl.value.trim();
      if (!text) return showToast("Speak or write some text first!", "warning");
      const title = root.querySelector("#vp-title").value.trim() || "Voice Document";
      // Use clean HTML->PDF endpoint so Bangla/Arabic/Hindi Unicode renders crisply!
      const htmlContent = `<html><head><meta charset="utf-8"><style>body{font-family:'Nirmala UI','Noto Sans Bengali',Arial,sans-serif;padding:24px;line-height:1.7;color:#0f172a;}h1{color:#4f46e5;border-bottom:2px solid #e2e8f0;padding-bottom:8px;font-size:20pt;}p{white-space:pre-wrap;font-size:12pt;}</style></head><body><h1>${title}</h1><p>${text.replace(/</g, "&lt;")}</p></body></html>`;
      try {
        const fd = new FormData();
        fd.append("html_content", htmlContent);
        const res = await fetch(apiUrl("/api/tools/html-to-pdf"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Export failed");
        const dl = document.createElement("a");
        dl.href = apiUrl(data.download_url);
        dl.download = `${title.replace(/[^a-z0-9]+/gi, "_")}.pdf`;
        dl.click();
        showToast("Voice PDF exported!", "success");
      } catch (err) { showToast(err.message, "error"); }
    };
  }

  /* -------------------- 12. INTERACTIVE PDF FLIPBOOK READER -------------------- */
  function mountFlipbookTool(root) {
    let pdfDoc = null;
    let spreadStart = 1;
    root.innerHTML = `
      <div class="space-y-4">
        <label id="fb-drop" class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-indigo-50 transition block">
          <input id="fb-in" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">📖</div>
          <div class="text-sm font-bold text-slate-800">Open any PDF as an Interactive Flipbook</div>
        </label>
        <div id="fb-stage" class="hidden space-y-3">
          <div class="flex items-center justify-between bg-slate-100 rounded-xl px-4 py-2 text-xs font-bold">
            <button id="fb-prev" type="button" class="px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-indigo-50">◀ Prev Page</button>
            <span id="fb-info">Pages 1-2</span>
            <button id="fb-next" type="button" class="px-3 py-1.5 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700">Next Page ▶</button>
          </div>
          <div id="fb-book" class="grid grid-cols-1 md:grid-cols-2 gap-1 bg-slate-800 p-3 rounded-2xl shadow-2xl transition-transform duration-300">
            <canvas id="fb-left" class="w-full bg-white rounded-l-lg shadow-md"></canvas>
            <canvas id="fb-right" class="w-full bg-white rounded-r-lg shadow-md"></canvas>
          </div>
        </div>
      </div>
    `;
    const cLeft = root.querySelector("#fb-left");
    const cRight = root.querySelector("#fb-right");
    const book = root.querySelector("#fb-book");

    async function renderPageTo(pNum, canvas) {
      const ctx = canvas.getContext("2d");
      if (!pdfDoc || pNum < 1 || pNum > pdfDoc.numPages) {
        canvas.width = 420; canvas.height = 590;
        ctx.fillStyle = "#f8fafc"; ctx.fillRect(0, 0, canvas.width, canvas.height);
        return;
      }
      const page = await pdfDoc.getPage(pNum);
      const vp = page.getViewport({ scale: 1.1 });
      canvas.width = vp.width; canvas.height = vp.height;
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    }

    async function renderSpread() {
      book.style.transform = "scale(0.98)";
      await Promise.all([renderPageTo(spreadStart, cLeft), renderPageTo(spreadStart + 1, cRight)]);
      book.style.transform = "scale(1)";
      root.querySelector("#fb-info").textContent = `Pages ${spreadStart}–${Math.min(pdfDoc.numPages, spreadStart + 1)} of ${pdfDoc.numPages}`;
    }

    root.querySelector("#fb-in").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      }
      pdfDoc = await window.pdfjsLib.getDocument({ data: await f.arrayBuffer() }).promise;
      spreadStart = 1;
      root.querySelector("#fb-drop").classList.add("hidden");
      root.querySelector("#fb-stage").classList.remove("hidden");
      renderSpread();
    };
    root.querySelector("#fb-prev").onclick = () => { if (spreadStart > 1) { spreadStart = Math.max(1, spreadStart - 2); renderSpread(); } };
    root.querySelector("#fb-next").onclick = () => { if (pdfDoc && spreadStart + 2 <= pdfDoc.numPages) { spreadStart += 2; renderSpread(); } };
  }

  /* -------------------- 13. PDF FORENSICS & PREFLIGHT INSPECTOR -------------------- */
  function mountForensicsTool(root) {
    let file = null;
    root.innerHTML = `
      <div class="space-y-4">
        <label class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-7 text-center cursor-pointer hover:bg-indigo-50 transition block">
          <input id="fr-file" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">🕵️</div>
          <div id="fr-lbl" class="text-sm font-bold text-slate-800">Upload PDF for Deep Forensics &amp; Print Preflight</div>
          <p class="text-xs text-slate-500 mt-1">Checks tamper/modification dates, creator software, fonts, images &amp; page size consistency</p>
        </label>
        <button id="fr-btn" type="button" disabled class="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold text-sm disabled:opacity-40">Run Forensics Inspection</button>
        <pre id="fr-out" class="hidden p-4 rounded-2xl bg-slate-950 text-emerald-300 text-xs font-mono whitespace-pre-wrap leading-relaxed max-h-80 overflow-y-auto"></pre>
      </div>
    `;
    const btn = root.querySelector("#fr-btn");
    root.querySelector("#fr-file").onchange = (e) => {
      file = e.target.files[0] || null;
      if (file) { root.querySelector("#fr-lbl").textContent = `${file.name} (${formatBytes(file.size)})`; btn.disabled = false; }
    };
    btn.onclick = async () => {
      if (!file) return;
      btn.disabled = true; btn.textContent = "Inspecting...";
      try {
        const fd = new FormData(); fd.append("file", file);
        const res = await fetch(apiUrl("/api/tools/pdf-forensics"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Inspection failed");
        const out = root.querySelector("#fr-out");
        out.textContent = data.report || "";
        out.classList.remove("hidden");
      } catch (err) { showToast(err.message, "error"); }
      finally { btn.disabled = false; btn.textContent = "Run Forensics Inspection"; }
    };
  }

  /* -------------------- 14. MULTI-PDF GLOBAL SEARCH ENGINE -------------------- */
  function mountMultiPdfSearchTool(root) {
    let files = [];
    root.innerHTML = `
      <div class="space-y-4">
        <label class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-6 text-center cursor-pointer hover:bg-indigo-50 transition block">
          <input id="ms-files" type="file" accept="application/pdf" multiple class="hidden" />
          <div class="text-3xl mb-1">🔎</div>
          <div id="ms-lbl" class="text-sm font-bold text-slate-800">Select 2–50 PDF files to search across all at once</div>
        </label>
        <div class="flex gap-2">
          <input id="ms-query" type="text" placeholder="Enter keyword, name, roll number, or phrase..." class="flex-1 px-3.5 py-2 text-sm border rounded-xl bg-white" />
          <button id="ms-btn" type="button" disabled class="px-5 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold disabled:opacity-40">Search All PDFs</button>
        </div>
        <div id="ms-status" class="text-xs font-semibold text-slate-500"></div>
        <div id="ms-results" class="space-y-2 max-h-72 overflow-y-auto text-xs"></div>
      </div>
    `;
    const btn = root.querySelector("#ms-btn");
    root.querySelector("#ms-files").onchange = (e) => {
      files = Array.from(e.target.files || []);
      root.querySelector("#ms-lbl").textContent = files.length ? `✓ ${files.length} PDF file(s) loaded` : "Select PDF files";
      btn.disabled = !files.length;
    };
    btn.onclick = async () => {
      const q = root.querySelector("#ms-query").value.trim().toLowerCase();
      if (!q || !files.length) return showToast("Enter a search keyword first!", "warning");
      if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      }
      const resBox = root.querySelector("#ms-results");
      const statusEl = root.querySelector("#ms-status");
      resBox.innerHTML = "";
      btn.disabled = true;
      let hits = 0;
      for (const f of files) {
        statusEl.textContent = `Searching ${f.name}...`;
        try {
          const pdf = await window.pdfjsLib.getDocument({ data: await f.arrayBuffer() }).promise;
          for (let p = 1; p <= pdf.numPages; p++) {
            const page = await pdf.getPage(p);
            const tc = await page.getTextContent();
            const txt = tc.items.map((it) => it.str).join(" ");
            const idx = txt.toLowerCase().indexOf(q);
            if (idx !== -1) {
              hits++;
              const snippet = txt.slice(Math.max(0, idx - 45), Math.min(txt.length, idx + q.length + 75));
              const card = document.createElement("div");
              card.className = "p-3 rounded-xl border border-indigo-200 bg-indigo-50/40";
              card.innerHTML = `<div class="font-bold text-indigo-700">📄 ${f.name} — Page ${p}</div><div class="text-slate-600 mt-1">...${snippet.replace(/</g, "&lt;")}...</div>`;
              resBox.appendChild(card);
            }
          }
        } catch {}
      }
      statusEl.textContent = hits ? `Found ${hits} match(es) across ${files.length} PDF(s)!` : `No matches found for "${q}".`;
      btn.disabled = false;
    };
  }

  /* -------------------- 15. PDF PRESENTATION SLIDESHOW + LASER POINTER -------------------- */
  function mountSlideshowTool(root) {
    let pdfDoc = null;
    let pageNum = 1;
    let drawMode = false;
    let drawing = false;
    root.innerHTML = `
      <div class="space-y-3">
        <label id="sl-drop" class="border-2 border-dashed border-indigo-300 bg-indigo-50/40 rounded-2xl p-7 text-center cursor-pointer hover:bg-indigo-50 transition block">
          <input id="sl-in" type="file" accept="application/pdf" class="hidden" />
          <div class="text-3xl mb-1">🎬</div>
          <div class="text-sm font-bold text-slate-800">Open PDF in Presentation Mode (Slideshow + Red Laser Pointer)</div>
        </label>
        <div id="sl-wrap" class="hidden space-y-2.5">
          <div class="flex flex-wrap items-center justify-between gap-2 bg-slate-900 text-white px-4 py-2 rounded-xl text-xs font-bold">
            <div class="flex items-center gap-2">
              <button id="sl-prev" type="button" class="px-3 py-1 rounded-lg bg-slate-700 hover:bg-slate-600">◀ Prev</button>
              <span id="sl-info">1 / 1</span>
              <button id="sl-next" type="button" class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700">Next ▶</button>
            </div>
            <div class="flex items-center gap-2">
              <button id="sl-pen" type="button" class="px-3 py-1 rounded-lg bg-slate-700 hover:bg-rose-600">🖊️ Draw: OFF</button>
              <button id="sl-clear" type="button" class="px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600">Clear Ink</button>
              <button id="sl-fs" type="button" class="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700">⛶ Fullscreen</button>
            </div>
          </div>
          <div id="sl-stage" class="relative bg-slate-950 rounded-2xl p-3 flex items-center justify-center overflow-hidden min-h-[380px] cursor-none">
            <div class="relative inline-block">
              <canvas id="sl-pdf" class="max-h-[68vh] w-auto rounded-lg shadow-2xl bg-white block"></canvas>
              <canvas id="sl-ink" class="absolute inset-0 w-full h-full"></canvas>
            </div>
            <div id="sl-laser" class="hidden pointer-events-none fixed w-4 h-4 rounded-full bg-rose-500 shadow-[0_0_16px_6px_rgba(244,63,94,0.85)] -translate-x-1/2 -translate-y-1/2 z-50"></div>
          </div>
        </div>
      </div>
    `;
    const pdfC = root.querySelector("#sl-pdf");
    const inkC = root.querySelector("#sl-ink");
    const stage = root.querySelector("#sl-stage");
    const laser = root.querySelector("#sl-laser");

    async function renderSlide() {
      const page = await pdfDoc.getPage(pageNum);
      const vp = page.getViewport({ scale: 1.5 });
      pdfC.width = vp.width; pdfC.height = vp.height;
      inkC.width = vp.width; inkC.height = vp.height;
      await page.render({ canvasContext: pdfC.getContext("2d"), viewport: vp }).promise;
      root.querySelector("#sl-info").textContent = `Slide ${pageNum} / ${pdfDoc.numPages}`;
    }

    root.querySelector("#sl-in").onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (window.pdfjsLib && !window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";
      }
      pdfDoc = await window.pdfjsLib.getDocument({ data: await f.arrayBuffer() }).promise;
      pageNum = 1;
      root.querySelector("#sl-drop").classList.add("hidden");
      root.querySelector("#sl-wrap").classList.remove("hidden");
      renderSlide();
    };
    root.querySelector("#sl-prev").onclick = () => { if (pageNum > 1) { pageNum--; renderSlide(); } };
    root.querySelector("#sl-next").onclick = () => { if (pdfDoc && pageNum < pdfDoc.numPages) { pageNum++; renderSlide(); } };
    root.querySelector("#sl-fs").onclick = () => { stage.requestFullscreen?.(); };
    root.querySelector("#sl-clear").onclick = () => { inkC.getContext("2d").clearRect(0, 0, inkC.width, inkC.height); };
    root.querySelector("#sl-pen").onclick = (e) => {
      drawMode = !drawMode;
      e.target.textContent = drawMode ? "🖊️ Draw: ON" : "🖊️ Draw: OFF";
      e.target.classList.toggle("bg-rose-600", drawMode);
    };
    stage.onmousemove = (e) => {
      laser.classList.remove("hidden");
      laser.style.left = `${e.clientX}px`;
      laser.style.top = `${e.clientY}px`;
    };
    stage.onmouseleave = () => { laser.classList.add("hidden"); drawing = false; };
    inkC.onpointerdown = (e) => {
      if (!drawMode) return;
      drawing = true;
      const r = inkC.getBoundingClientRect();
      const ctx = inkC.getContext("2d");
      ctx.beginPath();
      ctx.moveTo((e.clientX - r.left) * (inkC.width / r.width), (e.clientY - r.top) * (inkC.height / r.height));
    };
    inkC.onpointermove = (e) => {
      if (!drawing || !drawMode) return;
      const r = inkC.getBoundingClientRect();
      const ctx = inkC.getContext("2d");
      ctx.lineTo((e.clientX - r.left) * (inkC.width / r.width), (e.clientY - r.top) * (inkC.height / r.height));
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.stroke();
    };
    inkC.onpointerup = () => { drawing = false; };
  }

  /* -------------------- 16. WEBSITE URL -> FULL-PAGE SCREENSHOT & PDF -------------------- */
  function mountUrlScreenshotTool(root) {
    root.innerHTML = `
      <form id="us-form" class="space-y-4">
        <div>
          <label class="block text-xs font-bold text-slate-600 mb-1">Website URL</label>
          <input id="us-url" type="text" required placeholder="https://example.com" class="w-full px-4 py-2.5 text-sm border border-slate-300 rounded-xl bg-white" />
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Output Format</label>
            <select id="us-fmt" class="w-full px-3 py-2 border rounded-xl bg-white">
              <option value="png" selected>🖼️ Full-Page Screenshot (PNG)</option>
              <option value="pdf">📄 Full Website PDF</option>
            </select>
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Device Viewport</label>
            <select id="us-dev" class="w-full px-3 py-2 border rounded-xl bg-white">
              <option value="desktop" selected>💻 Desktop (1440px)</option>
              <option value="mobile">📱 Mobile (412px)</option>
            </select>
          </div>
          <div>
            <label class="block font-semibold text-slate-600 mb-1">Capture Area</label>
            <select id="us-full" class="w-full px-3 py-2 border rounded-xl bg-white">
              <option value="true" selected>📜 Full Page (Top to Bottom)</option>
              <option value="false">🖥️ Visible Screen Only</option>
            </select>
          </div>
        </div>
        <button id="us-btn" type="submit" class="w-full py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 text-white font-bold text-sm hover:opacity-95 transition">
          🌐 Capture Full-Page Screenshot / PDF
        </button>
        <div id="us-res" class="hidden space-y-3">
          <div class="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
            <span id="us-msg" class="text-xs font-semibold text-emerald-900 truncate"></span>
            <a id="us-dl" href="#" download class="px-4 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold shrink-0 hover:bg-emerald-700">⬇ Download</a>
          </div>
          <div id="us-preview-wrap" class="hidden border border-slate-200 rounded-2xl overflow-hidden bg-slate-100 max-h-[380px] overflow-y-auto">
            <img id="us-preview-img" src="" alt="Captured Screenshot Preview" class="w-full h-auto block" />
          </div>
        </div>
      </form>
    `;
    const btn = root.querySelector("#us-btn");
    root.querySelector("#us-form").onsubmit = async (e) => {
      e.preventDefault();
      const url = root.querySelector("#us-url").value.trim();
      const fmt = root.querySelector("#us-fmt").value;
      if (!url) return;
      btn.disabled = true;
      let sec = 0;
      btn.textContent = "Capturing webpage... 0s";
      const timerId = setInterval(() => {
        sec++;
        btn.textContent = `Capturing webpage... ${sec}s`;
      }, 1000);
      root.querySelector("#us-res").classList.add("hidden");
      try {
        const fd = new FormData();
        fd.append("url", url);
        fd.append("output_format", fmt);
        fd.append("device", root.querySelector("#us-dev").value);
        fd.append("full_page", root.querySelector("#us-full").value);
        const res = await fetch(apiUrl("/api/tools/url-screenshot"), { method: "POST", body: fd });
        const data = await res.json();
        if (!res.ok) throw new Error(data.detail || "Capture failed");
        const dlUrl = apiUrl(data.download_url);
        root.querySelector("#us-msg").textContent = data.details;
        const dl = root.querySelector("#us-dl");
        dl.href = dlUrl;
        dl.download = data.output_filename;
        const pWrap = root.querySelector("#us-preview-wrap");
        const pImg = root.querySelector("#us-preview-img");
        if (fmt === "png") {
          pImg.src = dlUrl;
          pWrap.classList.remove("hidden");
        } else {
          pWrap.classList.add("hidden");
        }
        root.querySelector("#us-res").classList.remove("hidden");
        // Auto-trigger download immediately so user doesn't have to click twice
        dl.click();
        showToast("Captured & downloading automatically!", "success");
        if (window.RimxDoyel?.onTaskComplete) window.RimxDoyel.onTaskComplete();
      } catch (err) {
        showToast(err.message, "error");
      } finally {
        clearInterval(timerId);
        btn.disabled = false;
        btn.textContent = "🌐 Capture Full-Page Screenshot / PDF";
      }
    };
  }

  window.PDFProTools = {
    compare_pdf: mountCompareTool,
    pdf_to_audio: mountAudioTool,
    ai_pdf_chat: mountAiChatTool,
    doc_generator: mountDocGeneratorTool,
    recent_history: mountRecentHistoryTool,
    digital_sign: mountDigitalSignTool,
    camera_scanner: mountCameraScannerTool,
    recolor_pdf: mountRecolorTool,
    nid_card_maker: mountNidCardTool,
    ai_contract_analyzer: mountContractAnalyzerTool,
    voice_to_pdf: mountVoiceToPdfTool,
    pdf_flipbook: mountFlipbookTool,
    pdf_forensics: mountForensicsTool,
    multi_pdf_search: mountMultiPdfSearchTool,
    pdf_slideshow: mountSlideshowTool,
    url_screenshot: mountUrlScreenshotTool,
  };
})();
