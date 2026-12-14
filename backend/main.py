import asyncio
import traceback
from contextlib import asynccontextmanager
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from backend.config import FRONTEND_DIR, REPASS_DIR, REGISTER_DIR, APPOINTMENT_DIR, ATTENDANCE_DIR, ADMIN_DIR, APP_NAME, APP_VERSION
from backend.maintenance import maintenance_background_scheduler
from backend.routers import (
    auth,
    billing,
    products,
    customers,
    inventory,
    staff,
    expenses,
    appointments,
    attendance,
    settings,
    system,
    whatsapp
)
from backend.routers.auth import get_request_user, get_auth_config
from backend.database import log_crash, purge_removed_wallet_khata_data
from backend.database import log_activity
from backend.whatsapp import process_due_whatsapp_jobs

@asynccontextmanager
async def lifespan(app: FastAPI):
    await asyncio.get_running_loop().run_in_executor(None, purge_removed_wallet_khata_data)
    # Start 3:00 PM (15:00) Maintenance background task
    maintenance_task = asyncio.create_task(maintenance_background_scheduler())
    whatsapp_task = asyncio.create_task(whatsapp_dispatch_scheduler())
    yield
    maintenance_task.cancel()
    whatsapp_task.cancel()
    await asyncio.gather(maintenance_task, whatsapp_task, return_exceptions=True)


async def whatsapp_dispatch_scheduler():
    while True:
        try:
            await asyncio.get_running_loop().run_in_executor(None, process_due_whatsapp_jobs)
        except Exception as exc:
            log_activity("WHATSAPP_WORKER_ERROR", f"{type(exc).__name__}: {str(exc)[:300]}", user="system")
        await asyncio.sleep(10)

app = FastAPI(
    title=APP_NAME,
    version=APP_VERSION,
    description="Next-Generation Web Point of Sale, CRM, Inventory & Auto-Maintenance Suite",
    lifespan=lifespan
)

# Enable GZip Compression (reduces JSON/HTML payload size by ~75%)
app.add_middleware(GZipMiddleware, minimum_size=500)

# Enable CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Public routes allowed before Gmail 3-Step authentication & Password Reset & Registration
PUBLIC_API_PATHS = {
    "/api/auth/status",
    "/api/auth/check-username",
    "/api/auth/login-step1",
    "/api/auth/login-step2",
    "/api/auth/resend-code",
    "/api/auth/logout",
    "/api/auth/captcha",
    "/api/auth/forgot-password/request-otp",
    "/api/auth/forgot-password/verify-otp",
    "/api/auth/forgot-password/confirm",
    "/api/auth/register/request-otp",
    "/api/auth/register/verify-otp",
    "/api/auth/register/confirm",
    "/api/system/maintenance",
    "/api/system/verify-bypass-pin",
    "/api/system/cloud-status",
    "/api/system/version",
    "/api/whatsapp/webhook",
    "/api/ping",
    "/api/appointments/booking-catalog",
    "/api/appointments/booked-slots",
    "/api/appointments/lookup",
    "/api/appointments/cancel-public",
    "/api/appointments/book"
}

@app.middleware("http")
async def auth_guard_middleware(request: Request, call_next):
    path = request.url.path
    if path == "/attendance" or path.startswith("/attendance/"):
        user = get_request_user(request)
        if not user:
            return RedirectResponse(url="/admin", status_code=303)
        if str(user.get("role", "")).strip().lower() != "admin":
            return HTMLResponse(
                "<!doctype html><title>Admin access required</title><h1>Administrator access required</h1>",
                status_code=403
            )

    is_public = path in PUBLIC_API_PATHS or (path == "/api/settings" and request.method == "GET")
    if path.startswith("/api/") and not is_public and request.method != "OPTIONS":
        conf = get_auth_config()
        if conf.get("auth_enabled", True):
            user = get_request_user(request)
            if not user:
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Authentication required. Please sign in with Gmail verification code."}
                )
    return await call_next(request)

