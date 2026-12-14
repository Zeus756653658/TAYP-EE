import copy
import csv
import io
import threading
import uuid
from collections import Counter, defaultdict
from datetime import date as Date, datetime, timedelta, timezone
from typing import Any, Literal, Optional

from fastapi import APIRouter, HTTPException, Query, Request
from fastapi.responses import Response
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill
from openpyxl.utils import get_column_letter
from pydantic import BaseModel, Field, ValidationError, field_validator
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from backend.database import load_json, save_json
from backend.routers.auth import get_request_user


router = APIRouter(prefix="/api/attendance", tags=["Admin Attendance"])
INDIA_TZ = timezone(timedelta(hours=5, minutes=30), name="Asia/Kolkata")
AttendanceStatus = Literal["Present", "Absent", "Half-Day", "Leave"]
ALLOWED_STATUSES = {"Present", "Absent", "Half-Day", "Leave"}
_state_lock = threading.RLock()


class AttendanceMarkPayload(BaseModel):
    staff_id: str = Field(min_length=1, max_length=100)
    date: Date
    status: AttendanceStatus
    check_in: Optional[str] = None
    check_out: Optional[str] = None
    remarks: str = Field(default="", max_length=1000)
    reason: Optional[str] = Field(default=None, max_length=500)

    @field_validator("check_in", "check_out", mode="before")
    @classmethod
    def validate_time(cls, value: Any) -> Optional[str]:
        if value is None or value == "":
            return None
        if not isinstance(value, str):
            raise ValueError("Time must use HH:MM format.")
        try:
            datetime.strptime(value, "%H:%M")
        except ValueError as exc:
            raise ValueError("Time must use HH:MM format.") from exc
        return value


class BulkAttendancePayload(BaseModel):
    items: list[dict[str, Any]] = Field(min_length=1, max_length=500)


class AttendanceUpdatePayload(BaseModel):
    date: Optional[Date] = None
    status: Optional[AttendanceStatus] = None
    check_in: Optional[str] = None
    check_out: Optional[str] = None
    remarks: Optional[str] = Field(default=None, max_length=1000)
    reason: str = Field(min_length=1, max_length=500)

    @field_validator("check_in", "check_out", mode="before")
    @classmethod
    def validate_time(cls, value: Any) -> Optional[str]:
        if value is None or value == "":
            return None
        if not isinstance(value, str):
            raise ValueError("Time must use HH:MM format.")
        try:
            datetime.strptime(value, "%H:%M")
        except ValueError as exc:
            raise ValueError("Time must use HH:MM format.") from exc
        return value


def _require_admin(request: Request) -> dict:
    user = get_request_user(request)
    if not user:
        raise HTTPException(status_code=401, detail="Authentication required.")
    if str(user.get("role", "")).strip().lower() != "admin":
        raise HTTPException(status_code=403, detail="Administrator access required.")
    return user


def _now_iso() -> str:
    return datetime.now(INDIA_TZ).isoformat(timespec="seconds")


def _identity(user: dict) -> str:
    username = str(user.get("username") or "").strip()
    name = str(user.get("name") or username or "Admin").strip()
    return f"{name} ({username})" if username and username.casefold() != name.casefold() else name


def _iso_date(raw: Any) -> Optional[Date]:
    if not isinstance(raw, str):
        return None
    try:
        return Date.fromisoformat(raw)
    except ValueError:
        return None


def _legacy_migration(records: list[dict], staff: list[dict]) -> dict[str, Any]:
    legacy = load_json("employees", {})
    if not isinstance(legacy, dict) or not isinstance(legacy.get("employees", {}), dict):
        return {
            "source_records": 0,
            "matched_records": 0,
            "unmatched_records": 0,
            "source_preserved": True,
            "warning": "Legacy attendance data has an unsupported structure and was left unchanged."
        }

    staff_by_name: dict[str, list[dict]] = defaultdict(list)
    for member in staff:
        if isinstance(member, dict) and member.get("name"):
            staff_by_name[str(member["name"]).strip().casefold()].append(member)

    legacy_employees = legacy["employees"]
    source_records = sum(
        len(entry.get("attendance", {}))
        for entry in legacy_employees.values()
        if isinstance(entry, dict) and isinstance(entry.get("attendance"), dict)
    )
    existing = {
        (str(record.get("staff_id", "")), str(record.get("date", "")))
        for record in records
        if isinstance(record, dict)
    }
    matched_records = 0
    unmatched_records = 0
    imported_records = 0
    now = _now_iso()

    for entry in legacy_employees.values():
        if not isinstance(entry, dict) or not isinstance(entry.get("attendance"), dict):
            continue
        matches = staff_by_name.get(str(entry.get("name", "")).strip().casefold(), [])
        if len(matches) != 1:
            unmatched_records += len(entry["attendance"])
            continue
        staff_member = matches[0]
        staff_id = str(staff_member.get("id", "")).strip()
        if not staff_id:
            unmatched_records += len(entry["attendance"])
            continue
        for raw_date, raw_status in entry["attendance"].items():
            record_date = _iso_date(raw_date)
            if not record_date or not isinstance(raw_status, str) or raw_status not in ALLOWED_STATUSES:
                unmatched_records += 1
                continue
            matched_records += 1
            unique_key = (staff_id, record_date.isoformat())
            if unique_key in existing:
                continue
            records.append({
                "id": uuid.uuid4().hex,
                "staff_id": staff_id,
                "staff_name_snapshot": str(staff_member.get("name", "Unknown")),
                "date": record_date.isoformat(),
                "status": raw_status,
                "check_in": None,
                "check_out": None,
                "remarks": "Migrated from employees.json",
                "marked_by": "Legacy migration",
                "created_at": now,
                "updated_at": now
            })
            existing.add(unique_key)
            imported_records += 1

    warning = (
        f"{unmatched_records} legacy attendance record(s) could not be matched safely. "
        "The original data/employees.json file was preserved."
        if unmatched_records else ""
    )
    return {
        "source_records": source_records,
        "matched_records": matched_records,
        "imported_records": imported_records,
        "unmatched_records": unmatched_records,
        "source_preserved": True,
        "warning": warning
    }


