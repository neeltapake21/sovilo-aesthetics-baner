"use strict";

// Isolate unit tests from live server/.env credentials (never send real external calls during tests)
process.env.GOOGLE_CLIENT_ID = "";
process.env.GOOGLE_CLIENT_SECRET = "";
process.env.GOOGLE_REFRESH_TOKEN = "";
process.env.WHATSAPP_BUSINESS_PHONE_NUMBER_ID = "";
process.env.WHATSAPP_ACCESS_TOKEN = "";

const assert = require("node:assert/strict");
const { initDatabase } = require("./db");
const { createServerApp } = require("./index");
const { getISTDateString, getDayOfWeek } = require("./timezone");

function getNextOpenDate(daysAhead = 3) {
  let d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  while (getDayOfWeek(getISTDateString(d)) === 0) {
    // Skip Sunday (closed by default)
    d = new Date(d.getTime() + 24 * 60 * 60 * 1000);
  }
  return getISTDateString(d);
}

async function run() {
  const db = initDatabase(":memory:");
  const server = createServerApp(db);

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const req = async (path, options = {}) => {
    const res = await fetch(`${base}${path}`, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  };

  let passed = 0;
  const check = (name, fn) => {
    fn();
    passed += 1;
    console.log(`  PASS: ${name}`);
  };

  try {
    // 1. Health & config
    const health = await req("/api/health");
    check("health endpoint ok", () => {
      assert.equal(health.status, 200);
      assert.equal(health.data.status, "ok");
      assert.equal(health.data.timezone, "Asia/Kolkata");
      assert.equal(health.data.integrations.whatsapp.configured, false);
    });

    // 2. Reject invalid registration
    const badReg = await req("/api/patients/register", {
      method: "POST",
      body: JSON.stringify({
        fullName: "A",
        phone: "123",
        sex: "Invalid",
        email: "bad-email",
        healthConcern: "hi",
        privacyConsent: false,
      }),
    });
    check("invalid registration rejected with 400", () => {
      assert.equal(badReg.status, 400);
      assert.ok(badReg.data.fields.fullName);
      assert.ok(badReg.data.fields.phone);
      assert.ok(badReg.data.fields.email);
      assert.ok(badReg.data.fields.privacyConsent);
    });

    // 3. Valid registration
    const secretConcern = "Confidential acne scarring concern XYZ-999";
    const reg = await req("/api/patients/register", {
      method: "POST",
      body: JSON.stringify({
        fullName: "Ananya Joshi",
        phone: "9876543210",
        sex: "Female",
        email: "ananya.test@example.com",
        healthConcern: secretConcern,
        privacyConsent: true,
        communicationConsent: true,
      }),
    });
    check("valid registration saved with explicit unconfigured integration status", () => {
      assert.equal(reg.status, 201);
      assert.ok(reg.data.patient.id);
      assert.equal(reg.data.patient.phoneNumber, "+919876543210");
      assert.equal(reg.data.notifications.clinicAlert, "not_configured");
      assert.equal(reg.data.sheetSync, "not_configured");
    });

    // Verify health concern is NEVER in WhatsApp notification payload
    const notifRows = db.prepare("SELECT payload_json FROM notifications").all();
    check("health concern excluded from WhatsApp notifications", () => {
      assert.ok(notifRows.length >= 2);
      for (const n of notifRows) {
        assert.ok(!n.payload_json.includes(secretConcern));
      }
    });

    // 4. Duplicate registration prevented
    const dupReg = await req("/api/patients/register", {
      method: "POST",
      body: JSON.stringify({
        fullName: "Ananya Joshi",
        phone: "9876543210",
        sex: "Female",
        email: "ananya.test@example.com",
        healthConcern: secretConcern,
        privacyConsent: true,
        communicationConsent: true,
      }),
    });
    check("duplicate registration prevented", () => {
      assert.equal(dupReg.status, 200);
      assert.equal(dupReg.data.duplicatePrevented, true);
      assert.equal(dupReg.data.patient.id, reg.data.patient.id);
    });

    // 5. Availability check
    const date = getNextOpenDate(4);
    const avail = await req(`/api/appointments/availability?date=${date}`);
    check("availability returns open slots", () => {
      assert.equal(avail.status, 200);
      assert.equal(avail.data.isOpen, true);
      assert.ok(avail.data.slots.length > 0);
    });
    const firstSlot = avail.data.slots.find((s) => s.available);
    const secondSlot = avail.data.slots.find((s) => s.available && s.startTime !== firstSlot.startTime);
    const thirdSlot = avail.data.slots.find(
      (s) => s.available && s.startTime !== firstSlot.startTime && s.startTime !== secondSlot.startTime
    );

    // 6. Simultaneous booking test (double-booking prevention)
    const [b1, b2] = await Promise.all([
      req("/api/appointments/book", {
        method: "POST",
        body: JSON.stringify({
          patientId: reg.data.patient.id,
          appointmentDate: date,
          startTime: firstSlot.startTime,
          consultationMode: "offline",
        }),
      }),
      req("/api/appointments/book", {
        method: "POST",
        body: JSON.stringify({
          patientId: reg.data.patient.id,
          appointmentDate: date,
          startTime: firstSlot.startTime,
          consultationMode: "offline",
        }),
      }),
    ]);
    const statuses = [b1.status, b2.status].sort();
    const winner = b1.status === 201 ? b1.data.appointment : b2.data.appointment;
    check("concurrent double booking blocked (one 201, one 409)", () => {
      assert.deepEqual(statuses, [201, 409]);
      assert.equal(winner.status, "confirmed");
      assert.ok(winner.ticketToken);
      assert.ok(winner.remindersScheduled >= 1);
    });

    // 7. Ticket endpoint hides health concern
    const ticketRes = await req(`/api/tickets/${winner.ticketToken}`);
    check("digital ticket loads and hides health concern", () => {
      assert.equal(ticketRes.status, 200);
      assert.equal(ticketRes.data.ticket.status, "confirmed");
      assert.ok(!JSON.stringify(ticketRes.data).includes(secretConcern));
    });

    // 8. Online booking without Google Calendar OAuth stays PENDING (no fake Meet link!)
    const onlineBook = await req("/api/appointments/book", {
      method: "POST",
      body: JSON.stringify({
        patientId: reg.data.patient.id,
        appointmentDate: date,
        startTime: secondSlot.startTime,
        consultationMode: "online",
      }),
    });
    check("online booking stays pending without fake Meet link when OAuth unconfigured", () => {
      assert.equal(onlineBook.status, 201);
      assert.equal(onlineBook.data.appointment.status, "pending");
      assert.equal(onlineBook.data.appointment.googleMeetLink, null);
      assert.equal(onlineBook.data.appointment.calendarSyncStatus, "not_configured");
    });

    // 9. Staff auth (bad login rejected, admin & doctor succeed)
    const badLogin = await req("/api/staff/login", {
      method: "POST",
      body: JSON.stringify({ email: "admin@sovilo.com", password: "wrong" }),
    });
    const adminLogin = await req("/api/staff/login", {
      method: "POST",
      body: JSON.stringify({ email: "admin@sovilo.com", password: "Sovilo@2026" }),
    });
    const doctorLogin = await req("/api/staff/login", {
      method: "POST",
      body: JSON.stringify({ email: "doctor@sovilo.com", password: "Doctor@2026" }),
    });
    check("staff auth enforces password verification & issues tokens", () => {
      assert.equal(badLogin.status, 401);
      assert.equal(adminLogin.status, 200);
      assert.equal(adminLogin.data.user.role, "admin");
      assert.equal(doctorLogin.status, 200);
      assert.equal(doctorLogin.data.user.role, "doctor");
    });

    const adminHeaders = { Authorization: `Bearer ${adminLogin.data.token}` };
    const doctorHeaders = { Authorization: `Bearer ${doctorLogin.data.token}` };

    // 10. RBAC enforcement
    const docAudit = await req("/api/admin/audit-logs", { headers: doctorHeaders });
    check("RBAC denies doctor access to admin-only audit logs", () => {
      assert.equal(docAudit.status, 403);
    });

    // 11. Cancelled appointment releases slot and does NOT issue review token
    const cancelRes = await req(`/api/admin/appointments/${onlineBook.data.appointment.id}/status`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ status: "cancelled", reason: "Patient request" }),
    });
    const reavail = await req(`/api/appointments/availability?date=${date}`);
    const releasedSlot = reavail.data.slots.find((s) => s.startTime === secondSlot.startTime);
    check("cancelled appointment releases slot & issues no review token", () => {
      assert.equal(cancelRes.status, 200);
      assert.equal(cancelRes.data.appointment.status, "cancelled");
      assert.equal(cancelRes.data.appointment.reviewUrl, null);
      assert.equal(releasedSlot.available, true);
    });

    // 12. Reschedule offline appointment
    const resch = await req(`/api/admin/appointments/${winner.id}/reschedule`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ appointmentDate: date, startTime: thirdSlot.startTime }),
    });
    check("reschedule moves appointment cleanly", () => {
      assert.equal(resch.status, 200);
      assert.equal(resch.data.appointment.start_time, thirdSlot.startTime);
    });

    // 13. Complete appointment -> generates unique review token
    const completeRes = await req(`/api/admin/appointments/${winner.id}/status`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ status: "completed" }),
    });
    check("completed consultation generates unique review link", () => {
      assert.equal(completeRes.status, 200);
      assert.equal(completeRes.data.appointment.status, "completed");
      assert.ok(completeRes.data.appointment.reviewUrl);
    });

    const reviewToken = completeRes.data.appointment.reviewUrl.split("/review/")[1];
    const verifyTok = await req(`/api/reviews/token/${reviewToken}`);
    check("review token validates before submission", () => {
      assert.equal(verifyTok.status, 200);
      assert.equal(verifyTok.data.valid, true);
    });

    // 14. Submit honest low rating (2 stars) with NO publication consent -> stays private
    const revSub = await req("/api/reviews/submit", {
      method: "POST",
      body: JSON.stringify({
        token: reviewToken,
        rating: 2,
        feedback: "Waiting time was slightly longer than expected.",
        publicationConsent: false,
      }),
    });
    const dupRev = await req("/api/reviews/submit", {
      method: "POST",
      body: JSON.stringify({
        token: reviewToken,
        rating: 5,
        feedback: "Duplicate attempt",
        publicationConsent: true,
      }),
    });
    const pubRevs = await req("/api/reviews/public");
    check("review accepts any rating 1-5, blocks duplicates, respects private consent", () => {
      assert.equal(revSub.status, 201);
      assert.equal(revSub.data.review.rating, 2);
      assert.equal(dupRev.status, 409);
      assert.equal(pubRevs.data.reviews.length, 0);
    });

    // 15. Admin overview & audit logs
    const overview = await req("/api/admin/overview", { headers: adminHeaders });
    const audits = await req("/api/admin/audit-logs", { headers: adminHeaders });
    check("admin overview metrics & audit logs accurate", () => {
      assert.equal(overview.status, 200);
      assert.equal(overview.data.metrics.totalPatients, 1);
      assert.equal(overview.data.metrics.totalAppointments, 2);
      assert.equal(overview.data.metrics.completedAppointments, 1);
      assert.equal(overview.data.metrics.cancelledAppointments, 1);
      assert.equal(overview.data.metrics.totalReviews, 1);
      assert.ok(audits.data.logs.length >= 4);
    });

    // 16. WhatsApp webhook verification & delivery status updates
    const { config } = require("./config");
    const crypto = require("node:crypto");
    const prevVerify = config.whatsapp.webhookVerifyToken;
    const prevSecret = config.whatsapp.appSecret;
    config.whatsapp.webhookVerifyToken = "test-verify-123";
    config.whatsapp.appSecret = "test-app-secret";

    const verifyBad = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc`);
    const verifyOk = await fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test-verify-123&hub.challenge=challenge99`);
    const verifyText = await verifyOk.text();

    // Seed a notification with provider_message_id
    db.prepare(
      "INSERT INTO notifications (id, channel, event_type, recipient, status, provider_message_id, attempts, created_at) VALUES (?, 'whatsapp', 'test', '919876543210', 'sent', 'wamid.test123', 1, ?)"
    ).run("notif-webhook-test", new Date().toISOString());

    const webhookBody = JSON.stringify({
      entry: [{ changes: [{ value: { statuses: [{ id: "wamid.test123", status: "delivered" }] } }] }],
    });
    const goodSig = "sha256=" + crypto.createHmac("sha256", "test-app-secret").update(webhookBody).digest("hex");

    const badSigRes = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-Signature-256": "sha256=deadbeef" },
      body: webhookBody,
    });
    const goodHookRes = await fetch(`${base}/api/webhooks/whatsapp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Hub-Signature-256": goodSig },
      body: webhookBody,
    });
    const goodHookData = await goodHookRes.json();
    const updatedNotif = db.prepare("SELECT status, delivery_status FROM notifications WHERE id = 'notif-webhook-test'").get();

    config.whatsapp.webhookVerifyToken = prevVerify;
    config.whatsapp.appSecret = prevSecret;

    check("WhatsApp webhook validates token/signature and records delivered status", () => {
      assert.equal(verifyBad.status, 403);
      assert.equal(verifyOk.status, 200);
      assert.equal(verifyText, "challenge99");
      assert.equal(badSigRes.status, 401);
      assert.equal(goodHookRes.status, 200);
      assert.equal(goodHookData.updated, 1);
      assert.equal(updatedNotif.status, "sent");
      assert.equal(updatedNotif.delivery_status, "delivered");
    });

    console.log(`\nALL ${passed} TESTS PASSED SUCCESSFULLY!`);
  } finally {
    server.close();
    db.close();
  }
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