# Register API Routers
app.include_router(auth.router)
app.include_router(billing.router)
app.include_router(products.router)
app.include_router(customers.router)
app.include_router(inventory.router)
app.include_router(staff.router)
app.include_router(attendance.router)
app.include_router(expenses.router)
app.include_router(appointments.router)
app.include_router(settings.router)
app.include_router(system.router)
app.include_router(whatsapp.router)

# Serve Frontend static assets
app.mount("/css", StaticFiles(directory=FRONTEND_DIR / "css"), name="css")
app.mount("/js", StaticFiles(directory=FRONTEND_DIR / "js"), name="js")
if (FRONTEND_DIR / "assets").exists():
    app.mount("/assets", StaticFiles(directory=FRONTEND_DIR / "assets"), name="assets")

NO_CACHE_HEADERS = {
    "Cache-Control": "no-cache, no-store, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0"
}

# Serve Dedicated Repass Standalone Password Reset Portal
app.mount("/repass", StaticFiles(directory=str(REPASS_DIR), html=True), name="repass")

@app.get("/repass")
def serve_repass():
    return FileResponse(REPASS_DIR / "index.html", headers=NO_CACHE_HEADERS)

# Serve Dedicated Register Standalone Registration Portal
app.mount("/register", StaticFiles(directory=str(REGISTER_DIR), html=True), name="register")

@app.get("/register")
def serve_register():
    return FileResponse(REGISTER_DIR / "index.html", headers=NO_CACHE_HEADERS)

# Serve Dedicated Admin Console Standalone Portal
app.mount("/admin", StaticFiles(directory=str(ADMIN_DIR), html=True), name="admin")

@app.get("/admin")
def serve_admin():
    return FileResponse(ADMIN_DIR / "index.html", headers=NO_CACHE_HEADERS)

# Serve the Admin-only Attendance portal. The middleware above guards every page and asset.
app.mount("/attendance", StaticFiles(directory=str(ATTENDANCE_DIR), html=True), name="attendance")

# Serve Dedicated Appointment Booking Standalone Portal
app.mount("/appointment", StaticFiles(directory=str(APPOINTMENT_DIR), html=True), name="appointment")

@app.get("/appointment")
def serve_appointment():
    return FileResponse(APPOINTMENT_DIR / "index.html", headers=NO_CACHE_HEADERS)

@app.get("/booking")
def serve_booking():
    return FileResponse(APPOINTMENT_DIR / "index.html", headers=NO_CACHE_HEADERS)

# Serve Favicons & App Icons
@app.get("/favicon.ico")
def serve_favicon_ico():
    return FileResponse(FRONTEND_DIR / "favicon.ico", media_type="image/x-icon")

@app.get("/favicon.svg")
def serve_favicon_svg():
    return FileResponse(FRONTEND_DIR / "favicon.svg", media_type="image/svg+xml")

@app.get("/favicon.png")
def serve_favicon_png():
    return FileResponse(FRONTEND_DIR / "favicon.png", media_type="image/png")

@app.get("/favicon-32x32.png")
def serve_favicon_32():
    return FileResponse(FRONTEND_DIR / "favicon-32x32.png", media_type="image/png")

@app.get("/favicon-16x16.png")
def serve_favicon_16():
    return FileResponse(FRONTEND_DIR / "favicon-16x16.png", media_type="image/png")

@app.get("/apple-touch-icon.png")
def serve_apple_touch_icon():
    return FileResponse(FRONTEND_DIR / "apple-touch-icon.png", media_type="image/png")

@app.api_route("/api/ping", methods=["GET", "HEAD"])
def ping():
    """Ultra-fast keep-alive endpoint for UptimeRobot (supports GET & HEAD) / Render warm-up."""
    return {"status": "ok"}

@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception):
    log_crash(
        error_type=exc.__class__.__name__,
        message=str(exc),
        path=request.url.path,
        method=request.method,
        source="backend",
        traceback_text=traceback.format_exc(),
        status_code=500
    )
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal server error. The crash has been recorded."}
    )

@app.get("/")
def serve_index():
    return FileResponse(FRONTEND_DIR / "index.html", headers=NO_CACHE_HEADERS)

if __name__ == "__main__":
    import uvicorn
    from backend.config import HOST, PORT
    uvicorn.run("backend.main:app", host=HOST, port=PORT, reload=True)
