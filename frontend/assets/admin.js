/**
 * RimX Protected Admin Dashboard Controller:
 * - Token auth, Live SSE log stream, File downloads, Cleanup
 * - 7-day & Top Tools charts, CSV/JSON Log Export, Clear Logs
 * - Users & SaaS Plans management (Free <-> Pro, Delete)
 * - Homepage Announcement Banner & Tool ON/OFF Switchboard
 * - System Health Monitor, Runtime Limits, IP Blocklist, Dark Mode
 */
(function () {
  const { apiUrl, formatBytes, showToast } = window.PDFSuiteUtils;
  const TOKEN_KEY = "rimx_admin_token";

  const ALL_TOOL_KEYS = [
    "editor", "fill_sign", "create_forms", "delete_pages", "compress", "deskew", "ocr",
    "alternate_mix", "merge", "organize", "extract_pages", "split_by_pages",
    "split_by_bookmarks", "split_in_half", "split_by_size", "split_by_text",
    "lock", "unlock", "watermark", "flatten", "pdf_to_excel", "pdf_to_images",
    "pdf_to_ppt", "pdf_to_text", "pdf_to_docx", "html_to_pdf", "images_to_pdf",
    "word_to_pdf", "bates_numbering", "create_bookmarks", "crop", "edit_metadata",
    "extract_images", "flip", "grayscale", "header_footer", "nup", "page_numbers",
    "rename", "repair", "resize", "rotate", "remove_annotations", "workflows",
    "ai_pdf_chat", "pdf_translator", "digital_sign", "camera_scanner",
    "doc_generator", "compare_pdf", "pdf_to_audio", "qr_stamper", "pdf_redact",
    "office_to_pdf", "batch_process", "recent_history", "recolor_pdf",
  ];

  let token = sessionStorage.getItem(TOKEN_KEY) || "";
  let eventSource = null;
  let logsMap = new Map();
  let logsOrder = [];
  let adminConfig = { disabled_tools: [], announcement_enabled: false, announcement_text: "", blocked_ips: [] };
  let dailyChart = null;
  let toolsChart = null;

  const loginSection = document.getElementById("login-section");
  const dashboardSection = document.getElementById("dashboard-section");
  const loginForm = document.getElementById("login-form");
  const loginError = document.getElementById("login-error");
  const sseDot = document.getElementById("sse-dot");
  const sseLabel = document.getElementById("sse-label");
  const tableBody = document.getElementById("logs-tbody");

  // Admin Dark Mode toggle (synced with homepage rimx_theme)
  const themeBtn = document.getElementById("admin-theme-toggle");
  function applyAdminTheme(mode) {
    document.documentElement.classList.toggle("dark", mode === "dark");
    if (themeBtn) themeBtn.textContent = mode === "dark" ? "☀️" : "🌙";
    try { localStorage.setItem("rimx_theme", mode); } catch {}
  }
  if ((() => { try { return localStorage.getItem("rimx_theme"); } catch { return null; } })() === "dark") {
    applyAdminTheme("dark");
  }
  if (themeBtn) {
    themeBtn.onclick = () => applyAdminTheme(document.documentElement.classList.contains("dark") ? "light" : "dark");
  }

  // Tab switcher
  const tabSections = {
    overview: document.getElementById("tab-overview"),
    users: document.getElementById("tab-users"),
    tools: document.getElementById("tab-tools"),
    growth: document.getElementById("tab-growth"),
    api: document.getElementById("tab-api"),
    system: document.getElementById("tab-system"),
  };
  document.querySelectorAll(".adm-tab").forEach((btn) => {
    btn.onclick = () => {
      const target = btn.dataset.tab;
      Object.entries(tabSections).forEach(([k, el]) => el?.classList.toggle("hidden", k !== target));
      document.querySelectorAll(".adm-tab").forEach((b) => {
        const active = b.dataset.tab === target;
        b.className = active
          ? "adm-tab px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white transition"
          : "adm-tab adm-btn-sec px-4 py-2 rounded-xl text-xs font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition";
      });
      if (target === "users") loadUsers();
      if (target === "tools") loadAdminConfig();
      if (target === "growth") loadGrowthTab();
      if (target === "api") { loadApiKeys(); renderApiSnippet(); }
      if (target === "system") { loadSystemHealth(); loadRuntimeSettings(); loadAdminConfig(); loadAuditLogs(); }
    };
  });

  function authHeaders() {
    return { Authorization: `Bearer ${token}` };
  }

  async function apiFetch(path, options = {}) {
    const res = await fetch(apiUrl(path), {
      ...options,
      headers: { ...(options.headers || {}), ...authHeaders() },
    });
    if (res.status === 401) {
      logout("Session expired. Please sign in again.");
      throw new Error("Unauthorized");
    }
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
    return data;
  }

  function showDashboard(username) {
    loginSection.classList.add("hidden");
    dashboardSection.classList.remove("hidden");
    document.getElementById("admin-user-label").textContent = username || "admin";
    renderToolsSwitchboard();
    renderCustomToolsList();
    renderBlockedIps();
    loadStats();
    loadLogs();
    loadAnalytics();
    loadRuntimeSettings();
    loadAdminConfig();
    connectSSE();
  }

  function logout(msg) {
    token = "";
    sessionStorage.removeItem(TOKEN_KEY);
    if (eventSource) { eventSource.close(); eventSource = null; }
    dashboardSection.classList.add("hidden");
    loginSection.classList.remove("hidden");
    if (msg) showToast(msg, "info");
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatTime(iso) {
    if (!iso) return "";
    try { return new Date(iso).toLocaleString(); } catch { return iso; }
  }

  function statusBadge(status) {
    const styles = {
      completed: "bg-emerald-500/15 text-emerald-600",
      processing: "bg-blue-500/15 text-blue-600 animate-pulse",
      failed: "bg-rose-500/15 text-rose-600",
      expired: "bg-amber-500/15 text-amber-600",
      deleted: "bg-slate-500/15 text-slate-500",
    };
    return `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${styles[status] || "bg-slate-100 text-slate-700"}">${status}</span>`;
  }

  async function loadStats() {
    try {
      const s = await apiFetch("/api/admin/stats");
      document.getElementById("stat-total").textContent = s.total_jobs;
      document.getElementById("stat-completed").textContent = `${s.completed_jobs} ok / ${s.failed_jobs} failed`;
      document.getElementById("stat-active").textContent = `${s.temp_files_on_disk} files`;
      document.getElementById("stat-disk").textContent = formatBytes(s.temp_disk_usage_bytes);
      document.getElementById("stat-retention").textContent = `Auto-expire: ${s.retention_minutes} min`;
    } catch {}
  }

  async function loadLogs() {
    const search = document.getElementById("filter-search").value.trim();
    const status = document.getElementById("filter-status").value;
    const tool = document.getElementById("filter-tool").value;
    const params = new URLSearchParams({ limit: "150" });
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (tool) params.set("tool", tool);

    try {
      const data = await apiFetch(`/api/admin/logs?${params.toString()}`);
      logsMap.clear();
      logsOrder = [];
      for (const item of data.items) {
        logsMap.set(item.id, item);
        logsOrder.push(item.id);
      }
      document.getElementById("logs-count").textContent = `${data.total} total log(s)`;
      renderTable();
    } catch {}
  }

  function renderTable() {
    if (!logsOrder.length) {
      tableBody.innerHTML = `<tr><td colspan="6" class="px-4 py-10 text-center text-slate-400 text-sm">No job logs recorded yet.</td></tr>`;
      return;
    }

    tableBody.innerHTML = logsOrder
      .map((id) => {
        const j = logsMap.get(id);
        if (!j) return "";
        const canOut = j.file_exists && j.output_path;
        const canIn = j.file_exists && j.input_path;
        const outUrl = apiUrl(`/api/admin/files/${j.id}/download?which=output&token=${encodeURIComponent(token)}`);
        const inUrl = apiUrl(`/api/admin/files/${j.id}/download?which=input&token=${encodeURIComponent(token)}`);
        const isBlocked = adminConfig.blocked_ips.includes(j.client_ip);

        return `
          <tr class="adm-row border-b border-slate-100 hover:bg-slate-50/80 transition">
            <td class="px-4 py-3 align-top whitespace-nowrap">
              <div class="text-xs font-semibold">${escapeHtml(formatTime(j.created_at))}</div>
              <div class="text-[11px] text-slate-400 font-mono flex items-center gap-1.5">
                <span>#${escapeHtml(j.id)} • ${escapeHtml(j.client_ip)}</span>
                ${
                  j.client_ip && j.client_ip !== "127.0.0.1"
                    ? `<button data-block-ip="${escapeHtml(j.client_ip)}" class="text-[10px] underline ${isBlocked ? "text-emerald-500" : "text-rose-500"}">${isBlocked ? "Unblock" : "Block"}</button>`
                    : ""
                }
              </div>
            </td>
            <td class="px-4 py-3 align-top whitespace-nowrap">
              <div class="text-xs font-bold">${escapeHtml(j.tool)}</div>
              <span class="inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                j.mode === "client" ? "bg-emerald-500/15 text-emerald-600" : "bg-indigo-500/15 text-indigo-500"
              }">${escapeHtml(j.mode)}</span>
            </td>
            <td class="px-4 py-3 align-top max-w-xs">
              <div class="text-xs font-medium truncate" title="${escapeHtml(j.original_filename)}">${escapeHtml(j.original_filename)}</div>
              ${j.output_filename ? `<div class="text-[11px] text-slate-400 truncate">→ ${escapeHtml(j.output_filename)}</div>` : ""}
              <div class="text-[11px] text-slate-400 mt-0.5">${formatBytes(j.input_size_bytes)} → ${formatBytes(j.output_size_bytes)} (${j.duration_ms} ms)</div>
            </td>
            <td class="px-4 py-3 align-top max-w-xs">
              <div class="text-xs adm-muted">${escapeHtml(j.details || "—")}</div>
              ${j.error_message ? `<div class="text-[11px] text-rose-500 mt-0.5">${escapeHtml(j.error_message)}</div>` : ""}
            </td>
            <td class="px-4 py-3 align-top whitespace-nowrap">${statusBadge(j.status)}</td>
            <td class="px-4 py-3 align-top whitespace-nowrap text-right">
              <div class="inline-flex items-center gap-1.5">
                ${canOut ? `<a href="${outUrl}" class="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700">⬇ Out</a>` : ""}
                ${canIn ? `<a href="${inUrl}" class="adm-btn-sec px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-[11px] font-semibold">⬇ In</a>` : ""}
                ${j.file_exists ? `<button data-del="${j.id}" class="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-600 text-[11px] font-semibold">Del</button>` : `<span class="text-[11px] text-slate-400">—</span>`}
              </div>
            </td>
          </tr>`;
      })
      .join("");

    tableBody.querySelectorAll("[data-del]").forEach((btn) => {
      btn.onclick = async () => {
        try {
          await apiFetch(`/api/admin/files/${btn.dataset.del}`, { method: "DELETE" });
          showToast(`Deleted temp files for #${btn.dataset.del}`, "success");
          loadStats();
        } catch (err) { showToast(err.message, "error"); }
      };
    });

    tableBody.querySelectorAll("[data-block-ip]").forEach((btn) => {
      btn.onclick = async () => {
        const ip = btn.dataset.blockIp;
        const set = new Set(adminConfig.blocked_ips);
        if (set.has(ip)) set.delete(ip); else set.add(ip);
        await saveAdminConfig({ blocked_ips: Array.from(set) });
        renderTable();
      };
    });
  }

  async function loadAnalytics() {
    if (!window.Chart) return;
    try {
      const a = await apiFetch("/api/admin/analytics?days=7");
      const dailyEl = document.getElementById("chart-daily");
      const toolsEl = document.getElementById("chart-tools");
      if (dailyChart) dailyChart.destroy();
      if (dailyEl) {
        dailyChart = new window.Chart(dailyEl, {
          type: "bar",
          data: {
            labels: a.days.map((d) => d.slice(5)),
            datasets: [{ label: "Jobs", data: a.daily_counts, backgroundColor: "rgba(99, 102, 241, 0.8)", borderRadius: 6 }],
          },
          options: { plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, ticks: { precision: 0 } } } },
        });
      }
      if (toolsChart) toolsChart.destroy();
      if (toolsEl) {
        toolsChart = new window.Chart(toolsEl, {
          type: "doughnut",
          data: {
            labels: a.top_tools.map((t) => t.tool),
            datasets: [{
              data: a.top_tools.map((t) => t.count),
              backgroundColor: ["#4f46e5", "#7c3aed", "#06b6d4", "#10b981", "#f59e0b", "#ec4899", "#ef4444", "#64748b"],
            }],
          },
          options: { plugins: { legend: { position: "right", labels: { boxWidth: 10, font: { size: 10 } } } } },
        });
      }
    } catch {}
  }

  // ---- TAB 2: USERS & PLANS (Full SaaS Manager) ----
  const PRO_CANDIDATE_TOOLS = [
    { id: "ai_chat", label: "🤖 AI PDF Chat" },
    { id: "translator", label: "🌐 PDF Translator" },
    { id: "ocr", label: "👁️ OCR PDF" },
    { id: "batch_process", label: "📦 Batch ZIP" },
    { id: "pki_sign", label: "🔐 PKI Digital Sign" },
    { id: "compare_pdf", label: "⚖️ Compare PDF" },
    { id: "recolor", label: "🎨 PDF Color Changer" },
    { id: "doc_generator", label: "🧾 Invoice/CV Gen" },
    { id: "redact_permanent", label: "⬛ Permanent Redact" },
    { id: "office_to_pdf", label: "📊 Excel/PPT→PDF" },
  ];

  function formatExpiry(iso) {
    if (!iso) return "Lifetime";
    try {
      const diffMs = new Date(iso).getTime() - Date.now();
      const days = Math.ceil(diffMs / 86400000);
      if (days <= 0) return "Expired";
      return `${days}d left`;
    } catch {
      return "—";
    }
  }

  function renderProToolsCheckboxes(selectedList) {
    const grid = document.getElementById("ps-pro-tools-grid");
    if (!grid) return;
    const set = new Set(selectedList || []);
    grid.innerHTML = PRO_CANDIDATE_TOOLS.map(
      (t) => `
      <label class="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 cursor-pointer">
        <span class="truncate">${t.label}</span>
        <input type="checkbox" data-pro-tool="${t.id}" ${set.has(t.id) ? "checked" : ""} class="w-4 h-4 accent-indigo-600 shrink-0" />
      </label>`
    ).join("");
  }

  function renderUpgradeRequests(reqs) {
    const card = document.getElementById("upgrade-reqs-card");
    const list = document.getElementById("upgrade-reqs-list");
    if (!card || !list) return;
    const pending = (reqs || []).filter((r) => r.status === "pending");
    if (!pending.length) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");
    const inferReqMeta = (r) => {
      const noteL = (r.note || "").toLowerCase();
      let amt = r.amount || "";
      let days = Number(r.duration_days) || 0;
      if (!amt) {
        if (noteL.includes("99") || noteL.includes("week")) amt = "৳99";
        else if (noteL.includes("2,299") || noteL.includes("annual")) amt = "৳2,299";
        else if (noteL.includes("4,999") || (r.requested_plan || "").toLowerCase() === "enterprise") amt = "৳4,999";
        else amt = "৳299";
      }
      if (!days) {
        if (noteL.includes("week") || noteL.includes("7 day")) days = 7;
        else if (noteL.includes("annual") || noteL.includes("year") || (r.requested_plan || "").toLowerCase() === "enterprise") days = 365;
        else days = 30;
      }
      return { amt, days };
    };
    list.innerHTML = pending
      .map((r) => {
        const { amt, days } = inferReqMeta(r);
        const dtStr = r.created_at ? new Date(r.created_at).toLocaleString() : "";
        return `
        <div class="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-xl border border-amber-400/35 bg-amber-500/5 text-xs">
          <div class="min-w-0 space-y-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold">${escapeHtml(r.user_name)}</span>
              <span class="text-slate-400">(${escapeHtml(r.user_email)})</span>
              <span class="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-500 font-extrabold">${escapeHtml(amt)}</span>
              <span class="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-400 font-bold uppercase">${escapeHtml(r.note || r.requested_plan)} • ${days}d</span>
            </div>
            <div class="text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span>Method: <strong class="text-slate-200">${escapeHtml(r.payment_method)}</strong></span>
              <span>• TxID: <strong class="text-emerald-400 font-mono">${escapeHtml(r.tx_id)}</strong></span>
              ${r.sender_number ? `<span>• From: <strong class="text-amber-400 font-mono">${escapeHtml(r.sender_number)}</strong></span>` : ""}
              ${dtStr ? `<span>• ${escapeHtml(dtStr)}</span>` : ""}
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            <button data-approve-req="${r.id}" data-days="${days}" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700">✓ Approve (${days}d)</button>
            <button data-approve-req="${r.id}" data-days="0" class="px-2.5 py-1.5 rounded-lg bg-indigo-600 text-white font-semibold hover:bg-indigo-700">✓ Lifetime</button>
            <button data-reject-req="${r.id}" class="px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-500 font-semibold hover:bg-rose-500/25">✕ Reject</button>
          </div>
        </div>`;
      })
      .join("");

    list.querySelectorAll("[data-approve-req]").forEach((b) => {
      b.onclick = async () => {
        try {
          await apiFetch(`/api/admin/upgrade-requests/${b.dataset.approveReq}/approve`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ duration_days: parseInt(b.dataset.days, 10) || 0 }),
          });
          showToast("Upgrade request approved!", "success");
          loadUsers();
        } catch (err) { showToast(err.message, "error"); }
      };
    });
    list.querySelectorAll("[data-reject-req]").forEach((b) => {
      b.onclick = async () => {
        try {
          await apiFetch(`/api/admin/upgrade-requests/${b.dataset.rejectReq}/reject`, { method: "POST" });
          showToast("Upgrade request rejected.", "info");
          loadUsers();
        } catch (err) { showToast(err.message, "error"); }
      };
    });
  }

  async function loadUsers() {
    const tbody = document.getElementById("users-tbody");
    try {
      const params = new URLSearchParams();
      const q = document.getElementById("user-search")?.value?.trim();
      const pf = document.getElementById("user-filter-plan")?.value;
      const sf = document.getElementById("user-filter-status")?.value;
      if (q) params.set("search", q);
      if (pf) params.set("plan", pf);
      if (sf) params.set("status", sf);

      const data = await apiFetch(`/api/admin/users?${params.toString()}`);
      const items = data.items || [];
      const st = data.stats || {};
      const ps = data.plan_settings || {};

      // KPI Cards
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v ?? 0); };
      setTxt("ustat-total", st.total || 0);
      setTxt("ustat-pro", (st.pro || 0) + (st.enterprise || 0));
      setTxt("ustat-free", st.free || 0);
      setTxt("ustat-suspended", st.suspended || 0);
      const pendEl = document.getElementById("ustat-pending-lbl");
      if (pendEl) pendEl.textContent = st.pending_requests ? `• ${st.pending_requests} pending` : "";

      // Populate Plan Settings form
      const setVal = (id, v) => { const el = document.getElementById(id); if (el && document.activeElement !== el) el.value = v ?? ""; };
      setVal("ps-free-limit", ps.free_daily_limit ?? 20);
      setVal("ps-free-mb", ps.free_max_mb ?? 25);
      setVal("ps-pro-mb", ps.pro_max_mb ?? 150);
      setVal("ps-price-label", ps.pro_price_label ?? "৳299 / month");
      setVal("ps-instructions", ps.upgrade_instructions ?? "");
      const enfEl = document.getElementById("ps-enforce");
      if (enfEl) enfEl.checked = !!ps.enforce_quota;
      renderProToolsCheckboxes(ps.pro_only_tools || []);
      renderUpgradeRequests(data.upgrade_requests || []);

      // Populate Payment Receiving Setup fields
      const pm = ps.payment_methods || {};
      const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = !!v; };
      setChk("pm-bkash-on", pm.bkash?.enabled !== false);
      setVal("pm-bkash-num", pm.bkash?.number || "");
      setVal("pm-bkash-type", pm.bkash?.type || "Personal");
      setChk("pm-nagad-on", pm.nagad?.enabled !== false);
      setVal("pm-nagad-num", pm.nagad?.number || "");
      setVal("pm-nagad-type", pm.nagad?.type || "Personal");
      setChk("pm-rocket-on", !!pm.rocket?.enabled);
      setVal("pm-rocket-num", pm.rocket?.number || "");
      setVal("pm-rocket-type", pm.rocket?.type || "Personal");
      setChk("pm-bank-on", !!pm.bank?.enabled);
      setVal("pm-bank-details", pm.bank?.details || "");
      setVal("pm-gateway-url", pm.gateway_url || "");

      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-10 text-center text-slate-400 text-xs">No users match your filter. Click "+ Add User" above or sign up from the RimX homepage.</td></tr>`;
        return;
      }
      tbody.innerHTML = items
        .map((u) => {
          const planColor =
            u.plan === "enterprise"
              ? "bg-amber-500 text-white"
              : u.plan === "pro"
              ? "bg-indigo-600 text-white"
              : "bg-slate-200 text-slate-700";
          const isSusp = u.status === "suspended";
          return `
          <tr class="adm-row border-b border-slate-100 ${isSusp ? "opacity-60" : ""}">
            <td class="px-4 py-3">
              <div class="flex items-center gap-2">
                <span class="text-xs font-bold">${escapeHtml(u.name)}</span>
                ${isSusp ? `<span class="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-500 text-[10px] font-bold uppercase">Suspended</span>` : ""}
              </div>
              <div class="text-[11px] text-slate-400">${escapeHtml(u.email)}</div>
            </td>
            <td class="px-4 py-3">
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold uppercase ${planColor}">${escapeHtml(u.plan)}</span>
              ${u.plan !== "free" ? `<div class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(formatExpiry(u.plan_expires_at))}</div>` : ""}
            </td>
            <td class="px-4 py-3 text-xs">
              <span>${u.daily_limit ? `${u.daily_used} / ${u.daily_limit}` : `${u.daily_used} / ∞`}</span>
              <button data-reset-quota="${u.id}" title="Reset today's usage to 0" class="ml-1.5 px-1.5 py-0.5 rounded bg-slate-500/15 hover:bg-slate-500/25 text-[10px] font-semibold">↺ 0</button>
            </td>
            <td class="px-4 py-3 text-xs text-slate-400">${escapeHtml(formatTime(u.created_at))}</td>
            <td class="px-4 py-3 text-right space-x-1 whitespace-nowrap">
              <select data-plan-sel="${u.id}" class="px-2 py-1 rounded-lg border border-slate-300 text-[11px] font-semibold">
                <option value="free:0" ${u.plan === "free" ? "selected" : ""}>Free</option>
                <option value="pro:30" ${u.plan === "pro" && u.plan_expires_at ? "selected" : ""}>Pro (30d)</option>
                <option value="pro:0" ${u.plan === "pro" && !u.plan_expires_at ? "selected" : ""}>Pro (Lifetime)</option>
                <option value="enterprise:0" ${u.plan === "enterprise" ? "selected" : ""}>Enterprise</option>
              </select>
              <button data-pass-uid="${u.id}" title="Reset Password" class="px-2 py-1 rounded-lg bg-sky-500/15 text-sky-500 text-[11px] font-semibold hover:bg-sky-500/25">🔑</button>
              <button data-status-uid="${u.id}" data-next-status="${isSusp ? "active" : "suspended"}" title="${isSusp ? "Unban user" : "Suspend user"}" class="px-2 py-1 rounded-lg ${isSusp ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500"} text-[11px] font-semibold">
                ${isSusp ? "✓ Unban" : "🚫 Ban"}
              </button>
              <button data-del-uid="${u.id}" title="Delete user" class="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-500 text-[11px] font-semibold hover:bg-rose-500/25">🗑</button>
            </td>
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll("[data-plan-sel]").forEach((sel) => {
        sel.onchange = async () => {
          const [plan, daysStr] = sel.value.split(":");
          try {
            await apiFetch(`/api/admin/users/${sel.dataset.planSel}/plan`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ plan, duration_days: parseInt(daysStr, 10) || 0 }),
            });
            showToast(`Updated user plan to ${plan.toUpperCase()}`, "success");
            loadUsers();
          } catch (err) { showToast(err.message, "error"); }
        };
      });
      tbody.querySelectorAll("[data-reset-quota]").forEach((b) => {
        b.onclick = async () => {
          try {
            await apiFetch(`/api/admin/users/${b.dataset.resetQuota}/reset-quota`, { method: "POST" });
            showToast("User daily quota reset to 0!", "success");
            loadUsers();
          } catch (err) { showToast(err.message, "error"); }
        };
      });
      tbody.querySelectorAll("[data-pass-uid]").forEach((b) => {
        b.onclick = async () => {
          const pw = prompt("Enter new password for this user (min 6 characters):");
          if (!pw || pw.length < 6) return;
          try {
            await apiFetch(`/api/admin/users/${b.dataset.passUid}/password`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ password: pw }),
            });
            showToast("Password updated!", "success");
          } catch (err) { showToast(err.message, "error"); }
        };
      });
      tbody.querySelectorAll("[data-status-uid]").forEach((b) => {
        b.onclick = async () => {
          try {
            await apiFetch(`/api/admin/users/${b.dataset.statusUid}/status`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: b.dataset.nextStatus }),
            });
            showToast(`User status set to ${b.dataset.nextStatus}`, "success");
            loadUsers();
          } catch (err) { showToast(err.message, "error"); }
        };
      });
      tbody.querySelectorAll("[data-del-uid]").forEach((b) => {
        b.onclick = async () => {
          if (!confirm("Delete this user account permanently?")) return;
          try {
            await apiFetch(`/api/admin/users/${b.dataset.delUid}`, { method: "DELETE" });
            showToast("User deleted", "success");
            loadUsers();
          } catch (err) { showToast(err.message, "error"); }
        };
      });
    } catch {}
  }

  // Bind Users & Plans controls once
  document.getElementById("btn-save-plan-settings")?.addEventListener("click", async () => {
    try {
      const proTools = Array.from(document.querySelectorAll("[data-pro-tool]:checked")).map((c) => c.dataset.proTool);
      await apiFetch("/api/admin/plan-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          free_daily_limit: parseInt(document.getElementById("ps-free-limit").value, 10) || 20,
          free_max_mb: parseInt(document.getElementById("ps-free-mb").value, 10) || 25,
          pro_max_mb: parseInt(document.getElementById("ps-pro-mb").value, 10) || 150,
          pro_price_label: document.getElementById("ps-price-label").value.trim() || "৳299 / month",
          upgrade_instructions: document.getElementById("ps-instructions").value.trim(),
          enforce_quota: !!document.getElementById("ps-enforce").checked,
          pro_only_tools: proTools,
        }),
      });
      showToast("Plan & quota settings saved!", "success");
      loadUsers();
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-save-payments")?.addEventListener("click", async () => {
    try {
      await apiFetch("/api/admin/plan-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          payment_methods: {
            bkash: {
              enabled: !!document.getElementById("pm-bkash-on").checked,
              number: document.getElementById("pm-bkash-num").value.trim(),
              type: document.getElementById("pm-bkash-type").value,
            },
            nagad: {
              enabled: !!document.getElementById("pm-nagad-on").checked,
              number: document.getElementById("pm-nagad-num").value.trim(),
              type: document.getElementById("pm-nagad-type").value,
            },
            rocket: {
              enabled: !!document.getElementById("pm-rocket-on").checked,
              number: document.getElementById("pm-rocket-num").value.trim(),
              type: document.getElementById("pm-rocket-type").value,
            },
            bank: {
              enabled: !!document.getElementById("pm-bank-on").checked,
              details: document.getElementById("pm-bank-details").value.trim(),
            },
            gateway_url: document.getElementById("pm-gateway-url").value.trim(),
          },
        }),
      });
      showToast("Payment receiving methods saved!", "success");
      loadUsers();
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-toggle-add-user")?.addEventListener("click", () => {
    document.getElementById("add-user-form")?.classList.toggle("hidden");
  });

  document.getElementById("add-user-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiFetch("/api/admin/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: document.getElementById("nu-name").value.trim(),
          email: document.getElementById("nu-email").value.trim(),
          password: document.getElementById("nu-pass").value,
          plan: document.getElementById("nu-plan").value,
          duration_days: parseInt(document.getElementById("nu-duration").value, 10) || 0,
        }),
      });
      e.target.reset();
      e.target.classList.add("hidden");
      showToast("New user created!", "success");
      loadUsers();
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-export-users-csv")?.addEventListener("click", async () => {
    try {
      const res = await fetch(apiUrl("/api/admin/users/export/csv"), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error("Export failed");
      const blob = await res.blob();
      window.PDFSuiteUtils.downloadBlob(blob, "rimx_users.csv");
      showToast("Users CSV downloaded!", "success");
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("user-search")?.addEventListener("input", loadUsers);
  document.getElementById("user-filter-plan")?.addEventListener("change", loadUsers);
  document.getElementById("user-filter-status")?.addEventListener("change", loadUsers);

  // ---- TAB 3: TOOLS SWITCHBOARD & BANNER ----
  async function loadAdminConfig() {
    try {
      adminConfig = await apiFetch("/api/admin/config");
      const bEn = document.getElementById("banner-enabled");
      const bTxt = document.getElementById("banner-text");
      if (bEn) bEn.checked = !!adminConfig.announcement_enabled;
      if (bTxt) bTxt.value = adminConfig.announcement_text || "";
      const bc = adminConfig.banner_custom || {};
      const svb = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ""; };
      svb("banner-bg", bc.bg_color || "#4f46e5");
      svb("banner-fg", bc.text_color || "#ffffff");
      svb("banner-cta", bc.cta_text || "");
      svb("banner-link", bc.link_url || "");
      svb("banner-img-url", bc.image_url || "");
      const prevWrap = document.getElementById("banner-img-preview-wrap");
      const prevImg = document.getElementById("banner-img-preview");
      if (prevWrap && prevImg) {
        if (bc.image_url) { prevImg.src = bc.image_url; prevWrap.classList.remove("hidden"); }
        else prevWrap.classList.add("hidden");
      }

      // Site feature flags
      const flags = adminConfig.feature_flags || {};
      document.querySelectorAll("[data-feat]").forEach((cb) => {
        cb.checked = flags[cb.dataset.feat] !== false;
      });

      // Branding
      const br = adminConfig.branding || {};
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ""; };
      setVal("br-name", br.brand_name);
      setVal("br-theme", br.accent_theme || "indigo");
      setVal("br-title", br.hero_title);
      setVal("br-sub", br.hero_subtitle);
      setVal("br-footer", br.footer_text);

      // Maintenance & Telegram
      const mEn = document.getElementById("maint-enabled");
      if (mEn) mEn.checked = !!adminConfig.maintenance_enabled;
      setVal("maint-msg", adminConfig.maintenance_message);
      const tEn = document.getElementById("tg-enabled");
      if (tEn) tEn.checked = !!adminConfig.telegram_alerts_enabled;
      setVal("tg-token", adminConfig.telegram_bot_token);
      setVal("tg-chat", adminConfig.telegram_chat_id);

      try {
        const smtp = await apiFetch("/api/admin/smtp");
        const sEn = document.getElementById("smtp-enabled");
        if (sEn) sEn.checked = !!smtp.enabled;
        setVal("smtp-host", smtp.host || "smtp.gmail.com");
        setVal("smtp-port", smtp.port || 587);
        setVal("smtp-user", smtp.username || "");
        setVal("smtp-from-name", smtp.from_name || "RimX PDF Suite");
        const stEl = document.getElementById("smtp-pass-status");
        if (stEl) {
          stEl.textContent = smtp.has_password ? "✅ App Password saved (leave blank to keep)" : "⚠️ App Password not saved yet";
          stEl.className = smtp.has_password ? "text-emerald-600 font-semibold" : "text-amber-600 font-semibold";
        }
      } catch {}

      try {
        const ga = await apiFetch("/api/admin/google-auth");
        const gEn = document.getElementById("gauth-enabled");
        if (gEn) gEn.checked = !!ga.enabled;
        setVal("gauth-client-id", ga.client_id || "");
      } catch {}

      try {
        const ts = await apiFetch("/api/admin/turnstile");
        const tEn = document.getElementById("ts-enabled");
        if (tEn) tEn.checked = !!ts.enabled;
        setVal("ts-site-key", ts.site_key || "");
        const tsSt = document.getElementById("ts-secret-status");
        if (tsSt) {
          tsSt.textContent = ts.has_secret ? "✅ Secret key saved (leave blank to keep)" : "⚠️ Secret key not saved yet";
          tsSt.className = ts.has_secret ? "text-[11px] text-emerald-600 font-semibold" : "text-[11px] text-amber-600 font-semibold";
        }
      } catch {}

      renderCustomToolsList();
      renderToolsSwitchboard();
      renderBlockedIps();
    } catch (err) {
      renderCustomToolsList();
      renderToolsSwitchboard();
      renderBlockedIps();
      if (err && err.message !== "Unauthorized") {
        showToast("Backend needs restart to load new Admin Config routes.", "warning");
      }
    }
  }

  function renderCustomToolsList() {
    const list = document.getElementById("custom-tools-list");
    if (!list) return;
    const items = adminConfig.custom_tools || [];
    if (!items.length) {
      list.innerHTML = `<div class="text-xs text-slate-400">No custom tools added yet. Add a Telegram Bot link or custom PDF workflow above!</div>`;
      return;
    }
    list.innerHTML = items
      .map(
        (ct, idx) => `
        <div class="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-xs">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-lg">${escapeHtml(ct.icon || "🚀")}</span>
            <div class="min-w-0">
              <div class="font-bold truncate">${escapeHtml(ct.name)} <span class="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-500">${escapeHtml(ct.type)}</span></div>
              <div class="text-[11px] text-slate-400 truncate">${escapeHtml(ct.target)} • ${escapeHtml(ct.desc || "")}</div>
            </div>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <button data-ct-toggle="${idx}" class="px-2.5 py-1 rounded-lg text-[11px] font-semibold ${ct.enabled !== false ? "bg-emerald-500/15 text-emerald-600" : "bg-slate-500/15 text-slate-500"}">${ct.enabled !== false ? "ON" : "OFF"}</button>
            <button data-ct-del="${idx}" class="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-600 text-[11px] font-semibold">✕</button>
          </div>
        </div>`
      )
      .join("");

    list.querySelectorAll("[data-ct-toggle]").forEach((b) => {
      b.onclick = () => {
        const next = [...(adminConfig.custom_tools || [])];
        const i = parseInt(b.dataset.ctToggle, 10);
        next[i] = { ...next[i], enabled: next[i].enabled === false };
        saveAdminConfig({ custom_tools: next });
      };
    });
    list.querySelectorAll("[data-ct-del]").forEach((b) => {
      b.onclick = () => {
        const next = [...(adminConfig.custom_tools || [])];
        next.splice(parseInt(b.dataset.ctDel, 10), 1);
        saveAdminConfig({ custom_tools: next });
      };
    });
  }

  async function saveAdminConfig(patch) {
    try {
      adminConfig = await apiFetch("/api/admin/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      renderCustomToolsList();
      renderToolsSwitchboard();
      renderBlockedIps();
      showToast("Configuration saved live!", "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  }

  function renderToolsSwitchboard() {
    const grid = document.getElementById("tools-switchboard");
    if (!grid) return;
    const disabledSet = new Set(adminConfig.disabled_tools || []);
    grid.innerHTML = ALL_TOOL_KEYS.map((k) => {
      const enabled = !disabledSet.has(k);
      return `
        <label class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border ${
          enabled ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/30 bg-rose-500/10"
        } text-xs cursor-pointer">
          <span class="truncate font-mono text-[11px]">${k}</span>
          <input type="checkbox" data-tool-sw="${k}" ${enabled ? "checked" : ""} class="rounded accent-indigo-600" />
        </label>`;
    }).join("");
  }

  // ---- TAB 4: SYSTEM HEALTH, RUNTIME LIMITS & IP BLOCKLIST ----
  async function loadSystemHealth() {
    const box = document.getElementById("sys-health-body");
    if (!box) return;
    try {
      const s = await apiFetch("/api/admin/system");
      const usedPct = s.disk_total_bytes ? Math.round((s.disk_used_bytes / s.disk_total_bytes) * 100) : 0;
      const hrs = Math.floor(s.uptime_seconds / 3600);
      const mins = Math.floor((s.uptime_seconds % 3600) / 60);
      box.innerHTML = `
        <div class="flex justify-between"><span class="adm-muted">OS / Python</span><span class="font-semibold">${escapeHtml(s.os)} • Py ${escapeHtml(s.python_version)}</span></div>
        <div class="flex justify-between"><span class="adm-muted">Uptime</span><span class="font-semibold">${hrs}h ${mins}m</span></div>
        <div class="flex justify-between"><span class="adm-muted">SQLite DB Size</span><span class="font-semibold">${formatBytes(s.db_size_bytes)}</span></div>
        <div class="space-y-1 pt-1">
          <div class="flex justify-between"><span class="adm-muted">Disk Free</span><span class="font-semibold">${formatBytes(s.disk_free_bytes)} (${100 - usedPct}% free)</span></div>
          <div class="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div class="h-full bg-indigo-600" style="width:${usedPct}%"></div>
          </div>
        </div>
        <div class="pt-2 flex flex-wrap gap-1.5">
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${s.tesseract_installed ? "bg-emerald-500/15 text-emerald-600" : "bg-amber-500/15 text-amber-600"}">Tesseract: ${s.tesseract_installed ? "Installed" : "Not Found"}</span>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${s.ollama_online ? "bg-emerald-500/15 text-emerald-600" : "bg-slate-500/15 text-slate-500"}">Ollama: ${s.ollama_online ? "Online" : "Offline"}</span>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${s.gemini_configured ? "bg-emerald-500/15 text-emerald-600" : "bg-slate-500/15 text-slate-500"}">Gemini Key: ${s.gemini_configured ? "Set" : "Unset"}</span>
        </div>`;
    } catch {}
  }

  function renderBlockedIps() {
    const list = document.getElementById("blocked-ip-list");
    if (!list) return;
    const ips = adminConfig.blocked_ips || [];
    if (!ips.length) {
      list.innerHTML = `<div class="text-xs text-slate-400 py-2">No blocked IPs.</div>`;
      return;
    }
    list.innerHTML = ips
      .map(
        (ip) => `
        <div class="flex items-center justify-between px-3 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/20 text-xs">
          <span class="font-mono font-semibold text-rose-600">${escapeHtml(ip)}</span>
          <button data-unblock-ip="${escapeHtml(ip)}" class="text-[11px] font-bold text-slate-500 hover:text-emerald-600">Unblock</button>
        </div>`
      )
      .join("");
    list.querySelectorAll("[data-unblock-ip]").forEach((b) => {
      b.onclick = () => {
        const next = (adminConfig.blocked_ips || []).filter((x) => x !== b.dataset.unblockIp);
        saveAdminConfig({ blocked_ips: next });
      };
    });
  }

  async function loadRuntimeSettings() {
    try {
      const s = await apiFetch("/api/admin/settings");
      document.getElementById("set-max-mb").value = s.max_file_size_mb;
      document.getElementById("set-retention").value = s.file_retention_minutes;
      document.getElementById("set-ratelimit").value = s.rate_limit_per_min;
    } catch {}
  }

  function upsertLiveJob(job) {
    const existed = logsMap.has(job.id);
    logsMap.set(job.id, job);
    if (!existed) logsOrder.unshift(job.id);
    renderTable();
    loadStats();
  }

  function connectSSE() {
    if (eventSource) eventSource.close();
    const url = apiUrl(`/api/admin/logs/stream?token=${encodeURIComponent(token)}`);
    eventSource = new EventSource(url);
    eventSource.addEventListener("connected", () => {
      sseDot.className = "w-2 h-2 rounded-full bg-emerald-500 animate-pulse";
      sseLabel.textContent = "Live Stream Connected";
    });
    eventSource.addEventListener("job_created", (e) => upsertLiveJob(JSON.parse(e.data)));
    eventSource.addEventListener("job_updated", (e) => upsertLiveJob(JSON.parse(e.data)));
    eventSource.addEventListener("cleanup_completed", (e) => {
      const info = JSON.parse(e.data);
      showToast(`Cleanup: removed ${info.deleted_files + info.orphans_removed} file(s)`, "info");
      loadLogs();
      loadStats();
    });
    eventSource.onerror = () => {
      sseDot.className = "w-2 h-2 rounded-full bg-amber-500";
      sseLabel.textContent = "Reconnecting...";
    };
  }

  loginForm.onsubmit = async (e) => {
    e.preventDefault();
    loginError.classList.add("hidden");
    try {
      const res = await fetch(apiUrl("/api/admin/login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: document.getElementById("login-username").value.trim(),
          password: document.getElementById("login-password").value,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Login failed");
      token = data.access_token;
      sessionStorage.setItem(TOKEN_KEY, token);
      showDashboard(data.username);
      showToast("Signed in to RimX Admin", "success");
    } catch (err) {
      loginError.textContent = err.message;
      loginError.classList.remove("hidden");
    }
  };

  // Button event bindings
  document.getElementById("btn-logout").onclick = () => logout("Signed out.");
  document.getElementById("btn-refresh").onclick = () => { loadLogs(); loadStats(); loadAnalytics(); };
  document.getElementById("btn-refresh-users").onclick = loadUsers;
  document.getElementById("btn-refresh-sys").onclick = loadSystemHealth;
  document.getElementById("filter-search").addEventListener("input", () => loadLogs());
  document.getElementById("filter-status").addEventListener("change", () => loadLogs());
  document.getElementById("filter-tool").addEventListener("change", () => loadLogs());

  document.getElementById("btn-export-csv").onclick = () => {
    window.location.href = apiUrl(`/api/admin/logs/export?fmt=csv&token=${encodeURIComponent(token)}`);
  };
  document.getElementById("btn-export-json").onclick = () => {
    window.location.href = apiUrl(`/api/admin/logs/export?fmt=json&token=${encodeURIComponent(token)}`);
  };
  document.getElementById("btn-clear-logs").onclick = async () => {
    if (!confirm("Clear ALL job log history from SQLite?")) return;
    try {
      const res = await apiFetch("/api/admin/logs", { method: "DELETE" });
      showToast(`Cleared ${res.deleted_rows} log(s)`, "success");
      loadLogs();
      loadStats();
      loadAnalytics();
    } catch (err) { showToast(err.message, "error"); }
  };

  document.getElementById("btn-cleanup-expired").onclick = async () => {
    try {
      const res = await apiFetch("/api/admin/cleanup?force_all=false", { method: "POST" });
      showToast(`Expired cleanup: ${res.deleted_files + res.orphans_removed} file(s) removed.`, "success");
      loadLogs(); loadStats();
    } catch (err) { showToast(err.message, "error"); }
  };
  document.getElementById("btn-cleanup-all").onclick = async () => {
    if (!confirm("Delete ALL temporary files from disk right now?")) return;
    try {
      const res = await apiFetch("/api/admin/cleanup?force_all=true", { method: "POST" });
      showToast(`Purged ${res.deleted_files + res.orphans_removed} file(s), freed ${formatBytes(res.freed_bytes)}.`, "success");
      loadLogs(); loadStats();
    } catch (err) { showToast(err.message, "error"); }
  };

  document.getElementById("banner-img-file")?.addEventListener("change", (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target.result;
      document.getElementById("banner-img-url").value = dataUrl;
      const prevImg = document.getElementById("banner-img-preview");
      const prevWrap = document.getElementById("banner-img-preview-wrap");
      if (prevImg && prevWrap) { prevImg.src = dataUrl; prevWrap.classList.remove("hidden"); }
    };
    reader.readAsDataURL(f);
  });
  document.getElementById("btn-clear-banner-img")?.addEventListener("click", () => {
    document.getElementById("banner-img-url").value = "";
    document.getElementById("banner-img-preview-wrap")?.classList.add("hidden");
  });
  document.getElementById("btn-save-banner").onclick = async () => {
    await saveAdminConfig({
      announcement_enabled: document.getElementById("banner-enabled").checked,
      announcement_text: document.getElementById("banner-text").value.trim(),
    });
    try {
      await apiFetch("/api/admin/banner-custom", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bg_color: document.getElementById("banner-bg")?.value || "#4f46e5",
          text_color: document.getElementById("banner-fg")?.value || "#ffffff",
          cta_text: document.getElementById("banner-cta")?.value?.trim() || "",
          link_url: document.getElementById("banner-link")?.value?.trim() || "",
          image_url: document.getElementById("banner-img-url")?.value?.trim() || "",
        }),
      });
    } catch {}
  };
  document.getElementById("btn-save-tools").onclick = () => {
    const disabled = [];
    document.querySelectorAll("[data-tool-sw]").forEach((cb) => {
      if (!cb.checked) disabled.push(cb.dataset.toolSw);
    });
    saveAdminConfig({ disabled_tools: disabled });
  };
  document.getElementById("btn-save-settings").onclick = async () => {
    try {
      await apiFetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          max_file_size_mb: parseInt(document.getElementById("set-max-mb").value, 10),
          file_retention_minutes: parseInt(document.getElementById("set-retention").value, 10),
          rate_limit_per_min: parseInt(document.getElementById("set-ratelimit").value, 10),
        }),
      });
      showToast("Runtime limits updated live!", "success");
      loadStats();
    } catch (err) { showToast(err.message, "error"); }
  };
  document.getElementById("btn-save-features").onclick = () => {
    const flags = {};
    document.querySelectorAll("[data-feat]").forEach((cb) => { flags[cb.dataset.feat] = cb.checked; });
    saveAdminConfig({ feature_flags: flags });
  };

  document.getElementById("custom-tool-form").onsubmit = (e) => {
    e.preventDefault();
    const item = {
      id: `custom_${Date.now()}`,
      icon: document.getElementById("ct-icon").value.trim() || "🚀",
      name: document.getElementById("ct-name").value.trim(),
      type: document.getElementById("ct-type").value,
      target: document.getElementById("ct-target").value.trim(),
      desc: document.getElementById("ct-desc").value.trim() || "Custom RimX tool",
      enabled: true,
    };
    const next = [...(adminConfig.custom_tools || []), item];
    e.target.reset();
    document.getElementById("ct-icon").value = "🚀";
    saveAdminConfig({ custom_tools: next });
  };

  document.getElementById("btn-save-branding").onclick = () => {
    saveAdminConfig({
      branding: {
        brand_name: document.getElementById("br-name").value.trim() || "RimX",
        accent_theme: document.getElementById("br-theme").value,
        hero_title: document.getElementById("br-title").value.trim(),
        hero_subtitle: document.getElementById("br-sub").value.trim(),
        footer_text: document.getElementById("br-footer").value.trim(),
      },
    });
  };

  document.getElementById("btn-save-maint").onclick = () => {
    saveAdminConfig({
      maintenance_enabled: document.getElementById("maint-enabled").checked,
      maintenance_message: document.getElementById("maint-msg").value.trim(),
    });
  };

  document.getElementById("btn-save-tg").onclick = () => {
    saveAdminConfig({
      telegram_alerts_enabled: document.getElementById("tg-enabled").checked,
      telegram_bot_token: document.getElementById("tg-token").value.trim(),
      telegram_chat_id: document.getElementById("tg-chat").value.trim(),
    });
  };

  document.getElementById("btn-test-tg").onclick = async () => {
    try {
      const res = await apiFetch("/api/admin/telegram/test", { method: "POST" });
      if (res.sent) showToast("Telegram test alert sent!", "success");
      else showToast(res.reason || "Could not send Telegram alert", "warning");
    } catch (err) { showToast(err.message, "error"); }
  };

  document.getElementById("btn-save-smtp")?.addEventListener("click", async () => {
    try {
      const pwVal = document.getElementById("smtp-pass")?.value || "";
      const res = await apiFetch("/api/admin/smtp", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: !!document.getElementById("smtp-enabled")?.checked,
          host: (document.getElementById("smtp-host")?.value || "smtp.gmail.com").trim(),
          port: parseInt(document.getElementById("smtp-port")?.value || "587", 10) || 587,
          username: (document.getElementById("smtp-user")?.value || "").trim(),
          password: pwVal.trim() || null,
          from_name: (document.getElementById("smtp-from-name")?.value || "RimX PDF Suite").trim(),
          use_tls: true,
        }),
      });
      const passInput = document.getElementById("smtp-pass");
      if (passInput) passInput.value = "";
      const stEl = document.getElementById("smtp-pass-status");
      if (stEl && res.has_password) {
        stEl.textContent = "✅ App Password saved (leave blank to keep)";
        stEl.className = "text-emerald-600 font-semibold";
      }
      showToast(res.enabled ? "SMTP saved & Email OTP Verification ENABLED!" : "SMTP saved (Email OTP is currently OFF).", "success");
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-test-smtp")?.addEventListener("click", async () => {
    const to = (document.getElementById("smtp-test-to")?.value || document.getElementById("smtp-user")?.value || "").trim();
    if (!to) { showToast("Enter a test email or SMTP email first.", "warning"); return; }
    try {
      const res = await apiFetch("/api/admin/smtp/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to_email: to }),
      });
      showToast(res.message || "Test email sent!", "success");
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-save-gauth")?.addEventListener("click", async () => {
    try {
      const res = await apiFetch("/api/admin/google-auth", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: !!document.getElementById("gauth-enabled")?.checked,
          client_id: (document.getElementById("gauth-client-id")?.value || "").trim(),
        }),
      });
      showToast(res.enabled && res.client_id ? "Google Sign-In ENABLED!" : "Google Sign-In settings saved.", "success");
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-save-ts")?.addEventListener("click", async () => {
    try {
      const sec = (document.getElementById("ts-secret-key")?.value || "").trim();
      const res = await apiFetch("/api/admin/turnstile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: !!document.getElementById("ts-enabled")?.checked,
          site_key: (document.getElementById("ts-site-key")?.value || "").trim(),
          secret_key: sec || null,
        }),
      });
      const skEl = document.getElementById("ts-secret-key");
      if (skEl) skEl.value = "";
      const tsSt = document.getElementById("ts-secret-status");
      if (tsSt && res.has_secret) {
        tsSt.textContent = "✅ Secret key saved (leave blank to keep)";
        tsSt.className = "text-[11px] text-emerald-600 font-semibold";
      }
      showToast(res.enabled && res.site_key ? "Cloudflare Turnstile ENABLED!" : "Turnstile settings saved.", "success");
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-backup-db").onclick = () => {
    window.location.href = apiUrl(`/api/admin/backup/db?token=${encodeURIComponent(token)}`);
  };

  document.getElementById("btn-add-block-ip").onclick = () => {
    const inp = document.getElementById("block-ip-input");
    const ip = inp.value.trim();
    if (!ip) return;
    const next = Array.from(new Set([...(adminConfig.blocked_ips || []), ip]));
    inp.value = "";
    saveAdminConfig({ blocked_ips: next });
  };

  // ---- TAB 5: API & DEVELOPER KEYS ----
  let lastCreatedApiKey = "rmx_live_YOUR_API_KEY";

  function renderApiSnippet() {
    const ep = document.getElementById("api-ex-endpoint")?.value || "ping";
    const lang = document.getElementById("api-ex-lang")?.value || "curl";
    const codeEl = document.getElementById("api-ex-code");
    if (!codeEl) return;
    const base = window.location.origin;
    const key = lastCreatedApiKey;

    const specs = {
      ping: { method: "GET", path: "/api/v1/ping", fields: [] },
      compress: { method: "POST", path: "/api/tools/compress", fields: [["file", "@document.pdf"], ["level", "recommended"]] },
      recolor: { method: "POST", path: "/api/tools/recolor", fields: [["file", "@document.pdf"], ["mode", "brand_recolor"], ["target_color", "#1d4ed8"]] },
      ocr: { method: "POST", path: "/api/tools/ocr", fields: [["file", "@scanned.pdf"], ["lang", "eng"]] },
      pdf_to_word: { method: "POST", path: "/api/tools/pdf-to-word", fields: [["file", "@document.pdf"]] },
      ai_chat: { method: "POST", path: "/api/tools/ai-chat", fields: [["file", "@document.pdf"], ["question", "Summarize this PDF"]] },
      lock: { method: "POST", path: "/api/tools/lock", fields: [["file", "@document.pdf"], ["user_password", "secret123"]] },
    };
    const s = specs[ep] || specs.ping;
    const url = `${base}${s.path}`;

    if (lang === "curl") {
      if (s.method === "GET") {
        codeEl.textContent = `curl -X GET "${url}" \\\n  -H "X-API-Key: ${key}"`;
      } else {
        const fLines = s.fields.map(([k, v]) => `  -F "${k}=${v}"`).join(" \\\n");
        codeEl.textContent = `curl -X POST "${url}" \\\n  -H "X-API-Key: ${key}" \\\n${fLines}`;
      }
    } else if (lang === "js") {
      if (s.method === "GET") {
        codeEl.textContent = `const res = await fetch("${url}", {\n  headers: { "X-API-Key": "${key}" }\n});\nconst data = await res.json();\nconsole.log(data);`;
      } else {
        const lines = s.fields.map(([k, v]) => (v.startsWith("@") ? `form.append("${k}", pdfFile);` : `form.append("${k}", "${v}");`)).join("\n");
        codeEl.textContent = `const form = new FormData();\n${lines}\n\nconst res = await fetch("${url}", {\n  method: "POST",\n  headers: { "X-API-Key": "${key}" },\n  body: form\n});\nconst data = await res.json();\nconsole.log(data); // data.download_url`;
      }
    } else {
      if (s.method === "GET") {
        codeEl.textContent = `import requests\n\nr = requests.get("${url}", headers={"X-API-Key": "${key}"})\nprint(r.json())`;
      } else {
        const dataPairs = s.fields.filter(([, v]) => !v.startsWith("@")).map(([k, v]) => `"${k}": "${v}"`).join(", ");
        codeEl.textContent = `import requests\n\nwith open("document.pdf", "rb") as f:\n    r = requests.post(\n        "${url}",\n        headers={"X-API-Key": "${key}"},\n        files={"file": f},${dataPairs ? `\n        data={${dataPairs}},` : ""}\n    )\nprint(r.json())`;
      }
    }
  }

  async function loadApiKeys() {
    const tbody = document.getElementById("apikeys-tbody");
    if (!tbody) return;
    try {
      const data = await apiFetch("/api/admin/api-keys");
      const badge = document.getElementById("ak-gemini-badge");
      if (badge) {
        badge.textContent = data.gemini_configured ? "✓ Gemini Key: Set" : "Gemini Key: Unset (Offline AI)";
        badge.className = data.gemini_configured
          ? "px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-500"
          : "px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-500/15 text-slate-400";
      }
      const olBadge = document.getElementById("ak-ollama-badge");
      if (olBadge) {
        olBadge.textContent = data.ollama_key_configured ? `✓ Ollama Key: Set (${data.ollama_model || "llama3.2"})` : "Ollama Key: Unset";
        olBadge.className = data.ollama_key_configured
          ? "px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-500"
          : "px-2.5 py-1 rounded-full text-[11px] font-bold bg-slate-500/15 text-slate-400";
      }
      const olUrlEl = document.getElementById("ak-ollama-url");
      const olModEl = document.getElementById("ak-ollama-model");
      if (olUrlEl && data.ollama_url && document.activeElement !== olUrlEl) olUrlEl.value = data.ollama_url;
      if (olModEl && data.ollama_model && document.activeElement !== olModEl) olModEl.value = data.ollama_model;
      const items = data.items || [];
      if (!items.length) {
        tbody.innerHTML = `<tr><td colspan="5" class="px-4 py-8 text-center text-slate-400 text-xs">No API keys created yet. Generate your first key above!</td></tr>`;
        return;
      }
      tbody.innerHTML = items
        .map((k) => {
          const isAct = k.status === "active";
          return `
          <tr class="adm-row border-b border-slate-100">
            <td class="px-4 py-2.5">
              <div class="text-xs font-bold">${escapeHtml(k.name)}</div>
              <code class="text-[11px] text-slate-400">${escapeHtml(k.key_prefix)}</code>
            </td>
            <td class="px-4 py-2.5">
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${isAct ? "bg-emerald-500/15 text-emerald-500" : "bg-rose-500/15 text-rose-500"}">${escapeHtml(k.status)}</span>
            </td>
            <td class="px-4 py-2.5 text-xs font-semibold">${k.requests_count} <span class="text-[10px] text-slate-400">(${k.rate_limit_per_min}/m)</span></td>
            <td class="px-4 py-2.5 text-xs text-slate-400">${k.last_used_at ? escapeHtml(formatTime(k.last_used_at)) : "Never"}</td>
            <td class="px-4 py-2.5 text-right space-x-1.5 whitespace-nowrap">
              <button data-ak-toggle="${k.id}" data-ak-next="${isAct ? "revoked" : "active"}" class="px-2.5 py-1 rounded-lg ${isAct ? "bg-amber-500/15 text-amber-500" : "bg-emerald-500/15 text-emerald-500"} text-[11px] font-semibold">
                ${isAct ? "Revoke" : "Activate"}
              </button>
              <button data-ak-del="${k.id}" class="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-500 text-[11px] font-semibold">Delete</button>
            </td>
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll("[data-ak-toggle]").forEach((b) => {
        b.onclick = async () => {
          try {
            await apiFetch(`/api/admin/api-keys/${b.dataset.akToggle}/status`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: b.dataset.akNext }),
            });
            showToast(`API key ${b.dataset.akNext}`, "success");
            loadApiKeys();
          } catch (err) { showToast(err.message, "error"); }
        };
      });
      tbody.querySelectorAll("[data-ak-del]").forEach((b) => {
        b.onclick = async () => {
          if (!confirm("Delete this API key permanently?")) return;
          try {
            await apiFetch(`/api/admin/api-keys/${b.dataset.akDel}`, { method: "DELETE" });
            showToast("API key deleted", "success");
            loadApiKeys();
          } catch (err) { showToast(err.message, "error"); }
        };
      });
    } catch {}
  }

  document.getElementById("api-key-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const res = await apiFetch("/api/admin/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: document.getElementById("ak-name").value.trim(),
          rate_limit_per_min: parseInt(document.getElementById("ak-rate").value, 10) || 60,
        }),
      });
      e.target.reset();
      document.getElementById("ak-rate").value = "60";
      lastCreatedApiKey = res.raw_key;
      document.getElementById("ak-created-val").textContent = res.raw_key;
      document.getElementById("ak-created-box").classList.remove("hidden");
      renderApiSnippet();
      loadApiKeys();
      showToast("API key generated!", "success");
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("ak-copy-new")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(document.getElementById("ak-created-val").textContent);
    showToast("API key copied to clipboard!", "success");
  });
  document.getElementById("btn-refresh-apikeys")?.addEventListener("click", loadApiKeys);
  document.getElementById("api-ex-endpoint")?.addEventListener("change", renderApiSnippet);
  document.getElementById("api-ex-lang")?.addEventListener("change", renderApiSnippet);
  document.getElementById("btn-copy-snippet")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(document.getElementById("api-ex-code").textContent);
    showToast("Code snippet copied!", "success");
  });
  document.getElementById("btn-save-gemini")?.addEventListener("click", async () => {
    const val = document.getElementById("ak-gemini-input").value.trim();
    if (!val) return showToast("Please paste a Gemini API key first.", "warning");
    try {
      await apiFetch("/api/admin/gemini-key", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gemini_api_key: val }),
      });
      document.getElementById("ak-gemini-input").value = "";
      showToast("Gemini API key saved & activated!", "success");
      loadApiKeys();
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("btn-clear-gemini")?.addEventListener("click", async () => {
    try {
      await apiFetch("/api/admin/gemini-key", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gemini_api_key: "" }),
      });
      showToast("Gemini key cleared (offline AI mode active).", "info");
      loadApiKeys();
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("btn-save-ollama")?.addEventListener("click", async () => {
    const keyVal = document.getElementById("ak-ollama-key").value.trim();
    const urlVal = document.getElementById("ak-ollama-url").value.trim() || "https://ollama.com";
    const modelVal = document.getElementById("ak-ollama-model").value.trim() || "llama3.2";
    try {
      await apiFetch("/api/admin/ollama-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ollama_url: urlVal, ollama_api_key: keyVal, ollama_model: modelVal }),
      });
      document.getElementById("ak-ollama-key").value = "";
      showToast("Ollama API config saved & activated!", "success");
      loadApiKeys();
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("btn-clear-ollama")?.addEventListener("click", async () => {
    try {
      await apiFetch("/api/admin/ollama-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ollama_url: "http://127.0.0.1:11434", ollama_api_key: "", ollama_model: "llama3.2" }),
      });
      showToast("Ollama API key cleared.", "info");
      loadApiKeys();
    } catch (err) { showToast(err.message, "error"); }
  });

  // ---- TAB 6: GROWTH, REFERRALS, PROMOS, REVENUE, POPUP, ADS & FEEDBACK ----
  async function loadGrowthTab() {
    try {
      const [gc, refs, promos, rev, fb] = await Promise.all([
        apiFetch("/api/admin/growth-config"),
        apiFetch("/api/admin/referrals"),
        apiFetch("/api/admin/promos"),
        apiFetch("/api/admin/revenue"),
        apiFetch("/api/admin/feedback"),
      ]);

      // Populate growth config form
      const sv = (id, v) => { const el = document.getElementById(id); if (el) el.value = v ?? ""; };
      const sc = (id, v) => { const el = document.getElementById(id); if (el) el.checked = !!v; };
      sv("gr-ref-days", gc.referral_bonus_days ?? 7);
      sc("gr-pop-on", gc.popup_enabled);
      sv("gr-pop-title", gc.popup_title);
      sv("gr-pop-msg", gc.popup_message);
      sv("gr-pop-btn", gc.popup_btn_text);
      sv("gr-pop-url", gc.popup_btn_url);
      sc("gr-ad-on", gc.ad_enabled);
      sv("gr-ad-text", gc.ad_text);
      sv("gr-ad-link", gc.ad_link);
      sc("gr-wa-on", gc.whatsapp_enabled);
      sv("gr-wa-num", gc.whatsapp_number);
      sv("gr-webhook", gc.webhook_url);
      sv("gr-seo-title", gc.seo_title);
      sv("gr-seo-desc", gc.seo_description);

      // Referrals table
      const trEl = document.getElementById("gr-total-refs");
      if (trEl) trEl.textContent = `${refs.total_referrals || 0} total referral(s)`;
      const rTbody = document.getElementById("referrals-tbody");
      if (rTbody) {
        const rItems = refs.items || [];
        rTbody.innerHTML = !rItems.length
          ? `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">No users yet.</td></tr>`
          : rItems
              .map(
                (u) => `
              <tr class="adm-row border-b border-slate-100">
                <td class="px-4 py-2.5"><div class="font-bold">${escapeHtml(u.name)}</div><div class="text-[10px] text-slate-400">${escapeHtml(u.email)}</div></td>
                <td class="px-4 py-2.5"><code class="px-2 py-0.5 rounded bg-indigo-500/15 text-indigo-500 font-bold">${escapeHtml(u.referral_code)}</code></td>
                <td class="px-4 py-2.5 text-slate-400">${u.referred_by ? escapeHtml(u.referred_by) : "—"}</td>
                <td class="px-4 py-2.5 font-extrabold text-emerald-500">${u.referral_count || 0}</td>
                <td class="px-4 py-2.5 text-right">
                  <button data-ref-reward="${u.id}" class="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-700">🎁 +7d Pro</button>
                </td>
              </tr>`
              )
              .join("");
        rTbody.querySelectorAll("[data-ref-reward]").forEach((b) => {
          b.onclick = async () => {
            try {
              await apiFetch(`/api/admin/users/${b.dataset.refReward}/plan`, {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ plan: "pro", duration_days: 7 }),
              });
              showToast("Granted +7 days Pro referral reward!", "success");
              loadGrowthTab();
            } catch (err) { showToast(err.message, "error"); }
          };
        });
      }

      // Promo codes list
      const pList = document.getElementById("promos-list");
      if (pList) {
        const pItems = promos.items || [];
        pList.innerHTML = !pItems.length
          ? `<div class="text-slate-400 py-2">No promo codes yet. Create one above (e.g. RIMXPRO30).</div>`
          : pItems
              .map(
                (p) => `
              <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700">
                <div class="flex items-center gap-2">
                  <code class="px-2 py-0.5 rounded bg-indigo-600 text-white font-bold">${escapeHtml(p.code)}</code>
                  <span class="font-semibold uppercase text-[11px]">${escapeHtml(p.plan)} • ${p.duration_days > 0 ? `${p.duration_days}d` : "Lifetime"}</span>
                  <span class="text-slate-400">Used: ${p.used_count}/${p.max_uses}</span>
                </div>
                <div class="flex items-center gap-1.5">
                  <button data-pr-toggle="${p.id}" class="px-2.5 py-1 rounded-lg ${p.active ? "bg-emerald-500/15 text-emerald-500" : "bg-amber-500/15 text-amber-500"} font-semibold">${p.active ? "Active" : "Paused"}</button>
                  <button data-pr-del="${p.id}" class="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-500 font-semibold">Delete</button>
                </div>
              </div>`
              )
              .join("");
        pList.querySelectorAll("[data-pr-toggle]").forEach((b) => {
          b.onclick = async () => {
            await apiFetch(`/api/admin/promos/${b.dataset.prToggle}/toggle`, { method: "PUT" });
            loadGrowthTab();
          };
        });
        pList.querySelectorAll("[data-pr-del]").forEach((b) => {
          b.onclick = async () => {
            await apiFetch(`/api/admin/promos/${b.dataset.prDel}`, { method: "DELETE" });
            loadGrowthTab();
          };
        });
      }

      // Revenue & Receipts
      const revSum = document.getElementById("rev-summary");
      if (revSum) revSum.textContent = `${rev.approved_count || 0} approved • ${rev.pending_count || 0} pending`;
      const revList = document.getElementById("rev-list");
      if (revList) {
        const rvs = rev.items || [];
        revList.innerHTML = !rvs.length
          ? `<div class="text-slate-400 py-4 text-center">No payment requests yet.</div>`
          : rvs
              .map(
                (r) => `
              <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-200 dark:border-slate-700">
                <div class="min-w-0">
                  <div class="font-bold truncate">${escapeHtml(r.user_name)} <span class="text-emerald-500">${escapeHtml(r.amount || (r.requested_plan === "enterprise" ? "৳4,999" : "৳299"))}</span> • <span class="text-indigo-500">${escapeHtml(r.note || r.requested_plan)}</span></div>
                  <div class="text-[10px] text-slate-400">${escapeHtml(r.payment_method)} • TxID: ${escapeHtml(r.tx_id)}${r.sender_number ? ` • From: ${escapeHtml(r.sender_number)}` : ""} • <strong class="uppercase">${escapeHtml(r.status)}</strong></div>
                </div>
                <button data-dl-receipt="${r.id}" class="px-2.5 py-1 rounded-lg bg-indigo-600 text-white text-[11px] font-semibold shrink-0 hover:bg-indigo-700">🧾 Receipt PDF</button>
              </div>`
              )
              .join("");
        revList.querySelectorAll("[data-dl-receipt]").forEach((b) => {
          b.onclick = async () => {
            try {
              const res = await fetch(apiUrl(`/api/admin/upgrade-requests/${b.dataset.dlReceipt}/receipt`), {
                headers: { Authorization: `Bearer ${token}` },
              });
              if (!res.ok) throw new Error("Receipt download failed");
              window.PDFSuiteUtils.downloadBlob(await res.blob(), `rimx_receipt_${b.dataset.dlReceipt}.pdf`);
            } catch (err) { showToast(err.message, "error"); }
          };
        });
      }

      // Feedback Inbox
      const fbList = document.getElementById("fb-inbox-list");
      if (fbList) {
        const fbs = fb.items || [];
        fbList.innerHTML = !fbs.length
          ? `<div class="text-slate-400 py-4 text-center">Inbox is empty. Users can send feedback from the homepage!</div>`
          : fbs
              .map(
                (f) => `
              <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5 ${f.status === "resolved" ? "opacity-60" : ""}">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-bold">${escapeHtml(f.user_name)} <span class="px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-500 text-[10px] uppercase">${escapeHtml(f.category)}</span></span>
                  <div class="flex items-center gap-1">
                    <button data-fb-res="${f.id}" data-fb-next="${f.status === "resolved" ? "open" : "resolved"}" class="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-500 text-[10px] font-bold">${f.status === "resolved" ? "Reopen" : "✓ Resolve"}</button>
                    <button data-fb-del="${f.id}" class="px-2 py-0.5 rounded bg-rose-500/15 text-rose-500 text-[10px] font-bold">🗑</button>
                  </div>
                </div>
                <p class="text-slate-400">${escapeHtml(f.message)}</p>
              </div>`
              )
              .join("");
        fbList.querySelectorAll("[data-fb-res]").forEach((b) => {
          b.onclick = async () => {
            await apiFetch(`/api/admin/feedback/${b.dataset.fbRes}/status`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ status: b.dataset.fbNext }),
            });
            loadGrowthTab();
          };
        });
        fbList.querySelectorAll("[data-fb-del]").forEach((b) => {
          b.onclick = async () => {
            await apiFetch(`/api/admin/feedback/${b.dataset.fbDel}`, { method: "DELETE" });
            loadGrowthTab();
          };
        });
      }
    } catch {}
  }

  document.getElementById("promo-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await apiFetch("/api/admin/promos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code: document.getElementById("pr-code").value.trim().toUpperCase(),
          plan: document.getElementById("pr-plan").value,
          duration_days: parseInt(document.getElementById("pr-days").value, 10) || 0,
          max_uses: parseInt(document.getElementById("pr-max").value, 10) || 100,
        }),
      });
      e.target.reset();
      document.getElementById("pr-days").value = "30";
      document.getElementById("pr-max").value = "100";
      showToast("Promo code created!", "success");
      loadGrowthTab();
    } catch (err) { showToast(err.message, "error"); }
  });

  document.getElementById("btn-save-growth")?.addEventListener("click", async () => {
    try {
      await apiFetch("/api/admin/growth-config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          referral_bonus_days: parseInt(document.getElementById("gr-ref-days").value, 10) || 0,
          popup_enabled: !!document.getElementById("gr-pop-on").checked,
          popup_title: document.getElementById("gr-pop-title").value.trim(),
          popup_message: document.getElementById("gr-pop-msg").value.trim(),
          popup_btn_text: document.getElementById("gr-pop-btn").value.trim(),
          popup_btn_url: document.getElementById("gr-pop-url").value.trim() || "/pricing",
          ad_enabled: !!document.getElementById("gr-ad-on").checked,
          ad_text: document.getElementById("gr-ad-text").value.trim(),
          ad_link: document.getElementById("gr-ad-link").value.trim() || "/pricing",
          whatsapp_enabled: !!document.getElementById("gr-wa-on").checked,
          whatsapp_number: document.getElementById("gr-wa-num").value.trim(),
          webhook_url: document.getElementById("gr-webhook").value.trim(),
          seo_title: document.getElementById("gr-seo-title").value.trim(),
          seo_description: document.getElementById("gr-seo-desc").value.trim(),
        }),
      });
      showToast("Growth, Popup, Ads & Referral settings saved!", "success");
      loadGrowthTab();
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("btn-refresh-growth")?.addEventListener("click", loadGrowthTab);

  // System & Security Extras: Audit Logs, Change Password, Purge Temp, Export/Import Config
  async function loadAuditLogs() {
    const el = document.getElementById("audit-logs-list");
    if (!el) return;
    try {
      const data = await apiFetch("/api/admin/audit-logs");
      const items = data.items || [];
      el.innerHTML = !items.length
        ? `<div class="text-slate-400">No admin audit entries yet.</div>`
        : items
            .map(
              (a) => `<div class="p-2 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2">
                <div><strong class="text-indigo-500">${escapeHtml(a.action)}</strong> <span class="text-slate-400">• ${escapeHtml(a.details)}</span></div>
                <span class="text-[10px] text-slate-400 shrink-0">${escapeHtml(formatTime(a.created_at))}</span>
              </div>`
            )
            .join("");
    } catch {}
  }

  document.getElementById("btn-refresh-audit")?.addEventListener("click", loadAuditLogs);
  document.getElementById("btn-change-admin-pass")?.addEventListener("click", async () => {
    const pw = document.getElementById("adm-new-pass").value.trim();
    if (pw.length < 6) return showToast("Password must be at least 6 characters.", "warning");
    try {
      await apiFetch("/api/admin/change-password", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ new_password: pw }),
      });
      document.getElementById("adm-new-pass").value = "";
      showToast("Admin password updated!", "success");
      loadAuditLogs();
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("btn-purge-storage")?.addEventListener("click", async () => {
    if (!confirm("Purge all temporary PDF files from disk right now?")) return;
    try {
      const res = await apiFetch("/api/admin/storage/purge", { method: "POST" });
      showToast(`Purged ${res.removed_files} file(s) (${formatBytes(res.freed_bytes)} freed)!`, "success");
      loadStats();
      loadSystemHealth();
      loadAuditLogs();
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("btn-export-cfg")?.addEventListener("click", async () => {
    try {
      const res = await fetch(apiUrl("/api/admin/config/export"), { headers: { Authorization: `Bearer ${token}` } });
      window.PDFSuiteUtils.downloadBlob(await res.blob(), "rimx_config_snapshot.json");
      showToast("Config snapshot downloaded!", "success");
    } catch (err) { showToast(err.message, "error"); }
  });
  document.getElementById("inp-import-cfg")?.addEventListener("change", async (e) => {
    const f = e.target.files[0];
    e.target.value = "";
    if (!f) return;
    try {
      const parsed = JSON.parse(await f.text());
      const res = await apiFetch("/api/admin/config/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed),
      });
      showToast(`Imported ${res.imported} setting(s)! Reloading...`, "success");
      loadAdminConfig();
      loadUsers();
    } catch (err) { showToast(`Import failed: ${err.message}`, "error"); }
  });

  (async function init() {
    if (!token) return;
    try {
      const me = await apiFetch("/api/admin/me");
      showDashboard(me.username);
    } catch {}
  })();
})();
