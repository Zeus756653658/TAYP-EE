(() => {
  const Attendance = window.Attendance;
  const page = Attendance.init({
    page: "reports",
    title: "Attendance Reports",
    subtitle: "Daily, weekly, monthly and custom attendance calculations"
  });
  let report = null;
  let employeeOptions = [];

  function queryParams(format = "") {
    const period = document.getElementById("att-report-period").value;
    const query = new URLSearchParams({ period });
    if (format) query.set("format", format);
    const date = document.getElementById("att-report-date").value;
    if (date) query.set("date", date);
    const start = document.getElementById("att-report-start").value;
    const end = document.getElementById("att-report-end").value;
    if (period === "custom") {
      if (start) query.set("start_date", start);
      if (end) query.set("end_date", end);
    }
    const staffId = document.getElementById("att-report-employee").value;
    if (staffId) query.set("staff_id", staffId);
    return query;
  }

  function readFilters() {
    return {
      period: document.getElementById("att-report-period").value,
      date: document.getElementById("att-report-date").value,
      start_date: document.getElementById("att-report-start").value,
      end_date: document.getElementById("att-report-end").value,
      staff_id: document.getElementById("att-report-employee").value
    };
  }

  function render(data, filters) {
    report = data;
    const summary = data.summary;
    const employeeChoices = (data.employee_options || employeeOptions).map(item =>
      `<option value="${Attendance.escapeHtml(item.staff_id)}">${Attendance.escapeHtml(item.staff_name)} · ${Attendance.escapeHtml(item.staff_id)}${item.active ? "" : " · Inactive"}</option>`
    ).join("");
    const employeeRows = data.employees.length
      ? `<div class="att-table-wrap"><table class="att-table"><thead><tr>
          <th>Employee ID</th><th>Employee Name</th><th>Present Days</th><th>Absent Days</th><th>Half-days</th><th>Leave Days</th><th>Eligible Days</th><th>Attendance</th><th>Working Hours</th>
        </tr></thead><tbody>${data.employees.map(item => `<tr>
          <td>${Attendance.escapeHtml(item.staff_id)}</td><td class="att-name">${Attendance.escapeHtml(item.staff_name)}${item.active ? "" : '<br><span class="att-muted">Inactive / historical</span>'}</td>
          <td>${item.present_days}</td><td>${item.absent_days}</td><td>${item.half_days}</td><td>${item.leave_days}</td>
          <td>${item.eligible_working_days}</td><td>${item.attendance_percentage}%</td><td>${item.working_hours}</td>
        </tr>`).join("")}</tbody></table></div>`
      : Attendance.empty("No attendance data", "No records fall within the selected period.");
    const incompleteRows = data.incomplete_checkouts.length
      ? `<div class="att-table-wrap"><table class="att-table"><thead><tr><th>Date</th><th>Employee</th><th>Status</th><th>Check-in</th><th>Check-out</th></tr></thead><tbody>
        ${data.incomplete_checkouts.map(item => `<tr><td>${Attendance.formatDate(item.date)}</td><td>${Attendance.escapeHtml(item.staff_name)} · ${Attendance.escapeHtml(item.staff_id)}</td><td>${Attendance.statusBadge(item.status)}</td><td>${Attendance.escapeHtml(item.check_in || "—")}</td><td>${Attendance.escapeHtml(item.check_out || "—")}</td></tr>`).join("")}
      </tbody></table></div>`
      : Attendance.empty("No incomplete times", "All worked records in this range have both check-in and check-out times.");
    const cards = [
      ["Present days", summary.present_days],
      ["Absent days", summary.absent_days],
      ["Half-days", summary.half_days],
      ["Leave days", summary.leave_days],
      ["Attendance", `${summary.attendance_percentage}%`],
      ["Working hours", summary.total_working_hours]
    ];
    page.innerHTML = `
      ${Attendance.renderMigrationNotice(data.legacy_migration)}
      <section class="att-page-heading"><div><h2>Attendance reports</h2><p>${Attendance.formatDate(data.start_date)} – ${Attendance.formatDate(data.end_date)}</p></div>
        <div class="att-heading-actions">
          <button class="att-button" data-export="pdf"><i data-lucide="file-text"></i>PDF</button>
          <button class="att-button" data-export="xlsx"><i data-lucide="sheet"></i>Excel</button>
          <button class="att-button" data-export="csv"><i data-lucide="download"></i>CSV</button>
        </div>
      </section>
      <section class="att-toolbar">
        <div class="att-field"><label for="att-report-period">Report period</label><select class="att-select" id="att-report-period">
          <option value="daily"${filters.period === "daily" ? " selected" : ""}>Daily</option>
          <option value="weekly"${filters.period === "weekly" ? " selected" : ""}>Weekly</option>
          <option value="monthly"${filters.period === "monthly" ? " selected" : ""}>Monthly</option>
          <option value="custom"${filters.period === "custom" ? " selected" : ""}>Custom date range</option>
        </select></div>
        <div class="att-field"><label for="att-report-date">Reference date</label><input class="att-input" id="att-report-date" type="date" value="${Attendance.escapeHtml(filters.date)}"></div>
        <div class="att-field custom-range"><label for="att-report-start">Start date</label><input class="att-input" id="att-report-start" type="date" value="${Attendance.escapeHtml(filters.start_date)}"></div>
        <div class="att-field custom-range"><label for="att-report-end">End date</label><input class="att-input" id="att-report-end" type="date" value="${Attendance.escapeHtml(filters.end_date)}"></div>
        <div class="att-field"><label for="att-report-employee">Employee</label><select class="att-select" id="att-report-employee"><option value="">All employees</option>${employeeChoices}</select></div>
        <button class="att-button primary" id="att-run-report">Run report</button>
      </section>
      <div class="att-notice">${Attendance.escapeHtml(data.calculation_note)}</div>
      <section class="att-kpi-grid">${cards.map(([label, value]) => `<article class="att-card att-kpi"><div class="att-kpi-label">${label}</div><div class="att-kpi-value">${Attendance.escapeHtml(value)}</div><div class="att-kpi-foot">Selected reporting period</div></article>`).join("")}</section>
      <section class="att-card" style="margin-bottom:15px"><div class="att-card-head"><div><h3>Employee-wise attendance</h3><p>Leave is excluded from eligible working days</p></div></div><div class="att-card-body">${employeeRows}</div></section>
      <section class="att-dashboard-grid equal">
        <article class="att-card"><div class="att-card-head"><div><h3>Incomplete check-out report</h3><p>Missing or invalid same-day times</p></div></div><div class="att-card-body">${incompleteRows}</div></article>
        <article class="att-card"><div class="att-card-head"><div><h3>Late arrival report</h3><p>Only enabled when a business shift start is configured</p></div></div><div class="att-card-body">${Attendance.empty("Not configured", Attendance.escapeHtml(data.late_arrivals.message))}</div></article>
      </section>
    `;
    document.getElementById("att-report-employee").value = filters.staff_id || "";
    document.getElementById("att-report-period").addEventListener("change", toggleCustom);
    document.getElementById("att-run-report").addEventListener("click", load);
    page.querySelectorAll("[data-export]").forEach(button => button.addEventListener("click", () => exportReport(button.dataset.export)));
    toggleCustom();
    if (window.lucide) window.lucide.createIcons();
  }

  function toggleCustom() {
    const isCustom = document.getElementById("att-report-period").value === "custom";
    document.querySelectorAll(".custom-range").forEach(field => { field.style.display = isCustom ? "grid" : "none"; });
    document.getElementById("att-report-date").closest(".att-field").style.display = isCustom ? "none" : "grid";
  }

  async function load() {
    try {
      const filters = readFilters();
      const data = await Attendance.api(`/api/attendance/reports?${queryParams()}`);
      render(data, filters);
    } catch (error) {
      Attendance.showError(error);
    }
  }

  async function exportReport(format) {
    if (!report) return;
    const query = queryParams(format);
    const period = document.getElementById("att-report-period").value;
    const extension = format === "xlsx" ? "xlsx" : format;
    try {
      await Attendance.download(`/api/attendance/export?${query}`, `tayp-ee-attendance-${period}.${extension}`);
      Attendance.toast(`${format.toUpperCase()} report downloaded.`);
    } catch (error) {
      Attendance.showError(error);
    }
  }

  async function init() {
    page.innerHTML = Attendance.loading();
    try {
      const staffData = await Attendance.api("/api/attendance/staff");
      const today = staffData.today;
      employeeOptions = staffData.staff.map(item => ({
        staff_id: item.id,
        staff_name: item.name,
        active: item.active
      }));
      const initial = await Attendance.api(`/api/attendance/reports?period=monthly&date=${today}`);
      render(initial, {
        period: "monthly",
        date: today,
        start_date: initial.start_date,
        end_date: initial.end_date,
        staff_id: ""
      });
    } catch (error) {
      page.innerHTML = Attendance.empty("Could not load reports", Attendance.escapeHtml(error.message));
      Attendance.showError(error);
    }
  }

  init();
})();
