# Sovilo / Sovelo Aesthetic — Architecture Audit & Implementation Blueprint

## 1. Phase 1 Audit Summary

### 1.1 Naming Discrepancy Flagged
The repository and prompt contain two spellings/identities:
- **Existing Codebase**: `Sovilo Aesthetics Baner` / `Sovilo's Aesthetics` (`index.html`, `Header.tsx`, `Footer.tsx`, `ContactForm.tsx`, `data/services.ts`, `holisticclinicsbaner@gmail.com`).
- **Master Prompt**: `Sovelo Aesthetic` / `Holistic Healthcare, Baner` (`Sovelo_Clinic_Patient_Appointment_Records`, `Sovelo_Clinic_Patient_Reviews`).

**Resolution**: Existing visual branding, logo (`Asset/Sovilo.png`), and page copy are preserved. All new modules read the clinic's official display name, ticket header, address, phone, WhatsApp number, email, and spreadsheet filenames from configurable environment variables (`CLINIC_NAME`, `CLINIC_DISPLAY_TITLE`, `CLINIC_ADDRESS`, `CLINIC_PHONE`, `CLINIC_WHATSAPP_NUMBER`, `CLINIC_EMAIL`, `CLINIC_TIMEZONE`).

### 1.2 Existing Codebase Findings
| Area | Current State | Integration Strategy |
| --- | --- | --- |
| **Frontend** (`frontend/`) | React 18 + TypeScript + Vite 7 (SWC) + Tailwind CSS v3 + React Router v6 + Lucide React. Design tokens: `primary: #E91E8C`, `primary-light: #FF1493`, `charcoal: #2B2B2B`, `soft-gray: #F5F5F5`, `gold: #FFD700`, fonts `Playfair Display` / `Inter` / `Poppins`. | Add new routes (`/appointment`, `/ticket/:ticketToken`, `/review`, `/review/:token`) and extend `/admin/dashboard` with clinic management tabs while preserving all existing pages, homepage sections, and styles. |
| **Existing CMS** (`services/feedbackStore.ts`, `pages/admin/*`) | `localStorage`-based demo CMS for Video Reels and Curated Testimonials. | Keep intact for zero regressions. Add real backend-authenticated Staff Login & Clinic Operations tabs (`Overview`, `Patients`, `Appointments`, `Schedule`, `Notifications`, `Reviews & Sheets`) alongside the existing `Reels` and `Testimonials` tabs. |
| **Backend** (`backend/`) | Minimal FastAPI stub (`backend/app/main.py`) with legacy `init_tables.sql`. Old Supabase/Razorpay integrations were removed in an earlier commit. | Provide Postgres migration SQL (`backend/migrations/001_clinic_appointment_system.sql`) for future Supabase/Postgres deployment, AND implement a complete zero-dependency **Node.js 24 backend server (`server/`)** using built-in `node:sqlite` (`DatabaseSync`) with ACID transactions, matching the Vite dev proxy (`/api -> http://localhost:8000`) and Vercel/Node hosting expectations. |
| **Vercel Serverless** (`frontend/api/`) | 4 static demo endpoints (`health.js`, `contact.js`, `services.js`, `reviews.js`). | Keep intact so existing serverless endpoints never break. |
| **Header Links** | `Header.tsx` links to `/signin` and `/signup` (routes removed earlier) and `Book Now` points to `/contact`. | Add `Book Appointment` (`/appointment`) and `Reviews` (`/review`) links cleanly without breaking existing layout. Keep `/contact` as-is for WhatsApp quick inquiries. |

### 1.3 External Credentials Status
No live API credentials are configured in the workspace environment. Every external adapter therefore implements:
1. **Real production HTTP integration** (activated automatically when env vars are provided):
   - **WhatsApp Business Cloud API** (`graph.facebook.com/{version}/{phone_number_id}/messages`)
   - **Google OAuth2** (`oauth2.googleapis.com/token` refresh flow)
   - **Google Calendar v3 & Google Meet** (`conferenceDataVersion=1`, `hangoutsMeet`)
   - **Google Drive v3 & Google Sheets v4** (append, create spreadsheet, copy headers/formatting, automatic rollover registry)
   - **Email** (Gmail API via OAuth2 or SMTP relay config)
2. **Honest unconfigured/development mode** when credentials are absent:
   - Logs exact structured payloads into the `notifications` and `sync_queue` database tables.
   - Returns explicit statuses (`not_configured`, `pending_integration`, `skipped_no_credentials`) — **never** generates fake Meet links and **never** reports unconfirmed messages/events as sent or confirmed.

