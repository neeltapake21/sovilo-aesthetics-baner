const API_BASE = (import.meta.env.VITE_API_BASE || "").replace(/\/+$/, "");
const STAFF_TOKEN_KEY = "sovilo_staff_token";
const STAFF_USER_KEY = "sovilo_staff_user";

export type StaffRole = "admin" | "receptionist" | "doctor";

export interface StaffUser {
  id: string;
  staffCode: string;
  email: string;
  fullName: string;
  role: StaffRole;
}

export interface IntegrationState {
  configured: boolean;
  mode: string;
  requiredEnv?: string[];
  doctorWorkEmail?: string | null;
  driveFolderId?: string | null;
  maxRowsThreshold?: number;
  provider?: string;
}

export interface ClinicConfig {
  name: string;
  displayTitle: string;
  address: string;
  phone: string;
  whatsappNumber: string;
  email: string;
  timezone: string;
  googleReviewUrl: string | null;
  integrations: {
    whatsapp: IntegrationState;
    googleCalendarMeet: IntegrationState;
    googleSheetsDrive: IntegrationState;
    email: IntegrationState;
  };
}

export interface SlotItem {
  startTime: string;
  endTime: string;
  label: string;
  available: boolean;
  reason: "past" | "blocked" | "booked" | null;
}

export interface AvailabilityResponse {
  date: string;
  timezone: string;
  isOpen: boolean;
  closedReason?: string;
  slotDurationMinutes?: number;
  slots: SlotItem[];
}

export function getStaffToken(): string | null {
  return localStorage.getItem(STAFF_TOKEN_KEY);
}

