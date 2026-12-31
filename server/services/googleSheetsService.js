"use strict";

const { config } = require("../config");
const { generateId } = require("../security");
const { isGoogleOAuthConfigured, getGoogleAccessToken } = require("./googleAuth");

const PATIENT_APPOINTMENT_HEADERS = [
  "Patient ID",
  "Patient Name",
  "Contact Number",
  "Sex",
  "Email",
  "Health Concern",
  "Registration Date",
  "Appointment ID",
  "Appointment Date",
  "Start Time",
  "End Time",
  "Consultation Mode",
  "Google Meet Link",
  "Ticket Link",
  "Appointment Status",
  "Reminder Status",
  "Created At",
  "Updated At",
];

const REVIEW_HEADERS = [
  "Review ID",
  "Patient ID",
  "Appointment ID",
  "Patient Name",
  "Rating",
  "Written Feedback",
  "Review Date",
  "Review Status",
  "Publication Consent",
];

async function createSpreadsheetWithHeaders({ accessToken, title, headers, driveFolderId }) {
  const createResp = await fetch("https://sheets.googleapis.com/v4/spreadsheets", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      properties: { title },
      sheets: [{ properties: { title: "Records", gridProperties: { frozenRowCount: 1 } } }],
    }),
  });

  const created = await createResp.json().catch(() => ({}));
  if (!createResp.ok || !created.spreadsheetId) {
    throw new Error(created?.error?.message || `Failed to create spreadsheet (${createResp.status})`);
  }

  const spreadsheetId = created.spreadsheetId;

  // Write headers
  await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/Records!A1:append?valueInputOption=USER_ENTERED`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ values: [headers] }),
    }
  );

  // Move into clinic Drive folder if provided
  if (driveFolderId) {
    await fetch(
      `https://www.googleapis.com/drive/v3/files/${spreadsheetId}?addParents=${encodeURIComponent(
        driveFolderId
      )}&removeParents=root`,
      {
        method: "PATCH",
        headers: { Authorization: `Bearer ${accessToken}` },
      }
    ).catch(() => {});
  }

  return { spreadsheetId, title };
}

/**
 * Ensures an active spreadsheet exists for `registryType` ('patients_appointments' or 'reviews'),
 * and performs automatic safe rollover when row_count >= max_rows_threshold.
 */
async function ensureActiveSpreadsheet(db, registryType, forceRollover = false) {
  const tokenResult = await getGoogleAccessToken();
  if (!tokenResult.ok) return { ok: false, status: tokenResult.status, error: tokenResult.error };

  const active = db
    .prepare(
      "SELECT * FROM spreadsheet_registry WHERE registry_type = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 1"
    )
    .get(registryType);

  const isPatients = registryType === "patients_appointments";
  const prefix = isPatients
    ? config.sheets.patientsTitlePrefix
    : config.sheets.reviewsTitlePrefix;
  const headers = isPatients ? PATIENT_APPOINTMENT_HEADERS : REVIEW_HEADERS;
  const configuredId = isPatients
    ? config.sheets.patientsSpreadsheetId
    : config.sheets.reviewsSpreadsheetId;

  const needsRollover =
    forceRollover ||
    (active && active.row_count >= (active.max_rows_threshold || config.sheets.maxRowsThreshold));

  if (active && !needsRollover) {
    return { ok: true, accessToken: tokenResult.accessToken, sheet: active };
  }

  // Register pre-configured spreadsheet ID first if no active registry entry exists
  if (!active && configuredId && !forceRollover) {
    const id = generateId();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO spreadsheet_registry
        (id, registry_type, spreadsheet_id, spreadsheet_title, drive_folder_id, row_count, max_rows_threshold, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?)
    `).run(
      id,
      registryType,
      configuredId,
      prefix,
      config.google.driveFolderId || null,
      config.sheets.maxRowsThreshold,
      now
    );
    const createdRow = db.prepare("SELECT * FROM spreadsheet_registry WHERE id = ?").get(id);
    return { ok: true, accessToken: tokenResult.accessToken, sheet: createdRow };
  }

  // Create new spreadsheet (initial or rollover)
  const suffix = new Date().toISOString().slice(0, 10);
  const partNumber =
    db
      .prepare("SELECT COUNT(*) as c FROM spreadsheet_registry WHERE registry_type = ?")
      .get(registryType).c + 1;
  const title = partNumber === 1 ? prefix : `${prefix}_Part${partNumber}_${suffix}`;

  try {
    const created = await createSpreadsheetWithHeaders({
      accessToken: tokenResult.accessToken,
      title,
      headers,
      driveFolderId: config.google.driveFolderId || null,
    });

    const now = new Date().toISOString();
    if (active) {
      db.prepare(
        "UPDATE spreadsheet_registry SET is_active = 0, rolled_over_at = ? WHERE id = ?"
      ).run(now, active.id);
    }

    const newId = generateId();
    db.prepare(`
      INSERT INTO spreadsheet_registry
        (id, registry_type, spreadsheet_id, spreadsheet_title, drive_folder_id, row_count, max_rows_threshold, is_active, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, 1, ?)
    `).run(
      newId,
      registryType,
      created.spreadsheetId,
      created.title,
      config.google.driveFolderId || null,
      config.sheets.maxRowsThreshold,
      now
    );

    const newSheet = db.prepare("SELECT * FROM spreadsheet_registry WHERE id = ?").get(newId);
    return { ok: true, accessToken: tokenResult.accessToken, sheet: newSheet, rolledOver: Boolean(active) };
  } catch (err) {
    return { ok: false, status: "failed", error: err.message };
  }
}

