"use strict";

const http = require("node:http");
const crypto = require("node:crypto");
const { URL } = require("node:url");
const { config, getIntegrationStatus } = require("./config");
const { initDatabase, withTransaction, logAudit } = require("./db");
const {
  verifyPassword,
  generateToken,
  hashToken,
  generateId,
  generateCode,
  sanitizeText,
  validateEmail,
  normalizeAndValidatePhone,
  createRateLimiter,
} = require("./security");
const {
  isValidDateString,
  isValidTimeString,
  getISTDateString,
  formatTime12h,
} = require("./timezone");
const { dispatchNotification, retryNotification } = require("./services/notificationService");
const {
  buildClinicEnquiryAlert,
  buildPatientEnquiryAck,
  buildOfflineConfirmation,
  buildOnlineConfirmation,
  buildReviewInvitation,
  buildCancellationMessage,
  buildRescheduleMessage,
} = require("./services/whatsappService");
const {
  createOnlineMeetEvent,
  updateCalendarEvent,
  cancelCalendarEvent,
} = require("./services/googleCalendarService");
const {
  ensureActiveSpreadsheet,
  syncPatientRegistration,
  syncAppointmentRecord,
  syncReviewRecord,
} = require("./services/googleSheetsService");
const {
  getAvailabilityForDate,
  scheduleRemindersForAppointment,
  cancelRemindersForAppointment,
  processDueReminders,
  startReminderWorker,
} = require("./services/schedulerService");

const authLimiter = createRateLimiter({ windowMs: 60_000, max: 20 });
const publicWriteLimiter = createRateLimiter({ windowMs: 60_000, max: 40 });

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && (config.allowedOrigins.includes(origin) || config.allowedOrigins.includes("*"))) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  } else if (!origin) {
    res.setHeader("Access-Control-Allow-Origin", config.allowedOrigins[0] || "*");
  }
  res.setHeader("Vary", "Origin");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readRawBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return readRawBody(req, maxBytes).then((buf) => {
    if (!buf.length) return {};
    try {
      return JSON.parse(buf.toString("utf8"));
    } catch {
      throw new Error("Invalid JSON body");
    }
  });
}

function getClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0].trim();
  return req.socket?.remoteAddress || "unknown";
}

function getAuthenticatedStaff(db, req) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  const rawToken = authHeader.slice(7).trim();
  if (!rawToken) return null;
  const tokenHash = hashToken(rawToken);
  const nowIso = new Date().toISOString();
  const row = db
    .prepare(
      `SELECT su.id, su.staff_code, su.email, su.full_name, su.role, ss.id as session_id
       FROM staff_sessions ss
       JOIN staff_users su ON su.id = ss.staff_user_id
       WHERE ss.token_hash = ? AND ss.revoked_at IS NULL AND ss.expires_at > ? AND su.is_active = 1`
    )
    .get(tokenHash, nowIso);
  return row || null;
}

