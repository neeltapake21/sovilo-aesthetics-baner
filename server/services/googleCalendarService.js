"use strict";

const { config } = require("../config");
const { toISTOffsetIso } = require("../timezone");
const { isGoogleOAuthConfigured, getGoogleAccessToken } = require("./googleAuth");

/**
 * Checks doctor's actual Google Calendar busy intervals for a given date/time slot.
 */
async function checkDoctorCalendarFree({ date, startTime, endTime }) {
  if (!isGoogleOAuthConfigured()) {
    return {
      ok: false,
      status: "not_configured",
      free: null,
      error: "Google Calendar OAuth2 credentials are not configured.",
    };
  }

  const tokenResult = await getGoogleAccessToken();
  if (!tokenResult.ok) {
    return { ok: false, status: tokenResult.status, free: null, error: tokenResult.error };
  }

  const timeMin = toISTOffsetIso(date, startTime);
  const timeMax = toISTOffsetIso(date, endTime);

  try {
    const resp = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokenResult.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        timeMin,
        timeMax,
        timeZone: config.clinic.timezone,
        items: [{ id: config.google.calendarId || "primary" }],
      }),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        status: "failed",
        free: null,
        error: data?.error?.message || `Calendar FreeBusy error (${resp.status})`,
      };
    }

    const busy = data?.calendars?.[config.google.calendarId || "primary"]?.busy || [];
    return { ok: true, status: "checked", free: busy.length === 0, busy };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      free: null,
      error: err.message || "Network error checking Google Calendar availability",
    };
  }
}

/**
 * Creates a real Google Calendar event with an authentic Google Meet conference link.
 * NEVER generates fake or static Meet URLs.
 */
async function createOnlineMeetEvent({
  appointmentCode,
  patientName,
  patientEmail,
  date,
  startTime,
  endTime,
}) {
  if (!isGoogleOAuthConfigured()) {
    return {
      ok: false,
      status: "not_configured",
      eventId: null,
      meetLink: null,
      error:
        "Google Calendar & Meet API credentials are not configured. Online appointment saved as pending staff confirmation.",
    };
  }

  const freeCheck = await checkDoctorCalendarFree({ date, startTime, endTime });
  if (freeCheck.ok && freeCheck.free === false) {
    return {
      ok: false,
      status: "failed",
      conflict: true,
      eventId: null,
      meetLink: null,
      error: "Doctor's Google Calendar shows a conflict at this time slot.",
    };
  }

  const tokenResult = await getGoogleAccessToken();
  if (!tokenResult.ok) {
    return { ok: false, status: tokenResult.status, eventId: null, meetLink: null, error: tokenResult.error };
  }

  const calendarId = encodeURIComponent(config.google.calendarId || "primary");
  const attendees = [{ email: patientEmail, displayName: patientName }];
  if (config.google.doctorWorkEmail && config.google.doctorWorkEmail !== patientEmail) {
    attendees.push({ email: config.google.doctorWorkEmail, displayName: config.clinic.name });
  }

  const eventBody = {
    summary: `Online Consultation — ${patientName} (${appointmentCode})`,
    description:
      `Clinic: ${config.clinic.name}, Baner\n` +
      `Appointment ID: ${appointmentCode}\n` +
      `Patient Name: ${patientName}\n` +
      `Consultation Date: ${date}\n` +
      `Time: ${startTime} – ${endTime} (${config.clinic.timezone})\n` +
      `Consultation Type: Online`,
    start: {
      dateTime: toISTOffsetIso(date, startTime),
      timeZone: config.clinic.timezone,
    },
    end: {
      dateTime: toISTOffsetIso(date, endTime),
      timeZone: config.clinic.timezone,
    },
    attendees,
    conferenceData: {
      createRequest: {
        requestId: `sovilo-${appointmentCode}-${Date.now()}`,
        conferenceSolutionKey: { type: "hangoutsMeet" },
      },
    },
    reminders: {
      useDefault: true,
    },
  };

  try {
    const resp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events?conferenceDataVersion=1&sendUpdates=all`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenResult.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(eventBody),
      }
    );

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        status: "failed",
        eventId: null,
        meetLink: null,
        error: data?.error?.message || `Google Calendar API error (${resp.status})`,
      };
    }

    const meetLink =
      data.hangoutLink ||
      data?.conferenceData?.entryPoints?.find((ep) => ep.entryPointType === "video")?.uri ||
      null;

    if (!meetLink) {
      return {
        ok: false,
        status: "failed",
        eventId: data.id || null,
        meetLink: null,
        error: "Google Calendar event was created, but Google Meet link was not returned.",
      };
    }

    return {
      ok: true,
      status: "created",
      eventId: data.id,
      meetLink,
    };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      eventId: null,
      meetLink: null,
      error: err.message || "Network error creating Google Calendar event",
    };
  }
}

async function updateCalendarEvent({ eventId, date, startTime, endTime }) {
  if (!eventId) return { ok: false, status: "not_applicable" };
  if (!isGoogleOAuthConfigured()) {
    return { ok: false, status: "not_configured", error: "Google OAuth2 not configured." };
  }
  const tokenResult = await getGoogleAccessToken();
  if (!tokenResult.ok) return { ok: false, status: tokenResult.status, error: tokenResult.error };

  const calendarId = encodeURIComponent(config.google.calendarId || "primary");
  try {
    const resp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${tokenResult.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          start: { dateTime: toISTOffsetIso(date, startTime), timeZone: config.clinic.timezone },
          end: { dateTime: toISTOffsetIso(date, endTime), timeZone: config.clinic.timezone },
        }),
      }
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return { ok: false, status: "failed", error: data?.error?.message || `Update error (${resp.status})` };
    }
    return { ok: true, status: "created", eventId: data.id };
  } catch (err) {
    return { ok: false, status: "failed", error: err.message };
  }
}

async function cancelCalendarEvent({ eventId }) {
  if (!eventId) return { ok: false, status: "not_applicable" };
  if (!isGoogleOAuthConfigured()) {
    return { ok: false, status: "not_configured", error: "Google OAuth2 not configured." };
  }
  const tokenResult = await getGoogleAccessToken();
  if (!tokenResult.ok) return { ok: false, status: tokenResult.status, error: tokenResult.error };

  const calendarId = encodeURIComponent(config.google.calendarId || "primary");
  try {
    const resp = await fetch(
      `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events/${encodeURIComponent(eventId)}?sendUpdates=all`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tokenResult.accessToken}` },
      }
    );
    if (!resp.ok && resp.status !== 404 && resp.status !== 410) {
      return { ok: false, status: "failed", error: `Cancel error (${resp.status})` };
    }
    return { ok: true, status: "cancelled" };
  } catch (err) {
    return { ok: false, status: "failed", error: err.message };
  }
}

module.exports = {
  checkDoctorCalendarFree,
  createOnlineMeetEvent,
  updateCalendarEvent,
  cancelCalendarEvent,
};
