"use strict";

const crypto = require("node:crypto");
const { URL } = require("node:url");
const { config, getIntegrationStatus } = require("../server/config");
const {
  hashPassword,
  verifyPassword,
  generateToken,
  hashToken,
  generateCode,
  sanitizeText,
  validateEmail,
  normalizeAndValidatePhone,
} = require("../server/security");
const {
  isValidDateString,
  isValidTimeString,
  getISTDateString,
  getDayOfWeek,
  istToUtcIso,
  timeToMinutes,
  rangesOverlap,
  generateSlotsForDay,
  formatTime12h,
} = require("../server/timezone");
const {
  sendWhatsAppMessage,
  buildClinicEnquiryAlert,
  buildPatientEnquiryAck,
  buildOfflineConfirmation,
  buildOnlineConfirmation,
  buildAppointmentReminder,
  buildReviewInvitation,
  buildCancellationMessage,
  buildRescheduleMessage,
} = require("../server/services/whatsappService");
const { sendEmail } = require("../server/services/emailService");
const {
  isGoogleOAuthConfigured,
  getGoogleAccessToken,
} = require("../server/services/googleAuth");
const {
  createOnlineMeetEvent,
  updateCalendarEvent,
  cancelCalendarEvent,
} = require("../server/services/googleCalendarService");
const {
  getSupabaseConfig,
  sbSelect,
  sbSelectOne,
  sbCount,
  sbInsert,
  sbUpdate,
  sbDelete,
} = require("./supabase");

const enc = (v) => encodeURIComponent(String(v));

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (
    origin &&
    (config.allowedOrigins.includes(origin) || config.allowedOrigins.includes("*"))
  ) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

function sendJson(res, statusCode, data) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(data));
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
      return resolve(Buffer.from(JSON.stringify(req.body), "utf8"));
    }
    if (typeof req.body === "string") {
      return resolve(Buffer.from(req.body, "utf8"));
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJson(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) {
    return req.body;
  }
  const buf = await readRawBody(req);
  if (!buf.length) return {};
  return JSON.parse(buf.toString("utf8"));
}

function getPublicUrl(req) {
  if (process.env.PUBLIC_APP_URL) return process.env.PUBLIC_APP_URL.replace(/\/+$/, "");
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`;
  const host = req.headers.host || "localhost:5173";
  const proto = req.headers["x-forwarded-proto"] || "https";
  return `${proto}://${host}`;
}

async function logAudit({ actor, action, entityType, entityId, details = {} }) {
  try {
    await sbInsert("audit_logs", {
      actor_staff_id: actor?.id || null,
      actor_email: actor?.email || "system",
      actor_role: actor?.role || "system",
      action,
      entity_type: entityType,
      entity_id: entityId || null,
      details,
    });
  } catch {
    // non-fatal
  }
}

async function ensureBootstrapStaff() {
  const existing = await sbCount("staff_users");
  if (existing > 0) return;
  const users = [
    {
      staff_code: "STF-ADMIN-01",
      email: config.auth.bootstrapAdminEmail.toLowerCase(),
      full_name: config.auth.bootstrapAdminName,
      role: "admin",
      password_hash: hashPassword(config.auth.bootstrapAdminPassword),
      is_active: true,
    },
    {
      staff_code: "STF-RECEP-01",
      email: config.auth.bootstrapReceptionistEmail.toLowerCase(),
      full_name: "Front Desk Reception",
      role: "receptionist",
      password_hash: hashPassword(config.auth.bootstrapReceptionistPassword),
      is_active: true,
    },
    {
      staff_code: "STF-DOC-01",
      email: config.auth.bootstrapDoctorEmail.toLowerCase(),
      full_name: "Dr. Suryawanshi",
      role: "doctor",
      password_hash: hashPassword(config.auth.bootstrapDoctorPassword),
      is_active: true,
    },
  ];
  for (const u of users) {
    try {
      await sbInsert("staff_users", u);
    } catch {
      // ignore race duplicate
    }
  }
}

async function getAuthenticatedStaff(req) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();
  const sess = await sbSelectOne(
    "staff_sessions",
    `token_hash=eq.${enc(tokenHash)}&revoked_at=is.null&expires_at=gt.${enc(nowIso)}&select=id,staff_user_id`
  );
  if (!sess) return null;
  const staff = await sbSelectOne(
    "staff_users",
    `id=eq.${enc(sess.staff_user_id)}&is_active=eq.true&select=id,staff_code,email,full_name,role`
  );
  if (!staff) return null;
  return { ...staff, session_id: sess.id };
}

async function requireRole(req, res, allowedRoles = ["admin", "receptionist", "doctor"]) {
  const staff = await getAuthenticatedStaff(req);
  if (!staff) {
    sendJson(res, 401, { error: "Authentication required. Please sign in to the clinic portal." });
    return null;
  }
  if (!allowedRoles.includes(staff.role)) {
    sendJson(res, 403, { error: "You do not have permission to perform this action." });
    return null;
  }
  return staff;
}

async function dispatchNotif({
  patientId = null,
  appointmentId = null,
  channel,
  eventType,
  recipient,
  subject = null,
  textBody,
  templateName = "",
  templateParams = [],
  requiresConsent = false,
  hasConsent = true,
}) {
  const now = new Date().toISOString();
  const payload = {
    textBody,
    subject,
    templateName: templateName || undefined,
    templateParams: templateParams.length ? templateParams : undefined,
  };

  if (requiresConsent && !hasConsent) {
    const saved = await sbInsert("notifications", {
      patient_id: patientId,
      appointment_id: appointmentId,
      channel,
      event_type: eventType,
      recipient,
      subject,
      payload,
      status: "skipped_consent",
      error_message: "Patient did not grant communication consent.",
      attempts: 0,
      last_attempt_at: now,
    });
    return { id: saved?.id, ok: false, status: "skipped_consent" };
  }

  const result =
    channel === "whatsapp"
      ? await sendWhatsAppMessage({
          to: recipient,
          text: textBody,
          templateName: templateName || undefined,
          templateParams,
        })
      : await sendEmail({
          to: recipient,
          subject: subject || "Clinic Notification",
          textBody,
        });

  const saved = await sbInsert("notifications", {
    patient_id: patientId,
    appointment_id: appointmentId,
    channel,
    event_type: eventType,
    recipient,
    subject,
    payload,
    status: result.status,
    provider_message_id: result.providerMessageId || null,
    error_message: result.error || null,
    attempts: 1,
    last_attempt_at: now,
  });

  return { id: saved?.id, ...result };
}