function requireRole(db, req, res, allowedRoles = ["admin", "receptionist", "doctor"]) {
  const staff = getAuthenticatedStaff(db, req);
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

function createServerApp(db) {
  const server = http.createServer(async (req, res) => {
    setCorsHeaders(req, res);
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const method = req.method || "GET";

    try {
      // ==================== WHATSAPP CLOUD API WEBHOOK ====================
      if (method === "GET" && pathname === "/api/webhooks/whatsapp") {
        const mode = url.searchParams.get("hub.mode");
        const verifyToken = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge") || "";
        if (!config.whatsapp.webhookVerifyToken) {
          return sendJson(res, 503, { error: "WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured." });
        }
        if (mode === "subscribe" && verifyToken === config.whatsapp.webhookVerifyToken) {
          res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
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
            crypto
              .createHmac("sha256", config.whatsapp.appSecret)
              .update(rawBuf)
              .digest("hex");
          const sigBuf = Buffer.from(sigHeader, "utf8");
          const expBuf = Buffer.from(expected, "utf8");
          if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
            return sendJson(res, 401, { error: "Invalid webhook signature." });
          }
        }

        let payload = {};
        try {
          payload = rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : {};
        } catch {
          return sendJson(res, 400, { error: "Invalid JSON body" });
        }

        let updatedCount = 0;
        const entries = Array.isArray(payload.entry) ? payload.entry : [];
        for (const entry of entries) {
          const changes = Array.isArray(entry.changes) ? entry.changes : [];
          for (const change of changes) {
            const statuses = Array.isArray(change?.value?.statuses) ? change.value.statuses : [];
            for (const st of statuses) {
              const msgId = st.id;
              const deliveryStatus = st.status; // sent | delivered | read | failed
              if (!msgId || !deliveryStatus) continue;
              const errMsg = st?.errors?.[0]?.title || st?.errors?.[0]?.message || null;
              const mappedStatus =
                deliveryStatus === "failed"
                  ? "failed"
                  : ["sent", "delivered", "read"].includes(deliveryStatus)
                  ? "sent"
                  : null;
              if (!mappedStatus) continue;
              const info = db
                .prepare(
                  `UPDATE notifications
                   SET status = ?, delivery_status = ?, error_message = COALESCE(?, error_message), last_attempt_at = ?
                   WHERE provider_message_id = ?`
                )
                .run(mappedStatus, deliveryStatus, errMsg, new Date().toISOString(), msgId);
              updatedCount += info.changes || 0;
            }
          }
        }

        return sendJson(res, 200, { ok: true, updated: updatedCount });
      }

      // ==================== HEALTH & CONFIG ====================
      if (method === "GET" && (pathname === "/health" || pathname === "/api/health")) {
        return sendJson(res, 200, {
          status: "ok",
          service: "sovilo-clinic-api",
          timezone: config.clinic.timezone,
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

      // ==================== PATIENT REGISTRATION ====================
      if (method === "POST" && pathname === "/api/patients/register") {
        const rate = publicWriteLimiter(`reg:${getClientIp(req)}`);
        if (!rate.allowed) {
          return sendJson(res, 429, { error: "Too many requests. Please try again shortly." });
        }

        const body = await readJsonBody(req);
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
        if (!privacyConsent) {
          errors.privacyConsent = "You must accept the privacy notice to register.";
        }

        if (Object.keys(errors).length > 0) {
          return sendJson(res, 400, { error: "Validation failed.", fields: errors });
        }

        // Prevent accidental duplicate submissions within 2 minutes
        const twoMinAgo = new Date(Date.now() - 2 * 60_000).toISOString();
        const recentDup = db
          .prepare(
            "SELECT * FROM patients WHERE email = ? AND phone_number = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 1"
          )
          .get(email, phoneCheck.normalized, twoMinAgo);

        if (recentDup) {
          return sendJson(res, 200, {
            duplicatePrevented: true,
            patient: {
              id: recentDup.id,
              patientCode: recentDup.patient_code,
              fullName: recentDup.full_name,
              email: recentDup.email,
              phoneNumber: recentDup.phone_number,
              communicationConsent: Boolean(recentDup.communication_consent),
            },
            message: "Your registration was already received. Please proceed to select your date and consultation mode.",
          });
        }

        const id = generateId();
        const patientCode = generateCode("PAT");
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO patients
            (id, patient_code, full_name, phone_number, wa_number, sex, email, health_concern, privacy_consent, communication_consent, registration_source, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'website', ?, ?)
        `).run(
          id,
          patientCode,
          fullName,
          phoneCheck.normalized,
          phoneCheck.waNumber,
          sex,
          email,
          healthConcern,
          privacyConsent ? 1 : 0,
          communicationConsent ? 1 : 0,
          now,
          now
        );

        const patient = db.prepare("SELECT * FROM patients WHERE id = ?").get(id);

        // Sync to primary Google Spreadsheet (gracefully queued if unconfigured)
        const sheetResult = await syncPatientRegistration(db, patient);

        // Clinic alert WhatsApp (NO health concern included)
        const clinicAlertResult = await dispatchNotification(db, {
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

        // Patient acknowledgement WhatsApp (subject to consent, NO health concern)
        const patientAckResult = await dispatchNotification(db, {
          patientId: patient.id,
          channel: "whatsapp",
          eventType: "patient_enquiry_ack",
          recipient: patient.wa_number,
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
          notifications: {
            clinicAlert: clinicAlertResult.status,
            patientAck: patientAckResult.status,
          },
          sheetSync: sheetResult.status,
          message:
            "Registration saved successfully. Please select your preferred consultation mode, date, and available time slot.",
        });
      }

      // ==================== AVAILABILITY ====================
      if (method === "GET" && pathname === "/api/appointments/availability") {
        const date = url.searchParams.get("date") || getISTDateString();
        const excludeId = url.searchParams.get("excludeAppointmentId") || null;
        const result = getAvailabilityForDate(db, date, { excludeAppointmentId: excludeId });
        if (!result.valid) {
          return sendJson(res, 400, { error: result.error });
        }
        return sendJson(res, 200, result);
      }

      // ==================== BOOK APPOINTMENT ====================
      if (method === "POST" && pathname === "/api/appointments/book") {
        const rate = publicWriteLimiter(`book:${getClientIp(req)}`);
        if (!rate.allowed) {
          return sendJson(res, 429, { error: "Too many booking requests. Please try again shortly." });
        }

        const body = await readJsonBody(req);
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

        const patient = db.prepare("SELECT * FROM patients WHERE id = ?").get(patientId);
        if (!patient) return sendJson(res, 404, { error: "Patient registration not found." });

        const effectiveEmail = emailOverride && validateEmail(emailOverride) ? emailOverride : patient.email;
        if (mode === "online" && !validateEmail(effectiveEmail)) {
          return sendJson(res, 400, { error: "A valid email address is required for online consultations." });
        }

        // Concurrency-safe ACID slot reservation
        let reservation;
        try {
          reservation = withTransaction(db, () => {
            const avail = getAvailabilityForDate(db, date);
            if (!avail.valid || !avail.isOpen) {
              const err = new Error(avail.closedReason || avail.error || "Selected date is unavailable.");
              err.statusCode = 409;
              throw err;
            }
            const matchingSlot = avail.slots.find((s) => s.startTime === startTime);
            if (!matchingSlot || !matchingSlot.available) {
              const err = new Error(
                "This time slot is no longer available. Please choose another slot."
              );
              err.statusCode = 409;
              throw err;
            }

            if (effectiveEmail !== patient.email) {
              db.prepare("UPDATE patients SET email = ?, updated_at = ? WHERE id = ?").run(
                effectiveEmail,
                new Date().toISOString(),
                patient.id
              );
            }

            const apptId = generateId();
            const appointmentCode = generateCode("APT");
            const ticketToken = generateToken(24);
            const now = new Date().toISOString();
            const initialStatus = mode === "offline" ? "confirmed" : "pending";
            const initialCalStatus = mode === "offline" ? "not_applicable" : "pending";

            db.prepare(`
              INSERT INTO appointments
                (id, appointment_code, patient_id, appointment_date, start_time, end_time, timezone, consultation_mode, status, ticket_token, calendar_sync_status, reminder_status, sheet_sync_status, confirmed_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', ?, ?, ?)
            `).run(
              apptId,
              appointmentCode,
              patient.id,
              date,
              matchingSlot.startTime,
              matchingSlot.endTime,
              config.clinic.timezone,
              mode,
              initialStatus,
              ticketToken,
              initialCalStatus,
              initialStatus === "confirmed" ? now : null,
              now,
              now
            );

            return {
              apptId,
              appointmentCode,
              ticketToken,
              endTime: matchingSlot.endTime,
            };
          });
        } catch (err) {
          if (err.statusCode === 409 || String(err.message || "").includes("UNIQUE constraint failed")) {
            return sendJson(res, 409, {
              error: "This time slot has just been booked. Please select another available slot.",
            });
          }
          throw err;
        }

        let appointment = db.prepare("SELECT * FROM appointments WHERE id = ?").get(reservation.apptId);
        const ticketUrl = `${config.publicAppUrl}/ticket/${appointment.ticket_token}`;
        const startLabel = formatTime12h(appointment.start_time);
        const endLabel = formatTime12h(appointment.end_time);

        let calendarResult = null;
        if (mode === "online") {
          // Real Google Calendar + Meet API (never fakes Meet links)
          calendarResult = await createOnlineMeetEvent({
            appointmentCode: appointment.appointment_code,
            patientName: patient.full_name,
            patientEmail: effectiveEmail,
            date: appointment.appointment_date,
            startTime: appointment.start_time,
            endTime: appointment.end_time,
          });

          const now = new Date().toISOString();
          if (calendarResult.ok && calendarResult.meetLink) {
            db.prepare(`
              UPDATE appointments
              SET status = 'confirmed', google_event_id = ?, google_meet_link = ?, calendar_sync_status = 'created', calendar_error = NULL, confirmed_at = ?, updated_at = ?
              WHERE id = ?
            `).run(calendarResult.eventId, calendarResult.meetLink, now, now, appointment.id);
          } else {
            // Do NOT falsely confirm online appointment if Calendar/Meet failed or unconfigured
            db.prepare(`
              UPDATE appointments
              SET status = 'pending', calendar_sync_status = ?, calendar_error = ?, updated_at = ?
              WHERE id = ?
            `).run(calendarResult.status, calendarResult.error || "Calendar integration unavailable.", now, appointment.id);
          }
          appointment = db.prepare("SELECT * FROM appointments WHERE id = ?").get(appointment.id);
        }

        // Schedule automated reminders ONLY for confirmed appointments
        let remindersScheduled = 0;
        if (appointment.status === "confirmed") {
          remindersScheduled = scheduleRemindersForAppointment(db, appointment);
          appointment = db.prepare("SELECT * FROM appointments WHERE id = ?").get(appointment.id);
        }

        // Sync appointment record to primary Google Spreadsheet
        const sheetResult = await syncAppointmentRecord(db, patient, appointment, ticketUrl);

        // Notifications
        let patientNotif = { status: "skipped" };
        let clinicNotif = { status: "skipped" };
        if (mode === "offline" && appointment.status === "confirmed") {
          patientNotif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appointment.id,
            channel: "whatsapp",
            eventType: "offline_appointment_confirmed",
            recipient: patient.wa_number,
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
          clinicNotif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appointment.id,
            channel: "whatsapp",
            eventType: "clinic_offline_booking_alert",
            recipient: config.clinic.whatsappNumber,
            textBody:
              `*Offline Appointment Confirmed*\n` +
              `ID: ${appointment.appointment_code}\n` +
              `Patient: ${patient.full_name}\n` +
              `Date: ${appointment.appointment_date}\n` +
              `Time: ${startLabel} – ${endLabel}`,
          });
        } else if (mode === "online" && appointment.status === "confirmed" && appointment.google_meet_link) {
          patientNotif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appointment.id,
            channel: "whatsapp",
            eventType: "online_appointment_confirmed",
            recipient: patient.wa_number,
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
          clinicNotif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appointment.id,
            channel: "whatsapp",
            eventType: "clinic_online_booking_alert",
            recipient: config.clinic.whatsappNumber,
            textBody:
              `*Online Appointment Confirmed*\n` +
              `ID: ${appointment.appointment_code}\n` +
              `Patient: ${patient.full_name}\n` +
              `Date: ${appointment.appointment_date}\n` +
              `Time: ${startLabel} – ${endLabel}\n` +
              `Meet: ${appointment.google_meet_link}`,
          });
        } else {
          // Online pending (Calendar/Meet not configured or failed)
          clinicNotif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appointment.id,
            channel: "whatsapp",
            eventType: "clinic_online_pending_alert",
            recipient: config.clinic.whatsappNumber,
            textBody:
              `*Online Appointment Pending Action*\n` +
              `ID: ${appointment.appointment_code}\n` +
              `Patient: ${patient.full_name}\n` +
              `Date: ${appointment.appointment_date}\n` +
              `Time: ${startLabel} – ${endLabel}\n` +
              `Note: Google Meet link could not be generated automatically. Please confirm from the dashboard.`,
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
          notifications: {
            patient: patientNotif.status,
            clinic: clinicNotif.status,
          },
          sheetSync: sheetResult.status,
          message:
            appointment.status === "confirmed"
              ? `Your ${mode} consultation is confirmed.`
              : "Your slot has been reserved as PENDING because Google Calendar/Meet integration is not yet connected or returned an error. Clinic staff will confirm and share your meeting link.",
        });
      }

      // ==================== DIGITAL APPOINTMENT TICKET ====================
      const ticketMatch = pathname.match(/^\/api\/tickets\/([A-Za-z0-9_-]+)$/);
      if (method === "GET" && ticketMatch) {
        const ticketToken = ticketMatch[1];
        const row = db
          .prepare(
            `SELECT a.appointment_code, a.appointment_date, a.start_time, a.end_time, a.timezone,
                    a.consultation_mode, a.status, a.google_meet_link, a.calendar_sync_status,
                    a.ticket_token, a.confirmed_at, a.created_at,
                    p.full_name as patient_name, p.patient_code
             FROM appointments a
             JOIN patients p ON p.id = a.patient_id
             WHERE a.ticket_token = ?`
          )
          .get(ticketToken);

        if (!row) {
          return sendJson(res, 404, { error: "Appointment ticket not found." });
        }

        // Never expose health concern or private contact details on ticket endpoint
        return sendJson(res, 200, {
          ticket: {
            clinicName: config.clinic.name,
            clinicDisplayTitle: config.clinic.displayTitle,
            clinicAddress: config.clinic.address,
            clinicPhone: config.clinic.phone,
            appointmentCode: row.appointment_code,
            patientCode: row.patient_code,
            patientName: row.patient_name,
            appointmentDate: row.appointment_date,
            startTime: row.start_time,
            endTime: row.end_time,
            startLabel: formatTime12h(row.start_time),
            endLabel: formatTime12h(row.end_time),
            timezone: row.timezone,
            consultationMode: row.consultation_mode,
            status: row.status,
            googleMeetLink: row.consultation_mode === "online" ? row.google_meet_link : null,
            calendarSyncStatus: row.calendar_sync_status,
            verificationRef: row.ticket_token.slice(0, 12).toUpperCase(),
            ticketUrl: `${config.publicAppUrl}/ticket/${row.ticket_token}`,
            confirmedAt: row.confirmed_at,
          },
        });
      }

      // ==================== PUBLIC REVIEWS ====================
      if (method === "GET" && pathname === "/api/reviews/public") {
        const rows = db
          .prepare(
            `SELECT r.review_code, r.patient_name, r.rating, r.written_feedback, r.created_at,
                    a.consultation_mode
             FROM reviews r
             JOIN appointments a ON a.id = r.appointment_id
             WHERE r.publication_consent = 1 AND r.review_status = 'approved'
             ORDER BY r.created_at DESC
             LIMIT 50`
          )
          .all();
        return sendJson(res, 200, {
          reviews: rows,
          googleReviewUrl: config.clinic.googleReviewUrl || null,
        });
      }

      const reviewTokenMatch = pathname.match(/^\/api\/reviews\/token\/([A-Za-z0-9_-]+)$/);
      if (method === "GET" && reviewTokenMatch) {
        const token = reviewTokenMatch[1];
        const row = db
          .prepare(
            `SELECT rt.id, rt.token, rt.expires_at, rt.used_at,
                    a.appointment_code, a.appointment_date, a.consultation_mode, a.status,
                    p.full_name as patient_name
             FROM review_tokens rt
             JOIN appointments a ON a.id = rt.appointment_id
             JOIN patients p ON p.id = rt.patient_id
             WHERE rt.token = ?`
          )
          .get(token);

        if (!row) return sendJson(res, 404, { error: "Invalid review link." });
        if (row.used_at) {
          return sendJson(res, 409, {
            error: "Feedback has already been submitted for this appointment.",
            alreadySubmitted: true,
          });
        }
        if (new Date(row.expires_at).getTime() < Date.now()) {
          return sendJson(res, 410, { error: "This review link has expired." });
        }
        if (row.status !== "completed") {
          return sendJson(res, 403, { error: "Reviews are only available for completed consultations." });
        }

        return sendJson(res, 200, {
          valid: true,
          appointmentCode: row.appointment_code,
          appointmentDate: row.appointment_date,
          consultationMode: row.consultation_mode,
          patientName: row.patient_name,
          clinicName: config.clinic.name,
          googleReviewUrl: config.clinic.googleReviewUrl || null,
        });
      }

      if (method === "POST" && pathname === "/api/reviews/submit") {
        const rate = publicWriteLimiter(`rev:${getClientIp(req)}`);
        if (!rate.allowed) {
          return sendJson(res, 429, { error: "Too many submissions. Please try again later." });
        }

        const body = await readJsonBody(req);
        const token = sanitizeText(body.token, 128);
        const rating = Number(body.rating);
        const feedback = sanitizeText(body.feedback || body.writtenFeedback, 2000);
        const publicationConsent = Boolean(body.publicationConsent);

        if (!token) {
          return sendJson(res, 400, {
            error: "A valid post-consultation review token is required. Please use the link sent after your completed consultation.",
          });
        }
        if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
          return sendJson(res, 400, { error: "Please select a rating from 1 to 5 stars." });
        }
        if (!feedback || feedback.length < 5) {
          return sendJson(res, 400, { error: "Please tell us a little about your experience (min 5 characters)." });
        }

        let created;
        try {
          created = withTransaction(db, () => {
            const tok = db
              .prepare("SELECT * FROM review_tokens WHERE token = ?")
              .get(token);
            if (!tok) {
              const e = new Error("Invalid review token.");
              e.statusCode = 404;
              throw e;
            }
            if (tok.used_at) {
              const e = new Error("Feedback has already been submitted for this appointment.");
              e.statusCode = 409;
              throw e;
            }
            if (new Date(tok.expires_at).getTime() < Date.now()) {
              const e = new Error("This review link has expired.");
              e.statusCode = 410;
              throw e;
            }

            const appt = db.prepare("SELECT * FROM appointments WHERE id = ?").get(tok.appointment_id);
            const patient = db.prepare("SELECT * FROM patients WHERE id = ?").get(tok.patient_id);
            if (!appt || !patient || appt.status !== "completed") {
              const e = new Error("Reviews are only accepted for completed consultations.");
              e.statusCode = 403;
              throw e;
            }

            const reviewId = generateId();
            const reviewCode = generateCode("REV");
            const now = new Date().toISOString();

            db.prepare(`
              INSERT INTO reviews
                (id, review_code, patient_id, appointment_id, patient_name, rating, written_feedback, review_status, publication_consent, sheet_sync_status, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'received', ?, 'pending', ?, ?)
            `).run(
              reviewId,
              reviewCode,
              patient.id,
              appt.id,
              patient.full_name,
              rating,
              feedback,
              publicationConsent ? 1 : 0,
              now,
              now
            );

            db.prepare("UPDATE review_tokens SET used_at = ? WHERE id = ?").run(now, tok.id);

            return { reviewId, reviewCode, patient, appt };
          });
        } catch (err) {
          if (err.statusCode) return sendJson(res, err.statusCode, { error: err.message });
          if (String(err.message || "").includes("UNIQUE constraint failed")) {
            return sendJson(res, 409, { error: "A review has already been submitted for this appointment." });
          }
          throw err;
        }

        const review = db.prepare("SELECT * FROM reviews WHERE id = ?").get(created.reviewId);
        const sheetResult = await syncReviewRecord(db, created.patient, created.appt, review);

        return sendJson(res, 201, {
          review: {
            reviewCode: review.review_code,
            rating: review.rating,
            reviewStatus: review.review_status,
            publicationConsent: Boolean(review.publication_consent),
          },
          sheetSync: sheetResult.status,
          googleReviewUrl: config.clinic.googleReviewUrl || null,
          message: `Thank you for sharing your experience with ${config.clinic.name}. Your feedback has been received successfully.`,
        });
      }

      // ==================== STAFF AUTH ====================
      if (method === "POST" && pathname === "/api/staff/login") {
        const rate = authLimiter(`login:${getClientIp(req)}`);
        if (!rate.allowed) {
          return sendJson(res, 429, { error: "Too many login attempts. Please wait a minute." });
        }

        const body = await readJsonBody(req);
        const email = sanitizeText(body.email, 254).toLowerCase();
        const password = String(body.password || "");
        if (!email || !password) {
          return sendJson(res, 400, { error: "Email and password are required." });
        }

        const staff = db
          .prepare("SELECT * FROM staff_users WHERE email = ? AND is_active = 1")
          .get(email);
        if (!staff || !verifyPassword(password, staff.password_hash)) {
          return sendJson(res, 401, { error: "Invalid staff email or password." });
        }

        const token = generateToken(32);
        const tokenHash = hashToken(token);
        const now = new Date();
        const expiresAt = new Date(
          now.getTime() + config.auth.sessionTtlHours * 60 * 60 * 1000
        ).toISOString();

        db.prepare(`
          INSERT INTO staff_sessions (id, staff_user_id, token_hash, expires_at, created_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(generateId(), staff.id, tokenHash, expiresAt, now.toISOString());

        db.prepare("UPDATE staff_users SET last_login_at = ? WHERE id = ?").run(
          now.toISOString(),
          staff.id
        );

        logAudit(db, {
          actor: { id: staff.id, email: staff.email, role: staff.role },
          action: "staff_login",
          entityType: "staff_user",
          entityId: staff.id,
        });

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
        const staff = getAuthenticatedStaff(db, req);
        if (staff) {
          db.prepare("UPDATE staff_sessions SET revoked_at = ? WHERE id = ?").run(
            new Date().toISOString(),
            staff.session_id
          );
          logAudit(db, {
            actor: staff,
            action: "staff_logout",
            entityType: "staff_user",
            entityId: staff.id,
          });
        }
        return sendJson(res, 200, { ok: true });
      }

      if (method === "GET" && pathname === "/api/staff/me") {
        const staff = requireRole(db, req, res);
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

      // ==================== ADMIN: OVERVIEW ====================
      if (method === "GET" && pathname === "/api/admin/overview") {
        const staff = requireRole(db, req, res);
        if (!staff) return;

        const today = getISTDateString();
        const totalPatients = db.prepare("SELECT COUNT(*) as c FROM patients").get().c;
        const totalAppointments = db.prepare("SELECT COUNT(*) as c FROM appointments").get().c;
        const todaysAppointments = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE appointment_date = ? AND status != 'cancelled'")
          .get(today).c;
        const upcomingAppointments = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE appointment_date >= ? AND status IN ('pending', 'confirmed')")
          .get(today).c;
        const onlineConsultations = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE consultation_mode = 'online'")
          .get().c;
        const offlineConsultations = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE consultation_mode = 'offline'")
          .get().c;
        const cancelledAppointments = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE status = 'cancelled'")
          .get().c;
        const completedAppointments = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE status = 'completed'")
          .get().c;
        const pendingAppointments = db
          .prepare("SELECT COUNT(*) as c FROM appointments WHERE status = 'pending'")
          .get().c;
        const totalReviews = db.prepare("SELECT COUNT(*) as c FROM reviews").get().c;
        const avgRatingRow = db.prepare("SELECT AVG(rating) as avg_rating FROM reviews").get();
        const failedNotifications = db
          .prepare("SELECT COUNT(*) as c FROM notifications WHERE status = 'failed'")
          .get().c;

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
            totalReviews,
            averageRating: avgRatingRow.avg_rating ? Number(avgRatingRow.avg_rating.toFixed(1)) : null,
            failedNotifications,
          },
          todayIST: today,
          integrations: getIntegrationStatus(),
        });
      }

      // ==================== ADMIN: PATIENTS ====================
      if (method === "GET" && pathname === "/api/admin/patients") {
        const staff = requireRole(db, req, res, ["admin", "receptionist", "doctor"]);
        if (!staff) return;

        const search = sanitizeText(url.searchParams.get("search") || "", 100);
        const query = search
          ? `SELECT * FROM patients WHERE full_name LIKE ? OR email LIKE ? OR phone_number LIKE ? OR patient_code LIKE ? ORDER BY created_at DESC LIMIT 200`
          : `SELECT * FROM patients ORDER BY created_at DESC LIMIT 200`;
        const patients = search
          ? db.prepare(query).all(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`)
          : db.prepare(query).all();

        const enriched = patients.map((p) => {
          const appts = db
            .prepare(
              "SELECT id, appointment_code, appointment_date, start_time, end_time, consultation_mode, status FROM appointments WHERE patient_id = ? ORDER BY appointment_date DESC, start_time DESC"
            )
            .all(p.id);
          return {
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
            appointments: appts,
          };
        });

        return sendJson(res, 200, { patients: enriched });
      }

      // ==================== ADMIN: APPOINTMENTS ====================
      if (method === "GET" && pathname === "/api/admin/appointments") {
        const staff = requireRole(db, req, res, ["admin", "receptionist", "doctor"]);
        if (!staff) return;

        const search = sanitizeText(url.searchParams.get("search") || "", 100);
        const date = sanitizeText(url.searchParams.get("date") || "", 10);
        const mode = sanitizeText(url.searchParams.get("mode") || "", 16);
        const status = sanitizeText(url.searchParams.get("status") || "", 20);

        const where = [];
        const params = [];
        if (search) {
          where.push("(p.full_name LIKE ? OR a.appointment_code LIKE ? OR p.phone_number LIKE ?)");
          params.push(`%${search}%`, `%${search}%`, `%${search}%`);
        }
        if (date && isValidDateString(date)) {
          where.push("a.appointment_date = ?");
          params.push(date);
        }
        if (mode && ["offline", "online"].includes(mode)) {
          where.push("a.consultation_mode = ?");
          params.push(mode);
        }
        if (status && ["pending", "confirmed", "cancelled", "completed", "no_show"].includes(status)) {
          where.push("a.status = ?");
          params.push(status);
        }

        const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";
        const rows = db
          .prepare(
            `SELECT a.*, p.full_name as patient_name, p.patient_code, p.phone_number, p.email, p.sex, p.health_concern,
                    rt.token as review_token, rt.used_at as review_used_at
             FROM appointments a
             JOIN patients p ON p.id = a.patient_id
             LEFT JOIN review_tokens rt ON rt.appointment_id = a.id
             ${whereClause}
             ORDER BY a.appointment_date DESC, a.start_time DESC
             LIMIT 300`
          )
          .all(...params);

        return sendJson(res, 200, {
          appointments: rows.map((r) => ({
            id: r.id,
            appointmentCode: r.appointment_code,
            patientId: r.patient_id,
            patientCode: r.patient_code,
            patientName: r.patient_name,
            phoneNumber: r.phone_number,
            email: r.email,
            sex: r.sex,
            healthConcern: r.health_concern,
            appointmentDate: r.appointment_date,
            startTime: r.start_time,
            endTime: r.end_time,
            startLabel: formatTime12h(r.start_time),
            endLabel: formatTime12h(r.end_time),
            consultationMode: r.consultation_mode,
            status: r.status,
            ticketToken: r.ticket_token,
            ticketUrl: `${config.publicAppUrl}/ticket/${r.ticket_token}`,
            googleMeetLink: r.google_meet_link,
            calendarSyncStatus: r.calendar_sync_status,
            calendarError: r.calendar_error,
            reminderStatus: r.reminder_status,
            sheetSyncStatus: r.sheet_sync_status,
            reviewUrl: r.review_token ? `${config.publicAppUrl}/review/${r.review_token}` : null,
            reviewSubmitted: Boolean(r.review_used_at),
            notes: r.notes,
            createdAt: r.created_at,
          })),
        });
      }

      // Status transition: confirm / cancel / completed / no_show
      const apptStatusMatch = pathname.match(/^\/api\/admin\/appointments\/([A-Za-z0-9-]+)\/status$/);
      if (method === "PATCH" && apptStatusMatch) {
        const staff = requireRole(db, req, res, ["admin", "receptionist", "doctor"]);
        if (!staff) return;

        const apptId = apptStatusMatch[1];
        const body = await readJsonBody(req);
        const newStatus = sanitizeText(body.status, 20);
        const reason = sanitizeText(body.reason, 500);
        const manualMeetLink = sanitizeText(body.googleMeetLink, 500);

        if (!["confirmed", "cancelled", "completed", "no_show"].includes(newStatus)) {
          return sendJson(res, 400, { error: "Invalid status transition." });
        }

        let appt = db.prepare("SELECT * FROM appointments WHERE id = ?").get(apptId);
        if (!appt) return sendJson(res, 404, { error: "Appointment not found." });
        const patient = db.prepare("SELECT * FROM patients WHERE id = ?").get(appt.patient_id);

        const now = new Date().toISOString();
        let reviewUrl = null;
        let notifStatus = null;
        let calStatus = appt.calendar_sync_status;

        if (newStatus === "confirmed") {
          let meetLink = appt.google_meet_link || null;
          let eventId = appt.google_event_id || null;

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
              calStatus = calRes.status;
              if (calRes.ok) {
                meetLink = calRes.meetLink;
                eventId = calRes.eventId;
              } else {
                db.prepare(
                  "UPDATE appointments SET calendar_sync_status = ?, calendar_error = ?, updated_at = ? WHERE id = ?"
                ).run(calRes.status, calRes.error || "Failed to generate Meet link.", now, appt.id);
                return sendJson(res, 422, {
                  error:
                    calRes.error ||
                    "Cannot confirm online appointment without a valid Google Meet link. Configure Google Calendar OAuth or supply a verified Meet link.",
                  calendarSyncStatus: calRes.status,
                });
              }
            }
          }

          db.prepare(`
            UPDATE appointments
            SET status = 'confirmed', google_event_id = ?, google_meet_link = ?, calendar_sync_status = ?, calendar_error = NULL, confirmed_at = ?, updated_at = ?
            WHERE id = ?
          `).run(eventId, meetLink, calStatus, now, now, appt.id);

          appt = db.prepare("SELECT * FROM appointments WHERE id = ?").get(appt.id);
          scheduleRemindersForAppointment(db, appt);

          const startLabel = formatTime12h(appt.start_time);
          const endLabel = formatTime12h(appt.end_time);
          const ticketUrl = `${config.publicAppUrl}/ticket/${appt.ticket_token}`;

          const notif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appt.id,
            channel: "whatsapp",
            eventType: `${appt.consultation_mode}_appointment_confirmed`,
            recipient: patient.wa_number,
            textBody:
              appt.consultation_mode === "online"
                ? buildOnlineConfirmation({
                    patientName: patient.full_name,
                    date: appt.appointment_date,
                    startLabel,
                    endLabel,
                    appointmentCode: appt.appointment_code,
                    meetLink: appt.google_meet_link,
                  })
                : buildOfflineConfirmation({
                    patientName: patient.full_name,
                    date: appt.appointment_date,
                    startLabel,
                    endLabel,
                    appointmentCode: appt.appointment_code,
                    ticketUrl,
                  }),
            requiresConsent: true,
            hasConsent: Boolean(patient.communication_consent),
          });
          notifStatus = notif.status;
        } else if (newStatus === "cancelled") {
          cancelRemindersForAppointment(db, appt.id);
          if (appt.google_event_id) {
            const calCancel = await cancelCalendarEvent({ eventId: appt.google_event_id });
            calStatus = calCancel.status;
          }
          db.prepare(`
            UPDATE appointments
            SET status = 'cancelled', calendar_sync_status = ?, reminder_status = 'skipped', cancelled_at = ?, cancellation_reason = ?, updated_at = ?
            WHERE id = ?
          `).run(calStatus, now, reason || "Cancelled by clinic staff", now, appt.id);

          const notif = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appt.id,
            channel: "whatsapp",
            eventType: "appointment_cancelled",
            recipient: patient.wa_number,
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
          // Only completed consultations receive a unique review token & invitation
          db.prepare(
            "UPDATE appointments SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?"
          ).run(now, now, appt.id);

          let tok = db
            .prepare("SELECT * FROM review_tokens WHERE appointment_id = ?")
            .get(appt.id);
          if (!tok) {
            const tokenStr = generateToken(24);
            const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
            db.prepare(`
              INSERT INTO review_tokens (id, token, appointment_id, patient_id, expires_at, created_at)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(generateId(), tokenStr, appt.id, patient.id, expiresAt, now);
            tok = { token: tokenStr };
          }
          reviewUrl = `${config.publicAppUrl}/review/${tok.token}`;

          const waInvite = await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appt.id,
            channel: "whatsapp",
            eventType: "review_invitation",
            recipient: patient.wa_number,
            textBody: buildReviewInvitation({ patientName: patient.full_name, reviewUrl }),
            templateName: config.whatsapp.templates.reviewInvite,
            templateParams: [patient.full_name, reviewUrl],
            requiresConsent: true,
            hasConsent: Boolean(patient.communication_consent),
          });
          notifStatus = waInvite.status;

          await dispatchNotification(db, {
            patientId: patient.id,
            appointmentId: appt.id,
            channel: "email",
            eventType: "review_invitation_email",
            recipient: patient.email,
            subject: `How was your visit to ${config.clinic.name}, Baner?`,
            textBody: buildReviewInvitation({ patientName: patient.full_name, reviewUrl }),
            requiresConsent: true,
            hasConsent: Boolean(patient.communication_consent),
          });
        } else if (newStatus === "no_show") {
          cancelRemindersForAppointment(db, appt.id);
          db.prepare(
            "UPDATE appointments SET status = 'no_show', reminder_status = 'skipped', updated_at = ? WHERE id = ?"
          ).run(now, appt.id);
        }

        appt = db.prepare("SELECT * FROM appointments WHERE id = ?").get(appt.id);
        await syncAppointmentRecord(
          db,
          patient,
          appt,
          `${config.publicAppUrl}/ticket/${appt.ticket_token}`
        );

        logAudit(db, {
          actor: staff,
          action: `appointment_status_${newStatus}`,
          entityType: "appointment",
          entityId: appt.id,
          details: { appointmentCode: appt.appointment_code, reason: reason || undefined },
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

      // Reschedule appointment
      const apptRescheduleMatch = pathname.match(/^\/api\/admin\/appointments\/([A-Za-z0-9-]+)\/reschedule$/);
      if (method === "POST" && apptRescheduleMatch) {
        const staff = requireRole(db, req, res, ["admin", "receptionist", "doctor"]);
        if (!staff) return;

        const apptId = apptRescheduleMatch[1];
        const body = await readJsonBody(req);
        const newDate = sanitizeText(body.appointmentDate, 10);
        const newStart = sanitizeText(body.startTime, 5);

        if (!isValidDateString(newDate) || !isValidTimeString(newStart)) {
          return sendJson(res, 400, { error: "Valid appointmentDate and startTime are required." });
        }

        let updatedAppt;
        try {
          updatedAppt = withTransaction(db, () => {
            const appt = db.prepare("SELECT * FROM appointments WHERE id = ?").get(apptId);
            if (!appt) {
              const e = new Error("Appointment not found.");
              e.statusCode = 404;
              throw e;
            }
            if (["cancelled", "completed"].includes(appt.status)) {
              const e = new Error("Cancelled or completed appointments cannot be rescheduled.");
              e.statusCode = 409;
              throw e;
            }

            const avail = getAvailabilityForDate(db, newDate, { excludeAppointmentId: apptId });
            const slot = avail.slots.find((s) => s.startTime === newStart);
            if (!avail.isOpen || !slot || !slot.available) {
              const e = new Error("Selected reschedule slot is not available.");
              e.statusCode = 409;
              throw e;
            }

            const now = new Date().toISOString();
            db.prepare(`
              UPDATE appointments
              SET appointment_date = ?, start_time = ?, end_time = ?, updated_at = ?
              WHERE id = ?
            `).run(newDate, slot.startTime, slot.endTime, now, apptId);

            return db.prepare("SELECT * FROM appointments WHERE id = ?").get(apptId);
          });
        } catch (err) {
          if (err.statusCode) return sendJson(res, err.statusCode, { error: err.message });
          if (String(err.message || "").includes("UNIQUE constraint failed")) {
            return sendJson(res, 409, { error: "That slot is already reserved." });
          }
          throw err;
        }

        const patient = db.prepare("SELECT * FROM patients WHERE id = ?").get(updatedAppt.patient_id);

        if (updatedAppt.google_event_id) {
          await updateCalendarEvent({
            eventId: updatedAppt.google_event_id,
            date: updatedAppt.appointment_date,
            startTime: updatedAppt.start_time,
            endTime: updatedAppt.end_time,
          });
        }

        if (updatedAppt.status === "confirmed") {
          scheduleRemindersForAppointment(db, updatedAppt);
        }

        await dispatchNotification(db, {
          patientId: patient.id,
          appointmentId: updatedAppt.id,
          channel: "whatsapp",
          eventType: "appointment_rescheduled",
          recipient: patient.wa_number,
          textBody: buildRescheduleMessage({
            patientName: patient.full_name,
            date: updatedAppt.appointment_date,
            startLabel: formatTime12h(updatedAppt.start_time),
            endLabel: formatTime12h(updatedAppt.end_time),
            mode: updatedAppt.consultation_mode,
            appointmentCode: updatedAppt.appointment_code,
            meetLink: updatedAppt.google_meet_link,
          }),
          requiresConsent: true,
          hasConsent: Boolean(patient.communication_consent),
        });

        await syncAppointmentRecord(
          db,
          patient,
          updatedAppt,
          `${config.publicAppUrl}/ticket/${updatedAppt.ticket_token}`
        );

        logAudit(db, {
          actor: staff,
          action: "appointment_rescheduled",
          entityType: "appointment",
          entityId: updatedAppt.id,
          details: { newDate, newStart },
        });

        return sendJson(res, 200, { appointment: updatedAppt });
      }

      // ==================== ADMIN: SCHEDULE & BLOCKED SLOTS ====================
      if (method === "GET" && pathname === "/api/admin/schedule") {
        const staff = requireRole(db, req, res);
        if (!staff) return;
        const days = db
          .prepare("SELECT * FROM doctor_availability ORDER BY day_of_week ASC")
          .all()
          .map((d) => ({
            dayOfWeek: d.day_of_week,
            isOpen: Boolean(d.is_open),
            openTime: d.open_time,
            closeTime: d.close_time,
            slotDurationMinutes: d.slot_duration_minutes,
            breakStart: d.break_start || "",
            breakEnd: d.break_end || "",
          }));
        const blockedSlots = db
          .prepare("SELECT * FROM blocked_time_slots ORDER BY block_date DESC, start_time ASC")
          .all();
        return sendJson(res, 200, { days, blockedSlots });
      }

      if (method === "PUT" && pathname === "/api/admin/schedule") {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;

        const body = await readJsonBody(req);
        const days = Array.isArray(body.days) ? body.days : [];
        const now = new Date().toISOString();
        const stmt = db.prepare(`
          UPDATE doctor_availability
          SET is_open = ?, open_time = ?, close_time = ?, slot_duration_minutes = ?, break_start = ?, break_end = ?, updated_by = ?, updated_at = ?
          WHERE day_of_week = ?
        `);

        withTransaction(db, () => {
          for (const d of days) {
            const dow = Number(d.dayOfWeek);
            if (dow < 0 || dow > 6) continue;
            if (!isValidTimeString(d.openTime) || !isValidTimeString(d.closeTime)) continue;
            const duration = [15, 20, 30, 45, 60].includes(Number(d.slotDurationMinutes))
              ? Number(d.slotDurationMinutes)
              : 30;
            const breakStart = isValidTimeString(d.breakStart) ? d.breakStart : null;
            const breakEnd = isValidTimeString(d.breakEnd) ? d.breakEnd : null;
            stmt.run(
              d.isOpen ? 1 : 0,
              d.openTime,
              d.closeTime,
              duration,
              breakStart,
              breakEnd,
              staff.id,
              now,
              dow
            );
          }
        });

        logAudit(db, {
          actor: staff,
          action: "schedule_updated",
          entityType: "doctor_availability",
        });

        return sendJson(res, 200, { ok: true });
      }

      if (method === "POST" && pathname === "/api/admin/blocked-slots") {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;

        const body = await readJsonBody(req);
        const blockDate = sanitizeText(body.blockDate, 10);
        const startTime = sanitizeText(body.startTime, 5) || null;
        const endTime = sanitizeText(body.endTime, 5) || null;
        const reason = sanitizeText(body.reason, 200) || "Unavailable";

        if (!isValidDateString(blockDate)) {
          return sendJson(res, 400, { error: "Valid blockDate (YYYY-MM-DD) is required." });
        }
        if ((startTime && !isValidTimeString(startTime)) || (endTime && !isValidTimeString(endTime))) {
          return sendJson(res, 400, { error: "Invalid start/end time format." });
        }

        const id = generateId();
        db.prepare(`
          INSERT INTO blocked_time_slots (id, block_date, start_time, end_time, reason, created_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, blockDate, startTime, endTime, reason, staff.id, new Date().toISOString());

        logAudit(db, {
          actor: staff,
          action: "blocked_slot_created",
          entityType: "blocked_time_slot",
          entityId: id,
          details: { blockDate, startTime, endTime, reason },
        });

        return sendJson(res, 201, {
          blockedSlot: db.prepare("SELECT * FROM blocked_time_slots WHERE id = ?").get(id),
        });
      }

      const blockDelMatch = pathname.match(/^\/api\/admin\/blocked-slots\/([A-Za-z0-9-]+)$/);
      if (method === "DELETE" && blockDelMatch) {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;
        const id = blockDelMatch[1];
        db.prepare("DELETE FROM blocked_time_slots WHERE id = ?").run(id);
        logAudit(db, {
          actor: staff,
          action: "blocked_slot_deleted",
          entityType: "blocked_time_slot",
          entityId: id,
        });
        return sendJson(res, 200, { ok: true });
      }

      // ==================== ADMIN: NOTIFICATIONS & REMINDERS ====================
      if (method === "GET" && pathname === "/api/admin/notifications") {
        const staff = requireRole(db, req, res);
        if (!staff) return;
        const notifications = db
          .prepare("SELECT * FROM notifications ORDER BY created_at DESC LIMIT 150")
          .all();
        const reminderJobs = db
          .prepare(
            `SELECT rj.*, a.appointment_code, a.appointment_date, a.start_time, p.full_name as patient_name
             FROM reminder_jobs rj
             JOIN appointments a ON a.id = rj.appointment_id
             JOIN patients p ON p.id = a.patient_id
             ORDER BY rj.scheduled_for ASC
             LIMIT 150`
          )
          .all();
        return sendJson(res, 200, { notifications, reminderJobs });
      }

      const notifRetryMatch = pathname.match(/^\/api\/admin\/notifications\/([A-Za-z0-9-]+)\/retry$/);
      if (method === "POST" && notifRetryMatch) {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;
        const result = await retryNotification(db, notifRetryMatch[1]);
        logAudit(db, {
          actor: staff,
          action: "notification_retry",
          entityType: "notification",
          entityId: notifRetryMatch[1],
          details: { status: result.status },
        });
        return sendJson(res, 200, result);
      }

      if (method === "POST" && pathname === "/api/admin/reminders/run") {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;
        const result = await processDueReminders(db);
        return sendJson(res, 200, result);
      }

      // ==================== ADMIN: REVIEWS ====================
      if (method === "GET" && pathname === "/api/admin/reviews") {
        const staff = requireRole(db, req, res);
        if (!staff) return;
        const reviews = db
          .prepare(
            `SELECT r.*, a.appointment_code, a.appointment_date, a.consultation_mode
             FROM reviews r
             JOIN appointments a ON a.id = r.appointment_id
             ORDER BY r.created_at DESC
             LIMIT 200`
          )
          .all();
        return sendJson(res, 200, { reviews });
      }

      const revPatchMatch = pathname.match(/^\/api\/admin\/reviews\/([A-Za-z0-9-]+)$/);
      if (method === "PATCH" && revPatchMatch) {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;
        const id = revPatchMatch[1];
        const body = await readJsonBody(req);
        const status = sanitizeText(body.reviewStatus, 20);
        if (!["received", "reviewed", "approved"].includes(status)) {
          return sendJson(res, 400, { error: "Invalid reviewStatus." });
        }
        const existing = db.prepare("SELECT * FROM reviews WHERE id = ?").get(id);
        if (!existing) return sendJson(res, 404, { error: "Review not found." });
        if (status === "approved" && !existing.publication_consent) {
          return sendJson(res, 422, {
            error: "Cannot publicly approve a review without patient publication consent.",
          });
        }
        db.prepare("UPDATE reviews SET review_status = ?, updated_at = ? WHERE id = ?").run(
          status,
          new Date().toISOString(),
          id
        );
        logAudit(db, {
          actor: staff,
          action: `review_${status}`,
          entityType: "review",
          entityId: id,
        });
        return sendJson(res, 200, { ok: true, reviewStatus: status });
      }

      // ==================== ADMIN: SPREADSHEET REGISTRY & ROLLOVER ====================
      if (method === "GET" && pathname === "/api/admin/spreadsheets") {
        const staff = requireRole(db, req, res, ["admin", "receptionist"]);
        if (!staff) return;
        const registry = db
          .prepare("SELECT * FROM spreadsheet_registry ORDER BY created_at DESC")
          .all();
        const syncQueue = db
          .prepare("SELECT * FROM sync_queue ORDER BY created_at DESC LIMIT 100")
          .all();
        return sendJson(res, 200, { registry, syncQueue });
      }

      if (method === "POST" && pathname === "/api/admin/spreadsheets/rollover") {
        const staff = requireRole(db, req, res, ["admin"]);
        if (!staff) return;
        const body = await readJsonBody(req);
        const registryType = sanitizeText(body.registryType, 32);
        if (!["patients_appointments", "reviews"].includes(registryType)) {
          return sendJson(res, 400, { error: "registryType must be 'patients_appointments' or 'reviews'." });
        }
        const result = await ensureActiveSpreadsheet(db, registryType, true);
        logAudit(db, {
          actor: staff,
          action: "spreadsheet_rollover",
          entityType: "spreadsheet_registry",
          details: { registryType, ok: result.ok, status: result.status },
        });
        return sendJson(res, result.ok ? 200 : 422, result);
      }

      // ==================== ADMIN: AUDIT LOGS ====================
      if (method === "GET" && pathname === "/api/admin/audit-logs") {
        const staff = requireRole(db, req, res, ["admin"]);
        if (!staff) return;
        const logs = db
          .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 150")
          .all();
        return sendJson(res, 200, { logs });
      }

      return sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
    } catch (err) {
      console.error(`[server-error] ${method} ${pathname}:`, err);
      const code = err.message === "Invalid JSON body" ? 400 : err.message === "Payload too large" ? 413 : 500;
      return sendJson(res, code, {
        error: code === 500 ? "Internal server error." : err.message,
      });
    }
  });

  return server;
}

if (require.main === module) {
  const db = initDatabase();
  const server = createServerApp(db);
  startReminderWorker(db);
  server.listen(config.port, config.host, () => {
    console.log(
      `[sovilo-clinic-api] listening on http://${config.host}:${config.port} (timezone=${config.clinic.timezone})`
    );
  });
}

module.exports = { createServerApp };
