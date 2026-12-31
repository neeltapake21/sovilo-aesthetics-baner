"use strict";

const { config } = require("../config");
const { generateId } = require("../security");
const {
  isValidDateString,
  getDayOfWeek,
  getISTDateString,
  istToUtcIso,
  timeToMinutes,
  rangesOverlap,
  generateSlotsForDay,
  formatTime12h,
} = require("../timezone");
const { dispatchNotification } = require("./notificationService");
const { buildAppointmentReminder } = require("./whatsappService");

/**
 * Computes real available slots for a given date (YYYY-MM-DD in Asia/Kolkata).
 */
function getAvailabilityForDate(db, dateStr, { excludeAppointmentId = null } = {}) {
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

  const dayOfWeek = getDayOfWeek(dateStr);
  const avail = db
    .prepare("SELECT * FROM doctor_availability WHERE day_of_week = ?")
    .get(dayOfWeek);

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

  // Check holidays / blocked ranges
  const blocks = db
    .prepare("SELECT * FROM blocked_time_slots WHERE block_date = ?")
    .all(dateStr);

  const fullDayBlock = blocks.find((b) => !b.start_time || !b.end_time);
  if (fullDayBlock) {
    return {
      valid: true,
      date: dateStr,
      timezone: config.clinic.timezone,
      isOpen: false,
      closedReason: fullDayBlock.reason || "Clinic is unavailable on this date.",
      slots: [],
    };
  }

  // Active reservations
  const existingQuery = excludeAppointmentId
    ? "SELECT id, start_time, end_time FROM appointments WHERE appointment_date = ? AND status IN ('pending', 'confirmed') AND id != ?"
    : "SELECT id, start_time, end_time FROM appointments WHERE appointment_date = ? AND status IN ('pending', 'confirmed')";

  const booked = excludeAppointmentId
    ? db.prepare(existingQuery).all(dateStr, excludeAppointmentId)
    : db.prepare(existingQuery).all(dateStr);

  const candidateSlots = generateSlotsForDay(avail);
  const nowMs = Date.now();

  const slots = candidateSlots.map((slot) => {
    const startMin = timeToMinutes(slot.startTime);
    const endMin = timeToMinutes(slot.endTime);

    const isBlocked = blocks.some((b) =>
      rangesOverlap(startMin, endMin, timeToMinutes(b.start_time), timeToMinutes(b.end_time))
    );
    const isBooked = booked.some((appt) =>
      rangesOverlap(startMin, endMin, timeToMinutes(appt.start_time), timeToMinutes(appt.end_time))
    );
    const slotUtcMs = new Date(istToUtcIso(dateStr, slot.startTime)).getTime();
    const isPastTime = slotUtcMs <= nowMs + 5 * 60_000; // 5-minute buffer

    let unavailableReason = null;
    if (isPastTime) unavailableReason = "past";
    else if (isBlocked) unavailableReason = "blocked";
    else if (isBooked) unavailableReason = "booked";

    return {
      startTime: slot.startTime,
      endTime: slot.endTime,
      label: slot.label,
      available: !isPastTime && !isBlocked && !isBooked,
      reason: unavailableReason,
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

/**
 * Cancels any pending/scheduled reminder jobs for an appointment.
 */
function cancelRemindersForAppointment(db, appointmentId) {
  db.prepare(
    "UPDATE reminder_jobs SET status = 'cancelled' WHERE appointment_id = ? AND status = 'scheduled'"
  ).run(appointmentId);
}

/**
 * Creates idempotent reminder jobs (24h, 2h before by default) for a confirmed appointment.
 */
function scheduleRemindersForAppointment(db, appointment) {
  cancelRemindersForAppointment(db, appointment.id);
  const apptUtcMs = new Date(
    istToUtcIso(appointment.appointment_date, appointment.start_time)
  ).getTime();
  const nowIso = new Date().toISOString();
  const insertJob = db.prepare(`
    INSERT OR IGNORE INTO reminder_jobs
      (id, appointment_id, reminder_type, channel, scheduled_for, status, attempts, created_at)
    VALUES (?, ?, ?, ?, ?, 'scheduled', 0, ?)
  `);

  let createdCount = 0;
  for (const offsetHours of config.reminders.offsetsHours) {
    const scheduledMs = apptUtcMs - offsetHours * 60 * 60 * 1000;
    if (scheduledMs <= Date.now()) continue; // Don't schedule reminders in the past
    const reminderType = `${offsetHours}h_before`;
    const scheduledFor = new Date(scheduledMs).toISOString();

    for (const channel of ["whatsapp", "email"]) {
      const info = insertJob.run(
        generateId(),
        appointment.id,
        reminderType,
        channel,
        scheduledFor,
        nowIso
      );
      if (info.changes > 0) createdCount += 1;
    }
  }

  db.prepare("UPDATE appointments SET reminder_status = ? WHERE id = ?").run(
    createdCount > 0 ? "scheduled" : "skipped",
    appointment.id
  );
  return createdCount;
}

/**
 * Processes all due reminder jobs. Safe to call repeatedly (idempotent).
 */
async function processDueReminders(db) {
  const nowIso = new Date().toISOString();
  const dueJobs = db
    .prepare(
      `SELECT rj.*, a.appointment_code, a.appointment_date, a.start_time, a.end_time,
              a.consultation_mode, a.status as appointment_status, a.google_meet_link,
              p.id as patient_id, p.full_name, p.wa_number, p.email, p.communication_consent
       FROM reminder_jobs rj
       JOIN appointments a ON a.id = rj.appointment_id
       JOIN patients p ON p.id = a.patient_id
       WHERE rj.status = 'scheduled' AND rj.scheduled_for <= ?
       LIMIT 25`
    )
    .all(nowIso);

  let processed = 0;
  for (const job of dueJobs) {
    processed += 1;
    if (job.appointment_status !== "confirmed") {
      db.prepare("UPDATE reminder_jobs SET status = 'cancelled' WHERE id = ?").run(job.id);
      continue;
    }

    const startLabel = formatTime12h(job.start_time);
    const endLabel = formatTime12h(job.end_time);
    const textBody = buildAppointmentReminder({
      patientName: job.full_name,
      date: job.appointment_date,
      startLabel,
      endLabel,
      mode: job.consultation_mode,
      meetLink: job.google_meet_link,
    });

    const recipient = job.channel === "whatsapp" ? job.wa_number : job.email;
    const notifResult = await dispatchNotification(db, {
      patientId: job.patient_id,
      appointmentId: job.appointment_id,
      channel: job.channel,
      eventType: `reminder_${job.reminder_type}`,
      recipient,
      subject: `Appointment Reminder — ${config.clinic.name}, Baner (${job.appointment_date})`,
      textBody,
      templateName:
        job.channel === "whatsapp" ? config.whatsapp.templates.reminder : "",
      templateParams:
        job.channel === "whatsapp"
          ? [job.full_name, job.appointment_date, `${startLabel} – ${endLabel}`, job.consultation_mode]
          : [],
      requiresConsent: true,
      hasConsent: Boolean(job.communication_consent),
    });

    db.prepare(`
      UPDATE reminder_jobs
      SET status = ?, attempts = attempts + 1, last_error = ?, sent_at = ?
      WHERE id = ?
    `).run(
      notifResult.status,
      notifResult.error || null,
      notifResult.ok ? new Date().toISOString() : null,
      job.id
    );

    if (notifResult.ok) {
      db.prepare("UPDATE appointments SET reminder_status = 'sent' WHERE id = ?").run(
        job.appointment_id
      );
    } else if (notifResult.status === "failed") {
      db.prepare("UPDATE appointments SET reminder_status = 'failed' WHERE id = ?").run(
        job.appointment_id
      );
    }
  }

  return { processed };
}

function startReminderWorker(db) {
  const intervalMs = Math.max(15_000, config.reminders.workerIntervalMs || 60_000);
  const timer = setInterval(() => {
    processDueReminders(db).catch((err) => {
      console.error("[reminder-worker] error:", err.message);
    });
  }, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

module.exports = {
  getAvailabilityForDate,
  scheduleRemindersForAppointment,
  cancelRemindersForAppointment,
  processDueReminders,
  startReminderWorker,
};