async function appendSheetRow({ spreadsheetId, registryType, rowValues, entityId, operation }) {
  if (!isGoogleOAuthConfigured() || !spreadsheetId) {
    try {
      await sbInsert("sync_queue", {
        target: registryType === "patients_appointments" ? "sheets_patients" : "sheets_reviews",
        entity_id: entityId,
        operation,
        payload: { rowValues },
        status: "not_configured",
        attempts: 0,
        last_error: "Google Sheets OAuth2 or spreadsheet ID is not configured.",
      });
    } catch {
      // non-fatal
    }
    return { ok: false, status: "not_configured" };
  }

  const tok = await getGoogleAccessToken();
  if (!tok.ok) return { ok: false, status: tok.status, error: tok.error };

  try {
    const resp = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/Records!A1:append?valueInputOption=USER_ENTERED`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tok.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ values: [rowValues] }),
      }
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data?.error?.message || `Sheets append failed (${resp.status})`);
    return { ok: true, status: "synced" };
  } catch (err) {
    try {
      await sbInsert("sync_queue", {
        target: registryType === "patients_appointments" ? "sheets_patients" : "sheets_reviews",
        entity_id: entityId,
        operation,
        payload: { rowValues },
        status: "failed",
        attempts: 1,
        last_error: err.message,
      });
    } catch {
      // non-fatal
    }
    return { ok: false, status: "failed", error: err.message };
  }
}

async function getAvailabilityForDate(dateStr, { excludeAppointmentId = null } = {}) {
  if (!isValidDateString(dateStr)) {
    return { valid: false, error: "Invalid date format. Use YYYY-MM-DD.", slots: [] };
  }
  const todayIST = getISTDateString();
  if (dateStr < todayIST) {
    return {
      valid: true,
      date: dateStr,
      timezone: config.clinic.timezone,
      isOpen: false,
      closedReason: "Cannot book appointments in the past.",
      slots: [],
    };
  }
  const dow = getDayOfWeek(dateStr);
  const avail = await sbSelectOne("doctor_availability", `day_of_week=eq.${dow}`);
  if (!avail || !avail.is_open) {
    return {
      valid: true,
      date: dateStr,
      timezone: config.clinic.timezone,
      isOpen: false,
      closedReason: "Clinic is closed on this day.",
      slots: [],
    };
  }

  const blocks = await sbSelect("blocked_time_slots", `block_date=eq.${enc(dateStr)}`);
  const fullDay = blocks.find((b) => !b.start_time || !b.end_time);
  if (fullDay) {
    return {
      valid: true,
      date: dateStr,
      timezone: config.clinic.timezone,
      isOpen: false,
      closedReason: fullDay.reason || "Clinic is unavailable on this date.",
      slots: [],
    };
  }

  let apptQuery = `appointment_date=eq.${enc(dateStr)}&status=in.(pending,confirmed)&select=id,start_time,end_time`;
  if (excludeAppointmentId) apptQuery += `&id=neq.${enc(excludeAppointmentId)}`;
  const booked = await sbSelect("appointments", apptQuery);

  const candidateSlots = generateSlotsForDay(avail);
  const nowMs = Date.now();
  const slots = candidateSlots.map((slot) => {
    const startMin = timeToMinutes(slot.startTime);
    const endMin = timeToMinutes(slot.endTime);
    const isBlocked = blocks.some((b) =>
      rangesOverlap(startMin, endMin, timeToMinutes(b.start_time), timeToMinutes(b.end_time))
    );
    const isBooked = booked.some((a) =>
      rangesOverlap(startMin, endMin, timeToMinutes(a.start_time), timeToMinutes(a.end_time))
    );
    const slotUtcMs = new Date(istToUtcIso(dateStr, slot.startTime)).getTime();
    const isPastTime = slotUtcMs <= nowMs + 5 * 60_000;
    return {
      startTime: slot.startTime,
      endTime: slot.endTime,
      label: slot.label,
      available: !isPastTime && !isBlocked && !isBooked,
      reason: isPastTime ? "past" : isBlocked ? "blocked" : isBooked ? "booked" : null,
    };
  });

  return {
    valid: true,
    date: dateStr,
    timezone: config.clinic.timezone,
    isOpen: true,
    slotDurationMinutes: avail.slot_duration_minutes,
    openTime: avail.open_time,
    closeTime: avail.close_time,
    breakStart: avail.break_start,
    breakEnd: avail.break_end,
    slots,
  };
}

async function scheduleReminders(appt) {
  await sbUpdate(
    "reminder_jobs",
    `appointment_id=eq.${enc(appt.id)}&status=eq.scheduled`,
    { status: "cancelled" }
  );
  const apptUtcMs = new Date(istToUtcIso(appt.appointment_date, appt.start_time)).getTime();
  let count = 0;
  for (const offsetHours of config.reminders.offsetsHours) {
    const scheduledMs = apptUtcMs - offsetHours * 60 * 60 * 1000;
    if (scheduledMs <= Date.now()) continue;
    const scheduledFor = new Date(scheduledMs).toISOString();
    const reminderType = `${offsetHours}h_before`;
    for (const channel of ["whatsapp", "email"]) {
      try {
        await sbInsert("reminder_jobs", {
          appointment_id: appt.id,
          reminder_type: reminderType,
          channel,
          scheduled_for: scheduledFor,
          status: "scheduled",
          attempts: 0,
        });
        count += 1;
      } catch {
        // ignore unique duplicate
      }
    }
  }
  await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, {
    reminder_status: count > 0 ? "scheduled" : "skipped",
  });
  return count;
}

async function processDueReminders() {
  const nowIso = new Date().toISOString();
  const dueJobs = await sbSelect(
    "reminder_jobs",
    `status=eq.scheduled&scheduled_for=lte.${enc(nowIso)}&limit=25`
  );
  let processed = 0;
  for (const job of dueJobs) {
    processed += 1;
    const appt = await sbSelectOne("appointments", `id=eq.${enc(job.appointment_id)}`);
    if (!appt || appt.status !== "confirmed") {
      await sbUpdate("reminder_jobs", `id=eq.${enc(job.id)}`, { status: "cancelled" });
      continue;
    }
    const patient = await sbSelectOne("patients", `id=eq.${enc(appt.patient_id)}`);
    if (!patient) continue;
    const startLabel = formatTime12h(appt.start_time);
    const endLabel = formatTime12h(appt.end_time);
    const textBody = buildAppointmentReminder({
      patientName: patient.full_name,
      date: appt.appointment_date,
      startLabel,
      endLabel,
      mode: appt.consultation_mode,
      meetLink: appt.google_meet_link,
    });
    const waNumber = String(patient.phone_number || "").replace(/\D/g, "");
    const recipient = job.channel === "whatsapp" ? waNumber : patient.email;
    const notif = await dispatchNotif({
      patientId: patient.id,
      appointmentId: appt.id,
      channel: job.channel,
      eventType: `reminder_${job.reminder_type}`,
      recipient,
      subject: `Appointment Reminder — ${config.clinic.name}, Baner (${appt.appointment_date})`,
      textBody,
      templateName: job.channel === "whatsapp" ? config.whatsapp.templates.reminder : "",
      templateParams:
        job.channel === "whatsapp"
          ? [patient.full_name, appt.appointment_date, `${startLabel} – ${endLabel}`, appt.consultation_mode]
          : [],
      requiresConsent: true,
      hasConsent: Boolean(patient.communication_consent),
    });
    await sbUpdate("reminder_jobs", `id=eq.${enc(job.id)}`, {
      status: notif.status,
      attempts: (job.attempts || 0) + 1,
      last_error: notif.error || null,
      sent_at: notif.ok ? new Date().toISOString() : null,
    });
    if (notif.ok) {
      await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, { reminder_status: "sent" });
    }
  }
  return { processed };
}

module.exports = async function handler(req, res) {
  setCorsHeaders(req, res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }

  const url = new URL(req.url || "/", `https://${req.headers.host || "localhost"}`);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";
  const method = req.method || "GET";
  const publicAppUrl = getPublicUrl(req);

  try {
    // ==================== HEALTH & CONFIG ====================
    if (method === "GET" && (pathname === "/api/health" || pathname === "/health")) {
      const sb = getSupabaseConfig();
      return sendJson(res, 200, {
        status: "ok",
        service: "sovilo-clinic-api-vercel",
        timezone: config.clinic.timezone,
        database: { provider: "supabase", configured: sb.configured },
        integrations: getIntegrationStatus(),
      });
    }

    if (method === "GET" && pathname === "/api/clinic/config") {
      return sendJson(res, 200, {
        name: config.clinic.name,
        displayTitle: config.clinic.displayTitle,
        address: config.clinic.address,
        phone: config.clinic.phone,
        whatsappNumber: config.clinic.whatsappNumber,
        email: config.clinic.email,
        timezone: config.clinic.timezone,
        googleReviewUrl: config.clinic.googleReviewUrl || null,
        integrations: getIntegrationStatus(),
      });
    }

    // ==================== WHATSAPP WEBHOOK ====================
    if (method === "GET" && pathname === "/api/webhooks/whatsapp") {
      const mode = url.searchParams.get("hub.mode");
      const verifyToken = url.searchParams.get("hub.verify_token");
      const challenge = url.searchParams.get("hub.challenge") || "";
      if (!config.whatsapp.webhookVerifyToken) {
        return sendJson(res, 503, { error: "WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured." });
      }
      if (mode === "subscribe" && verifyToken === config.whatsapp.webhookVerifyToken) {
        res.statusCode = 200;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        return res.end(challenge);
      }
      return sendJson(res, 403, { error: "Webhook verification failed." });
    }

    if (method === "POST" && pathname === "/api/webhooks/whatsapp") {
      const rawBuf = await readRawBody(req);
      if (config.whatsapp.appSecret) {
        const sigHeader = String(req.headers["x-hub-signature-256"] || "");
        const expected =
          "sha256=" +
          crypto.createHmac("sha256", config.whatsapp.appSecret).update(rawBuf).digest("hex");
        const sigBuf = Buffer.from(sigHeader, "utf8");
        const expBuf = Buffer.from(expected, "utf8");
        if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
          return sendJson(res, 401, { error: "Invalid webhook signature." });
        }
      }
      const payload = rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : {};
      let updated = 0;
      for (const entry of payload.entry || []) {
        for (const change of entry.changes || []) {
          for (const st of change?.value?.statuses || []) {
            if (!st.id || !st.status) continue;
            const mapped =
              st.status === "failed"
                ? "failed"
                : ["sent", "delivered", "read"].includes(st.status)
                ? "sent"
                : null;
            if (!mapped) continue;
            const errMsg = st?.errors?.[0]?.title || st?.errors?.[0]?.message || null;
            const patch = {
              status: mapped,
              delivery_status: st.status,
              last_attempt_at: new Date().toISOString(),
            };
            if (errMsg) patch.error_message = errMsg;
            const rows = await sbUpdate(
              "notifications",
              `provider_message_id=eq.${enc(st.id)}`,
              patch
            );
            updated += rows.length;
          }
        }
      }
      return sendJson(res, 200, { ok: true, updated });
    }

    // ==================== VERCEL CRON: REMINDERS ====================
    if (method === "GET" && pathname === "/api/cron/reminders") {
      const result = await processDueReminders();
      return sendJson(res, 200, { ok: true, ...result });
    }

    // ==================== PATIENT REGISTRATION ====================
    if (method === "POST" && pathname === "/api/patients/register") {
      const body = await readJson(req);
      const fullName = sanitizeText(body.fullName || body.name, 120);
      const email = sanitizeText(body.email, 254).toLowerCase();
      const sex = sanitizeText(body.sex, 32);
      const healthConcern = sanitizeText(body.healthConcern, 2000);
      const privacyConsent = Boolean(body.privacyConsent);
      const communicationConsent = Boolean(body.communicationConsent);

      const errors = {};
      if (!fullName || fullName.length < 2) errors.fullName = "Please enter your full name.";
      const phoneCheck = normalizeAndValidatePhone(body.phone || body.contactNumber);
      if (!phoneCheck.valid) errors.phone = phoneCheck.error;
      if (!["Female", "Male", "Other", "Prefer not to say"].includes(sex)) {
        errors.sex = "Please select a valid option for sex.";
      }
      if (!validateEmail(email)) errors.email = "Please enter a valid email address.";
      if (!healthConcern || healthConcern.length < 5) {
        errors.healthConcern = "Please briefly describe your health concern (min 5 characters).";
      }
      if (!privacyConsent) errors.privacyConsent = "You must accept the privacy notice to register.";
      if (Object.keys(errors).length > 0) {
        return sendJson(res, 400, { error: "Validation failed.", fields: errors });
      }

      const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
      const dup = await sbSelectOne(
        "patients",
        `email=eq.${enc(email)}&phone_number=eq.${enc(phoneCheck.normalized)}&created_at=gte.${enc(twoMinAgo)}&order=created_at.desc&limit=1`
      );
      if (dup) {
        return sendJson(res, 200, {
          duplicatePrevented: true,
          patient: {
            id: dup.id,
            patientCode: dup.patient_code,
            fullName: dup.full_name,
            email: dup.email,
            phoneNumber: dup.phone_number,
            communicationConsent: Boolean(dup.communication_consent),
          },
          message: "Your registration was already received. Please proceed to select your date and consultation mode.",
        });
      }

      const patient = await sbInsert("patients", {
        patient_code: generateCode("PAT"),
        full_name: fullName,
        phone_number: phoneCheck.normalized,
        sex,
        email,
        health_concern: healthConcern,
        privacy_consent: privacyConsent,
        communication_consent: communicationConsent,
        registration_source: "website",
      });

      const sheetResult = await appendSheetRow({
        spreadsheetId: config.sheets.patientsSpreadsheetId,
        registryType: "patients_appointments",
        entityId: patient.id,
        operation: "patient_registered",
        rowValues: [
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
        ],
      });

      const clinicAlert = await dispatchNotif({
        patientId: patient.id,
        channel: "whatsapp",
        eventType: "clinic_enquiry_alert",
        recipient: config.clinic.whatsappNumber,
        textBody: buildClinicEnquiryAlert({
          patientName: patient.full_name,
          phone: patient.phone_number,
          email: patient.email,
        }),
        templateName: config.whatsapp.templates.clinicAlert,
        templateParams: [patient.full_name, patient.phone_number, patient.email],
      });

      const patientAck = await dispatchNotif({
        patientId: patient.id,
        channel: "whatsapp",
        eventType: "patient_enquiry_ack",
        recipient: phoneCheck.waNumber,
        textBody: buildPatientEnquiryAck({ patientName: patient.full_name }),
        templateName: config.whatsapp.templates.enquiryAck,
        templateParams: [patient.full_name],
        requiresConsent: true,
        hasConsent: Boolean(patient.communication_consent),
      });

      return sendJson(res, 201, {
        patient: {
          id: patient.id,
          patientCode: patient.patient_code,
          fullName: patient.full_name,
          email: patient.email,
          phoneNumber: patient.phone_number,
          communicationConsent: Boolean(patient.communication_consent),
        },
        notifications: { clinicAlert: clinicAlert.status, patientAck: patientAck.status },
        sheetSync: sheetResult.status,
        message:
          "Registration saved successfully. Please select your preferred consultation mode, date, and available time slot.",
      });
    }

    // ==================== AVAILABILITY ====================
    if (method === "GET" && pathname === "/api/appointments/availability") {
      const date = url.searchParams.get("date") || getISTDateString();
      const excludeAppointmentId = url.searchParams.get("excludeAppointmentId") || null;
      const result = await getAvailabilityForDate(date, { excludeAppointmentId });
      if (!result.valid) return sendJson(res, 400, { error: result.error });
      return sendJson(res, 200, result);
    }

    // ==================== BOOK APPOINTMENT ====================
    if (method === "POST" && pathname === "/api/appointments/book") {
      const body = await readJson(req);
      const patientId = sanitizeText(body.patientId, 64);
      const date = sanitizeText(body.appointmentDate, 10);
      const startTime = sanitizeText(body.startTime, 5);
      const mode = sanitizeText(body.consultationMode, 16).toLowerCase();
      const emailOverride = sanitizeText(body.email, 254).toLowerCase();

      if (!patientId) return sendJson(res, 400, { error: "Patient registration ID is required." });
      if (!isValidDateString(date)) return sendJson(res, 400, { error: "Invalid appointment date." });
      if (!isValidTimeString(startTime)) return sendJson(res, 400, { error: "Invalid start time." });
      if (!["offline", "online"].includes(mode)) {
        return sendJson(res, 400, { error: "Consultation mode must be 'offline' or 'online'." });
      }

      const patient = await sbSelectOne("patients", `id=eq.${enc(patientId)}`);
      if (!patient) return sendJson(res, 404, { error: "Patient registration not found." });

      const avail = await getAvailabilityForDate(date);
      if (!avail.valid || !avail.isOpen) {
        return sendJson(res, 409, { error: avail.closedReason || "Selected date is unavailable." });
      }
      const slot = avail.slots.find((s) => s.startTime === startTime);
      if (!slot || !slot.available) {
        return sendJson(res, 409, { error: "This time slot is no longer available." });
      }

      const effectiveEmail = emailOverride && validateEmail(emailOverride) ? emailOverride : patient.email;
      const ticketToken = generateToken(24);
      const appointmentCode = generateCode("APT");
      const now = new Date().toISOString();

      let appointment;
      try {
        appointment = await sbInsert("appointments", {
          appointment_code: appointmentCode,
          patient_id: patient.id,
          appointment_date: date,
          start_time: slot.startTime,
          end_time: slot.endTime,
          timezone: config.clinic.timezone,
          consultation_mode: mode,
          status: mode === "offline" ? "confirmed" : "pending",
          ticket_token: ticketToken,
          calendar_sync_status: mode === "offline" ? "not_applicable" : "pending",
          reminder_status: "pending",
          sheet_sync_status: "pending",
          confirmed_at: mode === "offline" ? now : null,
        });
      } catch (err) {
        if (err.statusCode === 409 || err.code === "23505") {
          return sendJson(res, 409, {
            error: "This time slot has just been booked. Please select another available slot.",
          });
        }
        throw err;
      }

      const ticketUrl = `${publicAppUrl}/ticket/${appointment.ticket_token}`;
      const startLabel = formatTime12h(appointment.start_time);
      const endLabel = formatTime12h(appointment.end_time);

      if (mode === "online") {
        const calRes = await createOnlineMeetEvent({
          appointmentCode: appointment.appointment_code,
          patientName: patient.full_name,
          patientEmail: effectiveEmail,
          date: appointment.appointment_date,
          startTime: appointment.start_time,
          endTime: appointment.end_time,
        });
        const patch = calRes.ok && calRes.meetLink
          ? {
              status: "confirmed",
              google_event_id: calRes.eventId,
              google_meet_link: calRes.meetLink,
              calendar_sync_status: "created",
              calendar_error: null,
              confirmed_at: new Date().toISOString(),
            }
          : {
              status: "pending",
              calendar_sync_status: calRes.status,
              calendar_error: calRes.error || "Calendar integration unavailable.",
            };
        const updated = await sbUpdate("appointments", `id=eq.${enc(appointment.id)}`, patch);
        if (updated[0]) appointment = updated[0];
      }

      let remindersScheduled = 0;
      if (appointment.status === "confirmed") {
        remindersScheduled = await scheduleReminders(appointment);
      }

      const sheetRes = await appendSheetRow({
        spreadsheetId: config.sheets.patientsSpreadsheetId,
        registryType: "patients_appointments",
        entityId: appointment.id,
        operation: `appointment_${appointment.status}`,
        rowValues: [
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
          ticketUrl,
          appointment.status,
          appointment.reminder_status,
          appointment.created_at,
          appointment.updated_at,
        ],
      });
      await sbUpdate("appointments", `id=eq.${enc(appointment.id)}`, {
        sheet_sync_status: sheetRes.status,
      });

      const waNumber = String(patient.phone_number || "").replace(/\D/g, "");
      let patientNotif = { status: "skipped" };
      let clinicNotif = { status: "skipped" };
      if (mode === "offline" && appointment.status === "confirmed") {
        patientNotif = await dispatchNotif({
          patientId: patient.id,
          appointmentId: appointment.id,
          channel: "whatsapp",
          eventType: "offline_appointment_confirmed",
          recipient: waNumber,
          textBody: buildOfflineConfirmation({
            patientName: patient.full_name,
            date: appointment.appointment_date,
            startLabel,
            endLabel,
            appointmentCode: appointment.appointment_code,
            ticketUrl,
          }),
          templateName: config.whatsapp.templates.offlineTicket,
          templateParams: [patient.full_name, appointment.appointment_date, `${startLabel} – ${endLabel}`, appointment.appointment_code, ticketUrl],
          requiresConsent: true,
          hasConsent: Boolean(patient.communication_consent),
        });
        clinicNotif = await dispatchNotif({
          patientId: patient.id,
          appointmentId: appointment.id,
          channel: "whatsapp",
          eventType: "clinic_offline_booking_alert",
          recipient: config.clinic.whatsappNumber,
          textBody: `*Offline Appointment Confirmed*\nID: ${appointment.appointment_code}\nPatient: ${patient.full_name}\nDate: ${appointment.appointment_date}\nTime: ${startLabel} – ${endLabel}`,
        });
      } else if (mode === "online" && appointment.status === "confirmed" && appointment.google_meet_link) {
        patientNotif = await dispatchNotif({
          patientId: patient.id,
          appointmentId: appointment.id,
          channel: "whatsapp",
          eventType: "online_appointment_confirmed",
          recipient: waNumber,
          textBody: buildOnlineConfirmation({
            patientName: patient.full_name,
            date: appointment.appointment_date,
            startLabel,
            endLabel,
            appointmentCode: appointment.appointment_code,
            meetLink: appointment.google_meet_link,
          }),
          templateName: config.whatsapp.templates.onlineConfirm,
          templateParams: [patient.full_name, appointment.appointment_date, `${startLabel} – ${endLabel}`, appointment.google_meet_link],
          requiresConsent: true,
          hasConsent: Boolean(patient.communication_consent),
        });
        clinicNotif = await dispatchNotif({
          patientId: patient.id,
          appointmentId: appointment.id,
          channel: "whatsapp",
          eventType: "clinic_online_booking_alert",
          recipient: config.clinic.whatsappNumber,
          textBody: `*Online Appointment Confirmed*\nID: ${appointment.appointment_code}\nPatient: ${patient.full_name}\nDate: ${appointment.appointment_date}\nTime: ${startLabel} – ${endLabel}\nMeet: ${appointment.google_meet_link}`,
        });
      }

      return sendJson(res, 201, {
        appointment: {
          id: appointment.id,
          appointmentCode: appointment.appointment_code,
          patientName: patient.full_name,
          appointmentDate: appointment.appointment_date,
          startTime: appointment.start_time,
          endTime: appointment.end_time,
          startLabel,
          endLabel,
          timezone: appointment.timezone,
          consultationMode: appointment.consultation_mode,
          status: appointment.status,
          ticketToken: appointment.ticket_token,
          ticketUrl,
          googleMeetLink: appointment.google_meet_link,
          calendarSyncStatus: appointment.calendar_sync_status,
          calendarError: appointment.calendar_error,
          reminderStatus: appointment.reminder_status,
          remindersScheduled,
        },
        notifications: { patient: patientNotif.status, clinic: clinicNotif.status },
        sheetSync: sheetRes.status,
        message:
          appointment.status === "confirmed"
            ? `Your ${mode} consultation is confirmed.`
            : "Your slot has been reserved as PENDING until clinic staff confirms and shares your meeting link.",
      });
    }

    // ==================== TICKET ====================
    const ticketMatch = pathname.match(/^\/api\/tickets\/([A-Za-z0-9_-]+)$/);
    if (method === "GET" && ticketMatch) {
      const appt = await sbSelectOne("appointments", `ticket_token=eq.${enc(ticketMatch[1])}`);
      if (!appt) return sendJson(res, 404, { error: "Appointment ticket not found." });
      const patient = await sbSelectOne("patients", `id=eq.${enc(appt.patient_id)}&select=full_name,patient_code`);
      return sendJson(res, 200, {
        ticket: {
          clinicName: config.clinic.name,
          clinicDisplayTitle: config.clinic.displayTitle,
          clinicAddress: config.clinic.address,
          clinicPhone: config.clinic.phone,
          appointmentCode: appt.appointment_code,
          patientCode: patient?.patient_code || "",
          patientName: patient?.full_name || "",
          appointmentDate: appt.appointment_date,
          startTime: appt.start_time,
          endTime: appt.end_time,
          startLabel: formatTime12h(appt.start_time),
          endLabel: formatTime12h(appt.end_time),
          timezone: appt.timezone,
          consultationMode: appt.consultation_mode,
          status: appt.status,
          googleMeetLink: appt.consultation_mode === "online" ? appt.google_meet_link : null,
          calendarSyncStatus: appt.calendar_sync_status,
          verificationRef: appt.ticket_token.slice(0, 12).toUpperCase(),
          ticketUrl: `${publicAppUrl}/ticket/${appt.ticket_token}`,
          confirmedAt: appt.confirmed_at,
        },
      });
    }

    // ==================== PUBLIC REVIEWS ====================
    if (method === "GET" && pathname === "/api/reviews/public") {
      const rows = await sbSelect(
        "reviews",
        "publication_consent=eq.true&review_status=eq.approved&order=created_at.desc&limit=50"
      );
      return sendJson(res, 200, {
        reviews: rows.map((r) => ({
          review_code: r.review_code,
          patient_name: r.patient_name,
          rating: r.rating,
          written_feedback: r.written_feedback,
          created_at: r.created_at,
          consultation_mode: "verified",
        })),
        googleReviewUrl: config.clinic.googleReviewUrl || null,
      });
    }

    const revTokMatch = pathname.match(/^\/api\/reviews\/token\/([A-Za-z0-9_-]+)$/);
    if (method === "GET" && revTokMatch) {
      const tok = await sbSelectOne("review_tokens", `token=eq.${enc(revTokMatch[1])}`);
      if (!tok) return sendJson(res, 404, { error: "Invalid review link." });
      if (tok.used_at) return sendJson(res, 409, { error: "Feedback has already been submitted.", alreadySubmitted: true });
      if (new Date(tok.expires_at).getTime() < Date.now()) return sendJson(res, 410, { error: "Review link expired." });
      const appt = await sbSelectOne("appointments", `id=eq.${enc(tok.appointment_id)}`);
      const patient = await sbSelectOne("patients", `id=eq.${enc(tok.patient_id)}&select=full_name`);
      if (!appt || appt.status !== "completed") {
        return sendJson(res, 403, { error: "Reviews are only available for completed consultations." });
      }
      return sendJson(res, 200, {
        valid: true,
        appointmentCode: appt.appointment_code,
        appointmentDate: appt.appointment_date,
        consultationMode: appt.consultation_mode,
        patientName: patient?.full_name || "",
        clinicName: config.clinic.name,
        googleReviewUrl: config.clinic.googleReviewUrl || null,
      });
    }

    if (method === "POST" && pathname === "/api/reviews/submit") {
      const body = await readJson(req);
      const token = sanitizeText(body.token, 128);
      const rating = Number(body.rating);
      const feedback = sanitizeText(body.feedback || body.writtenFeedback, 2000);
      const publicationConsent = Boolean(body.publicationConsent);
      if (!token) return sendJson(res, 400, { error: "Valid review token is required." });
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return sendJson(res, 400, { error: "Please select a rating from 1 to 5 stars." });
      }
      if (!feedback || feedback.length < 5) {
        return sendJson(res, 400, { error: "Please enter your feedback (min 5 characters)." });
      }
      const tok = await sbSelectOne("review_tokens", `token=eq.${enc(token)}`);
      if (!tok) return sendJson(res, 404, { error: "Invalid review token." });
      if (tok.used_at) return sendJson(res, 409, { error: "Review already submitted for this appointment." });
      const appt = await sbSelectOne("appointments", `id=eq.${enc(tok.appointment_id)}`);
      const patient = await sbSelectOne("patients", `id=eq.${enc(tok.patient_id)}`);
      if (!appt || !patient || appt.status !== "completed") {
        return sendJson(res, 403, { error: "Reviews are only accepted for completed consultations." });
      }

      const review = await sbInsert("reviews", {
        review_code: generateCode("REV"),
        patient_id: patient.id,
        appointment_id: appt.id,
        patient_name: patient.full_name,
        rating,
        written_feedback: feedback,
        review_status: "received",
        publication_consent: publicationConsent,
        sheet_sync_status: "pending",
      });
      await sbUpdate("review_tokens", `id=eq.${enc(tok.id)}`, { used_at: new Date().toISOString() });
      const sheetRes = await appendSheetRow({
        spreadsheetId: config.sheets.reviewsSpreadsheetId,
        registryType: "reviews",
        entityId: review.id,
        operation: "review_submitted",
        rowValues: [
          review.review_code,
          patient.patient_code,
          appt.appointment_code,
          review.patient_name,
          review.rating,
          review.written_feedback,
          review.created_at,
          review.review_status,
          review.publication_consent ? "Yes" : "No",
        ],
      });
      await sbUpdate("reviews", `id=eq.${enc(review.id)}`, { sheet_sync_status: sheetRes.status });

      return sendJson(res, 201, {
        review: {
          reviewCode: review.review_code,
          rating: review.rating,
          reviewStatus: review.review_status,
          publicationConsent: Boolean(review.publication_consent),
        },
        sheetSync: sheetRes.status,
        googleReviewUrl: config.clinic.googleReviewUrl || null,
        message: `Thank you for sharing your experience with ${config.clinic.name}. Your feedback has been received successfully.`,
      });
    }

    // ==================== STAFF AUTH ====================
    if (method === "POST" && pathname === "/api/staff/login") {
      await ensureBootstrapStaff();
      const body = await readJson(req);
      const email = sanitizeText(body.email, 254).toLowerCase();
      const password = String(body.password || "");
      const staff = await sbSelectOne("staff_users", `email=eq.${enc(email)}&is_active=eq.true`);
      if (!staff || !verifyPassword(password, staff.password_hash)) {
        return sendJson(res, 401, { error: "Invalid staff email or password." });
      }
      const token = generateToken(32);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + config.auth.sessionTtlHours * 3600_000).toISOString();
      await sbInsert("staff_sessions", {
        staff_user_id: staff.id,
        token_hash: hashToken(token),
        expires_at: expiresAt,
      });
      await sbUpdate("staff_users", `id=eq.${enc(staff.id)}`, { last_login_at: now.toISOString() });
      await logAudit({ actor: staff, action: "staff_login", entityType: "staff_user", entityId: staff.id });
      return sendJson(res, 200, {
        token,
        expiresAt,
        user: {
          id: staff.id,
          staffCode: staff.staff_code,
          email: staff.email,
          fullName: staff.full_name,
          role: staff.role,
        },
      });
    }

    if (method === "POST" && pathname === "/api/staff/logout") {
      const staff = await getAuthenticatedStaff(req);
      if (staff) {
        await sbUpdate("staff_sessions", `id=eq.${enc(staff.session_id)}`, {
          revoked_at: new Date().toISOString(),
        });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === "GET" && pathname === "/api/staff/me") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      return sendJson(res, 200, {
        user: {
          id: staff.id,
          staffCode: staff.staff_code,
          email: staff.email,
          fullName: staff.full_name,
          role: staff.role,
        },
      });
    }

    // ==================== ADMIN ENDPOINTS ====================
    if (method === "GET" && pathname === "/api/admin/overview") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const today = getISTDateString();
      const [
        totalPatients,
        totalAppointments,
        todaysAppointments,
        upcomingAppointments,
        onlineConsultations,
        offlineConsultations,
        cancelledAppointments,
        completedAppointments,
        pendingAppointments,
        failedNotifications,
        reviews,
      ] = await Promise.all([
        sbCount("patients"),
        sbCount("appointments"),
        sbCount("appointments", `appointment_date=eq.${enc(today)}&status=neq.cancelled`),
        sbCount("appointments", `appointment_date=gte.${enc(today)}&status=in.(pending,confirmed)`),
        sbCount("appointments", "consultation_mode=eq.online"),
        sbCount("appointments", "consultation_mode=eq.offline"),
        sbCount("appointments", "status=eq.cancelled"),
        sbCount("appointments", "status=eq.completed"),
        sbCount("appointments", "status=eq.pending"),
        sbCount("notifications", "status=eq.failed"),
        sbSelect("reviews", "select=rating"),
      ]);
      const avg = reviews.length
        ? Number((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length).toFixed(1))
        : null;
      return sendJson(res, 200, {
        metrics: {
          totalPatients,
          totalAppointments,
          todaysAppointments,
          upcomingAppointments,
          pendingAppointments,
          onlineConsultations,
          offlineConsultations,
          cancelledAppointments,
          completedAppointments,
          totalReviews: reviews.length,
          averageRating: avg,
          failedNotifications,
        },
        todayIST: today,
        integrations: getIntegrationStatus(),
      });
    }

    if (method === "GET" && pathname === "/api/admin/patients") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const search = sanitizeText(url.searchParams.get("search") || "", 100);
      const q = search
        ? `or=(full_name.ilike.*${enc(search)}*,email.ilike.*${enc(search)}*,phone_number.ilike.*${enc(search)}*)&order=created_at.desc&limit=200`
        : "order=created_at.desc&limit=200";
      const [patients, appts] = await Promise.all([
        sbSelect("patients", q),
        sbSelect("appointments", "select=id,patient_id,appointment_code,appointment_date,start_time,status"),
      ]);
      return sendJson(res, 200, {
        patients: patients.map((p) => ({
          id: p.id,
          patientCode: p.patient_code,
          fullName: p.full_name,
          phoneNumber: p.phone_number,
          sex: p.sex,
          email: p.email,
          healthConcern: p.health_concern,
          privacyConsent: Boolean(p.privacy_consent),
          communicationConsent: Boolean(p.communication_consent),
          createdAt: p.created_at,
          appointments: appts.filter((a) => a.patient_id === p.id),
        })),
      });
    }

    if (method === "GET" && pathname === "/api/admin/appointments") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const date = sanitizeText(url.searchParams.get("date") || "", 10);
      const mode = sanitizeText(url.searchParams.get("mode") || "", 16);
      const status = sanitizeText(url.searchParams.get("status") || "", 20);
      const filters = [];
      if (date && isValidDateString(date)) filters.push(`appointment_date=eq.${enc(date)}`);
      if (mode && ["offline", "online"].includes(mode)) filters.push(`consultation_mode=eq.${enc(mode)}`);
      if (status) filters.push(`status=eq.${enc(status)}`);
      const q = `${filters.join("&")}${filters.length ? "&" : ""}order=appointment_date.desc,start_time.desc&limit=200`;
      const [appts, patients, tokens] = await Promise.all([
        sbSelect("appointments", q),
        sbSelect("patients", "select=id,full_name,patient_code,phone_number,email,sex,health_concern"),
        sbSelect("review_tokens", "select=appointment_id,token,used_at"),
      ]);
      const pMap = new Map(patients.map((p) => [p.id, p]));
      const tMap = new Map(tokens.map((t) => [t.appointment_id, t]));
      return sendJson(res, 200, {
        appointments: appts.map((a) => {
          const p = pMap.get(a.patient_id) || {};
          const t = tMap.get(a.id);
          return {
            id: a.id,
            appointmentCode: a.appointment_code,
            patientId: a.patient_id,
            patientCode: p.patient_code || "",
            patientName: p.full_name || "",
            phoneNumber: p.phone_number || "",
            email: p.email || "",
            sex: p.sex || "",
            healthConcern: p.health_concern || "",
            appointmentDate: a.appointment_date,
            startTime: a.start_time,
            endTime: a.end_time,
            startLabel: formatTime12h(a.start_time),
            endLabel: formatTime12h(a.end_time),
            consultationMode: a.consultation_mode,
            status: a.status,
            ticketToken: a.ticket_token,
            ticketUrl: `${publicAppUrl}/ticket/${a.ticket_token}`,
            googleMeetLink: a.google_meet_link,
            calendarSyncStatus: a.calendar_sync_status,
            calendarError: a.calendar_error,
            reminderStatus: a.reminder_status,
            sheetSyncStatus: a.sheet_sync_status,
            reviewUrl: t ? `${publicAppUrl}/review/${t.token}` : null,
            reviewSubmitted: Boolean(t?.used_at),
            createdAt: a.created_at,
          };
        }),
      });
    }

    const statusMatch = pathname.match(/^\/api\/admin\/appointments\/([A-Za-z0-9-]+)\/status$/);
    if (method === "PATCH" && statusMatch) {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const body = await readJson(req);
      const newStatus = sanitizeText(body.status, 20);
      const reason = sanitizeText(body.reason, 500);
      const manualMeetLink = sanitizeText(body.googleMeetLink, 500);
      let appt = await sbSelectOne("appointments", `id=eq.${enc(statusMatch[1])}`);
      if (!appt) return sendJson(res, 404, { error: "Appointment not found." });
      const patient = await sbSelectOne("patients", `id=eq.${enc(appt.patient_id)}`);
      const waNumber = String(patient?.phone_number || "").replace(/\D/g, "");
      const now = new Date().toISOString();
      let reviewUrl = null;
      let notifStatus = null;

      if (newStatus === "confirmed") {
        let meetLink = appt.google_meet_link;
        let eventId = appt.google_event_id;
        let calStatus = appt.calendar_sync_status;
        if (appt.consultation_mode === "online" && !meetLink) {
          if (manualMeetLink && manualMeetLink.startsWith("https://")) {
            meetLink = manualMeetLink;
            calStatus = "created";
          } else {
            const calRes = await createOnlineMeetEvent({
              appointmentCode: appt.appointment_code,
              patientName: patient.full_name,
              patientEmail: patient.email,
              date: appt.appointment_date,
              startTime: appt.start_time,
              endTime: appt.end_time,
            });
            if (!calRes.ok) return sendJson(res, 422, { error: calRes.error, calendarSyncStatus: calRes.status });
            meetLink = calRes.meetLink;
            eventId = calRes.eventId;
            calStatus = "created";
          }
        }
        const [u] = await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, {
          status: "confirmed",
          google_event_id: eventId,
          google_meet_link: meetLink,
          calendar_sync_status: calStatus,
          confirmed_at: now,
          updated_at: now,
        });
        appt = u || appt;
        await scheduleReminders(appt);
      } else if (newStatus === "cancelled") {
        await sbUpdate("reminder_jobs", `appointment_id=eq.${enc(appt.id)}&status=eq.scheduled`, {
          status: "cancelled",
        });
        if (appt.google_event_id) await cancelCalendarEvent({ eventId: appt.google_event_id });
        const [u] = await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, {
          status: "cancelled",
          cancelled_at: now,
          cancellation_reason: reason || "Cancelled by clinic staff",
          reminder_status: "skipped",
          updated_at: now,
        });
        appt = u || appt;
        const notif = await dispatchNotif({
          patientId: patient.id,
          appointmentId: appt.id,
          channel: "whatsapp",
          eventType: "appointment_cancelled",
          recipient: waNumber,
          textBody: buildCancellationMessage({
            patientName: patient.full_name,
            date: appt.appointment_date,
            startLabel: formatTime12h(appt.start_time),
            appointmentCode: appt.appointment_code,
          }),
          requiresConsent: true,
          hasConsent: Boolean(patient.communication_consent),
        });
        notifStatus = notif.status;
      } else if (newStatus === "completed") {
        const [u] = await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, {
          status: "completed",
          completed_at: now,
          updated_at: now,
        });
        appt = u || appt;
        let tok = await sbSelectOne("review_tokens", `appointment_id=eq.${enc(appt.id)}`);
        if (!tok) {
          tok = await sbInsert("review_tokens", {
            token: generateToken(24),
            appointment_id: appt.id,
            patient_id: patient.id,
            expires_at: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
          });
        }
        reviewUrl = `${publicAppUrl}/review/${tok.token}`;
        const wa = await dispatchNotif({
          patientId: patient.id,
          appointmentId: appt.id,
          channel: "whatsapp",
          eventType: "review_invitation",
          recipient: waNumber,
          textBody: buildReviewInvitation({ patientName: patient.full_name, reviewUrl }),
          templateName: config.whatsapp.templates.reviewInvite,
          templateParams: [patient.full_name, reviewUrl],
          requiresConsent: true,
          hasConsent: Boolean(patient.communication_consent),
        });
        notifStatus = wa.status;
      } else if (newStatus === "no_show") {
        await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, {
          status: "no_show",
          reminder_status: "skipped",
          updated_at: now,
        });
      }

      await logAudit({
        actor: staff,
        action: `appointment_status_${newStatus}`,
        entityType: "appointment",
        entityId: appt.id,
      });

      return sendJson(res, 200, {
        appointment: {
          id: appt.id,
          appointmentCode: appt.appointment_code,
          status: appt.status,
          googleMeetLink: appt.google_meet_link,
          calendarSyncStatus: appt.calendar_sync_status,
          reminderStatus: appt.reminder_status,
          reviewUrl,
        },
        notificationStatus: notifStatus,
      });
    }

    const reschMatch = pathname.match(/^\/api\/admin\/appointments\/([A-Za-z0-9-]+)\/reschedule$/);
    if (method === "POST" && reschMatch) {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const body = await readJson(req);
      const newDate = sanitizeText(body.appointmentDate, 10);
      const newStart = sanitizeText(body.startTime, 5);
      const appt = await sbSelectOne("appointments", `id=eq.${enc(reschMatch[1])}`);
      if (!appt) return sendJson(res, 404, { error: "Appointment not found." });
      const avail = await getAvailabilityForDate(newDate, { excludeAppointmentId: appt.id });
      const slot = avail.slots.find((s) => s.startTime === newStart);
      if (!avail.isOpen || !slot || !slot.available) {
        return sendJson(res, 409, { error: "Selected slot is not available." });
      }
      const [updated] = await sbUpdate("appointments", `id=eq.${enc(appt.id)}`, {
        appointment_date: newDate,
        start_time: slot.startTime,
        end_time: slot.endTime,
        updated_at: new Date().toISOString(),
      });
      if (updated?.google_event_id) {
        await updateCalendarEvent({
          eventId: updated.google_event_id,
          date: updated.appointment_date,
          startTime: updated.start_time,
          endTime: updated.end_time,
        });
      }
      if (updated?.status === "confirmed") await scheduleReminders(updated);
      const patient = await sbSelectOne("patients", `id=eq.${enc(appt.patient_id)}`);
      await dispatchNotif({
        patientId: patient.id,
        appointmentId: appt.id,
        channel: "whatsapp",
        eventType: "appointment_rescheduled",
        recipient: String(patient.phone_number || "").replace(/\D/g, ""),
        textBody: buildRescheduleMessage({
          patientName: patient.full_name,
          date: updated.appointment_date,
          startLabel: formatTime12h(updated.start_time),
          endLabel: formatTime12h(updated.end_time),
          mode: updated.consultation_mode,
          appointmentCode: updated.appointment_code,
          meetLink: updated.google_meet_link,
        }),
        requiresConsent: true,
        hasConsent: Boolean(patient.communication_consent),
      });
      return sendJson(res, 200, { appointment: updated });
    }

    if (method === "GET" && pathname === "/api/admin/schedule") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const [days, blockedSlots] = await Promise.all([
        sbSelect("doctor_availability", "order=day_of_week.asc"),
        sbSelect("blocked_time_slots", "order=block_date.desc,start_time.asc"),
      ]);
      return sendJson(res, 200, {
        days: days.map((d) => ({
          dayOfWeek: d.day_of_week,
          isOpen: Boolean(d.is_open),
          openTime: d.open_time,
          closeTime: d.close_time,
          slotDurationMinutes: d.slot_duration_minutes,
          breakStart: d.break_start || "",
          breakEnd: d.break_end || "",
        })),
        blockedSlots,
      });
    }

    if (method === "PUT" && pathname === "/api/admin/schedule") {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      const body = await readJson(req);
      for (const d of body.days || []) {
        await sbUpdate("doctor_availability", `day_of_week=eq.${Number(d.dayOfWeek)}`, {
          is_open: Boolean(d.isOpen),
          open_time: d.openTime,
          close_time: d.closeTime,
          slot_duration_minutes: Number(d.slotDurationMinutes || 30),
          break_start: isValidTimeString(d.breakStart) ? d.breakStart : null,
          break_end: isValidTimeString(d.breakEnd) ? d.breakEnd : null,
          updated_by: staff.id,
          updated_at: new Date().toISOString(),
        });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (method === "POST" && pathname === "/api/admin/blocked-slots") {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      const body = await readJson(req);
      const blockedSlot = await sbInsert("blocked_time_slots", {
        block_date: body.blockDate,
        start_time: body.startTime || null,
        end_time: body.endTime || null,
        reason: sanitizeText(body.reason, 200) || "Unavailable",
        created_by: staff.id,
      });
      return sendJson(res, 201, { blockedSlot });
    }

    const blockDel = pathname.match(/^\/api\/admin\/blocked-slots\/([A-Za-z0-9-]+)$/);
    if (method === "DELETE" && blockDel) {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      await sbDelete("blocked_time_slots", `id=eq.${enc(blockDel[1])}`);
      return sendJson(res, 200, { ok: true });
    }

    if (method === "GET" && pathname === "/api/admin/notifications") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const [notifications, reminderJobs] = await Promise.all([
        sbSelect("notifications", "order=created_at.desc&limit=150"),
        sbSelect("reminder_jobs", "order=scheduled_for.asc&limit=150"),
      ]);
      return sendJson(res, 200, { notifications, reminderJobs });
    }

    const retryMatch = pathname.match(/^\/api\/admin\/notifications\/([A-Za-z0-9-]+)\/retry$/);
    if (method === "POST" && retryMatch) {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      const row = await sbSelectOne("notifications", `id=eq.${enc(retryMatch[1])}`);
      if (!row) return sendJson(res, 404, { error: "Notification not found." });
      const payload = row.payload || {};
      const result =
        row.channel === "whatsapp"
          ? await sendWhatsAppMessage({
              to: row.recipient,
              text: payload.textBody || "",
              templateName: payload.templateName,
              templateParams: payload.templateParams || [],
            })
          : await sendEmail({
              to: row.recipient,
              subject: payload.subject || row.subject || "Clinic Notification",
              textBody: payload.textBody || "",
            });
      await sbUpdate("notifications", `id=eq.${enc(row.id)}`, {
        status: result.status,
        provider_message_id: result.providerMessageId || null,
        error_message: result.error || null,
        attempts: (row.attempts || 0) + 1,
        last_attempt_at: new Date().toISOString(),
      });
      return sendJson(res, 200, { id: row.id, ...result });
    }

    if (method === "POST" && pathname === "/api/admin/reminders/run") {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      const result = await processDueReminders();
      return sendJson(res, 200, result);
    }

    if (method === "GET" && pathname === "/api/admin/reviews") {
      const staff = await requireRole(req, res);
      if (!staff) return;
      const reviews = await sbSelect("reviews", "order=created_at.desc&limit=200");
      return sendJson(res, 200, { reviews });
    }

    const revPatch = pathname.match(/^\/api\/admin\/reviews\/([A-Za-z0-9-]+)$/);
    if (method === "PATCH" && revPatch) {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      const body = await readJson(req);
      const status = sanitizeText(body.reviewStatus, 20);
      const existing = await sbSelectOne("reviews", `id=eq.${enc(revPatch[1])}`);
      if (!existing) return sendJson(res, 404, { error: "Review not found." });
      if (status === "approved" && !existing.publication_consent) {
        return sendJson(res, 422, { error: "Cannot approve without publication consent." });
      }
      await sbUpdate("reviews", `id=eq.${enc(revPatch[1])}`, {
        review_status: status,
        updated_at: new Date().toISOString(),
      });
      return sendJson(res, 200, { ok: true, reviewStatus: status });
    }

    if (method === "GET" && pathname === "/api/admin/spreadsheets") {
      const staff = await requireRole(req, res, ["admin", "receptionist"]);
      if (!staff) return;
      const [registry, syncQueue] = await Promise.all([
        sbSelect("spreadsheet_registry", "order=created_at.desc"),
        sbSelect("sync_queue", "order=created_at.desc&limit=100"),
      ]);
      return sendJson(res, 200, { registry, syncQueue });
    }

    if (method === "GET" && pathname === "/api/admin/audit-logs") {
      const staff = await requireRole(req, res, ["admin"]);
      if (!staff) return;
      const logs = await sbSelect("audit_logs", "order=created_at.desc&limit=150");
      return sendJson(res, 200, { logs });
    }

    return sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
  } catch (err) {
    console.error(`[vercel-clinic-api] ${method} ${pathname}:`, err);
    return sendJson(res, err.statusCode || 500, {
      error: err.message || "Internal server error.",
    });
  }
};