def _load_state() -> tuple[list[dict], list[dict], list[dict], dict[str, Any]]:
    with _state_lock:
        records = load_json("attendance", [])
        audit = load_json("attendance_audit", [])
        staff = load_json("staff", [])
        if not isinstance(records, list) or not isinstance(audit, list) or not isinstance(staff, list):
            raise HTTPException(status_code=500, detail="Attendance storage contains an invalid JSON structure.")
        migration = _legacy_migration(records, staff)
        if migration["imported_records"] and not save_json("attendance", records):
            raise HTTPException(status_code=500, detail="Could not persist migrated attendance records.")
        return records, audit, staff, migration


def _save_state(
    records: list[dict],
    audit: list[dict],
    previous_records: list[dict],
) -> None:
    if not save_json("attendance", records):
        raise HTTPException(status_code=500, detail="Could not save attendance records.")
    if not save_json("attendance_audit", audit):
        if not save_json("attendance", previous_records):
            raise HTTPException(
                status_code=500,
                detail="Audit history could not be saved and attendance rollback failed. Review the data files."
            )
        raise HTTPException(status_code=500, detail="Audit history could not be saved; attendance changes were rolled back.")


def _staff_by_id(staff: list[dict]) -> dict[str, dict]:
    return {
        str(member.get("id")): member
        for member in staff
        if isinstance(member, dict) and member.get("id")
    }


def _find_record(records: list[dict], staff_id: str, record_date: str) -> Optional[dict]:
    return next(
        (
            record for record in records
            if record.get("staff_id") == staff_id and record.get("date") == record_date
        ),
        None
    )


def _new_audit_entry(
    record: dict,
    user: dict,
    reason: str,
    previous: Optional[dict] = None
) -> dict:
    return {
        "id": uuid.uuid4().hex,
        "attendance_id": record["id"],
        "staff_id": record["staff_id"],
        "staff_name_snapshot": record["staff_name_snapshot"],
        "previous_status": previous.get("status") if previous else None,
        "new_status": record["status"],
        "previous_check_in": previous.get("check_in") if previous else None,
        "previous_check_out": previous.get("check_out") if previous else None,
        "new_check_in": record.get("check_in"),
        "new_check_out": record.get("check_out"),
        "admin_identity": _identity(user),
        "timestamp": _now_iso(),
        "reason": reason.strip() or "Manual attendance update."
    }


def _time_minutes(value: Optional[str]) -> Optional[int]:
    if not value:
        return None
    try:
        parsed = datetime.strptime(value, "%H:%M").time()
    except (TypeError, ValueError):
        return None
    return parsed.hour * 60 + parsed.minute


def _working_hours(record: dict) -> dict[str, Any]:
    if record.get("status") in ("Absent", "Leave"):
        return {"complete": False, "minutes": None, "hours": None, "label": "—", "reason": "not_worked"}
    start = _time_minutes(record.get("check_in"))
    end = _time_minutes(record.get("check_out"))
    if start is None or end is None:
        return {"complete": False, "minutes": None, "hours": None, "label": "Incomplete", "reason": "missing_time"}
    if end <= start:
        return {"complete": False, "minutes": None, "hours": None, "label": "Incomplete", "reason": "overnight_shift_not_configured"}
    minutes = end - start
    return {
        "complete": True,
        "minutes": minutes,
        "hours": round(minutes / 60, 2),
        "label": f"{minutes // 60}h {minutes % 60:02d}m",
        "reason": ""
    }


def _with_working_hours(record: dict) -> dict[str, Any]:
    result = dict(record)
    result["working_hours"] = _working_hours(record)
    return result


