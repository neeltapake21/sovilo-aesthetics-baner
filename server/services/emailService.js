"use strict";

const { config } = require("../config");
const { isGoogleOAuthConfigured, getGoogleAccessToken } = require("./googleAuth");

function isEmailConfigured() {
  return isGoogleOAuthConfigured();
}

function encodeBase64Url(str) {
  return Buffer.from(str, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Sends an email via the authorized clinic Gmail API (OAuth2).
 * Never reports success when credentials are missing.
 */
async function sendEmail({ to, subject, textBody, htmlBody }) {
  if (!to) {
    return { ok: false, status: "failed", error: "Missing recipient email address." };
  }

  if (!isEmailConfigured()) {
    return {
      ok: false,
      status: "not_configured",
      error:
        "Email service (Google OAuth2 Gmail API) is not configured. Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REFRESH_TOKEN.",
    };
  }

  const tokenResult = await getGoogleAccessToken();
  if (!tokenResult.ok) {
    return { ok: false, status: tokenResult.status, error: tokenResult.error };
  }

  const fromEmail = config.clinic.email || config.google.doctorWorkEmail;
  const boundary = `sovilo_${Date.now()}`;
  const mimeParts = [
    `From: "${config.email.fromName}" <${fromEmail}>`,
    `To: ${to}`,
    `Subject: ${subject}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "",
    textBody || "",
    "",
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    "",
    htmlBody || `<p>${String(textBody || "").replace(/\n/g, "<br/>")}</p>`,
    "",
    `--${boundary}--`,
  ].join("\r\n");

  try {
    const resp = await fetch(
      "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenResult.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ raw: encodeBase64Url(mimeParts) }),
      }
    );

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        ok: false,
        status: "failed",
        error: data?.error?.message || `Gmail API error (${resp.status})`,
      };
    }

    return {
      ok: true,
      status: "sent",
      providerMessageId: data.id || null,
    };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      error: err.message || "Network error sending email via Gmail API",
    };
  }
}

module.exports = { isEmailConfigured, sendEmail };
