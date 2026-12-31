"use strict";

const fs = require("node:fs");
const path = require("node:path");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadEnvFile(path.join(__dirname, ".env"));

const parseOffsets = (raw) =>
  String(raw || "24,2")
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);

const config = {
  port: Number(process.env.PORT || 8000),
  host: process.env.HOST || "0.0.0.0",
  databasePath: path.resolve(
    __dirname,
    process.env.DATABASE_PATH || "./data/clinic.sqlite"
  ),
  allowedOrigins: String(
    process.env.ALLOWED_ORIGINS || "http://localhost:5173,http://127.0.0.1:5173"
  )
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
  publicAppUrl: (process.env.PUBLIC_APP_URL || "http://localhost:5173").replace(
    /\/+$/,
    ""
  ),

  clinic: {
    name: process.env.CLINIC_NAME || "Holistic Health and Sovilo's Aesthetics Baner",
    displayTitle:
      process.env.CLINIC_DISPLAY_TITLE || "HOLISTIC HEALTHCARE – BANER",
    address:
      process.env.CLINIC_ADDRESS ||
      "3rd Floor, Velsignet Vista, Pan Card Club Road, Baner, Pune - 411045",
    phone: process.env.CLINIC_PHONE || "8177955821",
    whatsappNumber: (process.env.CLINIC_WHATSAPP_NUMBER || "918177955821").replace(
      /\D/g,
      ""
    ),
    email: process.env.CLINIC_EMAIL || "holisticclinicsbaner@gmail.com",
    timezone: process.env.CLINIC_TIMEZONE || "Asia/Kolkata",
    googleReviewUrl: process.env.GOOGLE_REVIEW_URL || "",
  },

  auth: {
    sessionTtlHours: Number(process.env.SESSION_TTL_HOURS || 24),
    bootstrapAdminEmail: process.env.BOOTSTRAP_ADMIN_EMAIL || "admin@sovilo.com",
    bootstrapAdminPassword: process.env.BOOTSTRAP_ADMIN_PASSWORD || "Sovilo@2026",
    bootstrapAdminName: process.env.BOOTSTRAP_ADMIN_NAME || "Clinic Administrator",
    bootstrapReceptionistEmail:
      process.env.BOOTSTRAP_RECEPTIONIST_EMAIL || "reception@sovilo.com",
    bootstrapReceptionistPassword:
      process.env.BOOTSTRAP_RECEPTIONIST_PASSWORD || "Reception@2026",
    bootstrapDoctorEmail:
      process.env.BOOTSTRAP_DOCTOR_EMAIL || "doctor@sovilo.com",
    bootstrapDoctorPassword:
      process.env.BOOTSTRAP_DOCTOR_PASSWORD || "Doctor@2026",
  },

  reminders: {
    offsetsHours: parseOffsets(process.env.REMINDER_OFFSETS_HOURS),
    workerIntervalMs: Number(process.env.REMINDER_WORKER_INTERVAL_MS || 60000),
  },

  whatsapp: {
    phoneNumberId: process.env.WHATSAPP_BUSINESS_PHONE_NUMBER_ID || "",
    businessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || "",
    accessToken: process.env.WHATSAPP_ACCESS_TOKEN || "",
    apiVersion: process.env.WHATSAPP_API_VERSION || "v21.0",
    templateLang: process.env.WHATSAPP_TEMPLATE_LANG || "en",
    webhookVerifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || "",
    appSecret: process.env.WHATSAPP_APP_SECRET || "",
    templates: {
      enquiryAck: process.env.WHATSAPP_TEMPLATE_ENQUIRY_ACK || "",
      clinicAlert: process.env.WHATSAPP_TEMPLATE_CLINIC_ALERT || "",
      offlineTicket: process.env.WHATSAPP_TEMPLATE_OFFLINE_TICKET || "",
      onlineConfirm: process.env.WHATSAPP_TEMPLATE_ONLINE_CONFIRM || "",
      reminder: process.env.WHATSAPP_TEMPLATE_REMINDER || "",
      reviewInvite: process.env.WHATSAPP_TEMPLATE_REVIEW_INVITE || "",
    },
  },

  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || "",
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || "",
    refreshToken: process.env.GOOGLE_REFRESH_TOKEN || "",
    doctorWorkEmail:
      process.env.DOCTOR_WORK_EMAIL || process.env.CLINIC_EMAIL || "",
    calendarId: process.env.GOOGLE_CALENDAR_ID || "primary",
    driveFolderId: process.env.GOOGLE_DRIVE_FOLDER_ID || "",
  },

  sheets: {
    patientsTitlePrefix:
      process.env.SHEETS_PATIENTS_TITLE_PREFIX ||
      "Sovelo_Clinic_Patient_Appointment_Records",
    reviewsTitlePrefix:
      process.env.SHEETS_REVIEWS_TITLE_PREFIX ||
      "Sovelo_Clinic_Patient_Reviews",
    maxRowsThreshold: Number(process.env.SHEETS_MAX_ROWS_THRESHOLD || 50000),
    patientsSpreadsheetId: process.env.SHEETS_PATIENTS_SPREADSHEET_ID || "",
    reviewsSpreadsheetId: process.env.SHEETS_REVIEWS_SPREADSHEET_ID || "",
  },

  email: {
    provider: process.env.EMAIL_PROVIDER || "gmail_api",
    fromName: process.env.EMAIL_FROM_NAME || "Sovilo Aesthetics Baner",
    smtpHost: process.env.SMTP_HOST || "",
    smtpPort: Number(process.env.SMTP_PORT || 587),
    smtpUser: process.env.SMTP_USER || "",
    smtpPassword: process.env.SMTP_PASSWORD || "",
  },
};

