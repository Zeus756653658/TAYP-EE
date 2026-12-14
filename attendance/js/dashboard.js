(() => {
  const Attendance = window.Attendance;
  const page = Attendance.init({
    page: "dashboard",
    title: "Attendance Dashboard",
    subtitle: "Today's workforce overview and attendance activity"
  });

  function render(data) {
    const summary = data.summary;
    const cards = [
      ["Total Active Employees", summary.total_active_employees, "users-round"],
      ["Present Today", summary.present_today, "circle-check"],
      ["Absent Today", summary.absent_today, "circle-x"],
      ["Half-Day Today", summary.half_day_today, "clock-3"],
      ["On Leave", summary.on_leave, "calendar-off"],
      ["Attendance", `${summary.attendance_percentage}%`, "chart-no-axes-column-increasing"]
    ];
    const trend = data.monthly_trend.length
      ? `<div class="att-trend">${data.monthly_trend.map(item => `
          <div class="att-trend-row">
            <span>${Attendance.escapeHtml(item.label)}</span>
            <span class="att-trend-track"><span class="att-trend-fill" style="display:block;width:${Math.min(100, Math.max(0, item.attendance_percentage))}%"></span></span>
            <span class="att-trend-value">${item.attendance_percentage}%</span>
          </div>`).join("")}</div>`
      : Attendance.empty("No trend data", "Attendance data will appear here as records are created.");
    const attendanceRows = data.today_attendance.length
      ? `<div class="att-table-wrap"><table class="att-table"><thead><tr><th>Employee</th><th>Status</th><th>Check-in</th><th>Check-out</th><th>Hours</th></tr></thead><tbody>
          ${data.today_attendance.map(item => `<tr>
            <td><span class="att-name">${Attendance.escapeHtml(item.staff_name_snapshot)}</span><br><span class="att-muted">${Attendance.escapeHtml(item.staff_id)}</span></td>
            <td>${Attendance.statusBadge(item.status)}</td><td>${Attendance.escapeHtml(item.check_in || "—")}</td>
            <td>${Attendance.escapeHtml(item.check_out || "—")}</td><td>${Attendance.escapeHtml(item.working_hours.label)}</td>
          </tr>`).join("")}</tbody></table></div>`
      : Attendance.empty("Nothing marked yet", "No attendance has been recorded for today.", '<a class="att-button primary" href="/attendance/mark.html">Mark attendance</a>');
    const employeeRows = data.employee_summary.length
      ? `<div class="att-table-wrap"><table class="att-table"><thead><tr><th>Employee</th><th>Present</th><th>Absent</th><th>Half-day</th><th>Leave</th><th>Attendance</th></tr></thead><tbody>
          ${data.employee_summary.map(item => `<tr>
            <td><span class="att-name">${Attendance.escapeHtml(item.staff_name)}</span><br><span class="att-muted">${Attendance.escapeHtml(item.staff_id)}${item.active ? "" : " · Inactive"}</span></td>
            <td>${item.present_days}</td><td>${item.absent_days}</td><td>${item.half_days}</td><td>${item.leave_days}</td><td>${item.attendance_percentage}%</td>
          </tr>`).join("")}</tbody></table></div>`
      : Attendance.empty("No employees found", "Add staff in the existing POS staff directory first.");
    const auditRows = data.recent_modifications.length
      ? `<div class="att-table-wrap"><table class="att-table"><thead><tr><th>Time</th><th>Employee</th><th>Change</th><th>Admin</th><th>Reason</th></tr></thead><tbody>
          ${data.recent_modifications.map(item => `<tr>
            <td>${Attendance.escapeHtml(item.timestamp)}</td>
            <td><span class="att-name">${Attendance.escapeHtml(item.staff_name_snapshot)}</span><br><span class="att-muted">${Attendance.escapeHtml(item.staff_id)}</span></td>
            <td>${Attendance.escapeHtml(item.previous_status || "New")} → ${Attendance.escapeHtml(item.new_status)}</td>
            <td>${Attendance.escapeHtml(item.admin_identity)}</td><td>${Attendance.escapeHtml(item.reason)}</td>
          </tr>`).join("")}</tbody></table></div>`
      : Attendance.empty("No modifications yet", "Admin changes will be recorded here.");

    page.innerHTML = `
      ${Attendance.renderMigrationNotice(data.legacy_migration)}
      <section class="att-page-heading">
        <div><h2>Attendance overview</h2><p>${Attendance.formatDate(data.date)} · Manual attendance records only</p></div>
        <div class="att-heading-actions"><a class="att-button primary" href="/attendance/mark.html"><i data-lucide="user-check"></i>Quick Mark Attendance</a></div>
      </section>
      <section class="att-kpi-grid" aria-label="Attendance summary">
        ${cards.map(([label, value, icon]) => `<article class="att-card att-kpi">
          <div class="att-kpi-label"><span>${label}</span><i data-lucide="${icon}"></i></div>
          <div class="att-kpi-value">${Attendance.escapeHtml(value)}</div>
          <div class="att-kpi-foot">${label === "Attendance" ? `${summary.eligible_today} eligible employees today` : "For today's attendance"}</div>
        </article>`).join("")}
      </section>
      <section class="att-dashboard-grid">
        <article class="att-card"><div class="att-card-head"><div><h3>Today's attendance</h3><p>Recorded staff and working-time details</p></div><a class="att-small-button" href="/attendance/records.html">View records</a></div><div class="att-card-body">${attendanceRows}</div></article>
        <article class="att-card"><div class="att-card-head"><div><h3>Monthly attendance trend</h3><p>Past six months, future days excluded</p></div></div><div class="att-card-body">${trend}</div></article>
      </section>
      <section class="att-card" style="margin-bottom:15px"><div class="att-card-head"><div><h3>Employee attendance summary</h3><p>Current month through today</p></div></div><div class="att-card-body">${employeeRows}</div></section>
      <section class="att-card"><div class="att-card-head"><div><h3>Recent attendance modifications</h3><p>Append-only change history</p></div></div><div class="att-card-body">${auditRows}</div></section>
    `;
    if (window.lucide) window.lucide.createIcons();
  }

  async function load() {
    page.innerHTML = Attendance.loading();
    try {
      render(await Attendance.api("/api/attendance/dashboard"));
    } catch (error) {
      page.innerHTML = Attendance.empty("Attendance data unavailable", Attendance.escapeHtml(error.message), '<button class="att-button" id="att-retry">Try again</button>');
      document.getElementById("att-retry")?.addEventListener("click", load);
      Attendance.showError(error);
    }
  }

  load();
})();
