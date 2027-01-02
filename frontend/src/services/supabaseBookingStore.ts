import { LocalTicket } from "../utils/localBookingStore";

const SUPABASE_URL = (
  import.meta.env.VITE_SUPABASE_URL || "https://voyttchmgzykuwsulzrd.supabase.co"
).replace(/\/+$/, "");

const SUPABASE_PUBLISHABLE_KEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  "sb_publishable_INH9_JPAMYA0_aA0P80kow__Qsswvri";

const TABLE_NAME = "clinic_bookings";

interface ClinicBookingRow {
  ticket_token: string;
  appointment_code: string;
  patient_code: string;
  patient_name: string;
  phone_number: string;
  email: string;
  sex: string;
  health_concern: string;
  appointment_date: string;
  start_time: string;
  end_time: string;
  start_label: string;
  end_label: string;
  timezone: string;
  consultation_mode: "offline" | "online";
  status: string;
  google_meet_link: string | null;
  verification_ref: string;
  ticket_url: string;
  confirmed_at: string;
}

function makeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    Authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

function rowToTicket(row: ClinicBookingRow): LocalTicket {
  return {
    clinicName: "Holistic Health and Sovilo's Aesthetics Baner",
    clinicDisplayTitle: "HOLISTIC HEALTHCARE – BANER",
    clinicAddress: "3rd Floor, Velsignet Vista, Pan Card Club Road, Baner, Pune - 411045",
    clinicPhone: "8177955821",
    appointmentCode: row.appointment_code,
    patientCode: row.patient_code,
    patientName: row.patient_name,
    phoneNumber: row.phone_number,
    email: row.email,
    sex: row.sex,
    healthConcern: row.health_concern,
    appointmentDate: row.appointment_date,
    startTime: row.start_time,
    endTime: row.end_time,
    startLabel: row.start_label,
    endLabel: row.end_label,
    timezone: row.timezone || "Asia/Kolkata",
    consultationMode: row.consultation_mode === "online" ? "online" : "offline",
    status: row.status || "pending",
    googleMeetLink: row.google_meet_link || null,
    verificationRef: row.verification_ref,
    ticketToken: row.ticket_token,
    ticketUrl: row.ticket_url,
    confirmedAt: row.confirmed_at,
  };
}

function ticketToRow(ticket: LocalTicket): ClinicBookingRow {
  return {
    ticket_token: ticket.ticketToken,
    appointment_code: ticket.appointmentCode,
    patient_code: ticket.patientCode,
    patient_name: ticket.patientName,
    phone_number: ticket.phoneNumber,
    email: ticket.email,
    sex: ticket.sex,
    health_concern: ticket.healthConcern,
    appointment_date: ticket.appointmentDate,
    start_time: ticket.startTime,
    end_time: ticket.endTime,
    start_label: ticket.startLabel,
    end_label: ticket.endLabel,
    timezone: ticket.timezone || "Asia/Kolkata",
    consultation_mode: ticket.consultationMode,
    status: ticket.status,
    google_meet_link: ticket.googleMeetLink,
    verification_ref: ticket.verificationRef,
    ticket_url: ticket.ticketUrl,
    confirmed_at: ticket.confirmedAt,
  };
}

export async function saveBookingToSupabase(ticket: LocalTicket): Promise<boolean> {
  try {
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE_NAME}?on_conflict=ticket_token`, {
      method: "POST",
      headers: makeHeaders({
        Prefer: "resolution=merge-duplicates,return=minimal",
      }),
      body: JSON.stringify(ticketToRow(ticket)),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

export async function fetchBookingsFromSupabase(): Promise<LocalTicket[] | null> {
  try {
    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?select=*&order=confirmed_at.desc&limit=500`,
      {
        method: "GET",
        headers: makeHeaders(),
      }
    );
    if (!resp.ok) return null;
    const rows = (await resp.json()) as ClinicBookingRow[];
    if (!Array.isArray(rows)) return null;
    return rows.map(rowToTicket);
  } catch {
    return null;
  }
}

export async function updateBookingInSupabase(
  ticketToken: string,
  patch: Partial<{
    status: string;
    appointmentDate: string;
    startTime: string;
    endTime: string;
    startLabel: string;
    endLabel: string;
  }>
): Promise<boolean> {
  const dbPatch: Record<string, string> = {};
  if (patch.status !== undefined) dbPatch.status = patch.status;
  if (patch.appointmentDate !== undefined) dbPatch.appointment_date = patch.appointmentDate;
  if (patch.startTime !== undefined) dbPatch.start_time = patch.startTime;
  if (patch.endTime !== undefined) dbPatch.end_time = patch.endTime;
  if (patch.startLabel !== undefined) dbPatch.start_label = patch.startLabel;
  if (patch.endLabel !== undefined) dbPatch.end_label = patch.endLabel;

  try {
    const resp = await fetch(
      `${SUPABASE_URL}/rest/v1/${TABLE_NAME}?ticket_token=eq.${encodeURIComponent(ticketToken)}`,
      {
        method: "PATCH",
        headers: makeHeaders({ Prefer: "return=minimal" }),
        body: JSON.stringify(dbPatch),
      }
    );
    return resp.ok;
  } catch {
    return false;
  }
}
