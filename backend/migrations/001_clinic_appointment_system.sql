-- ============================================================================
-- Sovilo / Sovelo Aesthetic Clinic — Appointment, Scheduling & Review Schema
-- Target: PostgreSQL 14+ / Supabase
-- Timezone convention: Asia/Kolkata for schedule dates/times, UTC for timestamps
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. STAFF USERS (RBAC)
CREATE TABLE IF NOT EXISTS staff_users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    staff_code TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'receptionist', 'doctor')),
    password_hash TEXT NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Staff Sessions (opaque hashed tokens)
CREATE TABLE IF NOT EXISTS staff_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    staff_user_id UUID NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. PATIENTS
CREATE TABLE IF NOT EXISTS patients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_code TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    phone_number TEXT NOT NULL,
    sex TEXT NOT NULL CHECK (sex IN ('Female', 'Male', 'Other', 'Prefer not to say')),
    email TEXT NOT NULL,
    health_concern TEXT NOT NULL,
    privacy_consent BOOLEAN NOT NULL DEFAULT FALSE,
    communication_consent BOOLEAN NOT NULL DEFAULT FALSE,
    registration_source TEXT NOT NULL DEFAULT 'website',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone_number);
CREATE INDEX IF NOT EXISTS idx_patients_email ON patients(email);

-- 3. DOCTOR AVAILABILITY (weekly schedule)
CREATE TABLE IF NOT EXISTS doctor_availability (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    day_of_week SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6), -- 0 = Sunday
    is_open BOOLEAN NOT NULL DEFAULT TRUE,
    open_time TEXT NOT NULL,        -- HH:MM (24h, Asia/Kolkata)
    close_time TEXT NOT NULL,       -- HH:MM (24h, Asia/Kolkata)
    slot_duration_minutes INT NOT NULL DEFAULT 30 CHECK (slot_duration_minutes IN (15, 20, 30, 45, 60)),
    break_start TEXT,               -- Optional HH:MM
    break_end TEXT,                 -- Optional HH:MM
    updated_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (day_of_week)
);

-- 4. BLOCKED TIME SLOTS & HOLIDAYS
CREATE TABLE IF NOT EXISTS blocked_time_slots (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    block_date DATE NOT NULL,
    start_time TEXT,                -- NULL = full-day holiday
    end_time TEXT,                  -- NULL = full-day holiday
    reason TEXT NOT NULL,
    created_by UUID REFERENCES staff_users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_blocked_date ON blocked_time_slots(block_date);

-- 5. APPOINTMENTS
CREATE TABLE IF NOT EXISTS appointments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    appointment_code TEXT UNIQUE NOT NULL,
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    appointment_date DATE NOT NULL,
    start_time TEXT NOT NULL,       -- HH:MM (Asia/Kolkata)
    end_time TEXT NOT NULL,         -- HH:MM (Asia/Kolkata)
    timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
    consultation_mode TEXT NOT NULL CHECK (consultation_mode IN ('offline', 'online')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'cancelled', 'completed', 'no_show')),
    ticket_token TEXT UNIQUE NOT NULL,
    google_event_id TEXT,
    google_meet_link TEXT,
    calendar_sync_status TEXT NOT NULL DEFAULT 'not_applicable'
        CHECK (calendar_sync_status IN ('not_applicable', 'pending', 'created', 'failed', 'not_configured', 'cancelled')),
    calendar_error TEXT,
    reminder_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (reminder_status IN ('pending', 'scheduled', 'sent', 'failed', 'skipped')),
    sheet_sync_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (sheet_sync_status IN ('pending', 'synced', 'failed', 'not_configured')),
    notes TEXT,
    confirmed_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    cancelled_at TIMESTAMPTZ,
    cancellation_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Concurrency-safe prevention of overlapping exact slot reservations
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_appointment_slot
    ON appointments(appointment_date, start_time)
    WHERE status IN ('pending', 'confirmed');

CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_patient ON appointments(patient_id);
CREATE INDEX IF NOT EXISTS idx_appointments_status ON appointments(status);

-- 6. NOTIFICATIONS LOG
CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    patient_id UUID REFERENCES patients(id) ON DELETE SET NULL,
    appointment_id UUID REFERENCES appointments(id) ON DELETE SET NULL,
    channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
    event_type TEXT NOT NULL,
    recipient TEXT NOT NULL,
    subject TEXT,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed', 'not_configured', 'skipped_consent', 'cancelled')),
    delivery_status TEXT,
    provider_message_id TEXT,
    error_message TEXT,
    attempts INT NOT NULL DEFAULT 0,
    last_attempt_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_status ON notifications(status);
CREATE INDEX IF NOT EXISTS idx_notifications_appt ON notifications(appointment_id);

-- 7. REVIEW TOKENS (issued only after consultation completed)
CREATE TABLE IF NOT EXISTS review_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token TEXT UNIQUE NOT NULL,
    appointment_id UUID UNIQUE NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. REVIEWS
CREATE TABLE IF NOT EXISTS reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    review_code TEXT UNIQUE NOT NULL,
    patient_id UUID NOT NULL REFERENCES patients(id) ON DELETE RESTRICT,
    appointment_id UUID UNIQUE NOT NULL REFERENCES appointments(id) ON DELETE RESTRICT,
    patient_name TEXT NOT NULL,
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
    written_feedback TEXT NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'received' CHECK (review_status IN ('received', 'reviewed', 'approved')),
    publication_consent BOOLEAN NOT NULL DEFAULT FALSE,
    sheet_sync_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (sheet_sync_status IN ('pending', 'synced', 'failed', 'not_configured')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. REMINDER JOBS
CREATE TABLE IF NOT EXISTS reminder_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    appointment_id UUID NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
    reminder_type TEXT NOT NULL,    -- e.g. '24h_before', '2h_before'
    channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
    scheduled_for TIMESTAMPTZ NOT NULL,
    status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'sent', 'failed', 'cancelled', 'not_configured', 'skipped_consent')),
    attempts INT NOT NULL DEFAULT 0,
    last_error TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (appointment_id, reminder_type, channel)
);

CREATE INDEX IF NOT EXISTS idx_reminder_jobs_due ON reminder_jobs(status, scheduled_for);

-- 10. AUDIT LOGS
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_staff_id UUID REFERENCES staff_users(id) ON DELETE SET NULL,
    actor_email TEXT,
    actor_role TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

-- 11. GOOGLE SPREADSHEET REGISTRY (for rollover tracking)
CREATE TABLE IF NOT EXISTS spreadsheet_registry (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    registry_type TEXT NOT NULL CHECK (registry_type IN ('patients_appointments', 'reviews')),
    spreadsheet_id TEXT UNIQUE NOT NULL,
    spreadsheet_title TEXT NOT NULL,
    drive_folder_id TEXT,
    row_count INT NOT NULL DEFAULT 0,
    max_rows_threshold INT NOT NULL DEFAULT 50000,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    rolled_over_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 12. SYNC QUEUE (for Google Sheets / Calendar retries)
CREATE TABLE IF NOT EXISTS sync_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    target TEXT NOT NULL CHECK (target IN ('sheets_patients', 'sheets_reviews', 'google_calendar')),
    entity_id TEXT NOT NULL,
    operation TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'not_configured')),
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 5,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