export function getStoredStaffUser(): StaffUser | null {
  try {
    const raw = localStorage.getItem(STAFF_USER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function setStaffSession(token: string, user: StaffUser) {
  localStorage.setItem(STAFF_TOKEN_KEY, token);
  localStorage.setItem(STAFF_USER_KEY, JSON.stringify(user));
}

export function clearStaffSession() {
  localStorage.removeItem(STAFF_TOKEN_KEY);
  localStorage.removeItem(STAFF_USER_KEY);
}

async function request<T>(
  path: string,
  options: RequestInit & { auth?: boolean } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };

  if (options.auth) {
    const token = getStaffToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }

  const resp = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const err = new Error(data.error || `Request failed (${resp.status})`) as Error & {
      status?: number;
      fields?: Record<string, string>;
      data?: Record<string, unknown>;
    };
    err.status = resp.status;
    err.fields = data.fields;
    err.data = data;
    throw err;
  }
  return data as T;
}

export const clinicApi = {
  getConfig: () => request<ClinicConfig>("/api/clinic/config"),

  registerPatient: (payload: {
    fullName: string;
    phone: string;
    sex: string;
    email: string;
    healthConcern: string;
    privacyConsent: boolean;
    communicationConsent: boolean;
  }) =>
    request<{
      duplicatePrevented?: boolean;
      patient: {
        id: string;
        patientCode: string;
        fullName: string;
        email: string;
        phoneNumber: string;
        communicationConsent: boolean;
      };
      notifications?: { clinicAlert: string; patientAck: string };
      sheetSync?: string;
      message: string;
    }>("/api/patients/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getAvailability: (date: string, excludeAppointmentId?: string) => {
    const qs = new URLSearchParams({ date });
    if (excludeAppointmentId) qs.set("excludeAppointmentId", excludeAppointmentId);
    return request<AvailabilityResponse>(`/api/appointments/availability?${qs.toString()}`);
  },

  bookAppointment: (payload: {
    patientId: string;
    appointmentDate: string;
    startTime: string;
    consultationMode: "offline" | "online";
    email?: string;
  }) =>
    request<{
      appointment: {
        id: string;
        appointmentCode: string;
        patientName: string;
        appointmentDate: string;
        startTime: string;
        endTime: string;
        startLabel: string;
        endLabel: string;
        timezone: string;
        consultationMode: "offline" | "online";
        status: string;
        ticketToken: string;
        ticketUrl: string;
        googleMeetLink: string | null;
        calendarSyncStatus: string;
        calendarError: string | null;
        reminderStatus: string;
        remindersScheduled: number;
      };
      notifications: { patient: string; clinic: string };
      sheetSync: string;
      message: string;
    }>("/api/appointments/book", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getTicket: (ticketToken: string) =>
    request<{
      ticket: {
        clinicName: string;
        clinicDisplayTitle: string;
        clinicAddress: string;
        clinicPhone: string;
        appointmentCode: string;
        patientCode: string;
        patientName: string;
        appointmentDate: string;
        startTime: string;
        endTime: string;
        startLabel: string;
        endLabel: string;
        timezone: string;
        consultationMode: "offline" | "online";
        status: string;
        googleMeetLink: string | null;
        calendarSyncStatus: string;
        verificationRef: string;
        ticketUrl: string;
        confirmedAt: string | null;
      };
    }>(`/api/tickets/${encodeURIComponent(ticketToken)}`),

  getPublicReviews: () =>
    request<{
      reviews: Array<{
        review_code: string;
        patient_name: string;
        rating: number;
        written_feedback: string;
        created_at: string;
        consultation_mode: string;
      }>;
      googleReviewUrl: string | null;
    }>("/api/reviews/public"),

  verifyReviewToken: (token: string) =>
    request<{
      valid: boolean;
      appointmentCode: string;
      appointmentDate: string;
      consultationMode: string;
      patientName: string;
      clinicName: string;
      googleReviewUrl: string | null;
    }>(`/api/reviews/token/${encodeURIComponent(token)}`),

  submitReview: (payload: {
    token: string;
    rating: number;
    feedback: string;
    publicationConsent: boolean;
  }) =>
    request<{
      review: {
        reviewCode: string;
        rating: number;
        reviewStatus: string;
        publicationConsent: boolean;
      };
      sheetSync: string;
      googleReviewUrl: string | null;
      message: string;
    }>("/api/reviews/submit", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  // Staff Auth
  staffLogin: (email: string, password: string) =>
    request<{ token: string; expiresAt: string; user: StaffUser }>("/api/staff/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  staffLogout: () =>
    request<{ ok: boolean }>("/api/staff/logout", { method: "POST", auth: true }),

  staffMe: () =>
    request<{ user: StaffUser }>("/api/staff/me", { auth: true }),

  // Admin Operations
  getOverview: () =>
    request<{
      metrics: Record<string, number | null>;
      todayIST: string;
      integrations: ClinicConfig["integrations"];
    }>("/api/admin/overview", { auth: true }),

  getPatients: (search = "") =>
    request<{ patients: any[] }>(
      `/api/admin/patients${search ? `?search=${encodeURIComponent(search)}` : ""}`,
      { auth: true }
    ),

  getAppointments: (filters: { search?: string; date?: string; mode?: string; status?: string } = {}) => {
    const qs = new URLSearchParams();
    if (filters.search) qs.set("search", filters.search);
    if (filters.date) qs.set("date", filters.date);
    if (filters.mode) qs.set("mode", filters.mode);
    if (filters.status) qs.set("status", filters.status);
    return request<{ appointments: any[] }>(`/api/admin/appointments?${qs.toString()}`, {
      auth: true,
    });
  },

  updateAppointmentStatus: (
    id: string,
    payload: { status: string; reason?: string; googleMeetLink?: string }
  ) =>
    request<{ appointment: any; notificationStatus: string | null }>(
      `/api/admin/appointments/${encodeURIComponent(id)}/status`,
      { method: "PATCH", body: JSON.stringify(payload), auth: true }
    ),

  rescheduleAppointment: (id: string, payload: { appointmentDate: string; startTime: string }) =>
    request<{ appointment: any }>(
      `/api/admin/appointments/${encodeURIComponent(id)}/reschedule`,
      { method: "POST", body: JSON.stringify(payload), auth: true }
    ),

  getSchedule: () =>
    request<{ days: any[]; blockedSlots: any[] }>("/api/admin/schedule", { auth: true }),

  updateSchedule: (days: any[]) =>
    request<{ ok: boolean }>("/api/admin/schedule", {
      method: "PUT",
      body: JSON.stringify({ days }),
      auth: true,
    }),

  addBlockedSlot: (payload: {
    blockDate: string;
    startTime?: string;
    endTime?: string;
    reason: string;
  }) =>
    request<{ blockedSlot: any }>("/api/admin/blocked-slots", {
      method: "POST",
      body: JSON.stringify(payload),
      auth: true,
    }),

  deleteBlockedSlot: (id: string) =>
    request<{ ok: boolean }>(`/api/admin/blocked-slots/${encodeURIComponent(id)}`, {
      method: "DELETE",
      auth: true,
    }),

  getNotifications: () =>
    request<{ notifications: any[]; reminderJobs: any[] }>("/api/admin/notifications", {
      auth: true,
    }),

  retryNotification: (id: string) =>
    request<any>(`/api/admin/notifications/${encodeURIComponent(id)}/retry`, {
      method: "POST",
      auth: true,
    }),

  runReminders: () =>
    request<{ processed: number }>("/api/admin/reminders/run", {
      method: "POST",
      auth: true,
    }),

  getAdminReviews: () =>
    request<{ reviews: any[] }>("/api/admin/reviews", { auth: true }),

  updateReviewStatus: (id: string, reviewStatus: "received" | "reviewed" | "approved") =>
    request<{ ok: boolean; reviewStatus: string }>(
      `/api/admin/reviews/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify({ reviewStatus }), auth: true }
    ),

  getSpreadsheets: () =>
    request<{ registry: any[]; syncQueue: any[] }>("/api/admin/spreadsheets", {
      auth: true,
    }),

  triggerRollover: (registryType: "patients_appointments" | "reviews") =>
    request<any>("/api/admin/spreadsheets/rollover", {
      method: "POST",
      body: JSON.stringify({ registryType }),
      auth: true,
    }),

  getAuditLogs: () =>
    request<{ logs: any[] }>("/api/admin/audit-logs", { auth: true }),
};
