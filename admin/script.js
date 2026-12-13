const AdminConsole = {
  currentUser: null,
  currentSection: 'users',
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
    const fallback = setTimeout(() => this.hideBootLoader(), 15000);
    if (window.lucide) window.lucide.createIcons();
    await this.checkAuth();
    clearTimeout(fallback);
    this.hideBootLoader();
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
    document.getElementById('admin-forbidden-box').classList.add('hidden');
    document.getElementById('admin-login-step1').classList.remove('hidden');
    document.getElementById('admin-login-step2').classList.add('hidden');
    document.getElementById('admin-login-step3').classList.add('hidden');
    document.getElementById('admin-refresh-btn').classList.add('hidden');
    document.getElementById('admin-logout-btn').classList.add('hidden');
  },

  showForbidden() {
    document.getElementById('admin-auth-gate').classList.remove('hidden');
    document.getElementById('admin-workspace').classList.add('hidden');
    document.getElementById('admin-forbidden-box').classList.remove('hidden');
    document.getElementById('admin-login-step1').classList.add('hidden');
    document.getElementById('admin-login-step2').classList.add('hidden');
    document.getElementById('admin-login-step3').classList.add('hidden');
  },

  showWorkspace() {
    document.getElementById('admin-auth-gate').classList.add('hidden');
    document.getElementById('admin-workspace').classList.remove('hidden');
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
      document.getElementById('admin-login-password').focus();
    } catch (e) {
      this.setLoginMsg(e.message);
    }
  },

  backToUsername() {
    this.setLoginMsg('');
    document.getElementById('admin-login-step2').classList.add('hidden');
    document.getElementById('admin-login-step1').classList.remove('hidden');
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
    ['users', 'catalog', 'security', 'cloud', 'logs'].forEach(s => {
      document.getElementById(`atab-${s}`)?.classList.toggle('hidden', s !== section);
      document.getElementById(`atab-btn-${s}`)?.classList.toggle('active', s === section);
    });
    this.showSectionLoader();
    this.loadSectionData(section).finally(() => this.hideSectionLoader());
  },

  async loadSectionData(section) {
    const loaders = {
      security: [
        ['maintenanceStatus', '/api/system/maintenance'],
        ['logsList', '/api/system/logs?limit=100']
      ],
      cloud: [
        ['cloudStatus', '/api/system/cloud-status'],
        ['backupsList', '/api/system/backups']
      ],
      logs: [
        ['logsList', '/api/system/logs?limit=200']
      ],
      users: [
        ['usersList', '/api/auth/users']
      ],
      catalog: [
        ['productsList', '/api/products']
      ]
    };

    const tasks = loaders[section] || [];
    if (!tasks.length) return;

    const results = await Promise.allSettled(tasks.map(([, url]) => this.apiFetchJson(url)));
    results.forEach((result, index) => {
      const [stateKey] = tasks[index];
      if (result.status === 'fulfilled') {
        this[stateKey] = result.value;
      } else if (result.reason?.status === 401 || result.reason?.status === 403) {
        this.showForbidden();
      } else {
        console.warn(`Admin fetch failed for ${tasks[index][1]}:`, result.reason);
      }
    });

    if (section === 'users') this.renderUsers();
    if (section === 'catalog') {
      this.populateCategoryFilters();
      this.renderCatalog();
    }
    if (section === 'logs') this.renderLogs();
    if (section === 'cloud') this.renderBackups(Array.isArray(this.backupsList) ? this.backupsList : []);
    if (section === 'security') this.renderLogs();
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
      const [ovRes, usersRes, prodRes] = await Promise.all([
        this.apiFetch('/api/system/admin-overview'),
        this.apiFetch('/api/auth/users'),
        this.apiFetch('/api/products')
      ]);

      if (ovRes.status === 401 || ovRes.status === 403) {
        this.showForbidden();
        return;
      }

      const ov = await ovRes.json();
      this.usersList = await usersRes.json();
      this.productsList = prodRes.ok ? await prodRes.json() : [];
      this.logsList = ov.recent_logs || [];

      // KPIs
      const cloudOk = ov.cloud?.is_connected;
      document.getElementById('kpi-cloud-status').innerHTML = cloudOk
        ? '<span class="text-[#2E844A]">● Connected</span>'
        : '<span class="text-[#EA001E]">● Offline</span>';
      document.getElementById('kpi-cloud-sub').textContent = cloudOk ? 'Supabase sync active' : 'Local JSON mode';

      const us = ov.users_summary || {};
      document.getElementById('kpi-users-count').textContent = `${us.active || 0} / ${us.total || 0} Active`;
      document.getElementById('kpi-users-sub').textContent = `${us.admins || 0} Admin • ${us.managers || 0} Mgr • ${us.cashiers || 0} Cashier`;

      const st = ov.stats || {};
      const cnt = ov.counts || {};
      document.getElementById('kpi-today-sales').textContent = `₹${Number(st.today_sales || 0).toLocaleString('en-IN')}`;
      document.getElementById('kpi-catalog-sub').textContent = `${cnt.products || 0} items • ${cnt.bills || 0} bills • ${cnt.customers || 0} clients`;

      const maint = ov.maintenance || {};
      document.getElementById('kpi-maint-status').innerHTML = maint.in_maintenance
        ? '<span class="text-[#EA001E]">Locked</span>'
        : '<span class="text-[#2E844A]">Online</span>';
      document.getElementById('kpi-maint-sub').textContent = `${ov.version?.version || 'v2.0.0.000 BETA'} • ${maint.next_window_label || 'IST Schedule'}`;

      // Toggles
      document.getElementById('toggle-closed-beta').checked = Boolean(ov.auth_config?.closed_beta_lock);
      document.getElementById('toggle-auth-enabled').checked = ov.auth_config?.auth_enabled !== false;

      this.renderUsers();
      this.populateCategoryFilters();
      this.renderCatalog();
      this.renderBackups(ov.backups || []);
      this.renderLogs();
      await this.loadOperationalData();
      await this.loadSectionData(this.currentSection);
      if (window.lucide) window.lucide.createIcons();
    } catch (e) {
      this.showToast('Failed to load Admin Console data: ' + e.message, true);
    } finally {
      setTimeout(() => this.hideBootLoader(), 300);
    }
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
    try {
      const res = await this.apiFetch('/api/system/admin-settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ closed_beta_lock, auth_enabled })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to save settings.');
      this.showToast(`Settings saved! Closed Beta Lock: ${closed_beta_lock ? 'ON' : 'OFF'} • 2FA: ${auth_enabled ? 'ON' : 'OFF'}`);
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

  async syncToCloud() {
    const btn = document.getElementById('admin-sync-btn');
    if (btn) btn.disabled = true;
    try {
      const res = await this.apiFetch('/api/system/sync-to-cloud', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Sync failed.');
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
