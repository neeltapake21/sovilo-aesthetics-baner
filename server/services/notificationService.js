"use strict";

const { generateId } = require("../security");
const { sendWhatsAppMessage } = require("./whatsappService");
const { sendEmail } = require("./emailService");

/**
 * Dispatches and logs a notification to the `notifications` table.
 * Respects patient communication consent when `requiresConsent` is true.
 */
async function dispatchNotification(
  db,
  {
    patientId = null,
    appointmentId = null,
    channel,
    eventType,
    recipient,
    subject = null,
    textBody,
    htmlBody = null,
    templateName = "",
    templateParams = [],
    requiresConsent = false,
    hasConsent = true,
  }
) {
  const id = generateId();
  const now = new Date().toISOString();
  const payload = {
    textBody,
    subject,
    templateName: templateName || undefined,
    templateParams: templateParams.length ? templateParams : undefined,
  };

  if (requiresConsent && !hasConsent) {
    db.prepare(`
      INSERT INTO notifications
        (id, patient_id, appointment_id, channel, event_type, recipient, subject, payload_json, status, error_message, attempts, last_attempt_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'skipped_consent', 'Patient did not grant communication consent.', 0, ?, ?)
    `).run(id, patientId, appointmentId, channel, eventType, recipient, subject, JSON.stringify(payload), now, now);
    return { id, ok: false, status: "skipped_consent" };
  }

  let result;
  if (channel === "whatsapp") {
    result = await sendWhatsAppMessage({
      to: recipient,
      text: textBody,
      templateName: templateName || undefined,
      templateParams,
    });
  } else {
    result = await sendEmail({
      to: recipient,
      subject: subject || "Clinic Notification",
      textBody,
      htmlBody,
    });
  }

  db.prepare(`
    INSERT INTO notifications
      (id, patient_id, appointment_id, channel, event_type, recipient, subject, payload_json, status, provider_message_id, error_message, attempts, last_attempt_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    id,
    patientId,
    appointmentId,
    channel,
    eventType,
    recipient,
    subject,
    JSON.stringify(payload),
    result.status,
    result.providerMessageId || null,
    result.error || null,
    now,
    now
  );

  return { id, ...result };
}

async function retryNotification(db, notificationId) {
  const row = db.prepare("SELECT * FROM notifications WHERE id = ?").get(notificationId);
  if (!row) return { ok: false, status: "not_found", error: "Notification not found." };
  if (row.status === "sent") return { ok: true, status: "sent", message: "Already sent." };
  if (row.status === "skipped_consent") {
    return { ok: false, status: "skipped_consent", error: "Cannot retry: patient did not consent." };
  }

  let payload = {};
  try {
    payload = JSON.parse(row.payload_json || "{}");
  } catch {
    payload = {};
  }

  const now = new Date().toISOString();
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

  db.prepare(`
    UPDATE notifications
    SET status = ?, provider_message_id = ?, error_message = ?, attempts = attempts + 1, last_attempt_at = ?
    WHERE id = ?
  `).run(result.status, result.providerMessageId || null, result.error || null, now, notificationId);

  return { id: notificationId, ...result };
}

module.exports = { dispatchNotification, retryNotification };
