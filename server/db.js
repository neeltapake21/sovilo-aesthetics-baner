"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { config } = require("./config");
const { hashPassword, generateId } = require("./security");

let dbInstance = null;

function initDatabase(customPath) {
  const dbPath = customPath || config.databasePath;
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS staff_users (
      id TEXT PRIMARY KEY,
      staff_code TEXT UNIQUE NOT NULL,
      email TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'receptionist', 'doctor')),
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS staff_sessions (
      id TEXT PRIMARY KEY,
      staff_user_id TEXT NOT NULL,
      token_hash TEXT UNIQUE NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (staff_user_id) REFERENCES staff_users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS patients (
      id TEXT PRIMARY KEY,
      patient_code TEXT UNIQUE NOT NULL,
      full_name TEXT NOT NULL,
      phone_number TEXT NOT NULL,
      wa_number TEXT NOT NULL,
      sex TEXT NOT NULL CHECK (sex IN ('Female', 'Male', 'Other', 'Prefer not to say')),
      email TEXT NOT NULL,
      health_concern TEXT NOT NULL,
      privacy_consent INTEGER NOT NULL DEFAULT 0,
      communication_consent INTEGER NOT NULL DEFAULT 0,
      registration_source TEXT NOT NULL DEFAULT 'website',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_patients_phone ON patients(phone_number);
    CREATE INDEX IF NOT EXISTS idx_patients_email ON patients(email);

    CREATE TABLE IF NOT EXISTS doctor_availability (
      day_of_week INTEGER PRIMARY KEY CHECK (day_of_week BETWEEN 0 AND 6),
      is_open INTEGER NOT NULL DEFAULT 1,
      open_time TEXT NOT NULL,
      close_time TEXT NOT NULL,
      slot_duration_minutes INTEGER NOT NULL DEFAULT 30,
      break_start TEXT,
      break_end TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS blocked_time_slots (
      id TEXT PRIMARY KEY,
      block_date TEXT NOT NULL,
      start_time TEXT,
      end_time TEXT,
      reason TEXT NOT NULL,
      created_by TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_blocked_date ON blocked_time_slots(block_date);

    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY,
      appointment_code TEXT UNIQUE NOT NULL,
      patient_id TEXT NOT NULL,
      appointment_date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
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
      confirmed_at TEXT,
      completed_at TEXT,
      cancelled_at TEXT,
      cancellation_reason TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE RESTRICT
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_active_appointment_slot
      ON appointments(appointment_date, start_time)
      WHERE status IN ('pending', 'confirmed');

    CREATE INDEX IF NOT EXISTS idx_appointments_date ON appointments(appointment_date);
    CREATE INDEX IF NOT EXISTS idx_appointments_patient ON appointments(patient_id);
    CREATE INDEX IF NOT EXISTS idx_appointments_status ON appointments(status);

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      patient_id TEXT,
      appointment_id TEXT,
      channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
      event_type TEXT NOT NULL,
      recipient TEXT NOT NULL,
      subject TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'failed', 'not_configured', 'skipped_consent', 'cancelled')),
      provider_message_id TEXT,
      error_message TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_attempt_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE SET NULL,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE SET NULL
    );

    CREATE INDEX IF NOT EXISTS idx_notifications_status ON notifications(status);
    CREATE INDEX IF NOT EXISTS idx_notifications_appt ON notifications(appointment_id);

    CREATE TABLE IF NOT EXISTS review_tokens (
      id TEXT PRIMARY KEY,
      token TEXT UNIQUE NOT NULL,
      appointment_id TEXT UNIQUE NOT NULL,
      patient_id TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE CASCADE,
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      review_code TEXT UNIQUE NOT NULL,
      patient_id TEXT NOT NULL,
      appointment_id TEXT UNIQUE NOT NULL,
      patient_name TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      written_feedback TEXT NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'received' CHECK (review_status IN ('received', 'reviewed', 'approved')),
      publication_consent INTEGER NOT NULL DEFAULT 0,
      sheet_sync_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (sheet_sync_status IN ('pending', 'synced', 'failed', 'not_configured')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE RESTRICT,
      FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE RESTRICT
    );

    CREATE TABLE IF NOT EXISTS reminder_jobs (
      id TEXT PRIMARY KEY,
      appointment_id TEXT NOT NULL,
      reminder_type TEXT NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'email')),
      scheduled_for TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'sent', 'failed', 'cancelled', 'not_configured', 'skipped_consent')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      sent_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (appointment_id, reminder_type, channel),
      FOREIGN KEY (appointment_id) REFERENCES appointments(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_reminder_jobs_due ON reminder_jobs(status, scheduled_for);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_staff_id TEXT,
      actor_email TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);

    CREATE TABLE IF NOT EXISTS spreadsheet_registry (
      id TEXT PRIMARY KEY,
      registry_type TEXT NOT NULL CHECK (registry_type IN ('patients_appointments', 'reviews')),
      spreadsheet_id TEXT UNIQUE NOT NULL,
      spreadsheet_title TEXT NOT NULL,
      drive_folder_id TEXT,
      row_count INTEGER NOT NULL DEFAULT 0,
      max_rows_threshold INTEGER NOT NULL DEFAULT 50000,
      is_active INTEGER NOT NULL DEFAULT 1,
      rolled_over_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sync_queue (
      id TEXT PRIMARY KEY,
      target TEXT NOT NULL CHECK (target IN ('sheets_patients', 'sheets_reviews', 'google_calendar')),
      entity_id TEXT NOT NULL,
      operation TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'completed', 'failed', 'not_configured')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_attempt_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Non-destructive column migration for WhatsApp delivery receipts
  const notifCols = db.prepare("PRAGMA table_info(notifications)").all();
  if (!notifCols.some((c) => c.name === "delivery_status")) {
    db.exec("ALTER TABLE notifications ADD COLUMN delivery_status TEXT;");
  }

  seedDefaults(db);
  dbInstance = db;
  return db;
}