def _parse_query_date(value: Optional[str], label: str) -> Optional[Date]:
    if value is None or value == "":
        return None
    parsed = _iso_date(value)
    if parsed is None:
        raise HTTPException(status_code=400, detail=f"{label} must use YYYY-MM-DD format.")
    return parsed


def _calendar_bounds(month: Optional[str], start_date: Optional[str], end_date: Optional[str]) -> tuple[Optional[Date], Optional[Date]]:
    start = _parse_query_date(start_date, "start_date")
    end = _parse_query_date(end_date, "end_date")
    if month:
        try:
            year, month_number = (int(value) for value in month.split("-", 1))
            month_start = Date(year, month_number, 1)
            month_end = Date(
                year + (month_number == 12),
                1 if month_number == 12 else month_number + 1,
                1
            ) - timedelta(days=1)
        except (ValueError, TypeError):
            raise HTTPException(status_code=400, detail="month must use YYYY-MM format.")
        if start is None:
            start = month_start
        if end is None:
            end = month_end
    if start and end and start > end:
        raise HTTPException(status_code=400, detail="start_date must not be after end_date.")
    return start, end


def _range_counts(records: list[dict]) -> Counter:
    counts = Counter(record.get("status") for record in records)
    return counts


def _percent(present_equivalent: float, eligible_days: int) -> float:
    return round((present_equivalent / eligible_days) * 100, 2) if eligible_days > 0 else 0.0


