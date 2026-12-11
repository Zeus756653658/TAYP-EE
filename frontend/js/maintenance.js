// Daily Dual-Window Maintenance & System Update Engine
// Window 1: Night 12:30 AM - 1:00 AM (00:30 - 01:00)
// Window 2: Afternoon 3:00 PM - 3:15 PM (15:00 - 15:15)
const MaintenanceEngine = {
  statusData: null,
  warningShown: false,
  timerInterval: null,

  cliDotFrame: 0,
  selfLockBooted: false,
  selfLockIdx: 0,
  selfLockStarted: false,
  selfLockSp: 0,
  selfLockStartMs: 0,
  selfLockEndMs: 0,

  init() {
    this.pollStatus();
    this.initSelfLockTerminal();
    setInterval(() => this.pollStatus(), 6000);
    setInterval(() => this.updateClock(), 1000);
    setInterval(() => this.animateCliDots(), 350);
    setInterval(() => this.renderSelfLockLive(), 250);
  },

  animateCliDots() {
    const spin = document.querySelector('#maint-cli-steps li.now .tag');
    if (!spin) return;
    this.cliDotFrame = (this.cliDotFrame + 1) % 4;
    const k = this.cliDotFrame;
    spin.textContent = `[${'.'.repeat(k + 1)}${' '.repeat(3 - k)}]`;
  },

  async pollStatus() {
    try {
      const res = await fetch('/api/system/maintenance');
      if (!res.ok) return;
      const data = await res.json();
      if (!data || data.detail) return;
      this.statusData = data;
      this.renderUI(data);
    } catch (e) {
      console.warn("Failed to check maintenance status:", e);
    }
  },

  updateClock() {
    const clockEl = document.getElementById('live-clock');
    if (clockEl) {
      const now = new Date();
      clockEl.textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    }

    if (!this.statusData) return;

    if (this.statusData.in_maintenance) {
      if (this.statusData.seconds_remaining_in_maintenance > 0) {
        this.statusData.seconds_remaining_in_maintenance--;
      }
      this.updateMaintenanceClock(this.statusData.seconds_remaining_in_maintenance);
    } else if (this.statusData.seconds_until_maintenance > 0) {
      this.statusData.seconds_until_maintenance--;
      this.updateCountdownBadge(this.statusData.seconds_until_maintenance);
    }
  },

  updateMaintenanceClock(seconds) {
    const digitsEl = document.getElementById('maint-clock-digits');
    const circleEl = document.getElementById('maint-clock-circle');
    const progText = document.getElementById('maint-progress-text');
    const progBar = document.getElementById('maint-progress-bar');
    const startLbl = document.getElementById('maint-clock-start-label');
    const endLbl = document.getElementById('maint-clock-end-label');

    const totalSeconds = this.statusData?.total_window_seconds || 1800;
    const remaining = Math.max(0, seconds || 0);

    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    const timeStr = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;

    if (digitsEl) digitsEl.textContent = timeStr;

    const elapsed = Math.max(0, totalSeconds - remaining);
    const pct = totalSeconds > 0 ? Math.min(100, Math.max(0, Math.round((elapsed / totalSeconds) * 100))) : 0;

    if (progText) progText.textContent = `${pct}%`;
    if (progBar) progBar.style.width = `${pct}%`;

    // Circumference for r=50 is 2 * PI * 50 = 314.16
    const circumference = 314.16;
    if (circleEl) {
      const remainingRatio = totalSeconds > 0 ? (remaining / totalSeconds) : 0;
      const offset = circumference * (1 - remainingRatio);
      circleEl.style.strokeDashoffset = offset;
    }

    if (startLbl && this.statusData?.window_start_display) {
      startLbl.textContent = `Maintenance started at ${this.statusData.window_start_display} IST`;
    }
    if (endLbl && this.statusData?.window_end_display) {
      endLbl.textContent = `Expected back at ${this.statusData.window_end_display} IST`;
    }

    // Update CLI ASCII progress bar [██████████░░░░░░░░░░] 50%
    const cliBar = document.getElementById('maint-cli-bar');
    if (cliBar) {
      const W = 20;
      const filled = Math.round((pct / 100) * W);
      cliBar.textContent = `[${'█'.repeat(filled)}${'░'.repeat(W - filled)}] ${pct}%`;
      cliBar.setAttribute('aria-valuenow', pct);
    }

    // Update CLI steps dynamically
    const cliSteps = document.getElementById('maint-cli-steps');
    if (cliSteps) {
      const endTime = this.statusData?.window_end_display || 'soon';
      const startTime = this.statusData?.window_start_display || 'start';
      const steps = [
        ['Back up your data', 'done', startTime],
        ['Migrate & sync Supabase', pct >= 35 ? 'done' : 'now', pct >= 35 ? 'ok' : ''],
        ['Restart POS services', pct >= 65 ? 'done' : (pct >= 35 ? 'now' : 'next'), pct >= 65 ? 'ok' : ''],
        ['Test every service', pct >= 88 ? 'done' : (pct >= 65 ? 'now' : 'next'), pct >= 88 ? 'ok' : ''],
        ['Bring the app back online', pct >= 88 ? 'now' : 'next', `~${endTime}`]
      ];
      cliSteps.innerHTML = steps.map(s => {
        const tag = s[1] === 'done' ? '[done]' : (s[1] === 'now' ? '[....]' : '[next]');
        return `<li class="${s[1]}"><span class="tag">${tag}</span><span>${s[0]}</span><span class="maint-cli-d">${s[2]}</span></li>`;
      }).join('');
    }

    // Update top header badge as well
    const badge = document.getElementById('maintenance-countdown-badge');
    if (badge) {
      const winDisplay = this.statusData?.active_window_display || "Maintenance";
      badge.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-amber-400 animate-ping mr-1.5"></span> Maintenance (${timeStr})`;
      badge.className = "px-3 py-1 text-xs font-semibold rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 flex items-center";
    }

    // When maintenance reaches 0, trigger instant poll to unlock
    if (remaining <= 0) {
      this.pollStatus();
    }
  },

  updateCountdownBadge(seconds) {
    const badge = document.getElementById('maintenance-countdown-badge');
    if (!badge) return;

    if (this.statusData?.in_maintenance) {
      return; // Handled by updateMaintenanceClock
    }

    const winDisplay = this.statusData?.active_window_display || "Maintenance";

    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    let timeStr = "";
    if (hrs > 0) timeStr = `${hrs}h ${mins}m`;
    else if (mins > 0) timeStr = `${mins}m ${secs}s`;
    else timeStr = `${secs}s`;

    badge.innerHTML = `<span class="inline-block w-2 h-2 rounded-full bg-emerald-400 mr-1.5"></span> ${winDisplay}: <span class="font-mono ml-1 text-emerald-300 font-bold">${timeStr}</span>`;
  },

  renderUI(data) {
    const banner = document.getElementById('maintenance-warning-banner');
    const overlay = document.getElementById('maintenance-fullscreen-overlay');
    const winDisplay = data.active_window_display || "Scheduled Window";

    // 1. Pre-maintenance warning banner
    if (data.warning_active && !data.in_maintenance) {
      if (banner) {
        banner.classList.remove('hidden');
        const minsLeft = Math.ceil(data.seconds_until_maintenance / 60);
        const timeEl = document.getElementById('maintenance-warning-time');
        const winEl = document.getElementById('maintenance-warning-window');
        if (timeEl) timeEl.textContent = `${minsLeft} minutes`;
        if (winEl) winEl.textContent = winDisplay;
      }
      if (!this.warningShown) {
        SoundEngine.alert();
        this.warningShown = true;
      }
    } else {
      if (banner) banner.classList.add('hidden');
      if (!data.warning_active) this.warningShown = false;
    }

    // 2. Full Maintenance Lock Overlays (Self-Lock Dark Terminal vs Scheduled CLI)
    const selfLockOverlay = document.getElementById('admin-selflock-overlay');
    if (data.in_maintenance) {
      // Persist lock state in localStorage so reloads have 0ms POS flash
      try {
        localStorage.setItem('taypee_maint_lock', JSON.stringify({
          in_maintenance: true,
          lock_mode: data.lock_mode || 'scheduled',
          end_ms: data.self_lock_end_ms || 0
        }));
      } catch (_) {}
      document.documentElement.classList.add('maint-lock-active');

      if (data.lock_mode === 'self_lock') {
        document.documentElement.classList.add('maint-selflock-active');
        if (overlay) overlay.classList.add('hidden');
        if (selfLockOverlay) {
          selfLockOverlay.classList.remove('hidden');
          this.startSelfLockTerminal(data);
        }
      } else {
        document.documentElement.classList.remove('maint-selflock-active');
        if (selfLockOverlay) selfLockOverlay.classList.add('hidden');
        this.selfLockBooted = false;
        if (overlay) {
          overlay.classList.remove('hidden');
          const overlayWinEl = document.getElementById('maintenance-overlay-window');
          if (overlayWinEl) {
            overlayWinEl.textContent = `SCHEDULED DAILY WINDOW (${winDisplay})`;
          }
          this.updateMaintenanceClock(data.seconds_remaining_in_maintenance);
        }
      }
    } else {
      try { localStorage.removeItem('taypee_maint_lock'); } catch (_) {}
      document.documentElement.classList.remove('maint-lock-active', 'maint-selflock-active');
      if (overlay) overlay.classList.add('hidden');
      if (selfLockOverlay) selfLockOverlay.classList.add('hidden');
      this.selfLockBooted = false;
    }

    // 3. Maintenance Tab (View 8) live indicator
    const nextWinLabel = document.getElementById('maintenance-view-next-window');
    if (nextWinLabel) {
      nextWinLabel.textContent = `Next Window: ${data.next_maintenance} (${data.active_window_display || ''})`;
    }
  },

  async emergencyBypass() {
    const pin = prompt("Enter Emergency Cashier/Admin PIN to unlock counter:");
    if (pin === null || !pin.trim()) return;
    try {
      const res = await fetch('/api/system/verify-bypass-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ pin: pin.trim() })
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.detail || "Incorrect PIN. Maintenance window locked.");
      }
      const overlay = document.getElementById('maintenance-fullscreen-overlay');
      const selfLockOverlay = document.getElementById('admin-selflock-overlay');
      try { localStorage.removeItem('taypee_maint_lock'); } catch (_) {}
      document.documentElement.classList.remove('maint-lock-active', 'maint-selflock-active');
      if (overlay) overlay.classList.add('hidden');
      if (selfLockOverlay) selfLockOverlay.classList.add('hidden');
      alert("Emergency Counter Bypass Active. Please complete urgent billing.");
    } catch (e) {
      alert(e.message);
    }
  },

  // ==================== ADMIN SELF-LOCK INTERACTIVE TERMINAL ====================
  SELF_LOCK_EVENTS: [
    [0, 'Maintenance window opened', '▸', 'Draining traffic'],
    [0.05, 'Traffic drained, visitors parked on this page', '✓', 'Backing up data'],
    [0.12, 'Backups completed, checksums verified', '✓', 'Migrating database'],
    [0.4, 'Database migrated, 0 errors', '✓', 'Restarting services'],
    [0.6, 'Services restarted', '✓', 'Running health checks'],
    [0.85, 'Health checks passed', '✓', 'Final warm-up'],
    [1, 'All systems operational. Reload to continue.', '✓', '']
  ],

  initSelfLockTerminal() {
    const cmdInput = document.getElementById('selflock-cmd');
    if (!cmdInput) return;
    cmdInput.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const v = cmdInput.value.trim();
      cmdInput.value = '';
      if (!v) return;
      this._slLine(`<span class="sl-c">$</span> ${this._slEsc(v)}`);
      this._slRun(v);
    });
  },

  _slEsc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  },

  _slPad(n) {
    return String(n).padStart(2, '0');
  },

  _slFmt(ms) {
    const d = new Date(ms);
    return `${this._slPad(d.getHours())}:${this._slPad(d.getMinutes())}:${this._slPad(d.getSeconds())}`;
  },

  _slProg() {
    if (!this.selfLockEndMs || this.selfLockEndMs <= this.selfLockStartMs) return 0;
    return Math.min(1, Math.max(0, (Date.now() - this.selfLockStartMs) / (this.selfLockEndMs - this.selfLockStartMs)));
  },

  _slLine(html) {
    const out = document.getElementById('selflock-out');
    const scr = document.getElementById('selflock-scr');
    if (!out || !scr) return;
    const p = document.createElement('p');
    p.innerHTML = html;
    out.appendChild(p);
    scr.scrollTop = scr.scrollHeight;
  },

  _slEv(ev) {
    const t = this.selfLockStartMs + ev[0] * (this.selfLockEndMs - this.selfLockStartMs);
    this._slLine(`<span class="sl-d">[${this._slFmt(t)}]</span> <span class="sl-ok">${ev[2]}</span> ${ev[1]}`);
  },

  _slRun(v) {
    const a = v.split(/\s+/);
    const c = (a[0] || '').toLowerCase();
    const p = this._slProg();
    if (c === 'help') {
      this._slLine('commands: status, eta, notify &lt;email&gt;, bypass, clear, reload', 'sl-d');
    } else if (c === 'status') {
      this._slLine(`<span class="sl-d">app: ${p >= 1 ? 'online' : 'offline (admin self-lock)'}   progress: ${Math.round(p * 100)}%</span>`);
    } else if (c === 'eta') {
      if (p >= 1) this._slLine('<span class="sl-d">we’re back. reload the page.</span>');
      else this._slLine(`<span class="sl-d">back by ${this._slFmt(this.selfLockEndMs).slice(0, 5)}, in about ${Math.max(1, Math.round((this.selfLockEndMs - Date.now()) / 60000))} min</span>`);
    } else if (c === 'notify') {
      if (/^\S+@\S+\.\S+$/.test(a[1] || '')) this._slLine(`<span class="sl-ok">✓</span> We’ll email ${this._slEsc(a[1])} when the app is back.`);
      else this._slLine('<span class="sl-d">usage: notify name@example.com</span>');
    } else if (c === 'bypass') {
      this.emergencyBypass();
    } else if (c === 'clear') {
      const out = document.getElementById('selflock-out');
      if (out) out.innerHTML = '';
    } else if (c === 'reload') {
      location.reload();
    } else {
      this._slLine(`<span class="sl-d">command not found: ${this._slEsc(c)}. Type help.</span>`);
    }
  },

  startSelfLockTerminal(data) {
    this.selfLockStartMs = data.self_lock_start_ms || (Date.now() - 60000);
    this.selfLockEndMs = data.self_lock_end_ms || (Date.now() + 1800000);
    const reasonEl = document.getElementById('selflock-reason-tag');
    if (reasonEl) reasonEl.textContent = data.self_lock_reason ? `(${data.self_lock_reason})` : '';

    if (this.selfLockBooted) return;
    this.selfLockBooted = true;
    this.selfLockStarted = false;
    const out = document.getElementById('selflock-out');
    if (out) out.innerHTML = '';

    const p0 = this._slProg();
    let ready = 0;
    while (ready < this.SELF_LOCK_EVENTS.length && this.SELF_LOCK_EVENTS[ready][0] <= p0) ready++;
    this.selfLockIdx = ready;

    const cmd = './maintenance --status';
    this._slLine('<span class="sl-c">$</span> <span id="selflock-ty"></span>');
    let i = 0;
    const t = setInterval(() => {
      const ty = document.getElementById('selflock-ty');
      if (!ty) { clearInterval(t); return; }
      ty.textContent = cmd.slice(0, ++i);
      if (i >= cmd.length) {
        clearInterval(t);
        for (let j = 0; j < ready; j++) {
          setTimeout(() => this._slEv(this.SELF_LOCK_EVENTS[j]), 200 + j * 220);
        }
        setTimeout(() => { this.selfLockStarted = true; }, 250 + ready * 220);
      }
    }, 40);
  },

  renderSelfLockLive() {
    const overlay = document.getElementById('admin-selflock-overlay');
    if (!overlay || overlay.classList.contains('hidden')) return;
    const clk = document.getElementById('selflock-clk');
    if (clk) clk.textContent = this._slFmt(Date.now());
    if (!this.selfLockStarted) return;

    const p = this._slProg();
    while (this.selfLockIdx < this.SELF_LOCK_EVENTS.length && this.SELF_LOCK_EVENTS[this.selfLockIdx][0] <= p) {
      this._slEv(this.SELF_LOCK_EVENTS[this.selfLockIdx++]);
    }

    const live = document.getElementById('selflock-live');
    if (!live) return;
    if (p >= 1) {
      live.textContent = '';
      return;
    }
    const s = Math.max(0, Math.round((this.selfLockEndMs - Date.now()) / 1000));
    const W = 20;
    const k = Math.round(p * W);
    const SP = '|/-\\';
    const task = this.SELF_LOCK_EVENTS[Math.max(0, this.selfLockIdx - 1)][3];
    live.textContent = `[${SP.charAt(this.selfLockSp++ % 4)}] ${task}\n    [${'█'.repeat(k)}${'░'.repeat(W - k)}] ${Math.round(p * 100)}%  ETA ${this._slPad(Math.floor(s / 3600))}:${this._slPad(Math.floor((s % 3600) / 60))}:${this._slPad(s % 60)}`;
  }
};

// Poll immediately on script load (don't wait for App.init's other APIs)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => MaintenanceEngine.pollStatus());
} else {
  MaintenanceEngine.pollStatus();
}
