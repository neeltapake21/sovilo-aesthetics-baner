import { SlotItem } from "../services/clinicApi";

export const CLINIC_WHATSAPP_NUMBER = "918177955821";
export const CLINIC_NAME = "Holistic Health and Sovilo's Aesthetics Baner";
export const CLINIC_DISPLAY_TITLE = "HOLISTIC HEALTHCARE – BANER";
export const CLINIC_ADDRESS =
  "3rd Floor, Velsignet Vista, Pan Card Club Road, Baner, Pune - 411045";
export const CLINIC_PHONE = "8177955821";
export const CLINIC_TIMEZONE = "Asia/Kolkata";

const BOOKINGS_STORAGE_KEY = "sovilo_local_bookings_v1";

export interface LocalPatient {
  id: string;
  patientCode: string;
  fullName: string;
  email: string;
  phoneNumber: string;
  sex: string;
  healthConcern: string;
  communicationConsent: boolean;
  createdAt: string;
}

export interface LocalTicket {
  clinicName: string;
  clinicDisplayTitle: string;
  clinicAddress: string;
  clinicPhone: string;
  appointmentCode: string;
  patientCode: string;
  patientName: string;
  phoneNumber: string;
  email: string;
  sex: string;
  healthConcern: string;
  appointmentDate: string;
  startTime: string;
  endTime: string;
  startLabel: string;
  endLabel: string;
  timezone: string;
  consultationMode: "offline" | "online";
  status: string;
  googleMeetLink: string | null;
  verificationRef: string;
  ticketToken: string;
  ticketUrl: string;
  confirmedAt: string;
}