@router.get("/dashboard")
def get_dashboard(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with _state_lock:
        records, audit, staff, migration = _load_state()
    today = datetime.now(INDIA_TZ).date()
    today_text = today.isoformat()
    active_staff = [member for member in staff if isinstance(member, dict) and member.get("active", True)]
    active_ids = {str(member.get("id")) for member in active_staff}
    todays_records = [record for record in records if record.get("date") == today_text and record.get("staff_id") in active_ids]
    counts = _range_counts(todays_records)
    leaves = len({record["staff_id"] for record in todays_records if record.get("status") == "Leave"})
    eligible_today = max(0, len(active_staff) - leaves)
    present_equivalent = counts["Present"] + (counts["Half-Day"] * 0.5)

    monthly_records = [
        record for record in records
        if (record_date := _iso_date(record.get("date"))) is not None
        and record_date.year == today.year and record_date.month == today.month
        and record_date <= today
    ]
    trend = []
    year, month_number = today.year, today.month
    for _ in range(6):
        month_start = Date(year, month_number, 1)
        next_month = Date(year + (month_number == 12), 1 if month_number == 12 else month_number + 1, 1)
        month_end = min(today, next_month - timedelta(days=1))
        month_records = [
            record for record in records
            if (record_date := _iso_date(record.get("date"))) is not None
            and month_start <= record_date <= month_end
        ]
        month_counts = _range_counts(month_records)
        leave_days = len({
            (record.get("staff_id"), record.get("date"))
            for record in month_records if record.get("status") == "Leave"
        })
        days = max(0, (month_end - month_start).days + 1)
        eligible = max(0, len(active_staff) * days - leave_days)
        trend.append({
            "month": month_start.strftime("%Y-%m"),
            "label": month_start.strftime("%b %Y"),
            "present": month_counts["Present"],
            "absent": month_counts["Absent"],
            "half_day": month_counts["Half-Day"],
            "leave": month_counts["Leave"],
            "attendance_percentage": _percent(
                month_counts["Present"] + month_counts["Half-Day"] * 0.5,
                eligible
            )
        })
        year, month_number = (year - 1, 12) if month_number == 1 else (year, month_number - 1)
    trend.reverse()

    staff_map = _staff_by_id(staff)
    monthly_by_staff: dict[str, list[dict]] = defaultdict(list)
    for record in monthly_records:
        monthly_by_staff[str(record.get("staff_id", ""))].append(record)
    employee_ids = active_ids | set(monthly_by_staff)
    employee_summary = []
    month_days = max(0, (today - Date(today.year, today.month, 1)).days + 1)
    for staff_id in employee_ids:
        entries = monthly_by_staff.get(staff_id, [])
        employee_counts = _range_counts(entries)
        leave_days = len({entry.get("date") for entry in entries if entry.get("status") == "Leave"})
        eligible = max(0, month_days - leave_days)
        member = staff_map.get(staff_id, {})
        latest_name = next(
            (entry.get("staff_name_snapshot") for entry in reversed(entries) if entry.get("staff_name_snapshot")),
            member.get("name", "Former staff")
        )
        employee_summary.append({
            "staff_id": staff_id,
            "staff_name": latest_name,
            "active": bool(member.get("active", False)),
            "present_days": employee_counts["Present"],
            "absent_days": employee_counts["Absent"],
            "half_days": employee_counts["Half-Day"],
            "leave_days": employee_counts["Leave"],
            "attendance_percentage": _percent(
                employee_counts["Present"] + employee_counts["Half-Day"] * 0.5,
                eligible
            )
        })
    employee_summary.sort(key=lambda item: (item["staff_name"].casefold(), item["staff_id"]))

    latest_audit = sorted(audit, key=lambda item: str(item.get("timestamp", "")), reverse=True)[:10]
    return {
        "date": today_text,
        "summary": {
            "total_active_employees": len(active_staff),
            "present_today": counts["Present"],
            "absent_today": counts["Absent"],
            "half_day_today": counts["Half-Day"],
            "on_leave": counts["Leave"],
            "attendance_percentage": _percent(present_equivalent, eligible_today),
            "eligible_today": eligible_today
        },
        "today_attendance": [
            _with_working_hours(record)
            for record in sorted(todays_records, key=lambda item: (
                str(item.get("staff_name_snapshot", "")).casefold(),
                str(item.get("staff_id", ""))
            ))
        ],
        "monthly_trend": trend,
        "employee_summary": employee_summary,
        "recent_modifications": latest_audit,
        "legacy_migration": migration
    }


@router.get("/staff")
def get_attendance_staff(request: Request) -> dict[str, Any]:
    _require_admin(request)
    with _state_lock:
        _, _, staff, migration = _load_state()
    return {
        "today": datetime.now(INDIA_TZ).date().isoformat(),
        "staff": [
            {
                "id": str(member.get("id", "")),
                "name": str(member.get("name", "Unknown")),
                "role": str(member.get("role", "")),
                "active": bool(member.get("active", True))
            }
            for member in staff
            if isinstance(member, dict) and member.get("id")
        ],
        "legacy_migration": migration
    }


@router.post("/mark")
def mark_attendance(payload: AttendanceMarkPayload, request: Request) -> dict[str, Any]:
    user = _require_admin(request)
    if payload.status in ("Absent", "Leave") and (payload.check_in or payload.check_out):
        raise HTTPException(status_code=400, detail="Check-in and check-out times are not valid for Absent or Leave status.")
    with _state_lock:
        records, audit, staff, _ = _load_state()
        staff_map = _staff_by_id(staff)
        member = staff_map.get(payload.staff_id)
        if not member:
            raise HTTPException(status_code=404, detail="Staff member not found.")
        if not member.get("active", True):
            raise HTTPException(status_code=400, detail="Only active staff can receive new attendance records.")
        record_date = payload.date.isoformat()
        if _find_record(records, payload.staff_id, record_date):
            raise HTTPException(status_code=409, detail="Attendance already exists for this staff member and date.")
        previous_records = copy.deepcopy(records)
        record = {
            "id": uuid.uuid4().hex,
            "staff_id": payload.staff_id,
            "staff_name_snapshot": str(member.get("name", "Unknown")),
            "date": record_date,
            "status": payload.status,
            "check_in": payload.check_in,
            "check_out": payload.check_out,
            "remarks": payload.remarks.strip(),
            "marked_by": _identity(user),
            "created_at": _now_iso(),
            "updated_at": _now_iso()
        }
        records.append(record)
        audit.append(_new_audit_entry(record, user, payload.reason or "Manual attendance mark."))
        _save_state(records, audit, previous_records)
    return {"status": "success", "attendance": _with_working_hours(record)}


@router.post("/bulk-mark")
def bulk_mark_attendance(payload: BulkAttendancePayload, request: Request) -> dict[str, Any]:
    user = _require_admin(request)
    with _state_lock:
        records, audit, staff, _ = _load_state()
        previous_records = copy.deepcopy(records)
        staff_map = _staff_by_id(staff)
        existing_keys = {
            (str(record.get("staff_id", "")), str(record.get("date", "")))
            for record in records
        }
        saved = []
        failed = []
        pending_audit = []
        for index, raw_item in enumerate(payload.items):
            try:
                item = AttendanceMarkPayload.model_validate(raw_item)
            except ValidationError as exc:
                details = "; ".join(error["msg"] for error in exc.errors())
                failed.append({"index": index, "staff_id": raw_item.get("staff_id"), "error": details})
                continue
            if item.status in ("Absent", "Leave") and (item.check_in or item.check_out):
                failed.append({"index": index, "staff_id": item.staff_id, "error": "Check-in and check-out times are not valid for Absent or Leave status."})
                continue

            member = staff_map.get(item.staff_id)
            if not member:
                failed.append({"index": index, "staff_id": item.staff_id, "error": "Staff member not found."})
                continue
            if not member.get("active", True):
                failed.append({"index": index, "staff_id": item.staff_id, "error": "Only active staff can receive new attendance records."})
                continue
            record_date = item.date.isoformat()
            unique_key = (item.staff_id, record_date)
            if unique_key in existing_keys:
                failed.append({"index": index, "staff_id": item.staff_id, "error": "Attendance already exists for this staff member and date."})
                continue
            existing_keys.add(unique_key)
            record = {
                "id": uuid.uuid4().hex,
                "staff_id": item.staff_id,
                "staff_name_snapshot": str(member.get("name", "Unknown")),
                "date": record_date,
                "status": item.status,
                "check_in": item.check_in,
                "check_out": item.check_out,
                "remarks": item.remarks.strip(),
                "marked_by": _identity(user),
                "created_at": _now_iso(),
                "updated_at": _now_iso()
            }
            records.append(record)
            saved.append(_with_working_hours(record))
            pending_audit.append(_new_audit_entry(record, user, item.reason or "Bulk attendance mark."))

        if saved:
            audit.extend(pending_audit)
            _save_state(records, audit, previous_records)
    return {"status": "success" if saved else "no_changes", "saved": saved, "failed": failed}


@router.get("/records")
def get_attendance_records(
    request: Request,
    month: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    staff_id: Optional[str] = None,
    status: Optional[AttendanceStatus] = None,
    search: str = "",
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200)
) -> dict[str, Any]:
    _require_admin(request)
    start, end = _calendar_bounds(month, start_date, end_date)
    with _state_lock:
        records, _, staff, migration = _load_state()

    staff_map = _staff_by_id(staff)
    employees_by_id: dict[str, dict[str, Any]] = {
        staff_id: {
            "staff_id": staff_id,
            "staff_name": str(member.get("name", "Unknown")),
            "active": bool(member.get("active", True))
        }
        for staff_id, member in staff_map.items()
    }
    for record in records:
        record_staff_id = str(record.get("staff_id", ""))
        record_name = str(record.get("staff_name_snapshot") or staff_map.get(record_staff_id, {}).get("name", "Former staff"))
        employees_by_id.setdefault(record_staff_id, {
            "staff_id": record_staff_id,
            "staff_name": record_name,
            "active": bool(staff_map.get(record_staff_id, {}).get("active", False))
        })
    filtered = []
    query = search.strip().casefold()
    for record in records:
        record_date = _iso_date(record.get("date"))
        if not record_date or (start and record_date < start) or (end and record_date > end):
            continue
        record_staff_id = str(record.get("staff_id", ""))
        record_name = str(record.get("staff_name_snapshot") or staff_map.get(record_staff_id, {}).get("name", "Former staff"))
        employee_option = employees_by_id[record_staff_id]
        if staff_id and record_staff_id != staff_id:
            continue
        if status and record.get("status") != status:
            continue
        if query and query not in record_staff_id.casefold() and query not in record_name.casefold():
            continue
        item = _with_working_hours(record)
        item["staff_name"] = record_name or employee_option["staff_name"]
        item["active"] = employee_option["active"]
        filtered.append(item)

    filtered.sort(key=lambda item: (str(item.get("date", "")), str(item.get("staff_name", "")).casefold()), reverse=True)
    calendar = Counter(item["date"] for item in filtered)
    first = (page - 1) * page_size
    return {
        "items": filtered[first:first + page_size],
        "total": len(filtered),
        "page": page,
        "page_size": page_size,
        "calendar": [{"date": key, "count": value} for key, value in sorted(calendar.items())],
        "employees": sorted(employees_by_id.values(), key=lambda item: (item["staff_name"].casefold(), item["staff_id"])),
        "legacy_migration": migration
    }


