(() => {
  const Attendance = window.Attendance;
  const page = Attendance.init({
    page: "mark",
    title: "Manual Attendance",
    subtitle: "Record or correct attendance using the existing staff directory"
  });
  const statusOptions = ["Present", "Absent", "Half-Day", "Leave"];
  let currentDate = "";
  let staffList = [];

  function renderRows(items) {
    const search = (document.getElementById("att-employee-search").value || "").trim().toLowerCase();
    const filtered = items.filter(item => `${item.name} ${item.id}`.toLowerCase().includes(search));
    const tbody = document.getElementById("att-mark-rows");
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="7">${Attendance.empty("No employees to show", "Try another search or add staff in the POS staff directory.")}</td></tr>`;
      return;
    }
    tbody.innerHTML = filtered.map(item => {
      const record = item.record || {};
      const options = [`<option value="">Not marked</option>`].concat(statusOptions.map(status =>
        `<option value="${status}"${record.status === status ? " selected" : ""}>${status}</option>`
      )).join("");
      return `<tr data-staff-id="${Attendance.escapeHtml(item.id)}" data-record-id="${Attendance.escapeHtml(record.id || "")}" data-active="${item.active ? "true" : "false"}">
        <td><span class="att-name">${Attendance.escapeHtml(item.name)}</span><br><span class="att-muted">${Attendance.escapeHtml(item.id)}${item.active ? "" : " · Inactive"}</span></td>
        <td>${Attendance.escapeHtml(item.role || "—")}</td>
        <td><select class="att-select mark-status" aria-label="Attendance status for ${Attendance.escapeHtml(item.name)}">${options}</select></td>
        <td><input class="att-input mark-check-in" type="time" value="${Attendance.escapeHtml(record.check_in || "")}" aria-label="Check-in time for ${Attendance.escapeHtml(item.name)}"></td>
        <td><input class="att-input mark-check-out" type="time" value="${Attendance.escapeHtml(record.check_out || "")}" aria-label="Check-out time for ${Attendance.escapeHtml(item.name)}"></td>
        <td><input class="att-input mark-remarks" maxlength="1000" value="${Attendance.escapeHtml(record.remarks || "")}" aria-label="Remarks for ${Attendance.escapeHtml(item.name)}"></td>
        <td>${record.id ? Attendance.statusBadge(record.status) : '<span class="att-muted">New</span>'}</td>
      </tr>`;
    }).join("");
    tbody.querySelectorAll(".mark-status").forEach(select => select.addEventListener("change", () => {
      if (["Absent", "Leave"].includes(select.value)) {
        const row = select.closest("tr");
        row.querySelector(".mark-check-in").value = "";
        row.querySelector(".mark-check-out").value = "";
      }
    }));
  }

  async function load() {
    const requestedDate = document.getElementById("att-mark-date")?.value || currentDate;
    page.innerHTML = Attendance.loading();
    try {
      const staffData = await Attendance.api("/api/attendance/staff");
      currentDate = requestedDate || staffData.today;
      staffList = staffData.staff || [];
      const query = new URLSearchParams({ start_date: currentDate, end_date: currentDate, page_size: "200" });
      const recordsData = await Attendance.api(`/api/attendance/records?${query}`);
      const recordsByStaff = new Map((recordsData.items || []).map(record => [record.staff_id, record]));
      const merged = staffList.filter(member => member.active || recordsByStaff.has(member.id)).map(member => ({
        ...member,
        record: recordsByStaff.get(member.id) || null
      }));
      const seen = new Set(merged.map(item => item.id));
      for (const record of recordsData.items || []) {
        if (!seen.has(record.staff_id)) {
          merged.push({
            id: record.staff_id,
            name: record.staff_name_snapshot,
            role: "",
            active: false,
            record
          });
        }
      }
      render(merged, staffData.legacy_migration);
    } catch (error) {
      page.innerHTML = Attendance.empty("Could not load staff", Attendance.escapeHtml(error.message), '<button class="att-button" id="att-retry">Try again</button>');
      document.getElementById("att-retry")?.addEventListener("click", load);
      Attendance.showError(error);
    }
  }

  function render(items, migration) {
    page.innerHTML = `
      ${Attendance.renderMigrationNotice(migration)}
      <section class="att-page-heading"><div><h2>Mark attendance</h2><p>Blank status means no record will be created.</p></div></section>
      <div class="att-toolbar">
        <div class="att-field"><label for="att-mark-date">Attendance date</label><input class="att-input" id="att-mark-date" type="date" value="${Attendance.escapeHtml(currentDate)}"></div>
        <div class="att-field"><label for="att-employee-search">Search employees</label><input class="att-input" id="att-employee-search" type="search" placeholder="Search name or employee ID"></div>
        <div class="att-heading-actions"><button class="att-button primary" id="att-save-mark"><i data-lucide="save"></i>Save attendance</button></div>
      </div>
      <section class="att-card">
        <div class="att-card-head"><div><h3>Staff attendance</h3><p>Only active staff can receive new records; existing records remain editable.</p></div></div>
        <div class="att-table-wrap"><table class="att-table">
          <thead><tr><th>Employee ID &amp; Name</th><th>Role</th><th>Status</th><th>Check-in</th><th>Check-out</th><th>Remarks</th><th>Current record</th></tr></thead>
          <tbody id="att-mark-rows"></tbody>
        </table></div>
      </section>
      <div id="att-mark-results" aria-live="polite"></div>
    `;
    renderRows(items);
    document.getElementById("att-mark-date").addEventListener("change", event => {
      currentDate = event.target.value;
      load();
    });
    document.getElementById("att-employee-search").addEventListener("input", () => renderRows(items));
    document.getElementById("att-save-mark").addEventListener("click", () => save(items));
    if (window.lucide) window.lucide.createIcons();
  }

  function rowValue(row) {
    return {
      staff_id: row.dataset.staffId,
      date: document.getElementById("att-mark-date").value,
      status: row.querySelector(".mark-status").value,
      check_in: row.querySelector(".mark-check-in").value || null,
      check_out: row.querySelector(".mark-check-out").value || null,
      remarks: row.querySelector(".mark-remarks").value.trim()
    };
  }

  async function save(items) {
    const changes = [];
    for (const row of document.querySelectorAll("#att-mark-rows tr[data-staff-id]")) {
      const payload = rowValue(row);
      const recordId = row.dataset.recordId;
      const original = recordId ? items.find(item => item.id === payload.staff_id)?.record : null;
      if (!recordId && !payload.status) continue;
      if (recordId && original && (
        payload.status !== original.status
        || payload.check_in !== (original.check_in || null)
        || payload.check_out !== (original.check_out || null)
        || payload.remarks !== (original.remarks || "")
      )) {
        changes.push({ ...payload, id: recordId, isEdit: true });
      } else if (!recordId && payload.status) {
        changes.push({ ...payload, isEdit: false });
      }
    }
    if (!changes.length) {
      Attendance.toast("No attendance changes to save.");
      return;
    }
    const edits = changes.filter(item => item.isEdit);
    const news = changes.filter(item => !item.isEdit);
    const accepted = await Attendance.dialog(
      "Confirm attendance save",
      `<p>You are about to save <strong>${changes.length}</strong> attendance record(s) for ${Attendance.formatDate(currentDate)}. Continue?</p>`,
      "Confirm and save"
    );
    if (!accepted) return;

    let reason = "";
    if (edits.length) {
      const form = await Attendance.formDialog(
        "Reason for correction",
        `<div class="att-field"><label for="att-edit-reason">Audit reason (required)</label><textarea class="att-textarea" id="att-edit-reason" name="reason" minlength="1" maxlength="500" required placeholder="Explain why these existing records are changing"></textarea></div>`,
        "Save corrections"
      );
      if (!form) return;
      reason = String(form.reason || "").trim();
      if (!reason) {
        Attendance.toast("An audit reason is required for attendance edits.", true);
        return;
      }
    }

    const outcomes = [];
    try {
      if (news.length === 1 && edits.length === 0) {
        const { isEdit, id, ...payload } = news[0];
        await Attendance.api("/api/attendance/mark", { method: "POST", body: JSON.stringify(payload) });
        outcomes.push("1 new record saved.");
      } else if (news.length) {
        const result = await Attendance.api("/api/attendance/bulk-mark", {
          method: "POST",
          body: JSON.stringify({ items: news.map(({ isEdit, id, ...item }) => item) })
        });
        outcomes.push(`${result.saved.length} new record(s) saved; ${result.failed.length} failed.`);
        result.failed.forEach(item => outcomes.push(`${item.staff_id || "Row"}: ${item.error}`));
      }
      for (const item of edits) {
        const { isEdit, id, ...payload } = item;
        await Attendance.api(`/api/attendance/${encodeURIComponent(id)}`, {
          method: "PUT",
          body: JSON.stringify({ ...payload, reason })
        });
        outcomes.push(`${item.staff_id}: corrected.`);
      }
      document.getElementById("att-mark-results").innerHTML = `<div class="att-results success">${outcomes.map(Attendance.escapeHtml).join("<br>")}</div>`;
      Attendance.toast("Attendance save completed.");
      await load();
    } catch (error) {
      document.getElementById("att-mark-results").innerHTML = `<div class="att-results error">${Attendance.escapeHtml(error.message)}</div>`;
      Attendance.showError(error);
    }
  }

  load();
})();
