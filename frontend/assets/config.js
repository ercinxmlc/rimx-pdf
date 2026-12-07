/**
 * Frontend runtime configuration.
 * When deployed to a static/edge host (e.g. Cloudflare Pages / Vercel),
 * set window.__PDF_SUITE_CONFIG__ = { API_BASE_URL: "https://api.yourdomain.com" }
 * before loading this script, or edit the fallback below.
 */
(function () {
  const custom = window.__PDF_SUITE_CONFIG__ || {};
  const isFileProtocol = window.location.protocol === "file:";
  const defaultBase = isFileProtocol ? "http://127.0.0.1:8000" : "";

  window.PDFSuiteConfig = {
    API_BASE_URL: (custom.API_BASE_URL ?? defaultBase).replace(/\/+$/, ""),
  };

  window.PDFSuiteUtils = {
    apiUrl(path) {
      const base = window.PDFSuiteConfig.API_BASE_URL;
      return `${base}${path.startsWith("/") ? path : "/" + path}`;
    },

    formatBytes(bytes) {
      if (!bytes || bytes <= 0) return "0 B";
      const units = ["B", "KB", "MB", "GB"];
      const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
      const val = bytes / Math.pow(1024, i);
      return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
    },

    downloadBlob(blob, filename, skipHistory = false) {
      if (!skipHistory && window.RimxHistory && blob && blob.size > 0 && blob.size < 25 * 1024 * 1024) {
        window.RimxHistory.save(blob, filename).catch(() => {});
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    },

    showToast(message, type = "info") {
      const container = document.getElementById("toast-container");
      if (!container) return;
      const colors = {
        success: "bg-emerald-600 text-white",
        error: "bg-rose-600 text-white",
        info: "bg-slate-800 text-white",
        warning: "bg-amber-500 text-slate-950",
      };
      const el = document.createElement("div");
      el.className = `px-4 py-3 rounded-xl shadow-lg text-sm font-medium flex items-center gap-2 transition-all duration-300 ${
        colors[type] || colors.info
      }`;
      el.textContent = message;
      container.appendChild(el);
      setTimeout(() => {
        el.style.opacity = "0";
        el.style.transform = "translateY(8px)";
        setTimeout(() => el.remove(), 300);
      }, 3600);
    },

    async logClientEvent(payload) {
      if (window.RimxDoyel && window.RimxDoyel.onTaskComplete) {
        window.RimxDoyel.onTaskComplete();
      }
      try {
        await fetch(this.apiUrl("/api/events/client"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
      } catch {
        // Silent failure if backend is offline — local-first tools still work!
      }
    },

    parsePageRanges(rangeStr, maxPage) {
      const pages = new Set();
      const parts = rangeStr.split(",").map((s) => s.trim()).filter(Boolean);
      for (const part of parts) {
        if (part.includes("-")) {
          const [a, b] = part.split("-").map((n) => parseInt(n.trim(), 10));
          if (!isNaN(a) && !isNaN(b)) {
            const start = Math.max(1, Math.min(a, b));
            const end = Math.min(maxPage, Math.max(a, b));
            for (let p = start; p <= end; p++) pages.add(p);
          }
        } else {
          const n = parseInt(part, 10);
          if (!isNaN(n) && n >= 1 && n <= maxPage) pages.add(n);
        }
      }
      return Array.from(pages).sort((a, b) => a - b);
    },
  };

  /* Local IndexedDB Recent Files History (persists last 10 PDFs across browser restarts) */
  const DB_NAME = "rimx_recent_files_db";
  const STORE_NAME = "files";

  function openHistoryDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error("IndexedDB unavailable"));
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  window.RimxHistory = {
    async save(blob, filename) {
      const db = await openHistoryDb();
      const id = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const rec = { id, filename, size: blob.size, createdAt: new Date().toISOString(), blob };
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).put(rec);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      // Keep only the 10 most recent entries
      const all = await this.list();
      if (all.length > 10) {
        const tx = db.transaction(STORE_NAME, "readwrite");
        all.slice(10).forEach((old) => tx.objectStore(STORE_NAME).delete(old.id));
      }
    },

    async list() {
      const db = await openHistoryDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).getAll();
        req.onsuccess = () => {
          const items = (req.result || []).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          resolve(items);
        };
        req.onerror = () => reject(req.error);
      });
    },

    async remove(id) {
      const db = await openHistoryDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).delete(id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    },

    async clear() {
      const db = await openHistoryDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    },
  };
})();