@router.put("/{attendance_id}")
def update_attendance(
    attendance_id: str,
    payload: AttendanceUpdatePayload,
    request: Request
) -> dict[str, Any]:
    user = _require_admin(request)
    changes = payload.model_dump(exclude_unset=True, exclude={"reason"})
    if not changes:
        raise HTTPException(status_code=400, detail="Provide at least one attendance field to update.")
    if not payload.reason.strip():
        raise HTTPException(status_code=400, detail="An audit reason is required.")
    with _state_lock:
        records, audit, _, _ = _load_state()
        record_index = next(
            (index for index, record in enumerate(records) if record.get("id") == attendance_id),
            None
        )
        if record_index is None:
            raise HTTPException(status_code=404, detail="Attendance record not found.")
        previous_records = copy.deepcopy(records)
        previous = copy.deepcopy(records[record_index])
        record = records[record_index]
        updated_date = changes.pop("date", None)
        if updated_date:
            updated_date_text = updated_date.isoformat()
            duplicate = _find_record(records, str(record.get("staff_id")), updated_date_text)
            if duplicate and duplicate.get("id") != attendance_id:
                raise HTTPException(status_code=409, detail="Attendance already exists for this staff member and date.")
            record["date"] = updated_date_text
        if "status" in changes and changes["status"] is None:
            changes.pop("status")
        for key, value in changes.items():
            if key == "remarks":
                record[key] = (value or "").strip()
            else:
                record[key] = value
        if record.get("status") in ("Absent", "Leave") and (record.get("check_in") or record.get("check_out")):
            raise HTTPException(status_code=400, detail="Check-in and check-out times are not valid for Absent or Leave status.")
        record["updated_at"] = _now_iso()
        audit.append(_new_audit_entry(record, user, payload.reason, previous))
        _save_state(records, audit, previous_records)
    return {"status": "success", "attendance": _with_working_hours(record)}