---

## 2. System Architecture

```mermaid
flowchart LR
  subgraph Client["Frontend (React 18 + Vite + Tailwind)"]
    A["/appointment\nRegistration + Slot Picker"]
    B["/ticket/:token\nDigital Ticket & Print/PDF"]
    C["/review & /review/:token\n5-Star Feedback"]
    D["/admin/login & /admin/dashboard\nRBAC Clinic Portal"]
  end

  subgraph Server["Backend (Node.js 24 + node:http + node:sqlite)"]
    API["REST API + RBAC Auth + Rate Limiter"]
    TX["ACID Transaction Slot Reservation Engine"]
    JOB["Automated Reminder Scheduler\n(Asia/Kolkata, every 60s)"]
    RETRY["Sync & Notification Retry Queue"]
  end

  subgraph DB["Primary System of Record"]
    SQLITE[("SQLite / Postgres\n10 Core Entities + Jobs")]
  end

  subgraph Ext["External Integrations (Env-Configured)"]
    WA["Meta WhatsApp Business API"]
    GCAL["Google Calendar v3 + Meet"]
    GSHEETS["Google Drive v3 + Sheets v4\n(2 Spreadsheets + Rollover)"]
    MAIL["Gmail API / Email Service"]
  end

  Client --> API
  API --> TX --> SQLITE
  JOB --> SQLITE
  RETRY --> SQLITE
  API --> WA & GCAL & GSHEETS & MAIL
  JOB --> WA & MAIL
  RETRY --> WA & GSHEETS & MAIL
```

---

## 3. Core Database Entities (10 Required + Operational Queues)
1. `patients` — demographics, contact (E.164 normalized), email, sex, health concern (private), communication & privacy consent flags.
2. `appointments` — unique `appointment_id`, FK to `patients`, date/start/end (Asia/Kolkata), `mode` (`offline`/`online`), `status` (`pending`/`confirmed`/`cancelled`/`completed`/`no_show`), `ticket_token`, `google_event_id`, `google_meet_link`, `calendar_status`, `reminder_status`. Partial UNIQUE index on `(appointment_date, start_time)` WHERE status IN (`pending`, `confirmed`) prevents double booking at the database layer.
3. `doctor_availability` — working days (0–6), open/close hours, slot duration, break start/end.
4. `blocked_time_slots` — holidays, unavailable dates, or specific blocked time ranges.
5. `notifications` — delivery log for WhatsApp & Email, channel, template/type, recipient, status (`pending`/`sent`/`failed`/`not_configured`/`skipped_consent`), attempts, error details.
6. `reviews` — unique `review_id`, FK to `patients` & `appointments`, rating (1–5), written feedback, `review_status` (`received`/`reviewed`/`approved`), `publication_consent` (boolean).
7. `review_tokens` — cryptographically random single-use tokens tied to a `completed` appointment only.
8. `staff_users` — `admin`, `receptionist`, `doctor` roles with `scrypt`-hashed salted passwords and `sessions` table.
9. `audit_logs` — immutable trail of staff actions, status changes, schedule updates, and config changes.
10. `spreadsheet_registry` — tracks active & archived Google Spreadsheet IDs for `patients_appointments` and `reviews` with row count tracking and automatic rollover metadata.
11. `reminder_jobs` — idempotent scheduled reminders (`24h_before`, configurable offset) linked to confirmed appointments.
12. `sync_queue` — retry queue for failed Google Sheets/Calendar sync operations with exponential backoff metadata.

---

## 4. Security & Privacy Controls
- Passwords hashed with Node `crypto.scrypt` + per-user random salt and verified with `crypto.timingSafeEqual`.
- Opaque CSPRNG session tokens stored hashed (SHA-256) in `staff_sessions` table with expiry and `HttpOnly`-compatible Bearer support.
- Role-based access control (`admin`, `receptionist`, `doctor`) enforced server-side on every `/api/admin/*` route.
- Health concerns are **never** included in WhatsApp notification payloads, public URLs, or unauthenticated endpoints.
- Digital ticket endpoints require a cryptographically random `ticket_token` and never expose health concerns.
- Review submission requires a valid unused `review_token` issued only when an appointment is marked `completed` (public `/review` also allows token entry or verified appointment reference lookup).
- In-memory sliding-window rate limiting on auth, registration, booking, and review endpoints.
- Strict CORS allowlist configurable via `ALLOWED_ORIGINS`.
- Complete audit logging of administrative actions.