async function appendRowToRegistry(db, { registryType, rowValues, entityId, operation }) {
  const now = new Date().toISOString();
  const target = registryType === "patients_appointments" ? "sheets_patients" : "sheets_reviews";

  if (!isGoogleOAuthConfigured()) {
    db.prepare(`
      INSERT INTO sync_queue
        (id, target, entity_id, operation, payload_json, status, attempts, max_attempts, next_attempt_at, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'not_configured', 0, 5, ?, ?, ?, ?)
    `).run(
      generateId(),
      target,
      entityId,
      operation,
      JSON.stringify({ rowValues }),
      now,
      "Google Sheets/Drive OAuth2 credentials not configured.",
      now,
      now
    );
    return { ok: false, status: "not_configured", error: "Google Sheets/Drive OAuth2 credentials not configured." };
  }

  const ensured = await ensureActiveSpreadsheet(db, registryType, false);
  if (!ensured.ok) {
    db.prepare(`
      INSERT INTO sync_queue
        (id, target, entity_id, operation, payload_json, status, attempts, max_attempts, next_attempt_at, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'failed', 1, 5, ?, ?, ?, ?)
    `).run(
      generateId(),
      target,
      entityId,
      operation,
      JSON.stringify({ rowValues }),
      new Date(Date.now() + 5 * 60_000).toISOString(),
      ensured.error,
      now,
      now
    );
    return { ok: false, status: ensured.status, error: ensured.error };
  }

  try {
    const resp = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${ensured.sheet.spreadsheet_id}/values/Records!A1:append?valueInputOption=USER_ENTERED`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ensured.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
      }
    );

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error?.message || `Sheets append failed (${resp.status})`);
    }

    db.prepare("UPDATE spreadsheet_registry SET row_count = row_count + 1 WHERE id = ?").run(
      ensured.sheet.id
    );

    return { ok: true, status: "synced", spreadsheetId: ensured.sheet.spreadsheet_id };
  } catch (err) {
    db.prepare(`
      INSERT INTO sync_queue
        (id, target, entity_id, operation, payload_json, status, attempts, max_attempts, next_attempt_at, last_error, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'failed', 1, 5, ?, ?, ?, ?)
    `).run(
      generateId(),
      target,
      entityId,
      operation,
      JSON.stringify({ rowValues }),
      new Date(Date.now() + 5 * 60_000).toISOString(),
      err.message,
      now,
      now
    );
    return { ok: false, status: "failed", error: err.message };
  }
}

async function syncPatientRegistration(db, patient) {
  const rowValues = [
    patient.patient_code,
    patient.full_name,
    patient.phone_number,
    patient.sex,
    patient.email,
    patient.health_concern,
    patient.created_at,
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "Registered",
    "Not Applicable",
    patient.created_at,
    patient.updated_at,
  ];
  return appendRowToRegistry(db, {
    registryType: "patients_appointments",
    rowValues,
    entityId: patient.id,
    operation: "patient_registered",
  });
}

async function syncAppointmentRecord(db, patient, appointment, ticketUrl) {
  const rowValues = [
    patient.patient_code,
    patient.full_name,
    patient.phone_number,
    patient.sex,
    patient.email,
    patient.health_concern,
    patient.created_at,
    appointment.appointment_code,
    appointment.appointment_date,
    appointment.start_time,
    appointment.end_time,
    appointment.consultation_mode === "online" ? "Online" : "Offline",
    appointment.google_meet_link || "",
    ticketUrl || "",
    appointment.status,
    appointment.reminder_status,
    appointment.created_at,
    appointment.updated_at,
  ];
  const res = await appendRowToRegistry(db, {
    registryType: "patients_appointments",
    rowValues,
    entityId: appointment.id,
    operation: `appointment_${appointment.status}`,
  });
  db.prepare("UPDATE appointments SET sheet_sync_status = ? WHERE id = ?").run(
    res.status,
    appointment.id
  );
  return res;
}

async function syncReviewRecord(db, patient, appointment, review) {
  const rowValues = [
    review.review_code,
    patient.patient_code,
    appointment.appointment_code,
    review.patient_name,
    review.rating,
    review.written_feedback,
    review.created_at,
    review.review_status,
    review.publication_consent ? "Yes" : "No",
  ];
  const res = await appendRowToRegistry(db, {
    registryType: "reviews",
    rowValues,
    entityId: review.id,
    operation: "review_submitted",
  });
  db.prepare("UPDATE reviews SET sheet_sync_status = ? WHERE id = ?").run(
    res.status,
    review.id
  );
  return res;
}

module.exports = {
  PATIENT_APPOINTMENT_HEADERS,
  REVIEW_HEADERS,
  ensureActiveSpreadsheet,
  syncPatientRegistration,
  syncAppointmentRecord,
  syncReviewRecord,
};