def _report_bounds(
    period: str,
    date_value: Optional[str],
    start_value: Optional[str],
    end_value: Optional[str]
) -> tuple[Date, Date]:
    today = datetime.now(INDIA_TZ).date()
    anchor = _parse_query_date(date_value, "date") or today
    if period == "daily":
        return anchor, anchor
    if period == "weekly":
        start = anchor - timedelta(days=anchor.weekday())
        return start, start + timedelta(days=6)
    if period == "monthly":
        start = anchor.replace(day=1)
        next_month = Date(anchor.year + (anchor.month == 12), 1 if anchor.month == 12 else anchor.month + 1, 1)
        return start, next_month - timedelta(days=1)
    if period == "custom":
        start = _parse_query_date(start_value, "start_date")
        end = _parse_query_date(end_value, "end_date")
        if not start or not end:
            raise HTTPException(status_code=400, detail="Custom reports require start_date and end_date.")
        if start > end:
            raise HTTPException(status_code=400, detail="start_date must not be after end_date.")
        return start, end
    raise HTTPException(status_code=400, detail="period must be daily, weekly, monthly, or custom.")


def _build_report(
    records: list[dict],
    staff: list[dict],
    period: str,
    start: Date,
    end: Date,
    selected_staff_id: Optional[str] = None
) -> dict[str, Any]:
    today = datetime.now(INDIA_TZ).date()
    effective_end = min(end, today)
    period_days = max(0, (effective_end - start).days + 1)
    report_records = []
    for record in records:
        record_date = _iso_date(record.get("date"))
        if record_date and start <= record_date <= effective_end:
            if not selected_staff_id or record.get("staff_id") == selected_staff_id:
                report_records.append(record)

    staff_map = _staff_by_id(staff)
    by_employee: dict[str, list[dict]] = defaultdict(list)
    for record in report_records:
        by_employee[str(record.get("staff_id", ""))].append(record)
    employee_ids = {
        staff_id for staff_id, member in staff_map.items()
        if member.get("active", True)
    } | set(by_employee)
    if selected_staff_id:
        employee_ids &= {selected_staff_id}

    employee_rows = []
    all_counts = Counter()
    total_eligible_days = 0
    total_equivalent_days = 0.0
    total_working_minutes = 0
    incomplete = []
    for staff_id in employee_ids:
        entries = by_employee.get(staff_id, [])
        counts = _range_counts(entries)
        leave_dates = {entry.get("date") for entry in entries if entry.get("status") == "Leave"}
        eligible = max(0, period_days - len(leave_dates))
        equivalent = counts["Present"] + counts["Half-Day"] * 0.5
        member = staff_map.get(staff_id, {})
        staff_name = next(
            (entry.get("staff_name_snapshot") for entry in reversed(entries) if entry.get("staff_name_snapshot")),
            str(member.get("name", "Former staff"))
        )
        working_minutes = 0
        for entry in entries:
            hours = _working_hours(entry)
            if hours["complete"]:
                working_minutes += int(hours["minutes"])
            elif entry.get("status") in ("Present", "Half-Day"):
                incomplete.append({
                    "attendance_id": entry.get("id"),
                    "date": entry.get("date"),
                    "staff_id": staff_id,
                    "staff_name": entry.get("staff_name_snapshot") or staff_name,
                    "status": entry.get("status"),
                    "check_in": entry.get("check_in"),
                    "check_out": entry.get("check_out"),
                    "reason": hours["reason"]
                })
        for status_name in ALLOWED_STATUSES:
            all_counts[status_name] += counts[status_name]
        total_eligible_days += eligible
        total_equivalent_days += equivalent
        total_working_minutes += working_minutes
        employee_rows.append({
            "staff_id": staff_id,
            "staff_name": staff_name,
            "active": bool(member.get("active", False)),
            "present_days": counts["Present"],
            "absent_days": counts["Absent"],
            "half_days": counts["Half-Day"],
            "leave_days": counts["Leave"],
            "present_equivalent_days": equivalent,
            "eligible_working_days": eligible,
            "attendance_percentage": _percent(equivalent, eligible),
            "working_minutes": working_minutes,
            "working_hours": round(working_minutes / 60, 2)
        })
    employee_rows.sort(key=lambda item: (item["staff_name"].casefold(), item["staff_id"]))
    incomplete.sort(key=lambda item: (item["date"], item["staff_name"].casefold()))
    total_equivalent_days = round(total_equivalent_days, 2)
    return {
        "period": period,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "calculated_through": effective_end.isoformat() if period_days else None,
        "calendar_days_used": period_days,
        "calculation_note": "All calendar days through today are eligible because no business calendar is configured; recorded Leave days are excluded. Future dates are not included.",
        "summary": {
            "present_days": all_counts["Present"],
            "absent_days": all_counts["Absent"],
            "half_days": all_counts["Half-Day"],
            "leave_days": all_counts["Leave"],
            "present_equivalent_days": total_equivalent_days,
            "eligible_working_days": total_eligible_days,
            "attendance_percentage": _percent(total_equivalent_days, total_eligible_days),
            "total_working_minutes": total_working_minutes,
            "total_working_hours": round(total_working_minutes / 60, 2),
            "incomplete_checkouts": len(incomplete)
        },
        "employees": employee_rows,
        "incomplete_checkouts": incomplete,
        "late_arrivals": {
            "configured": False,
            "items": [],
            "message": "No business shift start time is configured; late arrivals are not calculated."
        }
    }


