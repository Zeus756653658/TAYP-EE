window.Attendance = (() => {
  const pages = [
    { id: "dashboard", href: "/attendance/", label: "Dashboard", icon: "layout-dashboard" },
    { id: "mark", href: "/attendance/mark.html", label: "Mark Attendance", icon: "user-check" },
    { id: "records", href: "/attendance/records.html", label: "Attendance Records", icon: "calendar-days" },
    { id: "reports", href: "/attendance/reports.html", label: "Reports", icon: "chart-no-axes-column-increasing" }
  ];

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
    })[character]);
  }

  function init(config) {
    const root = document.getElementById("attendance-root");
    const currentPage = config.page || root?.dataset.page || "dashboard";
    if (!root) throw new Error("Attendance page root is missing.");
    document.title = `${config.title || "Attendance"} — TAYP EE`;
    root.innerHTML = `
      <div class="att-layout">
        <aside class="att-sidebar" id="att-sidebar">
          <a class="att-brand" href="/attendance/" aria-label="TAYP EE Attendance dashboard">
            <span class="att-brand-mark"><i data-lucide="calendar-check-2"></i></span>
            <span><span class="att-brand-title">TAYP EE</span><span class="att-brand-subtitle" style="display:block">Attendance Management</span></span>
          </a>
          <nav class="att-nav" aria-label="Attendance navigation">
            ${pages.map(page => `
              <a class="att-nav-link${page.id === currentPage ? " active" : ""}" href="${page.href}"${page.id === currentPage ? ' aria-current="page"' : ""}>
                <i data-lucide="${page.icon}"></i><span>${page.label}</span>
              </a>
            `).join("")}
          </nav>
          <div class="att-sidebar-foot"><a href="/admin/"><i data-lucide="shield-check"></i><span>Admin Console</span></a></div>
        </aside>
        <button class="att-overlay" id="att-overlay" aria-label="Close navigation"></button>
        <div class="att-main">
          <header class="att-topbar">
            <div class="att-topbar-left">
              <button class="att-menu-button" id="att-menu-button" aria-label="Open navigation" aria-expanded="false"><i data-lucide="menu"></i></button>
              <div><h1>${escapeHtml(config.title || "Attendance")}</h1><p>${escapeHtml(config.subtitle || "Admin attendance management")}</p></div>
            </div>
            <div class="att-topbar-actions">
              <a class="att-admin-link" href="/admin/"><i data-lucide="arrow-up-right"></i>Admin Console</a>
            </div>
          </header>
          <main class="att-content" id="attendance-page"></main>
          <footer class="att-footer">TAYP EE Attendance Management · Administrator access only</footer>
        </div>
      </div>
      <div id="att-toast" class="att-toast" role="status" aria-live="polite" hidden></div>
      <dialog id="att-dialog" class="att-dialog" aria-labelledby="att-dialog-title"></dialog>
    `;
    document.getElementById("att-menu-button").addEventListener("click", toggleSidebar);
    document.getElementById("att-overlay").addEventListener("click", closeSidebar);
    if (window.lucide) window.lucide.createIcons();
    return document.getElementById("attendance-page");
  }

  function toggleSidebar() {
    const sidebar = document.getElementById("att-sidebar");
    const overlay = document.getElementById("att-overlay");
    const button = document.getElementById("att-menu-button");
    const open = !sidebar.classList.contains("open");
    sidebar.classList.toggle("open", open);
    overlay.classList.toggle("open", open);
    button.setAttribute("aria-expanded", String(open));
  }

  function closeSidebar() {
    document.getElementById("att-sidebar")?.classList.remove("open");
    document.getElementById("att-overlay")?.classList.remove("open");
    document.getElementById("att-menu-button")?.setAttribute("aria-expanded", "false");
  }

  async function api(url, options = {}) {
    const headers = new Headers(options.headers || {});
    const token = localStorage.getItem("taypee_session_token") || localStorage.getItem("taypee_auth_token");
    if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
    if (options.body && !(options.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
    const type = response.headers.get("content-type") || "";
    const data = type.includes("application/json") ? await response.json() : null;
    if (!response.ok) {
      const error = new Error(data?.detail || `Request failed (${response.status}).`);
      error.status = response.status;
      if (response.status === 401) window.location.assign("/admin/");
      throw error;
    }
    return data;
  }

  function showError(error) {
    toast(error?.message || String(error), true);
  }

  function toast(message, isError = false) {
    const item = document.getElementById("att-toast");
    if (!item) return;
    item.textContent = message;
    item.classList.toggle("error", isError);
    item.hidden = false;
    clearTimeout(item._hideTimer);
    item._hideTimer = setTimeout(() => { item.hidden = true; }, 5000);
  }

  function loading(message = "Loading attendance data…") {
    return `<div class="att-loading" role="status">${escapeHtml(message)}</div>`;
  }

  function empty(title, message, action = "") {
    return `<div class="att-empty"><strong>${escapeHtml(title)}</strong>${escapeHtml(message)}${action}</div>`;
  }

  function renderMigrationNotice(migration) {
    if (!migration?.unmatched_records || !migration.warning) return "";
    return `<div class="att-notice" role="status">${escapeHtml(migration.warning)}</div>`;
  }

  function statusBadge(status) {
    const className = String(status || "").toLowerCase().replace(/[^a-z]+/g, "-").replace(/^-|-$/g, "");
    return `<span class="att-status ${escapeHtml(className)}">${escapeHtml(status || "Not marked")}</span>`;
  }

  function formatDate(value) {
    if (!value) return "—";
    const [year, month, day] = String(value).slice(0, 10).split("-");
    if (!year || !month || !day) return escapeHtml(value);
    return `${day}/${month}/${year}`;
  }

  function dialog(title, content, submitLabel = "Close") {
    const element = document.getElementById("att-dialog");
    if (!element) return Promise.resolve(false);
    element.innerHTML = `
      <div class="att-dialog-head"><h2 id="att-dialog-title">${escapeHtml(title)}</h2><button class="att-small-button" type="button" data-dialog-cancel aria-label="Close">Close</button></div>
      <div class="att-dialog-body">${content}</div>
      <div class="att-dialog-actions"><button class="att-button" type="button" data-dialog-cancel>Close</button><button class="att-button primary" type="button" data-dialog-submit>${escapeHtml(submitLabel)}</button></div>
    `;
    return new Promise(resolve => {
      const finish = value => {
        element.close();
        element.replaceChildren();
        resolve(value);
      };
      element.querySelectorAll("[data-dialog-cancel]").forEach(button => button.addEventListener("click", () => finish(false)));
      element.querySelector("[data-dialog-submit]").addEventListener("click", () => finish(true));
      element.addEventListener("cancel", event => { event.preventDefault(); finish(false); }, { once: true });
      element.showModal();
    });
  }

  function formDialog(title, fieldsHtml, submitLabel = "Save changes") {
    const element = document.getElementById("att-dialog");
    if (!element) return Promise.resolve(null);
    element.innerHTML = `
      <form method="dialog" id="att-dialog-form">
        <div class="att-dialog-head"><h2 id="att-dialog-title">${escapeHtml(title)}</h2><button class="att-small-button" type="button" data-dialog-cancel aria-label="Close">Close</button></div>
        <div class="att-dialog-body">${fieldsHtml}</div>
        <div class="att-dialog-actions"><button class="att-button" type="button" data-dialog-cancel>Cancel</button><button class="att-button primary" type="submit">${escapeHtml(submitLabel)}</button></div>
      </form>
    `;
    return new Promise(resolve => {
      const form = element.querySelector("#att-dialog-form");
      const finish = value => {
        element.close();
        element.replaceChildren();
        resolve(value);
      };
      form.addEventListener("submit", event => {
        event.preventDefault();
        finish(Object.fromEntries(new FormData(form).entries()));
      });
      element.querySelectorAll("[data-dialog-cancel]").forEach(button => button.addEventListener("click", () => finish(null)));
      element.addEventListener("cancel", event => { event.preventDefault(); finish(null); }, { once: true });
      element.showModal();
    });
  }

  async function download(url, filename) {
    const headers = new Headers();
    const token = localStorage.getItem("taypee_session_token") || localStorage.getItem("taypee_auth_token");
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const response = await fetch(url, { headers, credentials: "same-origin" });
    if (!response.ok) {
      let detail = `Export failed (${response.status}).`;
      try { detail = (await response.json()).detail || detail; } catch (_) {}
      throw new Error(detail);
    }
    const blob = await response.blob();
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return {
    init, api, escapeHtml, showError, toast, loading, empty, renderMigrationNotice,
    statusBadge, formatDate, dialog, formDialog, download
  };
})();