function seedDefaults(db) {
  const now = new Date().toISOString();

  // Seed weekly availability (Mon-Sat open 10:00-19:00, break 13:30-14:30, Sun closed)
  const availCount = db
    .prepare("SELECT COUNT(*) as c FROM doctor_availability")
    .get().c;
  if (availCount === 0) {
    const insertAvail = db.prepare(`
      INSERT INTO doctor_availability
        (day_of_week, is_open, open_time, close_time, slot_duration_minutes, break_start, break_end, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let day = 0; day <= 6; day++) {
      const isOpen = day === 0 ? 0 : 1; // Closed Sunday by default
      insertAvail.run(day, isOpen, "10:00", "19:00", 30, "13:30", "14:30", now);
    }
  }

  // Seed bootstrap staff users ONLY if table is empty
  const staffCount = db.prepare("SELECT COUNT(*) as c FROM staff_users").get().c;
  if (staffCount === 0) {
    const insertStaff = db.prepare(`
      INSERT INTO staff_users
        (id, staff_code, email, full_name, role, password_hash, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);
    insertStaff.run(
      generateId(),
      "STF-ADMIN-01",
      config.auth.bootstrapAdminEmail.toLowerCase(),
      config.auth.bootstrapAdminName,
      "admin",
      hashPassword(config.auth.bootstrapAdminPassword),
      now,
      now
    );
    insertStaff.run(
      generateId(),
      "STF-RECEP-01",
      config.auth.bootstrapReceptionistEmail.toLowerCase(),
      "Front Desk Reception",
      "receptionist",
      hashPassword(config.auth.bootstrapReceptionistPassword),
      now,
      now
    );
    insertStaff.run(
      generateId(),
      "STF-DOC-01",
      config.auth.bootstrapDoctorEmail.toLowerCase(),
      "Dr. Suryawanshi",
      "doctor",
      hashPassword(config.auth.bootstrapDoctorPassword),
      now,
      now
    );
  }
}

function getDb() {
  if (!dbInstance) return initDatabase();
  return dbInstance;
}

function withTransaction(db, fn) {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // ignore rollback error
    }
    throw err;
  }
}

function logAudit(db, { actor, action, entityType, entityId, details = {} }) {
  db.prepare(`
    INSERT INTO audit_logs
      (id, actor_staff_id, actor_email, actor_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    generateId(),
    actor?.id || null,
    actor?.email || "system",
    actor?.role || "system",
    action,
    entityType,
    entityId || null,
    JSON.stringify(details),
    new Date().toISOString()
  );
}

module.exports = { initDatabase, getDb, withTransaction, logAudit };
