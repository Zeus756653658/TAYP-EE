(() => {
  const Attendance = window.Attendance;
  const page = Attendance.init({
    page: "records",
    title: "Attendance Records",
    subtitle: "Search and review current and historical attendance"
  });
  let pageNumber = 1;
  let selectedMonth = "";
  let selectedDay = "";
  let latestData = null;

  function renderCalendar(calendar) {
    if (!selectedMonth) return "";
    const [year, month] = selectedMonth.split("-").map(Number);
    const first = new Date(year, month - 1, 1);
    const daysInMonth = new Date(year, month, 0).getDate();
    const counts = new Map(calendar.map(item => [item.date, item.count]));
    const cells = [];
    for (let i = 0; i < first.getDay(); i++) cells.push('<span class="att-calendar-day outside" aria-hidden="true"></span>');
    for (let day = 1; day <= daysInMonth; day++) {
      const dateText = `${selectedMonth}-${String(day).padStart(2, "0")}`;
      const count = counts.get(dateText) || 0;
      cells.push(`<button type="button" class="att-calendar-day${selectedDay === dateText ? " selected" : ""}" data-calendar-date="${dateText}">
        <span class="day-number">${day}</span>${count ? `<span class="day-count">${count} record${count === 1 ? "" : "s"}</span>` : ""}
      </button>`);
    }
    while (cells.length % 7) cells.push('<span class="att-calendar-day outside" aria-hidden="true"></span>');
    return `<div class="att-calendar">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(day => `<span class="att-calendar-head">${day}</span>`).join("")}${cells.join("")}</div>`;
  }

  function row(record) {
    return `<tr>
      <td>${Attendance.formatDate(record.date)}</td>
      <td>${Attendance.escapeHtml(record.staff_id)}</td>
      <td><span class="att-name">${Attendance.escapeHtml(record.staff_name)}</span>${record.active ? "" : '<br><span class="att-muted">Inactive / historical</span>'}</td>
      <td>${Attendance.statusBadge(record.status)}</td>
      <td>${Attendance.escapeHtml(record.check_in || "—")}</td>
      <td>${Attendance.escapeHtml(record.check_out || "—")}</td>
      <td>${Attendance.escapeHtml(record.working_hours.label)}</td>
      <td>${Attendance.escapeHtml(record.marked_by || "—")}</td>
      <td><div class="att-inline-actions"><button class="att-small-button" data-view-id="${Attendance.escapeHtml(record.id)}">Details</button><button class="att-small-button" data-edit-id="${Attendance.escapeHtml(record.id)}">Edit</button></div></td>
    </tr>`;
  }

  function render(data) {
    latestData = data;
    const employeeOptions = (data.employees || []).map(employee =>
      `<option value="${Attendance.escapeHtml(employee.staff_id)}">${Attendance.escapeHtml(employee.staff_name)} · ${Attendance.escapeHtml(employee.staff_id)}${employee.active ? "" : " · Inactive"}</option>`
    ).join("");
    const totalPages = Math.max(1, Math.ceil(data.total / data.page_size));
    page.innerHTML = `
      ${Attendance.renderMigrationNotice(data.legacy_migration)}
      <section class="att-page-heading"><div><h2>Attendance history</h2><p>Historical records retain employee ID and name snapshots, including inactive or deleted staff.</p></div><a class="att-button primary" href="/attendance/mark.html"><i data-lucide="user-check"></i>Mark attendance</a></section>
      <section class="att-card" style="margin-bottom:14px">
        <div class="att-card-head"><div><h3>Monthly calendar</h3><p>Select a day to filter records</p></div>
          <div class="att-toolbar" style="padding:0;border:0;margin:0;background:transparent">
            <button class="att-small-button" id="att-prev-month" aria-label="Previous month">Previous</button>
            <input class="att-input" id="att-record-month" type="month" value="${Attendance.escapeHtml(selectedMonth)}" style="width:145px">
            <button class="att-small-button" id="att-next-month" aria-label="Next month">Next</button>
          </div>
        </div>
        ${renderCalendar(data.calendar)}
      </section>
      <section class="att-toolbar" aria-label="Filter attendance records">
        <div class="att-field"><label for="att-record-start">From date</label><input class="att-input" type="date" id="att-record-start" value="${Attendance.escapeHtml(document.getElementById("att-record-start")?.value || "")}"></div>
        <div class="att-field"><label for="att-record-end">To date</label><input class="att-input" type="date" id="att-record-end" value="${Attendance.escapeHtml(document.getElementById("att-record-end")?.value || "")}"></div>
        <div class="att-field"><label for="att-record-employee">Employee</label><select class="att-select" id="att-record-employee"><option value="">All employees</option>${employeeOptions}</select></div>
        <div class="att-field"><label for="att-record-status">Status</label><select class="att-select" id="att-record-status"><option value="">All statuses</option>${["Present", "Absent", "Half-Day", "Leave"].map(status => `<option>${status}</option>`).join("")}</select></div>
        <div class="att-field"><label for="att-record-search">Search name / ID</label><input class="att-input" id="att-record-search" type="search" placeholder="Search employee"></div>
        <button class="att-button primary" id="att-apply-filter">Apply filters</button>
      </section>
      <section class="att-card"><div class="att-card-head"><div><h3>Daily attendance records</h3><p>${data.total} matching record(s)</p></div></div>
        <div class="att-table-wrap"><table class="att-table">
          <thead><tr><th>Date</th><th>Employee ID</th><th>Employee Name</th><th>Status</th><th>Check-in</th><th>Check-out</th><th>Working Hours</th><th>Marked By</th><th>Actions</th></tr></thead>
          <tbody>${data.items.length ? data.items.map(row).join("") : `<tr><td colspan="9">${Attendance.empty("No attendance records", "Try changing the date range or filters.")}</td></tr>`}</tbody>
        </table></div>
        <div class="att-card-body"><div class="att-pagination"><span>Page ${data.page} of ${totalPages}</span><div class="att-pagination-actions"><button class="att-small-button" id="att-page-prev"${data.page <= 1 ? " disabled" : ""}>Previous</button><button class="att-small-button" id="att-page-next"${data.page >= totalPages ? " disabled" : ""}>Next</button></div></div></div>
      </section>
    `;
    document.getElementById("att-record-month").addEventListener("change", event => {
      selectedMonth = event.target.value;
      document.getElementById("att-record-start").value = "";
      document.getElementById("att-record-end").value = "";
      selectedDay = "";
      pageNumber = 1;
      load();
    });
    document.getElementById("att-prev-month").addEventListener("click", () => shiftMonth(-1));
    document.getElementById("att-next-month").addEventListener("click", () => shiftMonth(1));
    document.getElementById("att-apply-filter").addEventListener("click", () => { pageNumber = 1; load(); });
    document.getElementById("att-page-prev").addEventListener("click", () => { pageNumber--; load(); });
    document.getElementById("att-page-next").addEventListener("click", () => { pageNumber++; load(); });
    page.querySelectorAll("[data-calendar-date]").forEach(button => button.addEventListener("click", () => {
      selectedDay = button.dataset.calendarDate;
      document.getElementById("att-record-start").value = button.dataset.calendarDate;
      document.getElementById("att-record-end").value = button.dataset.calendarDate;
      pageNumber = 1;
      load();
    }));
    page.querySelectorAll("[data-view-id]").forEach(button => button.addEventListener("click", () => showDetails(button.dataset.viewId)));
    page.querySelectorAll("[data-edit-id]").forEach(button => button.addEventListener("click", () => editRecord(button.dataset.editId)));
    if (window.lucide) window.lucide.createIcons();
  }

  function shiftMonth(amount) {
    const [year, month] = selectedMonth.split("-").map(Number);
    const shifted = new Date(year, month - 1 + amount, 1);
    selectedMonth = `${shifted.getFullYear()}-${String(shifted.getMonth() + 1).padStart(2, "0")}`;
    document.getElementById("att-record-start").value = "";
    document.getElementById("att-record-end").value = "";
    selectedDay = "";
    pageNumber = 1;
    load();
  }

  function makeQuery() {
    const query = new URLSearchParams({ page: String(pageNumber), page_size: "50" });
    const start = document.getElementById("att-record-start")?.value || "";
    const end = document.getElementById("att-record-end")?.value || "";
    if (start) query.set("start_date", start);
    if (end) query.set("end_date", end);
    if (!start && !end && selectedMonth) query.set("month", selectedMonth);
    const employee = document.getElementById("att-record-employee")?.value || "";
    const status = document.getElementById("att-record-status")?.value || "";
    const search = document.getElementById("att-record-search")?.value || "";
    if (employee) query.set("staff_id", employee);
    if (status) query.set("status", status);
    if (search) query.set("search", search);
    return query;
  }

  async function load() {
    try {
      const query = makeQuery();
      const data = await Attendance.api(`/api/attendance/records?${query}`);
      const values = {
        start: document.getElementById("att-record-start")?.value || "",
        end: document.getElementById("att-record-end")?.value || "",
        employee: document.getElementById("att-record-employee")?.value || "",
        status: document.getElementById("att-record-status")?.value || "",
        search: document.getElementById("att-record-search")?.value || ""
      };
      selectedDay = values.start && values.start === values.end ? values.start : "";
      render(data);
      document.getElementById("att-record-start").value = values.start;
      document.getElementById("att-record-end").value = values.end;
      document.getElementById("att-record-employee").value = values.employee;
      document.getElementById("att-record-status").value = values.status;
      document.getElementById("att-record-search").value = values.search;
    } catch (error) {
      page.innerHTML = Attendance.empty("Could not load records", Attendance.escapeHtml(error.message), '<button class="att-button" id="att-retry">Try again</button>');
      document.getElementById("att-retry")?.addEventListener("click", load);
      Attendance.showError(error);
    }
  }

  function showDetails(id) {
    const record = latestData?.items.find(item => item.id === id);
    if (!record) return;
    const content = `<dl class="att-detail-list">
      <dt>Employee</dt><dd>${Attendance.escapeHtml(record.staff_name)} · ${Attendance.escapeHtml(record.staff_id)}</dd>
      <dt>Date &amp; status</dt><dd>${Attendance.formatDate(record.date)} · ${Attendance.escapeHtml(record.status)}</dd>
      <dt>Check-in / Check-out</dt><dd>${Attendance.escapeHtml(record.check_in || "—")} / ${Attendance.escapeHtml(record.check_out || "—")}</dd>
      <dt>Working hours</dt><dd>${Attendance.escapeHtml(record.working_hours.label)}</dd>
      <dt>Marked by</dt><dd>${Attendance.escapeHtml(record.marked_by || "—")}</dd>
      <dt>Created / Updated</dt><dd>${Attendance.escapeHtml(record.created_at || "—")} / ${Attendance.escapeHtml(record.updated_at || "—")}</dd>
      <dt>Remarks</dt><dd>${Attendance.escapeHtml(record.remarks || "—")}</dd>
    </dl>`;
    Attendance.dialog("Attendance details", content, "Close");
  }

  async function editRecord(id) {
    const record = latestData?.items.find(item => item.id === id);
    if (!record) return;
    const options = ["Present", "Absent", "Half-Day", "Leave"].map(status =>
      `<option value="${status}"${record.status === status ? " selected" : ""}>${status}</option>`
    ).join("");
    const result = await Attendance.formDialog("Edit attendance", `
      <div class="att-form-grid">
        <div class="att-field"><label>Employee</label><input class="att-input" value="${Attendance.escapeHtml(record.staff_name)} · ${Attendance.escapeHtml(record.staff_id)}" disabled></div>
        <div class="att-field"><label for="edit-date">Date</label><input class="att-input" id="edit-date" name="date" type="date" value="${Attendance.escapeHtml(record.date)}" required></div>
        <div class="att-field"><label for="edit-status">Status</label><select class="att-select" id="edit-status" name="status">${options}</select></div>
        <div class="att-field"><label for="edit-checkin">Check-in</label><input class="att-input" id="edit-checkin" name="check_in" type="time" value="${Attendance.escapeHtml(record.check_in || "")}"></div>
        <div class="att-field"><label for="edit-checkout">Check-out</label><input class="att-input" id="edit-checkout" name="check_out" type="time" value="${Attendance.escapeHtml(record.check_out || "")}"></div>
        <div class="att-field wide"><label for="edit-remarks">Remarks</label><textarea class="att-textarea" id="edit-remarks" name="remarks" maxlength="1000">${Attendance.escapeHtml(record.remarks || "")}</textarea></div>
        <div class="att-field wide"><label for="edit-reason">Reason for modification (required)</label><textarea class="att-textarea" id="edit-reason" name="reason" minlength="1" maxlength="500" required></textarea></div>
      </div>
    `);
    if (!result) return;
    const reason = String(result.reason || "").trim();
    if (!reason) return Attendance.toast("An audit reason is required.", true);
    try {
      await Attendance.api(`/api/attendance/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify({
          date: result.date,
          status: result.status,
          check_in: result.check_in || null,
          check_out: result.check_out || null,
          remarks: result.remarks || "",
          reason
        })
      });
      Attendance.toast("Attendance record updated.");
      await load();
    } catch (error) {
      Attendance.showError(error);
    }
  }

  async function init() {
    page.innerHTML = Attendance.loading();
    try {
      const staffData = await Attendance.api("/api/attendance/staff");
      const today = staffData.today;
      selectedMonth = today.slice(0, 7);
      page.innerHTML = `<div class="att-toolbar"><div class="att-field"><label for="att-record-month-initial">Month</label><input class="att-input" id="att-record-month-initial" type="month" value="${selectedMonth}"></div></div>`;
      await load();
    } catch (error) {
      page.innerHTML = Attendance.empty("Could not load attendance records", Attendance.escapeHtml(error.message));
      Attendance.showError(error);
    }
  }

  init();
})();