function getIntegrationStatus() {
  const whatsappConfigured = Boolean(
    config.whatsapp.phoneNumberId && config.whatsapp.accessToken
  );
  const googleOAuthConfigured = Boolean(
    config.google.clientId &&
      config.google.clientSecret &&
      config.google.refreshToken
  );
  const sheetsConfigured = googleOAuthConfigured;
  const emailConfigured =
    googleOAuthConfigured ||
    Boolean(config.email.smtpHost && config.email.smtpUser && config.email.smtpPassword);

  return {
    whatsapp: {
      configured: whatsappConfigured,
      mode: whatsappConfigured ? "live" : "not_configured",
      requiredEnv: [
        "WHATSAPP_BUSINESS_PHONE_NUMBER_ID",
        "WHATSAPP_BUSINESS_ACCOUNT_ID",
        "WHATSAPP_ACCESS_TOKEN",
        "CLINIC_WHATSAPP_NUMBER",
      ],
    },
    googleCalendarMeet: {
      configured: googleOAuthConfigured,
      mode: googleOAuthConfigured ? "live" : "not_configured",
      doctorWorkEmail: config.google.doctorWorkEmail || null,
      requiredEnv: [
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REFRESH_TOKEN",
        "DOCTOR_WORK_EMAIL",
      ],
    },
    googleSheetsDrive: {
      configured: sheetsConfigured,
      mode: sheetsConfigured ? "live" : "not_configured",
      driveFolderId: config.google.driveFolderId || null,
      maxRowsThreshold: config.sheets.maxRowsThreshold,
      requiredEnv: [
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REFRESH_TOKEN",
        "GOOGLE_DRIVE_FOLDER_ID",
      ],
    },
    email: {
      configured: emailConfigured,
      mode: emailConfigured ? "live" : "not_configured",
      provider: config.email.provider,
      requiredEnv: [
        "GOOGLE_CLIENT_ID",
        "GOOGLE_CLIENT_SECRET",
        "GOOGLE_REFRESH_TOKEN",
        "CLINIC_EMAIL",
      ],
    },
  };
}

module.exports = { config, getIntegrationStatus };
