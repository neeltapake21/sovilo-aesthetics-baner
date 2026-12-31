"use strict";

const { config } = require("../config");

function isWhatsAppConfigured() {
  return Boolean(config.whatsapp.phoneNumberId && config.whatsapp.accessToken);
}

/**
 * Sends a WhatsApp message via the official Meta WhatsApp Business Cloud API.
 * Uses approved template if `templateName` is provided, otherwise sends a text message.
 * Never simulates delivery when credentials are missing.
 */
async function sendWhatsAppMessage({ to, text, templateName, templateParams = [] }) {
  const recipient = String(to || "").replace(/\D/g, "");
  if (!recipient) {
    return {
      ok: false,
      status: "failed",
      error: "Invalid or missing WhatsApp recipient phone number.",
    };
  }

  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      status: "not_configured",
      error:
        "WhatsApp Business API credentials (WHATSAPP_BUSINESS_PHONE_NUMBER_ID, WHATSAPP_ACCESS_TOKEN) are not configured.",
    };
  }

  const endpoint = `https://graph.facebook.com/${config.whatsapp.apiVersion}/${config.whatsapp.phoneNumberId}/messages`;

  const body = templateName
    ? {
        messaging_product: "whatsapp",
        to: recipient,
        type: "template",
        template: {
          name: templateName,
          language: { code: config.whatsapp.templateLang || "en" },
          components:
            templateParams.length > 0
              ? [
                  {
                    type: "body",
                    parameters: templateParams.map((val) => ({
                      type: "text",
                      text: String(val),
                    })),
                  },
                ]
              : undefined,
        },
      }
    : {
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: recipient,
        type: "text",
        text: {
          preview_url: true,
          body: String(text || ""),
        },
      };

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.whatsapp.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        status: "failed",
        error: data?.error?.message || `WhatsApp API error (${resp.status})`,
      };
    }

    const messageId = data?.messages?.[0]?.id || null;
    return {
      ok: true,
      status: "sent",
      providerMessageId: messageId,
    };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      error: err.message || "Network error calling WhatsApp Business API",
    };
  }
}

/* Message Builders — IMPORTANT: Never include patient health concern in WhatsApp notifications */

function buildClinicEnquiryAlert({ patientName, phone, email }) {
  return (
    `*Clinic Notification:*\n\n` +
    `New Patient Enquiry Received!\n` +
    `Patient: ${patientName}\n` +
    `Contact: ${phone}\n` +
    `Email: ${email}\n\n` +
    `A new patient has registered for an appointment. Please check the clinic dashboard for the submitted details.`
  );
}

function buildPatientEnquiryAck({ patientName }) {
  return (
    `Hello ${patientName},\n\n` +
    `Thank you for contacting ${config.clinic.name}, Baner.\n` +
    `Your appointment enquiry has been received successfully.\n` +
    `Please proceed to select your preferred consultation date and appointment mode.\n\n` +
    `We look forward to assisting you.`
  );
}

function buildOfflineConfirmation({ patientName, date, startLabel, endLabel, appointmentCode, ticketUrl }) {
  return (
    `Hello ${patientName},\n\n` +
    `Your offline consultation at ${config.clinic.name}, Baner, has been successfully confirmed.\n\n` +
    `Appointment Details:\n` +
    `Date: ${date}\n` +
    `Time: ${startLabel} – ${endLabel}\n` +
    `Appointment ID: ${appointmentCode}\n\n` +
    `Your digital appointment ticket is available here:\n` +
    `${ticketUrl}\n\n` +
    `Thank you for choosing our clinic.`
  );
}

function buildOnlineConfirmation({ patientName, date, startLabel, endLabel, appointmentCode, meetLink }) {
  return (
    `Hello ${patientName},\n\n` +
    `Your online consultation at ${config.clinic.name}, Baner, has been successfully confirmed.\n\n` +
    `Appointment Details:\n` +
    `Date: ${date}\n` +
    `Time: ${startLabel} – ${endLabel}\n` +
    `Appointment ID: ${appointmentCode}\n\n` +
    `Google Meet Link:\n` +
    `${meetLink}\n\n` +
    `A calendar invitation has also been sent to your registered email address.`
  );
}

function buildAppointmentReminder({ patientName, date, startLabel, endLabel, mode, meetLink }) {
  const modeText = mode === "online" ? "Online" : "Offline";
  let msg =
    `Hello ${patientName},\n\n` +
    `This is a friendly reminder from ${config.clinic.name}, Baner.\n` +
    `Your consultation is scheduled soon.\n\n` +
    `Date: ${date}\n` +
    `Time: ${startLabel} – ${endLabel}\n` +
    `Mode: ${modeText}\n`;

  if (mode === "online" && meetLink) {
    msg += `\nFor online consultation, your meeting link is:\n${meetLink}\n`;
  }

  msg += `\nWe look forward to seeing you.`;
  return msg;
}

function buildReviewInvitation({ patientName, reviewUrl }) {
  return (
    `Hello ${patientName},\n\n` +
    `Thank you for visiting ${config.clinic.name}, Baner.\n` +
    `We hope you had a comfortable consultation experience.\n\n` +
    `We would truly value your honest feedback. Please share your experience here:\n` +
    `${reviewUrl}\n\n` +
    `Thank you for trusting our clinic.`
  );
}

function buildCancellationMessage({ patientName, date, startLabel, appointmentCode }) {
  return (
    `Hello ${patientName},\n\n` +
    `Your appointment (${appointmentCode}) at ${config.clinic.name}, Baner, scheduled for ${date} at ${startLabel} has been cancelled.\n\n` +
    `If you would like to reschedule, please visit our booking page or contact us at ${config.clinic.phone}.`
  );
}

function buildRescheduleMessage({ patientName, date, startLabel, endLabel, mode, appointmentCode, meetLink }) {
  let msg =
    `Hello ${patientName},\n\n` +
    `Your appointment (${appointmentCode}) at ${config.clinic.name}, Baner, has been rescheduled.\n\n` +
    `Updated Details:\n` +
    `Date: ${date}\n` +
    `Time: ${startLabel} – ${endLabel}\n` +
    `Mode: ${mode === "online" ? "Online" : "Offline"}\n`;
  if (mode === "online" && meetLink) {
    msg += `Google Meet Link: ${meetLink}\n`;
  }
  msg += `\nWe look forward to assisting you.`;
  return msg;
}

module.exports = {
  isWhatsAppConfigured,
  sendWhatsAppMessage,
  buildClinicEnquiryAlert,
  buildPatientEnquiryAck,
  buildOfflineConfirmation,
  buildOnlineConfirmation,
  buildAppointmentReminder,
  buildReviewInvitation,
  buildCancellationMessage,
  buildRescheduleMessage,
};