@router.get("/reports")
def get_attendance_report(
    request: Request,
    period: Literal["daily", "weekly", "monthly", "custom"] = "monthly",
    date: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    staff_id: Optional[str] = None
) -> dict[str, Any]:
    _require_admin(request)
    start, end = _report_bounds(period, date, start_date, end_date)
    with _state_lock:
        records, _, staff, migration = _load_state()
    report = _build_report(records, staff, period, start, end, staff_id)
    employee_options = {
        item["staff_id"]: item
        for item in report["employees"]
    }
    for member in staff:
        if isinstance(member, dict) and member.get("id"):
            employee_options.setdefault(str(member["id"]), {
                "staff_id": str(member["id"]),
                "staff_name": str(member.get("name", "Unknown")),
                "active": bool(member.get("active", True))
            })
    for record in records:
        record_staff_id = str(record.get("staff_id", ""))
        if record_staff_id:
            employee_options.setdefault(record_staff_id, {
                "staff_id": record_staff_id,
                "staff_name": str(record.get("staff_name_snapshot", "Former staff")),
                "active": False
            })
    report["employee_options"] = sorted(
        employee_options.values(),
        key=lambda item: (item["staff_name"].casefold(), item["staff_id"])
    )
    report["legacy_migration"] = migration
    return report


def _csv_safe(value: Any) -> str:
    text = "" if value is None else str(value)
    if text.startswith(("=", "+", "-", "@")):
        return "'" + text
    return text


def _export_csv(report: dict[str, Any]) -> bytes:
    stream = io.StringIO(newline="")
    writer = csv.writer(stream)
    writer.writerow(["Attendance report", report["period"], report["start_date"], report["end_date"]])
    writer.writerow(["Present days", "Absent days", "Half-days", "Leave days", "Attendance %", "Total working hours"])
    summary = report["summary"]
    writer.writerow([
        summary["present_days"], summary["absent_days"], summary["half_days"],
        summary["leave_days"], summary["attendance_percentage"], summary["total_working_hours"]
    ])
    writer.writerow([])
    writer.writerow([
        "Employee ID", "Employee Name", "Present Days", "Absent Days", "Half-Days",
        "Leave Days", "Present-equivalent Days", "Eligible Working Days",
        "Attendance %", "Working Hours"
    ])
    for employee in report["employees"]:
        writer.writerow(_csv_safe(employee[key]) for key in (
            "staff_id", "staff_name", "present_days", "absent_days", "half_days",
            "leave_days", "present_equivalent_days", "eligible_working_days",
            "attendance_percentage", "working_hours"
        ))
    writer.writerow([])
    writer.writerow(["Incomplete check-outs"])
    writer.writerow(["Date", "Employee ID", "Employee Name", "Status", "Check-in", "Check-out"])
    for row in report["incomplete_checkouts"]:
        writer.writerow(_csv_safe(row.get(key)) for key in (
            "date", "staff_id", "staff_name", "status", "check_in", "check_out"
        ))
    return stream.getvalue().encode("utf-8-sig")


