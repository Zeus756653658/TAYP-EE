/**
 * TAYP EE — Standalone Appointment Booking Portal Controller
 * Supports Multi-Service Selection, Search, Double-Booking Guard, WhatsApp Share & Booking Lookup
 */

const BookingPortal = {
  catalog: {
    shop_name: 'TAYP EE',
    currency_symbol: '₹',
    services: [],
    staff: []
  },
  selectedServices: [],
  selectedStaff: 'Any Available Stylist',
  selectedDept: 'all',
  selectedCategory: 'All',
  searchQuery: '',
  selectedTimeSlot: '02:30 PM',
  bookedSlots: [],

  async init() {
    this.initDatePicker();
    await this.loadCatalog();
    await this.fetchBookedSlots();
    if (window.lucide) window.lucide.createIcons();
  },

  switchMode(mode) {
    const bookPane = document.getElementById('pane-booking');
    const confPane = document.getElementById('pane-confirmed');
    const lookupPane = document.getElementById('pane-lookup');
    const btnBook = document.getElementById('mode-btn-book');
    const btnLookup = document.getElementById('mode-btn-lookup');

    this.showMessage('');
    if (mode === 'lookup') {
      bookPane?.classList.add('hidden');
      confPane?.classList.add('hidden');
      lookupPane?.classList.remove('hidden');
      if (btnLookup) btnLookup.className = 'flex-1 py-1.5 px-3 rounded-md text-xs font-bold bg-[#0176D3] text-white shadow-xs transition-all flex items-center justify-center gap-1.5';
      if (btnBook) btnBook.className = 'flex-1 py-1.5 px-3 rounded-md text-xs font-bold text-[#3E3E3C] hover:text-[#0176D3] transition-all flex items-center justify-center gap-1.5';
    } else {
      lookupPane?.classList.add('hidden');
      confPane?.classList.add('hidden');
      bookPane?.classList.remove('hidden');
      if (btnBook) btnBook.className = 'flex-1 py-1.5 px-3 rounded-md text-xs font-bold bg-[#0176D3] text-white shadow-xs transition-all flex items-center justify-center gap-1.5';
      if (btnLookup) btnLookup.className = 'flex-1 py-1.5 px-3 rounded-md text-xs font-bold text-[#3E3E3C] hover:text-[#0176D3] transition-all flex items-center justify-center gap-1.5';
    }
    if (window.lucide) window.lucide.createIcons();
  },

  initDatePicker() {
    const today = new Date().toISOString().split('T')[0];
    const dateInput = document.getElementById('booking-date');
    if (dateInput) {
      dateInput.min = today;
      dateInput.value = today;
      this.updateDateTimeLabel();
      dateInput.addEventListener('change', () => {
        this.updateDateTimeLabel();
        this.fetchBookedSlots();
      });
    }

    const timeInput = document.getElementById('booking-time-input');
    if (timeInput) {
      timeInput.addEventListener('change', (e) => {
        const val = e.target.value;
        if (val) {
          this.selectedTimeSlot = this.formatTime24to12(val);
          this.highlightTimeChips(null);
          this.updateDateTimeLabel();
        }
      });
    }
  },

  async loadCatalog() {
    try {
      const res = await fetch('/api/appointments/booking-catalog');
      const data = await res.json();
      if (data && data.services) {
        this.catalog = data;
        this.renderCategories();
        this.renderServices();
        this.renderStaff();
      }
    } catch (e) {
      console.warn("Failed to load booking catalog:", e);
      this.showMessage("Unable to load services catalog. Please check connection.", "error");
    }
  },

  async fetchBookedSlots() {
    const date = document.getElementById('booking-date')?.value;
    if (!date) return;
    try {
      const url = `/api/appointments/booked-slots?date=${encodeURIComponent(date)}&staff_name=${encodeURIComponent(this.selectedStaff || '')}`;
      const res = await fetch(url);
      const data = await res.json();
      this.bookedSlots = Array.isArray(data.booked_slots) ? data.booked_slots : [];
      this.highlightTimeChips(this.selectedTimeSlot);
    } catch (_) {
      this.bookedSlots = [];
    }
  },

  getDept(cat) {
    const c = (cat || '').trim();
    if (c.startsWith('Male - ') || c === 'Hair' || c === 'Beard') return 'Male';
    if (c.startsWith('Female - ') || c === 'Facial & Spa' || c === 'Treatments') return 'Female';
    if (c === 'Packages') return 'Packages';
    return 'Other';
  },

  filterDept(dept) {
    this.selectedDept = dept;
    this.selectedCategory = 'All';
    ['all', 'Male', 'Female', 'Packages'].forEach(d => {
      const btn = document.getElementById(`dept-pill-${d}`);
      if (btn) {
        btn.className = d === dept
          ? 'px-2.5 py-1 rounded-full font-bold bg-[#0176D3] text-white whitespace-nowrap'
          : 'px-2.5 py-1 rounded-full font-bold bg-white text-[#3E3E3C] border border-[#DDDBDA] whitespace-nowrap';
      }
    });
    this.renderCategories();
    this.renderServices();
  },

  setSearchQuery(q) {
    this.searchQuery = (q || '').trim().toLowerCase();
    this.renderServices();
  },

  renderCategories() {
    const container = document.getElementById('service-category-pills');
    if (!container) return;

    const categories = ['All'];
    this.catalog.services.forEach(s => {
      if (this.selectedDept !== 'all' && this.getDept(s.category) !== this.selectedDept) return;
      const cat = s.category || 'General';
      if (!categories.includes(cat)) categories.push(cat);
    });

    container.innerHTML = categories.map(cat => `
      <button type="button" onclick="BookingPortal.filterCategory('${cat.replace(/'/g, "\\'")}')" class="px-2.5 py-1 rounded-full font-bold whitespace-nowrap transition-all ${cat === this.selectedCategory ? 'bg-[#0176D3] text-white shadow-sm' : 'bg-white text-[#706E6B] border border-[#DDDBDA] hover:bg-[#F3F3F3]'}">
        ${cat.replace(/^(Male|Female)\s*-\s*/, '')}
      </button>
    `).join('');
  },

  filterCategory(cat) {
    this.selectedCategory = cat;
    this.renderCategories();
    this.renderServices();
  },

  renderServices() {
    const grid = document.getElementById('services-grid');
    if (!grid) return;

    const q = this.searchQuery;
    const filtered = this.catalog.services.filter(s => {
      if (this.selectedDept !== 'all' && this.getDept(s.category) !== this.selectedDept) return false;
      if (this.selectedCategory !== 'All' && (s.category || 'General') !== this.selectedCategory) return false;
      if (q) {
        const hay = `${s.name || ''} ${s.category || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      grid.innerHTML = '<div class="p-4 text-center text-xs text-[#706E6B] col-span-full">No services found matching your filter.</div>';
      return;
    }

    const sym = this.catalog.currency_symbol || '₹';
    grid.innerHTML = filtered.map(s => {
      const isSel = this.selectedServices.some(item => item.id === s.id);
      return `
        <div onclick="BookingPortal.toggleService('${String(s.id).replace(/'/g, "\\'")}')" class="selectable-card relative ${isSel ? 'selected' : ''}">
          <div class="flex items-start justify-between gap-1.5">
            <div class="flex items-start gap-1.5">
              <span class="w-4 h-4 rounded flex items-center justify-center text-[10px] font-bold shrink-0 mt-0.5 ${isSel ? 'bg-[#2E844A] text-white' : 'bg-[#F3F3F3] text-[#706E6B] border border-[#DDDBDA]'}">
                ${isSel ? '✓' : '+'}
              </span>
              <h4 class="font-bold text-xs text-[#181818] leading-snug">${s.name}</h4>
            </div>
            <span class="font-mono text-xs font-black text-[#2E844A] shrink-0">${sym}${Number(s.price).toFixed(0)}</span>
          </div>
          <div class="flex items-center gap-2 mt-1 pl-5 text-[10px] text-[#706E6B]">
            <span class="flex items-center gap-0.5"><i data-lucide="clock" class="w-3 h-3 text-[#0176D3]"></i> ${s.duration_mins || 30} mins</span>
            <span>•</span>
            <span class="uppercase font-semibold truncate">${(s.category || 'General').replace(/^(Male|Female)\s*-\s*/, '')}</span>
          </div>
        </div>
      `;
    }).join('');

    if (window.lucide) window.lucide.createIcons();
  },

  toggleService(serviceId) {
    const svc = this.catalog.services.find(s => String(s.id) === String(serviceId));
    if (!svc) return;

    const idx = this.selectedServices.findIndex(s => String(s.id) === String(serviceId));
    if (idx >= 0) {
      this.selectedServices.splice(idx, 1);
    } else {
      this.selectedServices.push(svc);
    }

    this.updateSelectedSummary();
    this.renderServices();
  },

  updateSelectedSummary() {
    const sym = this.catalog.currency_symbol || '₹';
    const label = document.getElementById('service-selected-label');
    const bar = document.getElementById('selected-services-bar');
    const chips = document.getElementById('selected-services-chips');
    const durEl = document.getElementById('selected-total-duration');
    const priceEl = document.getElementById('selected-total-price');

    const totalPrice = this.selectedServices.reduce((acc, s) => acc + Number(s.price || 0), 0);
    const totalMins = this.selectedServices.reduce((acc, s) => acc + Number(s.duration_mins || 30), 0);

    if (label) {
      label.textContent = this.selectedServices.length === 0
        ? '0 Selected'
        : `${this.selectedServices.length} Selected (${sym}${totalPrice.toFixed(0)})`;
    }

    if (bar && chips && durEl && priceEl) {
      if (this.selectedServices.length === 0) {
        bar.classList.add('hidden');
      } else {
        bar.classList.remove('hidden');
        chips.innerHTML = this.selectedServices.map(s => `
          <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-[#C5E8FC] text-[11px] font-bold text-[#181818]">
            <span>${s.name}</span>
            <span class="text-[#2E844A] font-mono">${sym}${Number(s.price).toFixed(0)}</span>
            <button type="button" onclick="event.stopPropagation(); BookingPortal.toggleService('${String(s.id).replace(/'/g, "\\'")}')" class="text-[#706E6B] hover:text-[#EA001E] ml-0.5 font-black">✕</button>
          </span>
        `).join('');
        durEl.textContent = `${totalMins} mins`;
        priceEl.textContent = `${sym}${totalPrice.toFixed(0)}`;
      }
    }
  },

  renderStaff() {
    const grid = document.getElementById('stylist-grid');
    if (!grid) return;

    const list = [{ id: 'ANY', name: 'Any Available Stylist', role: 'Fastest Service' }, ...this.catalog.staff];

    grid.innerHTML = list.map(st => {
      const isSel = this.selectedStaff === st.name;
      const initials = st.name.split(' ').map(w => w[0]).join('').slice(0, 2).toUpperCase();
      return `
        <div onclick="BookingPortal.selectStaff('${st.name.replace(/'/g, "\\'")}')" class="selectable-card text-center p-2.5 ${isSel ? 'selected' : ''}">
          <div class="w-8 h-8 rounded-full ${isSel ? 'bg-[#0176D3]' : 'bg-[#E5E5E5]'} ${isSel ? 'text-white' : 'text-[#181818]'} mx-auto mb-1 flex items-center justify-center font-bold text-xs shadow-sm transition-colors">
            ${initials}
          </div>
          <div class="font-bold text-[11px] text-[#181818] truncate">${st.name}</div>
          <div class="text-[9px] text-[#706E6B] truncate">${st.role || 'Stylist'}</div>
        </div>
      `;
    }).join('');
  },

  selectStaff(staffName) {
    this.selectedStaff = staffName;
    const label = document.getElementById('stylist-selected-label');
    if (label) label.textContent = staffName;
    this.renderStaff();
    this.fetchBookedSlots();
  },

  selectTimeSlot(slot) {
    if (this.bookedSlots.includes(slot) && this.selectedStaff !== 'Any Available Stylist') {
      this.showMessage(`${this.selectedStaff} is already booked at ${slot}. Please pick another slot.`);
      return;
    }
    this.showMessage('');
    this.selectedTimeSlot = slot;
    this.highlightTimeChips(slot);
    this.updateDateTimeLabel();
  },

  highlightTimeChips(selectedSlot) {
    const chips = document.querySelectorAll('.time-slot-chip');
    const checkBooked = this.selectedStaff !== 'Any Available Stylist';
    chips.forEach(chip => {
      const rawText = chip.getAttribute('data-slot') || chip.textContent.replace('Booked', '').trim();
      chip.setAttribute('data-slot', rawText);
      const isBooked = checkBooked && this.bookedSlots.includes(rawText);

      if (isBooked) {
        chip.classList.remove('selected');
        chip.classList.add('opacity-50', 'line-through', 'bg-[#FDF3F2]', 'text-[#EA001E]', 'cursor-not-allowed');
        chip.innerHTML = `${rawText} <span class="block text-[8px] font-bold no-underline">Booked</span>`;
      } else {
        chip.classList.remove('opacity-50', 'line-through', 'bg-[#FDF3F2]', 'text-[#EA001E]', 'cursor-not-allowed');
        chip.textContent = rawText;
        if (rawText === selectedSlot) chip.classList.add('selected');
        else chip.classList.remove('selected');
      }
    });
  },

  updateDateTimeLabel() {
    const dateInput = document.getElementById('booking-date');
    const label = document.getElementById('datetime-selected-label');
    if (label && dateInput) {
      label.textContent = `${dateInput.value || 'Today'} @ ${this.selectedTimeSlot}`;
    }
  },

  formatTime24to12(time24) {
    const [h, m] = time24.split(':');
    let hours = parseInt(h, 10);
    const suffix = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    return `${hours < 10 ? '0' + hours : hours}:${m} ${suffix}`;
  },

  showMessage(text, type = "error") {
    const box = document.getElementById('portal-msg-box');
    if (!box) return;
    if (!text) {
      box.className = "hidden";
      box.textContent = "";
      return;
    }
    box.className = type === "success"
      ? "p-3 rounded-lg text-xs font-semibold bg-[#EBF5EE] text-[#2E844A] border border-[#A3D9B5] flex items-center gap-2 mb-4"
      : "p-3 rounded-lg text-xs font-semibold bg-[#FDF3F2] text-[#EA001E] border border-[#F9C6C4] flex items-center gap-2 mb-4";
    box.innerHTML = `<i data-lucide="${type === 'success' ? 'check-circle' : 'alert-triangle'}" class="w-4 h-4 shrink-0"></i><span>${text}</span>`;
    if (window.lucide) window.lucide.createIcons();
  },

  async submitBooking() {
    const name = (document.getElementById('booking-client-name')?.value || '').trim();
    const phone = (document.getElementById('booking-client-phone')?.value || '').trim();
    const date = document.getElementById('booking-date')?.value;
    const time = this.selectedTimeSlot;
    const notes = (document.getElementById('booking-notes')?.value || '').trim();

    if (this.selectedServices.length === 0) {
      this.showMessage("Please select at least one salon service or treatment.");
      return;
    }
    if (!name) {
      this.showMessage("Please provide your full client name.");
      document.getElementById('booking-client-name')?.focus();
      return;
    }
    const cleanPhone = phone.replace(/\D/g, '');
    if (!cleanPhone || cleanPhone.length < 10) {
      this.showMessage("Please provide a valid 10-digit mobile number.");
      document.getElementById('booking-client-phone')?.focus();
      return;
    }
    if (!date) {
      this.showMessage("Please select your appointment date.");
      return;
    }

    const totalPrice = this.selectedServices.reduce((acc, s) => acc + Number(s.price || 0), 0);
    const totalDuration = this.selectedServices.reduce((acc, s) => acc + Number(s.duration_mins || 30), 0);
    const serviceNames = this.selectedServices.map(s => s.name);

    const btn = document.getElementById('btn-submit-booking');
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `<span class="ui-loading-spinner ui-loading-spinner-sm" aria-hidden="true"></span><span>Confirming &amp; Syncing...</span>`;
      if (window.lucide) window.lucide.createIcons();
    }

    try {
      const res = await fetch('/api/appointments/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_name: name,
          customer_phone: cleanPhone,
          service_name: serviceNames.join(', '),
          services: serviceNames,
          total_price: totalPrice,
          total_duration_mins: totalDuration,
          staff_name: this.selectedStaff || 'Any Available Stylist',
          appointment_date: date,
          appointment_time: time,
          notes: notes
        })
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Failed to confirm booking");

      this.showConfirmation(data.appointment);
    } catch (e) {
      this.showMessage(e.message, "error");
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = `<i data-lucide="check-circle" class="w-4 h-4"></i><span>Confirm Appointment Booking</span>`;
        if (window.lucide) window.lucide.createIcons();
      }
    }
  },

  showConfirmation(apt) {
    this.showMessage("");
    document.getElementById('pane-booking')?.classList.add('hidden');
    document.getElementById('pane-confirmed')?.classList.remove('hidden');

    document.getElementById('step-indicator-1')?.classList.remove('active');
    document.getElementById('step-indicator-1')?.classList.add('completed');
    document.getElementById('step-line-1')?.classList.add('active');
    document.getElementById('step-indicator-2')?.classList.add('active');

    document.getElementById('ticket-id').textContent = apt.id;
    document.getElementById('ticket-client').textContent = apt.customer_name;
    document.getElementById('ticket-phone').textContent = apt.customer_phone;
    document.getElementById('ticket-service').textContent = apt.service_name;
    document.getElementById('ticket-stylist').textContent = apt.staff_name;
    document.getElementById('ticket-date').textContent = apt.appointment_date;
    document.getElementById('ticket-time').textContent = apt.appointment_time;

    const waBtn = document.getElementById('ticket-whatsapp-btn');
    if (waBtn) {
      const sym = this.catalog.currency_symbol || '₹';
      const priceText = apt.total_price ? ` (${sym}${Number(apt.total_price).toFixed(0)})` : '';
      const msg = `*TAYP EE Appointment Confirmed*%0A` +
        `Ref: *${apt.id}*%0A` +
        `Client: ${apt.customer_name}%0A` +
        `Services: ${apt.service_name}${priceText}%0A` +
        `Stylist: ${apt.staff_name}%0A` +
        `Date & Time: ${apt.appointment_date} at ${apt.appointment_time}`;
      waBtn.href = `https://wa.me/?text=${msg}`;
    }

    if (window.lucide) window.lucide.createIcons();
    this.triggerConfetti();
  },

  async lookupBookings() {
    const phone = (document.getElementById('lookup-phone-input')?.value || '').replace(/\D/g, '');
    const box = document.getElementById('lookup-results');
    if (phone.length < 10) {
      this.showMessage("Please enter a valid 10-digit mobile number.");
      return;
    }
    this.showMessage('');
    try {
      const res = await fetch(`/api/appointments/lookup?phone=${encodeURIComponent(phone)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Lookup failed');
      const list = data.appointments || [];
      if (list.length === 0) {
        box.innerHTML = `<div class="p-6 text-center text-xs text-[#706E6B] bg-[#F8F9FA] rounded-lg border border-[#DDDBDA]">No appointments found for <strong>${phone}</strong>.</div>`;
        return;
      }
      box.innerHTML = list.map(a => {
        const canCancel = a.status !== 'Cancelled' && a.status !== 'Completed';
        const statusCls = a.status === 'Confirmed'
          ? 'bg-[#EBF5EE] text-[#2E844A]'
          : a.status === 'Cancelled'
            ? 'bg-[#FDF3F2] text-[#EA001E]'
            : 'bg-[#F3F3F3] text-[#706E6B]';
        return `
          <div class="p-3 rounded-lg bg-white border border-[#DDDBDA] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div>
              <div class="flex items-center gap-2">
                <span class="font-mono font-bold text-[#0176D3]">${a.id}</span>
                <span class="px-2 py-0.5 rounded text-[10px] font-bold ${statusCls}">${a.status}</span>
              </div>
              <div class="font-bold text-[#181818] mt-1">${a.service_name}</div>
              <div class="text-[11px] text-[#706E6B]">${a.appointment_date} @ ${a.appointment_time} • ${a.staff_name}</div>
            </div>
            ${canCancel ? `<button type="button" onclick="BookingPortal.cancelLookupBooking('${a.id}', '${phone}')" class="px-3 py-1.5 rounded bg-[#FDF3F2] hover:bg-[#EA001E] text-[#EA001E] hover:text-white border border-[#FAC7C3] font-bold text-[11px] transition-all self-start sm:self-auto">Cancel</button>` : ''}
          </div>
        `;
      }).join('');
    } catch (e) {
      this.showMessage(e.message);
    }
  },

  async cancelLookupBooking(aptId, phone) {
    if (!confirm(`Cancel appointment ${aptId}?`)) return;
    try {
      const res = await fetch('/api/appointments/cancel-public', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: aptId, phone })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Failed to cancel');
      this.showMessage(`Appointment ${aptId} cancelled.`, 'success');
      await this.lookupBookings();
      await this.fetchBookedSlots();
    } catch (e) {
      this.showMessage(e.message);
    }
  },

  triggerConfetti() {
    const container = document.getElementById('confetti-container');
    if (!container) return;
    container.innerHTML = '';

    const colors = ['#0176D3', '#2E844A', '#FE9339', '#8E44AD', '#EA001E', '#F9E154'];
    for (let i = 0; i < 45; i++) {
      const piece = document.createElement('div');
      piece.className = 'confetti-piece';
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.backgroundColor = colors[Math.floor(Math.random() * colors.length)];
      piece.style.animationDelay = `${Math.random() * 0.8}s`;
      piece.style.animationDuration = `${2.2 + Math.random() * 1.5}s`;
      piece.style.transform = `scale(${0.6 + Math.random() * 0.8})`;
      container.appendChild(piece);
    }
    setTimeout(() => { container.innerHTML = ''; }, 4500);
  },

  resetForNewBooking() {
    this.selectedServices = [];
    this.updateSelectedSummary();
    this.renderServices();

    document.getElementById('pane-confirmed')?.classList.add('hidden');
    document.getElementById('pane-booking')?.classList.remove('hidden');

    document.getElementById('step-indicator-1')?.classList.add('active');
    document.getElementById('step-indicator-1')?.classList.remove('completed');
    document.getElementById('step-line-1')?.classList.remove('active');
    document.getElementById('step-indicator-2')?.classList.remove('active');

    document.getElementById('booking-client-name').value = '';
    document.getElementById('booking-client-phone').value = '';
    document.getElementById('booking-notes').value = '';

    const btn = document.getElementById('btn-submit-booking');
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = `<i data-lucide="check-circle" class="w-4 h-4"></i><span>Confirm Appointment Booking</span>`;
    }
    this.fetchBookedSlots();
    if (window.lucide) window.lucide.createIcons();
    document.getElementById('booking-client-name')?.focus();
  }
};

document.addEventListener('DOMContentLoaded', () => {
  BookingPortal.init();
});