function randomCode(prefix: string): string {
  const datePart = new Date(Date.now() + 5.5 * 3600_000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let rand = "";
  for (let i = 0; i < 6; i++) {
    rand += chars[Math.floor(Math.random() * chars.length)];
  }
  return `${prefix}-${datePart}-${rand}`;
}

export function formatTime12h(timeStr: string): string {
  const [hStr, mStr] = timeStr.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  const period = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 || 12;
  return `${String(hour12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`;
}

function minutesToTime(totalMinutes: number): string {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function normalizePhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  return digits ? `+${digits}` : raw.trim();
}

export function getLocalBookings(): LocalTicket[] {
  try {
    const raw = localStorage.getItem(BOOKINGS_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveLocalBooking(ticket: LocalTicket): void {
  const existing = getLocalBookings().filter((b) => b.ticketToken !== ticket.ticketToken);
  localStorage.setItem(BOOKINGS_STORAGE_KEY, JSON.stringify([ticket, ...existing].slice(0, 100)));
}

export function getLocalTicketByToken(token: string): LocalTicket | null {
  return getLocalBookings().find((b) => b.ticketToken === token) || null;
}

/**
 * Generates real Asia/Kolkata appointment slots (Mon-Sat 10:00-19:00, break 13:30-14:30, 30 min slots, Sun closed).
 */
export function getLocalAvailability(dateStr: string): {
  isOpen: boolean;
  closedReason?: string;
  slots: SlotItem[];
} {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { isOpen: false, closedReason: "Please pick a valid date.", slots: [] };
  }
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (dow === 0) {
    return { isOpen: false, closedReason: "Clinic is closed on Sundays.", slots: [] };
  }

  const istNowMs = Date.now() + 5.5 * 3600_000;
  const todayIST = new Date(istNowMs).toISOString().slice(0, 10);
  if (dateStr < todayIST) {
    return { isOpen: false, closedReason: "Cannot book appointments in the past.", slots: [] };
  }

  const bookedTimes = new Set(
    getLocalBookings()
      .filter((b) => b.appointmentDate === dateStr && b.status !== "cancelled")
      .map((b) => b.startTime)
  );

  const openMin = 10 * 60;
  const closeMin = 19 * 60;
  const breakStart = 13 * 60 + 30;
  const breakEnd = 14 * 60 + 30;
  const duration = 30;

  const slots: SlotItem[] = [];
  for (let start = openMin; start + duration <= closeMin; start += duration) {
    const end = start + duration;
    if (start < breakEnd && breakStart < end) continue;
    const startTime = minutesToTime(start);
    const endTime = minutesToTime(end);
    const slotUtcMs = Date.UTC(y, m - 1, d, Math.floor(start / 60), start % 60) - 5.5 * 3600_000;
    const isPast = slotUtcMs <= Date.now() + 5 * 60_000;
    const isBooked = bookedTimes.has(startTime);

    slots.push({
      startTime,
      endTime,
      label: `${formatTime12h(startTime)} – ${formatTime12h(endTime)}`,
      available: !isPast && !isBooked,
      reason: isPast ? "past" : isBooked ? "booked" : null,
    });
  }

  return { isOpen: true, slots };
}

export function createLocalPatient(input: {
  fullName: string;
  phone: string;
  sex: string;
  email: string;
  healthConcern: string;
  communicationConsent: boolean;
}): LocalPatient {
  const code = randomCode("PAT");
  return {
    id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    patientCode: code,
    fullName: input.fullName.trim(),
    phoneNumber: normalizePhone(input.phone),
    sex: input.sex,
    email: input.email.trim().toLowerCase(),
    healthConcern: input.healthConcern.trim(),
    communicationConsent: input.communicationConsent,
    createdAt: new Date().toISOString(),
  };
}

export function createLocalTicket(
  patient: LocalPatient,
  appointmentDate: string,
  slot: SlotItem,
  mode: "offline" | "online",
  emailOverride?: string
): LocalTicket {
  const appointmentCode = randomCode("APT");
  const token = `${appointmentCode}-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://sovilo-aesthetics-baner.vercel.app";

  // Encode non-sensitive display summary in URL query so receptionist can open the digital ticket on ANY device
  const ticketParams = new URLSearchParams({
    n: patient.fullName,
    d: appointmentDate,
    st: slot.startTime,
    et: slot.endTime,
    m: mode,
    c: appointmentCode,
    s: mode === "offline" ? "confirmed" : "pending",
  });

  const ticket: LocalTicket = {
    clinicName: CLINIC_NAME,
    clinicDisplayTitle: CLINIC_DISPLAY_TITLE,
    clinicAddress: CLINIC_ADDRESS,
    clinicPhone: CLINIC_PHONE,
    appointmentCode,
    patientCode: patient.patientCode,
    patientName: patient.fullName,
    phoneNumber: patient.phoneNumber,
    email: emailOverride || patient.email,
    sex: patient.sex,
    healthConcern: patient.healthConcern,
    appointmentDate,
    startTime: slot.startTime,
    endTime: slot.endTime,
    startLabel: formatTime12h(slot.startTime),
    endLabel: formatTime12h(slot.endTime),
    timezone: CLINIC_TIMEZONE,
    consultationMode: mode,
    status: mode === "offline" ? "confirmed" : "pending",
    googleMeetLink: null,
    verificationRef: token.slice(-10).toUpperCase(),
    ticketToken: token,
    ticketUrl: `${origin}/ticket/${token}?${ticketParams.toString()}`,
    confirmedAt: new Date().toISOString(),
  };

  saveLocalBooking(ticket);
  return ticket;
}

export function buildClinicWhatsAppLeadUrl(ticket: LocalTicket): string {
  const modeLabel =
    ticket.consultationMode === "online"
      ? "Online Consultation (Video Call)"
      : "Offline Consultation (Clinic Visit)";

  const message =
    `*NEW APPOINTMENT BOOKING — ${CLINIC_NAME.toUpperCase()}*\n\n` +
    `Digital Token / ID: *${ticket.appointmentCode}*\n` +
    `Verification Ref: ${ticket.verificationRef}\n\n` +
    `*PATIENT DETAILS*\n` +
    `- Name: ${ticket.patientName}\n` +
    `- Phone / WhatsApp: ${ticket.phoneNumber}\n` +
    `- Sex: ${ticket.sex}\n` +
    `- Email: ${ticket.email}\n` +
    `- Health Concern: ${ticket.healthConcern}\n\n` +
    `*SCHEDULE DETAILS*\n` +
    `- Mode: ${modeLabel}\n` +
    `- Date: ${ticket.appointmentDate}\n` +
    `- Time: ${ticket.startLabel} – ${ticket.endLabel} (${ticket.timezone})\n` +
    `- Status: ${ticket.status.toUpperCase()}\n\n` +
    `*DIGITAL TICKET LINK*\n` +
    `${ticket.ticketUrl}\n\n` +
    `Please confirm this booking and assist the patient.`;

  return `https://wa.me/${CLINIC_WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`;
}