def _export_xlsx(report: dict[str, Any]) -> bytes:
    workbook = Workbook()
    summary_sheet = workbook.active
    if summary_sheet is None:
        raise RuntimeError("Could not create the attendance workbook summary sheet.")
    summary_sheet.title = "Summary"
    summary_sheet.append(["Attendance report", report["period"]])
    summary_sheet.append(["Date range", f"{report['start_date']} to {report['end_date']}"])
    summary_sheet.append(["Present days", report["summary"]["present_days"]])
    summary_sheet.append(["Absent days", report["summary"]["absent_days"]])
    summary_sheet.append(["Half-days", report["summary"]["half_days"]])
    summary_sheet.append(["Leave days", report["summary"]["leave_days"]])
    summary_sheet.append(["Present-equivalent days", report["summary"]["present_equivalent_days"]])
    summary_sheet.append(["Eligible working days", report["summary"]["eligible_working_days"]])
    summary_sheet.append(["Attendance percentage", report["summary"]["attendance_percentage"]])
    summary_sheet.append(["Total working hours", report["summary"]["total_working_hours"]])
    summary_sheet.append(["Calculation", report["calculation_note"]])

    employee_sheet = workbook.create_sheet("Employees")
    headers = [
        "Employee ID", "Employee Name", "Present Days", "Absent Days", "Half-Days",
        "Leave Days", "Present-equivalent Days", "Eligible Working Days",
        "Attendance %", "Working Hours"
    ]
    employee_sheet.append(headers)
    for employee in report["employees"]:
        employee_sheet.append([
            employee["staff_id"], employee["staff_name"], employee["present_days"],
            employee["absent_days"], employee["half_days"], employee["leave_days"],
            employee["present_equivalent_days"], employee["eligible_working_days"],
            employee["attendance_percentage"], employee["working_hours"]
        ])

    incomplete_sheet = workbook.create_sheet("Incomplete Check-outs")
    incomplete_sheet.append(["Date", "Employee ID", "Employee Name", "Status", "Check-in", "Check-out", "Reason"])
    for row in report["incomplete_checkouts"]:
        incomplete_sheet.append([
            row["date"], row["staff_id"], row["staff_name"], row["status"],
            row["check_in"] or "", row["check_out"] or "", row["reason"]
        ])

    header_fill = PatternFill("solid", fgColor="0176D3")
    for sheet in workbook.worksheets:
        sheet.freeze_panes = "A2"
        for cell in sheet[1]:
            cell.font = Font(color="FFFFFF", bold=True)
            cell.fill = header_fill
        for index, column in enumerate(sheet.columns, start=1):
            width = min(max(max(len(str(cell.value or "")) for cell in column) + 2, 12), 48)
            sheet.column_dimensions[get_column_letter(index)].width = width
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def _export_pdf(report: dict[str, Any]) -> bytes:
    output = io.BytesIO()
    document = SimpleDocTemplate(
        output,
        pagesize=landscape(A4),
        rightMargin=12 * mm,
        leftMargin=12 * mm,
        topMargin=12 * mm,
        bottomMargin=12 * mm
    )
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(name="AttendanceTitle", parent=styles["Title"], alignment=TA_CENTER, textColor=colors.HexColor("#032D60")))
    content = [
        Paragraph("TAYP EE Attendance Report", styles["AttendanceTitle"]),
        Paragraph(
            f"{report['period'].title()} · {report['start_date']} to {report['end_date']}",
            styles["Normal"]
        ),
        Spacer(1, 5 * mm)
    ]
    summary = report["summary"]
    content.append(Table([
        ["Present", "Absent", "Half-Day", "Leave", "Attendance", "Working Hours"],
        [
            summary["present_days"], summary["absent_days"], summary["half_days"],
            summary["leave_days"], f"{summary['attendance_percentage']}%",
            summary["total_working_hours"]
        ]
    ], colWidths=[35 * mm] * 6, style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#EBF7FE")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#032D60")),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#DDDBDA")),
        ("ALIGN", (0, 0), (-1, -1), "CENTER"),
        ("PADDING", (0, 0), (-1, -1), 6)
    ])))
    content.extend([Spacer(1, 5 * mm), Paragraph("Employee-wise attendance", styles["Heading2"])])
    employee_data = [[
        "Employee ID", "Employee Name", "Present", "Absent", "Half-Day",
        "Leave", "Eligible Days", "Attendance %", "Working Hours"
    ]]
    employee_data.extend([
        [
            row["staff_id"], row["staff_name"], row["present_days"], row["absent_days"],
            row["half_days"], row["leave_days"], row["eligible_working_days"],
            f"{row['attendance_percentage']}%", row["working_hours"]
        ]
        for row in report["employees"]
    ])
    content.append(Table(employee_data, repeatRows=1, style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0176D3")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("GRID", (0, 0), (-1, -1), 0.3, colors.HexColor("#DDDBDA")),
        ("FONTSIZE", (0, 0), (-1, -1), 8),
        ("PADDING", (0, 0), (-1, -1), 5)
    ])))
    content.extend([Spacer(1, 4 * mm), Paragraph(report["calculation_note"], styles["Italic"])])
    document.build(content)
    return output.getvalue()


@router.get("/export")
def export_attendance_report(
    request: Request,
    format: Literal["pdf", "xlsx", "csv"] = "csv",
    period: Literal["daily", "weekly", "monthly", "custom"] = "monthly",
    date: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    staff_id: Optional[str] = None
) -> Response:
    _require_admin(request)
    start, end = _report_bounds(period, date, start_date, end_date)
    with _state_lock:
        records, _, staff, _ = _load_state()
    report = _build_report(records, staff, period, start, end, staff_id)
    if format == "pdf":
        content = _export_pdf(report)
        media_type = "application/pdf"
    elif format == "xlsx":
        content = _export_xlsx(report)
        media_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    else:
        content = _export_csv(report)
        media_type = "text/csv; charset=utf-8"
    filename = f"tayp-ee-attendance-{period}-{start.isoformat()}-{end.isoformat()}.{format}"
    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )
