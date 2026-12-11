const AdminConsole = {
  currentUser: null,
  usersList: [],
  logsList: [],
  editingUserId: null,
  pendingUsername: null,
  challengeId: null,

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

  async init() {
    if (window.lucide) window.lucide.createIcons();
    await this.checkAuth();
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
    }
  },

  async submitOtp() {
    const code = (document.getElementById('admin-login-otp')?.value || '').trim();
    if (!code) return this.setLoginMsg('Please enter the 6-digit OTP code.');
    this.setLoginMsg('');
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
    }
  },

  async logout() {
    try {
      await this.apiFetch('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    this.setToken('');
    this.currentUser = null;
    this.showAuthGate();
  },

  // ==================== CONSOLE DATA & SECTIONS ====================
  switchSection(section) {
    ['users', 'security', 'cloud', 'logs'].forEach(s => {
      document.getElementById(`atab-${s}`)?.classList.toggle('hidden', s !== section);
      document.getElementById(`atab-btn-${s}`)?.classList.toggle('active', s === section);
    });
  },

  async loadOverview() {
    try {
      const [ovRes, usersRes] = await Promise.all([
        this.apiFetch('/api/system/admin-overview'),
        this.apiFetch('/api/auth/users')
      ]);

      if (ovRes.status === 401 || ovRes.status === 403) {
        this.showForbidden();
        return;
      }

      const ov = await ovRes.json();
      this.usersList = await usersRes.json();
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
      document.getElementById('kpi-maint-sub').textContent = `${ov.version?.version || 'v2.0 BETA'} • ${maint.next_window_label || 'IST Schedule'}`;

      // Toggles
      document.getElementById('toggle-closed-beta').checked = Boolean(ov.auth_config?.closed_beta_lock);
      document.getElementById('toggle-auth-enabled').checked = ov.auth_config?.auth_enabled !== false;

      this.renderUsers();
      this.renderBackups(ov.backups || []);
      this.renderLogs();
      if (window.lucide) window.lucide.createIcons();
    } catch (e) {
      this.showToast('Failed to load Admin Console data: ' + e.message, true);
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
    try {
      const res = await this.apiFetch(`/api/system/toggle-maintenance-mode?enable=${enable}&reason=${encodeURIComponent(reason)}`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to toggle maintenance.');
      this.showToast(`Maintenance Lock ${enable ? 'ENABLED' : 'DISABLED'}.`);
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
