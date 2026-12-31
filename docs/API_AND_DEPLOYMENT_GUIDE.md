# API, Environment Variables & Deployment Guide

## 1. Starting Locally

### Start Backend API Server (Node.js 24+ required for built-in `node:sqlite`)
```powershell
cd c:\Sovilo
Copy-Item server\.env.example server\.env   # optional for custom credentials
node server\index.js
```
Listens on `http://0.0.0.0:8000` (proxies seamlessly via Vite dev server `/api -> http://localhost:8000`).

### Start Frontend
```powershell
cd c:\Sovilo\frontend
npm run dev
```
Open:
- **Booking Page**: `http://localhost:5173/appointment`
- **Review Page**: `http://localhost:5173/review`
- **Staff / Admin Portal**: `http://localhost:5173/admin/login`

---

## 2. Database Setup & Migrations

- **Zero-config local/Node server**: `server/db.js` automatically creates and migrates SQLite at `server/data/clinic.sqlite` (WAL mode, foreign keys enabled, partial unique index preventing double booking).
- **PostgreSQL / Supabase production migration**: Run `backend/migrations/001_clinic_appointment_system.sql` inside your Postgres or Supabase SQL Editor.

---

## 3. REST API Reference

### Public Endpoints
| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Service health + integration configuration status |
| `GET` | `/api/clinic/config` | Public clinic display name, address, timezone, integration states |
| `POST` | `/api/patients/register` | Register patient (validates phone/email/consent, prevents dupes, triggers WhatsApp + Sheet 1) |
| `GET` | `/api/appointments/availability?date=YYYY-MM-DD` | Real-time available slots respecting breaks, holidays, blocks, and active bookings |
| `POST` | `/api/appointments/book` | ACID transaction slot reservation, offline ticket OR Google Meet creation, schedules reminders |
| `GET` | `/api/tickets/:ticketToken` | Digital appointment ticket (never exposes health concerns) |
| `GET` | `/api/reviews/public` | Only `approved` reviews with `publication_consent = true` |
| `GET` | `/api/reviews/token/:token` | Validates single-use post-consultation review token |
| `POST` | `/api/reviews/submit` | Submits 1–5 rating, written feedback, publication consent, syncs to Sheet 2 |

### Staff Auth Endpoints
| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/api/staff/login` | Authenticates staff (`scrypt` + `timingSafeEqual`), returns Bearer session token |
| `POST` | `/api/staff/logout` | Revokes active session |
| `GET` | `/api/staff/me` | Returns authenticated staff profile & role |

### Protected Admin / Receptionist / Doctor Endpoints (`/api/admin/*`)
| Method | Path | Allowed Roles | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/admin/overview` | All staff | KPI metrics + live integration states |
| `GET` | `/api/admin/patients` | All staff | Searchable patient records (incl. health concern) & history |
| `GET` | `/api/admin/appointments` | All staff | Filterable/searchable appointment list |
| `PATCH` | `/api/admin/appointments/:id/status` | All staff | Transition to `confirmed`, `completed`, `cancelled`, or `no_show` |
| `POST` | `/api/admin/appointments/:id/reschedule` | All staff | ACID reschedule + Calendar update + reminders reset |
| `GET` / `PUT` | `/api/admin/schedule` | Read: all, Write: admin/receptionist | Configure working days, hours, breaks, slot duration |
| `POST` / `DELETE` | `/api/admin/blocked-slots` | admin/receptionist | Manage holidays & blocked time ranges |
| `GET` | `/api/admin/notifications` | All staff | Delivery logs + scheduled reminder jobs |
| `POST` | `/api/admin/notifications/:id/retry` | admin/receptionist | Retry failed or previously unconfigured notification |
| `POST` | `/api/admin/reminders/run` | admin/receptionist | Manually process due reminder jobs |
| `GET` / `PATCH` | `/api/admin/reviews` | Read: all, Write: admin/receptionist | Moderate reviews (`received` / `reviewed` / `approved`) |
| `GET` | `/api/admin/spreadsheets` | admin/receptionist | Inspect Spreadsheet Registry & sync queue |
| `POST` | `/api/admin/spreadsheets/rollover` | admin | Trigger safe rollover to a new Google Spreadsheet |
| `GET` | `/api/admin/audit-logs` | admin | Inspect administrative audit trail |

---

## 4. Environment Variables (External Integrations)

All secrets live exclusively in `server/.env` (never in `frontend/`):

- **Clinic Branding**: `CLINIC_NAME`, `CLINIC_DISPLAY_TITLE`, `CLINIC_ADDRESS`, `CLINIC_PHONE`, `CLINIC_WHATSAPP_NUMBER`, `CLINIC_EMAIL`, `CLINIC_TIMEZONE` (`Asia/Kolkata`), `GOOGLE_REVIEW_URL`
- **WhatsApp Business Cloud API**: `WHATSAPP_BUSINESS_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_API_VERSION`, optional `WHATSAPP_TEMPLATE_*`
- **Google OAuth2 (Calendar, Meet, Drive, Sheets, Gmail)**: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `DOCTOR_WORK_EMAIL`, `GOOGLE_CALENDAR_ID`, `GOOGLE_DRIVE_FOLDER_ID`
- **Spreadsheet Rollover**: `SHEETS_PATIENTS_TITLE_PREFIX`, `SHEETS_REVIEWS_TITLE_PREFIX`, `SHEETS_MAX_ROWS_THRESHOLD`, `SHEETS_PATIENTS_SPREADSHEET_ID`, `SHEETS_REVIEWS_SPREADSHEET_ID`

---

## 5. Production Deployment Notes
1. Deploy the **frontend** (`frontend/dist`) on Vercel/Netlify with `VITE_API_BASE` pointing to your deployed Node.js backend URL (e.g., `https://api.yourdomain.com`).
2. Deploy **`server/`** on any Node 24+ host (Render, Railway, Fly.io, VPS) with persistent disk volume for `DATABASE_PATH` (or migrate to Postgres/Supabase using `backend/migrations/001_clinic_appointment_system.sql`).
3. Change all bootstrap staff passwords via environment variables before going live.
4. Set `ALLOWED_ORIGINS` and `PUBLIC_APP_URL` to your exact HTTPS production domain.
