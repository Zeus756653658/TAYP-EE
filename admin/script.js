const AdminConsole = {
  currentUser: null,
  currentSection: 'settings',
  infrastructureOverview: null,
  whatsappSettings: null,
  whatsappHistory: [],
  shopRegistry: null,
  databaseHealth: null,
  crashLogs: [],
  usersList: [],
  productsList: [],
  customersList: [],
  inventoryList: [],
  suppliersList: [],
  staffList: [],
  staffPerformanceList: [],
  expensesList: [],
  eodClosing: null,
  appointmentsList: [],
  billsList: [],
  settingsList: {},
  dashboardStats: {},
  cloudStatus: {},
  maintenanceStatus: {},
  backupsList: [],
  logsList: [],
  editingUserId: null,
  editingProductId: null,
  pendingUsername: null,
  challengeId: null,
  bootLoaderHideTimer: null,
  sectionLoaderTimer: null,

  showBootLoader() {
    const loader = document.getElementById('admin-boot-loader');
    if (!loader) return;
    clearTimeout(this.bootLoaderHideTimer);
    loader.classList.remove('hidden');
    loader.style.opacity = '1';
  },

  hideBootLoader() {
    const loader = document.getElementById('admin-boot-loader');
    if (!loader) return;
    clearTimeout(this.bootLoaderHideTimer);
    loader.style.opacity = '0';
    this.bootLoaderHideTimer = setTimeout(() => loader.classList.add('hidden'), 250);
  },

  showSectionLoader() {
    const loader = document.getElementById('admin-section-loader');
    if (!loader) return;
    clearTimeout(this.sectionLoaderTimer);
    loader.classList.remove('hidden');
    loader.classList.add('flex');
  },

  hideSectionLoader() {
    const loader = document.getElementById('admin-section-loader');
    if (!loader) return;
    clearTimeout(this.sectionLoaderTimer);
    this.sectionLoaderTimer = setTimeout(() => {
      loader.classList.add('hidden');
      loader.classList.remove('flex');
    }, 180);
  },

  getToken() {
    try { return localStorage.getItem('taypee_session_token') || ''; } catch (_) { return ''; }
  },

  setToken(token) {
    try {
      if (token) localStorage.setItem('taypee_session_token', token);
      else localStorage.removeItem('taypee_session_token');
    } catch (_) {}
  },

  async apiFetch(url, options = {}) {
    const opts = { ...options, credentials: 'same-origin' };
    opts.headers = { ...(options.headers || {}) };
    const token = this.getToken();
    if (token && !opts.headers['Authorization']) {
      opts.headers['Authorization'] = `Bearer ${token}`;
    }
    return fetch(url, opts);
  },

  async apiFetchJson(url, options = {}) {
    const res = await this.apiFetch(url, options);
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      data = null;
    }
    if (res.status === 401 || res.status === 403) {
      const error = new Error(data?.detail || 'Administrator authentication required.');
      error.status = res.status;
      throw error;
    }
    if (!res.ok) {
      const error = new Error(data?.detail || `Request failed (${res.status}).`);
      error.status = res.status;
      throw error;
    }
    return data;
  },

  async init() {
    this.showBootLoader();
    try {
      localStorage.removeItem('taypee_admin_shop_id');
      localStorage.removeItem('taypee_admin_model_code');
      localStorage.removeItem('taypee_admin_app_version');
    } catch (_) {}
    const fallback = setTimeout(() => this.hideBootLoader(), 15000);
    window.addEventListener('error', (event) => this.captureBrowserCrash({
      message: event.message || 'Unknown browser error',
      source: 'browser-window',
      url: event.filename || location.href,
      line: event.lineno,
      column: event.colno,
      stack: event.error?.stack || ''
    }));
    window.addEventListener('unhandledrejection', (event) => this.captureBrowserCrash({
      message: event.reason?.message || String(event.reason || 'Unhandled promise rejection'),
      source: 'browser-promise',
      url: location.href,
      stack: event.reason?.stack || ''
    }));
    if (window.lucide) window.lucide.createIcons();
    await this.checkAuth();
    clearTimeout(fallback);
    this.hideBootLoader();
  },

  async captureBrowserCrash(payload) {
    try {
      await this.apiFetchJson('/api/system/browser-crash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (_) {}
  },

  async checkAuth() {
    try {
      const res = await this.apiFetch('/api/auth/status');
      const data = await res.json();
      if (data.authenticated && data.user) {
        this.currentUser = data.user;
        if (data.user.role === 'admin') {
          this.showWorkspace();
          await this.loadOverview();
        } else {
          this.showForbidden();
        }
        return;
      }
    } catch (e) {
      console.warn('Admin auth check failed:', e);
    }
    this.showAuthGate();
  },

  showAuthGate() {
    document.getElementById('admin-auth-gate').classList.remove('hidden');
    document.getElementById('admin-workspace').classList.add('hidden');
    document.getElementById('admin-attendance-link')?.classList.add('hidden');
    document.getElementById('admin-forbidden-box').classList.add('hidden');
    document.getElementById('admin-login-step1').classList.remove('hidden');
    document.getElementById('admin-login-step2').classList.add('hidden');
    document.getElementById('admin-login-step3').classList.add('hidden');
    document.getElementById('admin-refresh-btn').classList.add('hidden');
    document.getElementById('admin-logout-btn').classList.add('hidden');
    this.setLoginProgress('user');
  },

  setLoginProgress(stage) {
    const stages = ['user', 'password', 'console'];
    const currentIndex = stages.indexOf(stage);
    document.querySelectorAll('.admin-auth-step').forEach((item) => {
      const index = stages.indexOf(item.dataset.authStage);
      item.classList.toggle('active', index === currentIndex);
      item.classList.toggle('complete', index < currentIndex);
    });
    const subtitles = {
      user: 'Start with your administrator User ID.',
      password: 'Enter the password for your administrator account.',
      console: 'Your Admin Console is ready.'
    };
    const subtitle = document.getElementById('admin-auth-subtitle');
    if (subtitle) subtitle.textContent = subtitles[stage] || '';
  },

  showForbidden() {
    document.getElementById('admin-auth-gate').classList.remove('hidden');
    document.getElementById('admin-workspace').classList.add('hidden');
    document.getElementById('admin-attendance-link')?.classList.add('hidden');
    document.getElementById('admin-forbidden-box').classList.remove('hidden');
    document.getElementById('admin-login-step1').classList.add('hidden');
    document.getElementById('admin-login-step2').classList.add('hidden');
    document.getElementById('admin-login-step3').classList.add('hidden');
  },

  showWorkspace() {
    document.getElementById('admin-auth-gate').classList.add('hidden');
    document.getElementById('admin-workspace').classList.remove('hidden');
    document.getElementById('admin-attendance-link')?.classList.remove('hidden');
    document.getElementById('admin-attendance-link')?.classList.add('inline-flex');
    document.getElementById('admin-refresh-btn').classList.remove('hidden');
    document.getElementById('admin-logout-btn').classList.remove('hidden');
    const emailEl = document.getElementById('admin-user-email');
    if (emailEl && this.currentUser) {
      emailEl.textContent = `${this.currentUser.name || 'Admin'} (${this.currentUser.username})`;
    }
  },

  setLoginMsg(msg, isError = true) {
    const box = document.getElementById('admin-login-msg');
    if (!box) return;
    if (!msg) { box.classList.add('hidden'); return; }
    box.textContent = msg;
    box.className = `p-3 rounded-lg text-xs font-semibold ${isError ? 'bg-[#FDF3F2] text-[#EA001E] border border-[#FAC7C3]' : 'bg-[#EBF5EE] text-[#2E844A] border border-[#A3D9B5]'}`;
    box.classList.remove('hidden');
  },

  showToast(msg, isError = false) {
    const toast = document.getElementById('admin-toast');
    if (!toast) return;
    toast.innerHTML = `<span>${msg}</span><button onclick="this.parentElement.classList.add('hidden')" class="font-bold ml-3">✕</button>`;
    toast.className = `p-3 rounded-lg border text-xs font-semibold flex items-center justify-between ${isError ? 'bg-[#FDF3F2] text-[#EA001E] border-[#FAC7C3]' : 'bg-[#EBF5EE] text-[#2E844A] border-[#A3D9B5]'}`;
    toast.classList.remove('hidden');
    setTimeout(() => toast.classList.add('hidden'), 5000);
  },

  // ==================== ADMIN LOGIN FLOW ====================
  async submitUsername() {
    const raw = (document.getElementById('admin-login-username')?.value || '').trim();
    if (!raw) return this.setLoginMsg('Please enter your Admin Gmail or shorthand (e.g. taypeesales).');
    this.setLoginMsg('');
    try {
      const res = await fetch('/api/auth/check-username', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: raw })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Account not found.');
      if (data.role !== 'admin') {
        throw new Error(`Account ${data.username} has role "${data.role}". Only Administrator accounts can access Admin Console.`);
      }
      this.pendingUsername = data.username;
      document.getElementById('admin-chip-email').textContent = `${data.name} (${data.username})`;
      document.getElementById('admin-login-step1').classList.add('hidden');
      document.getElementById('admin-login-step2').classList.remove('hidden');
      this.setLoginProgress('password');
      document.getElementById('admin-login-password').focus();
    } catch (e) {
      this.setLoginMsg(e.message);
    }
  },

  backToUsername() {
    this.setLoginMsg('');
    document.getElementById('admin-login-step2').classList.add('hidden');
    document.getElementById('admin-login-step1').classList.remove('hidden');
    this.setLoginProgress('user');
  },

  async submitPassword() {
    const password = (document.getElementById('admin-login-password')?.value || '').trim();
    if (!password) return this.setLoginMsg('Please enter your password.');
    this.setLoginMsg('');
    this.showBootLoader();
    try {
      const res = await fetch('/api/auth/login-step1', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ username: this.pendingUsername, password })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Invalid credentials.');

      if (data.status === 'authenticated') {
        if (data.session_token) this.setToken(data.session_token);
        await this.checkAuth();
        return;
      }

      this.challengeId = data.challenge_id;
      this.setLoginMsg(data.message || 'Verification code sent to your Gmail.', false);
      document.getElementById('admin-login-step2').classList.add('hidden');
      document.getElementById('admin-login-step3').classList.remove('hidden');
      this.setLoginProgress('password');
      document.getElementById('admin-auth-subtitle').textContent = 'Additional verification is required to continue.';
      document.getElementById('admin-login-otp').focus();
    } catch (e) {
      this.setLoginMsg(e.message);
    } finally {
      this.hideBootLoader();
    }
  },

  async submitOtp() {
    const code = (document.getElementById('admin-login-otp')?.value || '').trim();
    if (!code) return this.setLoginMsg('Please enter the 6-digit OTP code.');
    this.setLoginMsg('');
    this.showBootLoader();
    try {
      const res = await fetch('/api/auth/login-step2', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ challenge_id: this.challengeId, code })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Invalid verification code.');
      if (data.session_token) this.setToken(data.session_token);
      await this.checkAuth();
    } catch (e) {
      this.setLoginMsg(e.message);
    } finally {
      setTimeout(() => this.hideBootLoader(), 300);
    }
  },

  async logout() {
    this.showBootLoader();
    try {
      await this.apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    this.setToken('');
    this.currentUser = null;
    this.showAuthGate();
    setTimeout(() => this.hideBootLoader(), 300);
  },

  // ==================== CONSOLE DATA & SECTIONS ====================
  switchSection(section) {
    this.currentSection = section;
    ['users', 'settings', 'database', 'crashlogs', 'maintenance', 'cloud', 'logs'].forEach(s => {
      document.getElementById(`atab-${s}`)?.classList.toggle('hidden', s !== section);
      document.getElementById(`atab-btn-${s}`)?.classList.toggle('active', s === section);
    });
    this.showSectionLoader();
    this.loadSectionData(section).finally(() => this.hideSectionLoader());
  },

  async loadSectionData(section) {
    if (section === 'users') {
      const [ovRes, usersRes] = await Promise.all([
        this.apiFetch('/api/system/admin-overview'),
        this.apiFetch('/api/auth/users')
      ]);
      if (ovRes.ok) {
        const ov = await ovRes.json();
        const ac = ov.auth_config || {};
        const cb = document.getElementById('toggle-closed-beta');
        const ae = document.getElementById('toggle-auth-enabled');
        const be = document.getElementById('toggle-beta-enabled');
        const cv = document.getElementById('input-custom-version');
        if (cb) cb.checked = Boolean(ac.closed_beta_lock);
        if (ae) ae.checked = ac.auth_enabled !== false;
        if (be) be.checked = ac.beta_enabled !== false;
        if (cv) cv.value = ac.custom_version || ov.version?.version || 'v2.0.0.000 BETA';
      }
      if (usersRes.ok) {
        this.usersList = await usersRes.json();
        this.renderUsers();
      }
      return;
    }
    const loaders = {
      settings: [
        ['cloudStatus', '/api/system/cloud-status'],
        ['maintenanceStatus', '/api/system/maintenance'],
        ['whatsappSettings', '/api/whatsapp/admin/settings'],
        ['whatsappHistory', '/api/whatsapp/admin/history?limit=100']
      ],
      database: [['databaseHealth', '/api/system/database-health']],
      crashlogs: [['crashLogs', '/api/system/crash-logs?limit=200']],
      maintenance: [
        ['maintenanceStatus', '/api/system/maintenance'],
        ['backupsList', '/api/system/backups']
      ],
      cloud: [
        ['cloudStatus', '/api/system/cloud-status'],
        ['backupsList', '/api/system/backups']
      ],
      logs: [['logsList', '/api/system/logs?limit=200']]
    };

    const tasks = loaders[section] || [];
    if (!tasks.length) return;

    const results = await Promise.allSettled(tasks.map(([, url]) => this.apiFetchJson(url)));
    const failedRequests = [];
    results.forEach((result, index) => {
      const [stateKey] = tasks[index];
      if (result.status === 'fulfilled') {
        this[stateKey] = result.value;
      } else if (result.reason?.status === 401 || result.reason?.status === 403) {
        this.showForbidden();
      } else {
        console.warn(`Admin fetch failed for ${tasks[index][1]}:`, result.reason);
        failedRequests.push(`${tasks[index][1]}: ${result.reason?.message || 'Unknown error'}`);
      }
    });

    if (section === 'settings') this.renderInfrastructureSettings();
    if (section === 'database') this.renderDatabaseHealth();
    if (section === 'crashlogs') this.renderCrashLogs();
    if (section === 'maintenance') this.renderMaintenanceStatus();
    if (section === 'cloud') {
      this.renderCloudConnection();
      this.renderBackups(this.backupsList || []);
    }
    if (section === 'logs') this.renderLogs();
    if (failedRequests.length) {
      this.showToast(`Failed to load ${section}: ${failedRequests.join('; ')}`, true);
    }
    if (window.lucide) window.lucide.createIcons();
  },

  async loadOperationalData() {
    const endpoints = [
      ['customersList', '/api/customers'],
      ['inventoryList', '/api/inventory/stock'],
      ['suppliersList', '/api/inventory/suppliers'],
      ['staffList', '/api/staff'],
      ['staffPerformanceList', '/api/staff/performance'],
      ['expensesList', '/api/expenses'],
      ['eodClosing', '/api/expenses/eod-closing'],
      ['appointmentsList', '/api/appointments'],
      ['billsList', '/api/billing/bills'],
      ['settingsList', '/api/settings'],
      ['dashboardStats', '/api/system/dashboard-stats']
    ];

    const results = await Promise.allSettled(
      endpoints.map(([, url]) => this.apiFetchJson(url))
    );

    const errors = [];
    results.forEach((result, index) => {
      const [stateKey, url] = endpoints[index];
      if (result.status === 'fulfilled') {
        this[stateKey] = result.value;
      } else {
        errors.push(`${url}: ${result.reason?.message || 'Unknown error'}`);
        if (result.reason?.status === 401 || result.reason?.status === 403) {
          this.showForbidden();
        }
      }
    });

    if (errors.length) {
      console.warn('Some Admin operational fetchers failed:', errors);
    }
  },

  async loadOverview() {
    this.showBootLoader();
    try {
      const data = await this.apiFetchJson('/api/system/infrastructure-overview');
      this.infrastructureOverview = data;

      const identity = data.identity || {};
      const db = data.database || {};
      document.getElementById('kpi-db-status').innerHTML = db.status === 'healthy'
        ? '<span class="text-[#2E844A]">Healthy</span>'
        : db.status === 'critical'
          ? '<span class="text-[#EA001E]">Critical</span>'
          : '<span class="text-[#DD7A00]">Warning</span>';
      document.getElementById('kpi-db-sub').textContent = `${db.data_size_mb || 0} MB • ${db.file_count || 0} data files`;

      const cloudConnected = Boolean(data.cloud?.is_connected);
      const inMaintenance = Boolean(data.maintenance?.in_maintenance);
      document.getElementById('kpi-cloud-status').innerHTML = cloudConnected
        ? '<span class="text-[#2E844A]">Connected</span>'
        : '<span class="text-[#EA001E]">Offline</span>';
      document.getElementById('kpi-cloud-sub').textContent = data.cloud?.tables_created ? 'Tables verified' : 'Local JSON mode';
      document.getElementById('kpi-maint-status').innerHTML = inMaintenance
        ? '<span class="text-[#EA001E]">Locked</span>'
        : '<span class="text-[#2E844A]">Normal</span>';
      document.getElementById('kpi-maint-sub').textContent = data.maintenance?.next_window_label || 'Scheduled operation status';
      document.getElementById('kpi-crash-count').textContent = `${data.crash?.count || 0}`;

      this.databaseHealth = db;
      this.shopRegistry = await this.apiFetchJson('/api/system/shop-registry').catch(() => null);
      this.crashLogs = data.crash?.latest || [];
      this.renderShopRegistry();
      this.renderDatabaseHealth();
      this.renderCrashLogs();
      this.renderMaintenanceStatus();
      await this.loadSectionData(this.currentSection);
      if (window.lucide) window.lucide.createIcons();
    } catch (e) {
      this.showToast('Failed to load Admin Console data: ' + e.message, true);
    } finally {
      setTimeout(() => this.hideBootLoader(), 300);
    }
  },

  renderShopRegistry() {
    const target = document.getElementById('shop-registry-list');
    if (!target) return;
    const current = this.shopRegistry?.current || this.infrastructureOverview?.identity || {};
    const shops = this.shopRegistry?.shops || [current];
    target.innerHTML = shops.map(shop => `
      <div class="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div class="text-xs font-bold text-[#181818]">${shop.shop_name || 'Unnamed Shop'} <span class="font-mono text-[10px] text-[#0176D3]">${shop.shop_id || ''}</span></div>
          <div class="text-[11px] text-[#706E6B]">${shop.app_version || ''} • ${shop.app_build || ''}</div>
        </div>
        <span class="px-2 py-0.5 rounded border text-[10px] font-bold ${shop.is_current ? 'bg-[#EBF5EE] text-[#2E844A] border-[#A3D9B5]' : 'bg-[#F3F3F3] text-[#706E6B] border-[#DDDBDA]'}">${shop.is_current ? 'Current Instance' : shop.environment || 'registered'}</span>
      </div>
    `).join('');

    document.getElementById('registry-shop-id').value = current.shop_id || 'SHOP-001';
    document.getElementById('registry-shop-name').value = current.shop_name || '';
    document.getElementById('registry-environment').value = current.environment || 'production';
  },

  async saveShopRegistry() {
    try {
      const res = await this.apiFetchJson('/api/system/shop-registry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shop_id: document.getElementById('registry-shop-id').value.trim(),
          shop_name: document.getElementById('registry-shop-name').value.trim(),
          environment: document.getElementById('registry-environment').value
        })
      });
      this.showToast(`Shop registry saved via ${res.storage || 'server'} storage.`);
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  renderInfrastructureSettings() {
    const overview = this.infrastructureOverview || {};
    const identity = overview.identity || {};
    document.getElementById('setting-app-name').value = identity.app_name || '';
    document.getElementById('setting-cloud-url').value = overview.cloud?.supabase_url || '';
    this.renderWhatsAppSettings();
    this.renderWhatsAppHistory();
  },

  escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    })[char]);
  },

  renderWhatsAppSettings() {
    const config = this.whatsappSettings || {};
    const credentials = config.credentials || {};
    document.getElementById('wa-enabled').checked = Boolean(config.enabled);
    document.getElementById('wa-phone-number-id').value = config.phone_number_id || '';
    document.getElementById('wa-business-account-id').value = config.business_account_id || '';
    document.getElementById('wa-api-version').value = config.graph_api_version || '';
    document.getElementById('wa-template-name').value = config.template_name || '';
    document.getElementById('wa-template-language').value = config.template_language || 'en_US';
    document.getElementById('wa-message-template').value = config.message_template || '';
    const token = credentials.access_token_configured
      ? `Configured ${credentials.access_token_masked || ''}`
      : 'Not configured';
    const queue = config.queue_ready ? 'Durable Supabase queue ready' : 'Queue unavailable — run the WhatsApp schema migration';
    const status = document.getElementById('wa-config-status');
    status.textContent = `${config.enabled ? 'Automation enabled' : 'Automation disabled'} · Access token ${token} · App secret ${credentials.app_secret_configured ? 'configured' : 'not configured'} · Webhook verify token ${credentials.webhook_verify_token_configured ? 'configured' : 'not configured'} · ${queue}`;
    status.className = `text-[11px] rounded border px-3 py-2 ${config.queue_ready ? 'bg-[#EBF5EE] border-[#A3D9B5] text-[#226438]' : 'bg-[#FFF7E8] border-[#FFD599] text-[#8C4B00]'}`;
  },

  renderWhatsAppHistory() {
    const tbody = document.getElementById('wa-history-tbody');
    if (!tbody) return;
    const jobs = this.whatsappHistory?.jobs || [];
    if (!jobs.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="py-5 text-center text-[#706E6B]">No WhatsApp dispatch jobs yet.</td></tr>';
      return;
    }
    tbody.innerHTML = jobs.map(job => {
      const status = this.escapeHtml(job.status || 'unknown');
      const error = this.escapeHtml(job.last_error || '');
      const retryButton = ['failed', 'retry'].includes(job.status)
        ? `<button onclick="AdminConsole.retryWhatsAppJob('${this.escapeHtml(job.id)}')" class="px-2 py-1 rounded bg-[#0176D3] text-white text-[10px] font-bold">Retry</button>`
        : job.status === 'unknown'
          ? '<span class="text-[#8C4B00] text-[10px]">Check provider first</span>'
          : '';
      return `<tr class="hover:bg-[#F8FAFC]">
        <td class="px-3 py-2 font-mono">${this.escapeHtml(job.invoice_number || '')}</td>
        <td class="px-3 py-2 font-mono">${this.escapeHtml(job.customer_phone_masked || '')}</td>
        <td class="px-3 py-2 font-bold">${status}</td>
        <td class="px-3 py-2">${Number(job.attempt_count || 0)} / ${Number(job.manual_retry_count || 0)} manual retries</td>
        <td class="px-3 py-2 max-w-[260px] truncate" title="${error}">${error}</td>
        <td class="px-3 py-2">${retryButton}</td>
      </tr>`;
    }).join('');
  },

  async refreshWhatsAppHistory() {
    try {
      this.whatsappHistory = await this.apiFetchJson('/api/whatsapp/admin/history?limit=100');
      this.renderWhatsAppHistory();
    } catch (error) {
      this.showToast(error.message, true);
    }
  },

  async saveWhatsAppSettings() {
    const payload = {
      enabled: document.getElementById('wa-enabled').checked,
      phone_number_id: document.getElementById('wa-phone-number-id').value.trim(),
      business_account_id: document.getElementById('wa-business-account-id').value.trim(),
      graph_api_version: document.getElementById('wa-api-version').value.trim(),
      template_name: document.getElementById('wa-template-name').value.trim(),
      template_language: document.getElementById('wa-template-language').value.trim(),
      message_template: document.getElementById('wa-message-template').value,
      access_token: document.getElementById('wa-access-token').value,
      app_secret: document.getElementById('wa-app-secret').value,
      webhook_verify_token: document.getElementById('wa-verify-token').value
    };
    try {
      this.whatsappSettings = await this.apiFetchJson('/api/whatsapp/admin/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      ['wa-access-token', 'wa-app-secret', 'wa-verify-token'].forEach(id => {
        document.getElementById(id).value = '';
      });
      this.renderWhatsAppSettings();
      this.showToast(this.whatsappSettings.settings_synced_to_cloud
        ? 'WhatsApp settings saved securely.'
        : 'Settings saved on this server only. Configure Supabase cloud persistence before relying on restart-safe automation.',
      !this.whatsappSettings.settings_synced_to_cloud);
    } catch (error) {
      this.showToast(error.message, true);
    }
  },

  async testWhatsAppConnection() {
    try {
      const result = await this.apiFetchJson('/api/whatsapp/admin/test-connection', { method: 'POST' });
      this.showToast(`Meta connection verified${result.verified_name ? ` for ${result.verified_name}` : ''}.`);
    } catch (error) {
      this.showToast(error.message, true);
    }
  },

  async sendWhatsAppTestMessage() {
    const phone = document.getElementById('wa-test-phone').value.trim();
    if (!phone) return this.showToast('Enter the admin test number first.', true);
    if (!confirm(`Send a WhatsApp test PDF to ${phone}? This sends one real message.`)) return;
    try {
      await this.apiFetchJson('/api/whatsapp/admin/test-message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone })
      });
      this.showToast('Test PDF sent to Meta. Delivery status will appear in WhatsApp Manager.');
    } catch (error) {
      this.showToast(error.message, true);
    }
  },

  async retryWhatsAppJob(jobId) {
    if (!confirm('Retry this failed WhatsApp dispatch now?')) return;
    try {
      await this.apiFetchJson(`/api/whatsapp/admin/jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST' });
      this.showToast('WhatsApp retry queued.');
      await this.refreshWhatsAppHistory();
    } catch (error) {
      this.showToast(error.message, true);
    }
  },

  async saveInfrastructureSettings() {
    const appName = document.getElementById('setting-app-name').value.trim();
    const appVersion = this.infrastructureOverview?.identity?.app_version || '';
    if (!appName) return this.showToast('App name is required.', true);
    if (!appVersion) return this.showToast('Current app version is unavailable. Refresh and try again.', true);
    try {
      const res = await this.apiFetchJson('/api/system/update-app-identity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_name: appName, app_version: appVersion })
      });
      this.showToast(res.message || 'App identity saved.');
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async saveCloudSettings() {
    const url = document.getElementById('setting-cloud-url').value.trim();
    const key = document.getElementById('setting-cloud-key').value.trim();
    if (!url) return this.showToast('Supabase URL is required.', true);
    try {
      const res = await this.apiFetchJson('/api/system/cloud-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ supabase_url: url, supabase_key: key })
      });
      this.showToast(res.is_connected ? 'Cloud connection verified and saved.' : (res.message || 'Cloud settings saved.'), !res.is_connected);
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  renderDatabaseHealth() {
    const db = this.databaseHealth || this.infrastructureOverview?.database || {};
    const status = db.status || 'healthy';
    document.getElementById('db-health-status').innerHTML = status === 'healthy'
      ? '<span class="text-[#2E844A]">Healthy</span>'
      : status === 'critical'
        ? '<span class="text-[#EA001E]">Critical Overflow</span>'
        : '<span class="text-[#DD7A00]">Warning</span>';
    document.getElementById('db-health-size').textContent = `${db.data_size_mb || 0} MB`;
    document.getElementById('db-backup-count').textContent = `${db.backup_count || 0}`;

    const tbody = document.getElementById('db-health-tbody');
    if (!tbody) return;
    const files = db.files || [];
    tbody.innerHTML = files.length ? files.map(file => `
      <tr><td class="px-4 py-2 font-mono text-[#0176D3]">${file.file}</td><td class="px-4 py-2">${file.size_kb} KB</td><td class="px-4 py-2 font-mono">${file.record_count >= 0 ? file.record_count : 'Unreadable'}</td></tr>
    `).join('') : '<tr><td colspan="3" class="py-6 text-center text-[#706E6B]">No JSON data files found.</td></tr>';
  },

  renderCrashLogs() {
    const tbody = document.getElementById('crash-log-tbody');
    if (!tbody) return;
    const query = (document.getElementById('crash-log-filter')?.value || '').toLowerCase();
    const filtered = (this.crashLogs || []).filter(log => !query || JSON.stringify(log).toLowerCase().includes(query));
    tbody.innerHTML = filtered.length ? filtered.map(log => `
      <tr>
        <td class="px-4 py-2 whitespace-nowrap text-[#706E6B] font-mono">${log.timestamp || ''}</td>
        <td class="px-4 py-2"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${log.source === 'backend' ? 'bg-[#FDF3F2] text-[#EA001E]' : 'bg-[#EBF7FE] text-[#0176D3]'}">${log.source || 'unknown'}</span></td>
        <td class="px-4 py-2 text-[#181818]">${log.error_type || 'Error'} • ${log.message || ''}</td>
        <td class="px-4 py-2 font-mono text-[11px] text-[#706E6B]">${log.path || '-'}</td>
      </tr>
    `).join('') : '<tr><td colspan="4" class="py-6 text-center text-[#706E6B]">No crash logs found.</td></tr>';
  },

  renderMaintenanceStatus() {
    const maintenance = this.infrastructureOverview?.maintenance || this.maintenanceStatus || {};
    const text = document.getElementById('maintenance-status-text');
    if (text) text.textContent = maintenance.in_maintenance
      ? `Maintenance lock active • ${maintenance.reason || ''}`
      : 'System is currently operating normally.';
  },

  renderUsers() {
    const tbody = document.getElementById('admin-users-tbody');
    if (!tbody) return;
    if (!Array.isArray(this.usersList) || this.usersList.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-[#706E6B]">No accounts found.</td></tr>';
      return;
    }

    tbody.innerHTML = this.usersList.map(u => {
      const isActive = u.active !== false;
      const roleBadge = u.role === 'admin'
        ? 'bg-[#EBF7FE] text-[#0176D3] border-[#C5E8FC]'
        : u.role === 'manager'
          ? 'bg-[#F3E8FD] text-[#8E24AA] border-[#E1BEE7]'
          : 'bg-[#F3F3F3] text-[#3E3E3C] border-[#DDDBDA]';
      return `
        <tr class="hover:bg-[#F8FAFC]">
          <td class="py-2.5 px-4 font-bold text-[#181818]">${u.name || '—'}</td>
          <td class="py-2.5 px-4 font-mono text-[#0176D3]">${u.username || ''}</td>
          <td class="py-2.5 px-4"><span class="px-2 py-0.5 rounded border text-[10px] font-bold uppercase ${roleBadge}">${u.role || 'cashier'}</span></td>
          <td class="py-2.5 px-4">
            <button onclick="AdminConsole.toggleUserActive('${u.id}', ${!isActive})" class="px-2 py-0.5 rounded text-[10px] font-bold ${isActive ? 'bg-[#EBF5EE] text-[#2E844A]' : 'bg-[#FDF3F2] text-[#EA001E]'}">
              ${isActive ? '● Active' : '○ Disabled'}
            </button>
          </td>
          <td class="py-2.5 px-4 text-right space-x-1">
            ${u.id ? `<button onclick="AdminConsole.openEditUserModal('${u.id}')" class="px-2 py-1 rounded bg-white border border-[#DDDBDA] hover:border-[#0176D3] text-[#0176D3] text-[11px] font-semibold">Edit</button>` : ''}
            ${u.id ? `<button onclick="AdminConsole.deleteUser('${u.id}')" class="px-2 py-1 rounded bg-white border border-[#DDDBDA] hover:border-[#EA001E] text-[#EA001E] text-[11px] font-semibold">Delete</button>` : ''}
          </td>
        </tr>
      `;
    }).join('');
  },

  renderBackups(backups) {
    const tbody = document.getElementById('admin-backups-tbody');
    if (!tbody) return;
    if (!backups.length) {
      tbody.innerHTML = '<tr><td colspan="3" class="py-6 text-center text-[#706E6B]">No backup archives yet.</td></tr>';
      return;
    }
    tbody.innerHTML = backups.map(b => `
      <tr class="hover:bg-[#F8FAFC]">
        <td class="py-2 px-4 font-mono font-semibold text-[#0176D3]">${b.filename}</td>
        <td class="py-2 px-4 font-mono text-[#706E6B]">${b.size_kb} KB</td>
        <td class="py-2 px-4 text-[#706E6B]">${b.created_at}</td>
      </tr>
    `).join('');
  },

  renderCloudConnection() {
    const status = document.getElementById('cloud-connection-status');
    if (!status) return;
    const connected = Boolean(this.cloudStatus?.is_connected);
    status.textContent = connected
      ? 'Connected to Supabase.'
      : this.cloudStatus?.message || 'Supabase is not connected.';
    status.className = `mt-1 text-[11px] font-semibold ${connected ? 'text-[#2E844A]' : 'text-[#EA001E]'}`;
  },

  renderLogs() {
    const tbody = document.getElementById('admin-logs-tbody');
    if (!tbody) return;
    const q = (document.getElementById('admin-logs-filter')?.value || '').toLowerCase().trim();
    const filtered = this.logsList.filter(l => {
      if (!q) return true;
      return JSON.stringify(l).toLowerCase().includes(q);
    });
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="py-6 text-center text-[#706E6B]">No matching logs.</td></tr>';
      return;
    }
    tbody.innerHTML = filtered.map(l => `
      <tr class="hover:bg-[#F8FAFC]">
        <td class="py-2 px-4 font-mono text-[11px] text-[#706E6B] whitespace-nowrap">${l.timestamp || l.time || '—'}</td>
        <td class="py-2 px-4 font-bold text-[#0176D3] whitespace-nowrap">${l.action || l.event || 'EVENT'}</td>
        <td class="py-2 px-4 text-[#181818]">${l.details || l.message || ''}</td>
        <td class="py-2 px-4 font-mono text-[11px] text-[#706E6B]">${l.user || 'system'}</td>
      </tr>
    `).join('');
  },

  // ==================== SERVICES & PRICE RATE MANAGER ====================
  populateCategoryFilters() {
    const cats = [...new Set((this.productsList || []).map(p => p.category).filter(Boolean))].sort();
    const opts = '<option value="All">All Categories</option>' + cats.map(c => `<option value="${c}">${c}</option>`).join('');
    const bulkSel = document.getElementById('bulk-price-category');
    const filterSel = document.getElementById('catalog-filter-category');
    const datalist = document.getElementById('modal-prod-cat-list');
    if (bulkSel) bulkSel.innerHTML = opts;
    if (filterSel) filterSel.innerHTML = opts;
    if (datalist) datalist.innerHTML = cats.map(c => `<option value="${c}">`).join('');
  },

  renderCatalog() {
    const tbody = document.getElementById('admin-catalog-tbody');
    if (!tbody) return;
    const q = (document.getElementById('catalog-search-input')?.value || '').toLowerCase().trim();
    const cat = document.getElementById('catalog-filter-category')?.value || 'All';

    const filtered = (this.productsList || []).filter(p => {
      if (cat !== 'All' && p.category !== cat) return false;
      if (q) {
        const hay = `${p.name || ''} ${p.category || ''} ${p.id || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const badge = document.getElementById('catalog-count-badge');
    if (badge) badge.textContent = `${filtered.length} items`;

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="5" class="py-6 text-center text-[#706E6B]">No services or products found.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map(p => {
      const pid = String(p.id || '').replace(/'/g, "\\'");
      const price = Number(p.price || 0);
      return `
        <tr class="hover:bg-[#F8FAFC]">
          <td class="py-2 px-4 font-bold text-[#181818]">
            <div>${p.name || '—'}</div>
            <div class="text-[10px] font-mono text-[#706E6B]">${p.id || ''} • ${p.duration_mins || 30}m</div>
          </td>
          <td class="py-2 px-4 text-[#3E3E3C]">${p.category || 'General'}</td>
          <td class="py-2 px-4"><span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase ${p.type === 'product' ? 'bg-[#FFF4E8] text-[#DD7A00]' : 'bg-[#EBF7FE] text-[#0176D3]'}">${p.type || 'service'}</span></td>
          <td class="py-2 px-4">
            <div class="flex items-center gap-1">
              <button onclick="AdminConsole.adjustPrice('${pid}', -50)" class="px-1.5 py-1 rounded bg-[#FDF3F2] hover:bg-[#EA001E] text-[#EA001E] hover:text-white font-mono text-[10px] font-bold border border-[#FAC7C3]" title="Decrease ₹50">-50</button>
              <span class="font-mono font-black text-sm text-[#2E844A] min-w-[58px] text-center">₹${price.toFixed(0)}</span>
              <button onclick="AdminConsole.adjustPrice('${pid}', 50)" class="px-1.5 py-1 rounded bg-[#EBF5EE] hover:bg-[#2E844A] text-[#2E844A] hover:text-white font-mono text-[10px] font-bold border border-[#A3D9B5]" title="Increase ₹50">+50</button>
            </div>
          </td>
          <td class="py-2 px-4 text-right space-x-1 whitespace-nowrap">
            <button onclick="AdminConsole.openEditProductModal('${pid}')" class="px-2 py-1 rounded bg-white border border-[#DDDBDA] hover:border-[#0176D3] text-[#0176D3] text-[11px] font-semibold">Edit</button>
            <button onclick="AdminConsole.deleteProduct('${pid}')" class="px-2 py-1 rounded bg-white border border-[#DDDBDA] hover:border-[#EA001E] text-[#EA001E] text-[11px] font-semibold">Delete</button>
          </td>
        </tr>
      `;
    }).join('');
  },

  async adjustPrice(productId, delta) {
    const p = this.productsList.find(x => String(x.id) === String(productId));
    if (!p) return;
    const newPrice = Math.max(0, Number(p.price || 0) + delta);
    try {
      const res = await this.apiFetch(`/api/products/${productId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...p, price: newPrice })
      });
      if (!res.ok) throw new Error('Failed to update price');
      p.price = newPrice;
      this.renderCatalog();
      this.showToast(`${p.name} price updated to ₹${newPrice}`);
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async applyBulkPrice() {
    const category = document.getElementById('bulk-price-category')?.value || 'All';
    const mode = document.getElementById('bulk-price-mode')?.value || 'percent';
    const amount = parseFloat(document.getElementById('bulk-price-amount')?.value);
    if (isNaN(amount) || amount === 0) {
      return this.showToast('Enter a valid non-zero amount (e.g. 10 or -10).', true);
    }
    if (!confirm(`Adjust prices for "${category}" by ${amount > 0 ? '+' : ''}${amount}${mode === 'percent' ? '%' : '₹'}?`)) return;
    try {
      const res = await this.apiFetch('/api/products/bulk-price-adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ category, mode, amount })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Bulk adjustment failed');
      this.showToast(`Updated ${data.updated_count} items!`);
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  openAddProductModal() {
    this.editingProductId = null;
    document.getElementById('admin-product-modal-title').textContent = 'Add New Service / Product';
    document.getElementById('modal-prod-name').value = '';
    document.getElementById('modal-prod-type').value = 'service';
    document.getElementById('modal-prod-price').value = '';
    document.getElementById('modal-prod-category').value = 'Male - Men Essential';
    document.getElementById('modal-prod-duration').value = '30';
    document.getElementById('admin-product-modal').classList.remove('hidden');
  },

  openEditProductModal(productId) {
    const p = this.productsList.find(x => String(x.id) === String(productId));
    if (!p) return;
    this.editingProductId = productId;
    document.getElementById('admin-product-modal-title').textContent = `Edit ${p.name}`;
    document.getElementById('modal-prod-name').value = p.name || '';
    document.getElementById('modal-prod-type').value = p.type || 'service';
    document.getElementById('modal-prod-price').value = p.price || 0;
    document.getElementById('modal-prod-category').value = p.category || '';
    document.getElementById('modal-prod-duration').value = p.duration_mins || 30;
    document.getElementById('admin-product-modal').classList.remove('hidden');
  },

  closeProductModal() {
    document.getElementById('admin-product-modal').classList.add('hidden');
  },

  async saveProduct() {
    const name = document.getElementById('modal-prod-name').value.trim();
    const type = document.getElementById('modal-prod-type').value;
    const price = parseFloat(document.getElementById('modal-prod-price').value);
    const category = document.getElementById('modal-prod-category').value.trim() || 'General';
    const duration_mins = parseInt(document.getElementById('modal-prod-duration').value, 10) || 30;

    if (!name || isNaN(price) || price < 0) {
      return alert('Please enter a valid service name and price.');
    }

    try {
      const isEdit = Boolean(this.editingProductId);
      const existing = isEdit ? (this.productsList.find(x => String(x.id) === String(this.editingProductId)) || {}) : {};
      const url = isEdit ? `/api/products/${this.editingProductId}` : '/api/products';
      const method = isEdit ? 'PUT' : 'POST';
      const payload = {
        ...existing,
        name,
        type,
        price,
        category,
        duration_mins
      };
      const res = await this.apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save item.');
      this.closeProductModal();
      this.showToast(isEdit ? `${name} updated!` : `${name} added to catalog!`);
      await this.loadOverview();
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async deleteProduct(productId) {
    if (!confirm('Delete this service/product permanently?')) return;
    try {
      const res = await this.apiFetch(`/api/products/${productId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to delete item.');
      this.showToast('Service/Product deleted.');
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  // ==================== ACTIONS ====================
  async saveAdminSettings() {
    const closed_beta_lock = document.getElementById('toggle-closed-beta').checked;
    const auth_enabled = document.getElementById('toggle-auth-enabled').checked;
    const beta_enabled = document.getElementById('toggle-beta-enabled')?.checked ?? true;
    const custom_version = (document.getElementById('input-custom-version')?.value || '').trim();
    try {
      const res = await this.apiFetch('/api/system/admin-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ closed_beta_lock, auth_enabled, beta_enabled, custom_version })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save settings.');
      this.showToast(`Saved! Closed Beta: ${closed_beta_lock ? 'ON' : 'OFF'} • 2FA: ${auth_enabled ? 'ON' : 'OFF'} • Beta: ${beta_enabled ? 'ON' : 'OFF'}`);
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  openAddUserModal() {
    this.editingUserId = null;
    document.getElementById('admin-user-modal-title').textContent = 'Add System User';
    document.getElementById('modal-user-name').value = '';
    document.getElementById('modal-user-username').value = '';
    document.getElementById('modal-user-username').disabled = false;
    document.getElementById('modal-user-role').value = 'cashier';
    document.getElementById('modal-user-password').value = '';
    document.getElementById('modal-user-password').placeholder = 'Min 6 characters';
    document.getElementById('admin-user-modal').classList.remove('hidden');
  },

  openEditUserModal(userId) {
    const u = this.usersList.find(x => x.id === userId);
    if (!u) return;
    this.editingUserId = userId;
    document.getElementById('admin-user-modal-title').textContent = `Edit ${u.name || u.username}`;
    document.getElementById('modal-user-name').value = u.name || '';
    document.getElementById('modal-user-username').value = u.username || '';
    document.getElementById('modal-user-username').disabled = true;
    document.getElementById('modal-user-role').value = u.role || 'cashier';
    document.getElementById('modal-user-password').value = '';
    document.getElementById('modal-user-password').placeholder = 'Leave blank to keep existing password';
    document.getElementById('admin-user-modal').classList.remove('hidden');
  },

  closeUserModal() {
    document.getElementById('admin-user-modal').classList.add('hidden');
  },

  async saveUser() {
    const name = document.getElementById('modal-user-name').value.trim();
    const username = document.getElementById('modal-user-username').value.trim().toLowerCase();
    const role = document.getElementById('modal-user-role').value;
    const password = document.getElementById('modal-user-password').value.trim();

    try {
      const isEdit = Boolean(this.editingUserId);
      const url = isEdit ? `/api/auth/users/${this.editingUserId}` : '/api/auth/users';
      const method = isEdit ? 'PUT' : 'POST';
      const body = isEdit
        ? { name, role, password: password || null }
        : { name, username, role, password };

      const res = await this.apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save user.');
      this.closeUserModal();
      this.showToast(isEdit ? 'User updated successfully.' : `User ${username} created!`);
      await this.loadOverview();
    } catch (e) {
      alert('❌ ' + e.message);
    }
  },

  async toggleUserActive(userId, active) {
    if (!userId || userId === 'None') return;
    try {
      const res = await this.apiFetch(`/api/auth/users/${userId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to update status.');
      this.showToast(`Account ${active ? 'activated' : 'disabled'}.`);
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async deleteUser(userId) {
    if (!confirm('Delete this user login permanently?')) return;
    try {
      const res = await this.apiFetch(`/api/auth/users/${userId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to delete user.');
      this.showToast('User deleted.');
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async toggleMaintenance(enable) {
    const reason = (document.getElementById('admin-maint-reason')?.value || 'Manual Admin Lock').trim();
    const duration = parseInt(document.getElementById('admin-maint-duration')?.value, 10) || 30;
    try {
      const url = `/api/system/toggle-maintenance-mode?enable=${enable}&reason=${encodeURIComponent(reason)}&duration_minutes=${duration}`;
      const res = await this.apiFetch(url, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to toggle maintenance.');
      this.showToast(enable ? `Admin Self-Lock ENABLED for ${duration} mins.` : 'POS Unlocked.');
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async triggerMaintenanceNow() {
    try {
      const res = await this.apiFetch('/api/system/trigger-maintenance', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to trigger maintenance.');
      this.showToast('Daily maintenance routine executed successfully!');
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async updateBypassPin() {
    const pin = (document.getElementById('admin-bypass-pin')?.value || '').trim();
    if (pin.length < 4) return this.showToast('PIN must be at least 4 characters.', true);
    try {
      const res = await this.apiFetch('/api/system/security-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to update PIN.');
      document.getElementById('admin-bypass-pin').value = '';
      this.showToast('Emergency Bypass PIN updated successfully!');
    } catch (e) {
      this.showToast(e.message, true);
    }
  },

  async syncToCloud(button = document.getElementById('admin-sync-btn')) {
    const btn = button;
    if (btn) btn.disabled = true;
    try {
      const res = await this.apiFetch('/api/system/sync-to-cloud', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Sync failed.');
      if (data.status !== 'success') {
        throw new Error(data.message || 'Cloud sync failed.');
      }
      const failures = Object.entries(data.synced || {}).filter(([, count]) => typeof count === 'string');
      if (failures.length) {
        throw new Error(`Cloud sync failed for ${failures.map(([table, message]) => `${table}: ${message}`).join('; ')}`);
      }
      this.showToast('Local data synced to Supabase Cloud successfully!');
      await this.loadOverview();
    } catch (e) {
      this.showToast(e.message, true);
    } finally {
      if (btn) btn.disabled = false;
    }
  }
};

window.addEventListener('DOMContentLoaded', () => AdminConsole.init());
