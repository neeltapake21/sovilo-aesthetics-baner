import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Users,
  CalendarDays,
  Clock,
  Bell,
  FileSpreadsheet,
  RefreshCw,
  CheckCircle2,
  XCircle,
  ExternalLink,
  RotateCw,
  Trash2,
  Plus,
  Star,
  AlertTriangle,
  Search,
} from "lucide-react";
import { clinicApi, ClinicConfig, getStaffToken, StaffUser } from "../../services/clinicApi";
import { formatTime12h, getLocalBookings, LocalTicket, saveLocalBooking } from "../../utils/localBookingStore";
import { fetchBookingsFromSupabase, updateBookingInSupabase } from "../../services/supabaseBookingStore";
import { getTestimonials } from "../../services/feedbackStore";

export type ClinicTab =
  | "overview"
  | "patients"
  | "appointments"
  | "schedule"
  | "notifications"
  | "reviews_sheets";

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const badgeColor = (status: string) => {
  if (["confirmed", "completed", "sent", "synced", "created", "approved"].includes(status)) {
    return "bg-emerald-50 text-emerald-700 border-emerald-200";
  }
  if (["pending", "scheduled", "not_configured", "received", "reviewed"].includes(status)) {
    return "bg-amber-50 text-amber-700 border-amber-200";
  }
  if (["cancelled", "failed", "no_show"].includes(status)) {
    return "bg-red-50 text-red-700 border-red-200";
  }
  return "bg-gray-100 text-gray-600 border-gray-200";
};

export function ClinicOperationsPanel({
  activeTab,
  staff,
  onToast,
}: {
  activeTab: ClinicTab;
  staff: StaffUser;
  onToast: (text: string, type?: "success" | "error") => void;
}) {
  const [loading, setLoading] = useState(false);

  // Overview
  const [metrics, setMetrics] = useState<Record<string, number | null> | null>(null);
  const [integrations, setIntegrations] = useState<ClinicConfig["integrations"] | null>(null);

  // Patients
  const [patients, setPatients] = useState<any[]>([]);
  const [patientSearch, setPatientSearch] = useState("");

  // Appointments
  const [appointments, setAppointments] = useState<any[]>([]);
  const [apptFilters, setApptFilters] = useState({ search: "", date: "", mode: "", status: "" });
  const [rescheduleTarget, setRescheduleTarget] = useState<any | null>(null);
  const [rescheduleDate, setRescheduleDate] = useState("");
  const [rescheduleTime, setRescheduleTime] = useState("");

  // Schedule
  const [scheduleDays, setScheduleDays] = useState<any[]>([]);
  const [blockedSlots, setBlockedSlots] = useState<any[]>([]);
  const [newBlock, setNewBlock] = useState({ blockDate: "", startTime: "", endTime: "", reason: "" });

  // Notifications
  const [notifications, setNotifications] = useState<any[]>([]);
  const [reminderJobs, setReminderJobs] = useState<any[]>([]);

  // Reviews & Sheets
  const [reviews, setReviews] = useState<any[]>([]);
  const [registry, setRegistry] = useState<any[]>([]);
  const [syncQueue, setSyncQueue] = useState<any[]>([]);

  const loadLocalData = useCallback((cloudBookings?: LocalTicket[] | null) => {
    const localOnly = getLocalBookings();
    const mergedMap = new Map<string, LocalTicket>();
    for (const b of cloudBookings || []) {
      mergedMap.set(b.ticketToken, b);
    }
    for (const b of localOnly) {
      if (!mergedMap.has(b.ticketToken)) mergedMap.set(b.ticketToken, b);
    }
    const bookings = Array.from(mergedMap.values()).sort((a, b) =>
      String(b.confirmedAt || "").localeCompare(String(a.confirmedAt || ""))
    );
    const todayIST = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const localReviews = getTestimonials(false);

    if (activeTab === "overview") {
      const uniquePatients = new Set(bookings.map((b) => b.phoneNumber || b.email)).size;
      const avg = localReviews.length
        ? Number((localReviews.reduce((acc, r) => acc + r.rating, 0) / localReviews.length).toFixed(1))
        : null;
      setMetrics({
        totalPatients: uniquePatients,
        totalAppointments: bookings.length,
        todaysAppointments: bookings.filter((b) => b.appointmentDate === todayIST && b.status !== "cancelled").length,
        upcomingAppointments: bookings.filter((b) => b.appointmentDate >= todayIST && ["pending", "confirmed"].includes(b.status)).length,
        onlineConsultations: bookings.filter((b) => b.consultationMode === "online").length,
        offlineConsultations: bookings.filter((b) => b.consultationMode === "offline").length,
        cancelledAppointments: bookings.filter((b) => b.status === "cancelled").length,
        completedAppointments: bookings.filter((b) => b.status === "completed").length,
        pendingAppointments: bookings.filter((b) => b.status === "pending").length,
        failedNotifications: 0,
        totalReviews: localReviews.length,
        averageRating: avg,
      });
      setIntegrations(null);
    } else if (activeTab === "patients") {
      const q = patientSearch.trim().toLowerCase();
      const map = new Map<string, any>();
      for (const b of bookings) {
        const key = b.phoneNumber || b.email || b.patientName;
        if (!map.has(key)) {
          map.set(key, {
            id: b.patientCode || key,
            patientCode: b.patientCode || "LOCAL",
            fullName: b.patientName,
            phoneNumber: b.phoneNumber,
            email: b.email,
            sex: b.sex,
            healthConcern: b.healthConcern || "—",
            createdAt: b.confirmedAt,
            appointments: [],
          });
        }
        map.get(key).appointments.push(b);
      }
      const list = Array.from(map.values()).filter(
        (p) =>
          !q ||
          p.fullName.toLowerCase().includes(q) ||
          (p.phoneNumber || "").toLowerCase().includes(q) ||
          (p.email || "").toLowerCase().includes(q)
      );
      setPatients(list);
    } else if (activeTab === "appointments") {
      const q = apptFilters.search.trim().toLowerCase();
      const filtered = bookings
        .filter((b) => {
          if (q && !b.patientName.toLowerCase().includes(q) && !b.appointmentCode.toLowerCase().includes(q) && !(b.phoneNumber || "").toLowerCase().includes(q)) return false;
          if (apptFilters.date && b.appointmentDate !== apptFilters.date) return false;
          if (apptFilters.mode && b.consultationMode !== apptFilters.mode) return false;
          if (apptFilters.status && b.status !== apptFilters.status) return false;
          return true;
        })
        .map((b) => ({
          id: b.ticketToken,
          appointmentCode: b.appointmentCode,
          patientName: b.patientName,
          phoneNumber: b.phoneNumber,
          appointmentDate: b.appointmentDate,
          startTime: b.startTime,
          startLabel: b.startLabel,
          endLabel: b.endLabel,
          consultationMode: b.consultationMode,
          status: b.status,
          ticketUrl: b.ticketUrl,
          googleMeetLink: b.googleMeetLink,
          reminderStatus: "whatsapp",
          sheetSyncStatus: "local",
          reviewUrl: null,
          reviewSubmitted: false,
        }));
      setAppointments(filtered);
    } else if (activeTab === "schedule") {
      setScheduleDays(
        [0, 1, 2, 3, 4, 5, 6].map((d) => ({
          dayOfWeek: d,
          isOpen: d !== 0,
          openTime: "10:00",
          closeTime: "19:00",
          breakStart: "13:30",
          breakEnd: "14:30",
          slotDurationMinutes: 30,
        }))
      );
      setBlockedSlots([]);
    } else if (activeTab === "notifications") {
      setNotifications([]);
      setReminderJobs([]);
    } else if (activeTab === "reviews_sheets") {
      setReviews(
        localReviews.map((r) => ({
          id: r.id,
          review_code: r.id,
          appointment_code: r.service_availed || "CMS",
          patient_name: r.client_name,
          rating: r.rating,
          written_feedback: r.review_text,
          publication_consent: r.is_featured ? 1 : 0,
          review_status: r.is_featured ? "approved" : "received",
        }))
      );
      setRegistry([]);
      setSyncQueue([]);
    }
  }, [activeTab, apptFilters, patientSearch]);

  const loadTab = useCallback(async () => {
    setLoading(true);
    const isLocal = Boolean(getStaffToken()?.startsWith("local_cms_"));
    if (isLocal) {
      const cloudBookings =
        activeTab === "overview" || activeTab === "patients" || activeTab === "appointments"
          ? await fetchBookingsFromSupabase()
          : null;
      loadLocalData(cloudBookings);
      setLoading(false);
      return;
    }
    try {
      if (activeTab === "overview") {
        const res = await clinicApi.getOverview();
        setMetrics(res.metrics);
        setIntegrations(res.integrations);
      } else if (activeTab === "patients") {
        const res = await clinicApi.getPatients(patientSearch);
        setPatients(res.patients);
      } else if (activeTab === "appointments") {
        const res = await clinicApi.getAppointments(apptFilters);
        setAppointments(res.appointments);
      } else if (activeTab === "schedule") {
        const res = await clinicApi.getSchedule();
        setScheduleDays(res.days);
        setBlockedSlots(res.blockedSlots);
      } else if (activeTab === "notifications") {
        const res = await clinicApi.getNotifications();
        setNotifications(res.notifications);
        setReminderJobs(res.reminderJobs);
      } else if (activeTab === "reviews_sheets") {
        const [revRes, sheetRes] = await Promise.all([
          clinicApi.getAdminReviews(),
          staff.role === "doctor"
            ? Promise.resolve({ registry: [], syncQueue: [] })
            : clinicApi.getSpreadsheets(),
        ]);
        setReviews(revRes.reviews);
        setRegistry(sheetRes.registry);
        setSyncQueue(sheetRes.syncQueue);
      }
    } catch {
      // Seamless fallback to Supabase + local browser bookings (zero "Failed to fetch" errors!)
      const cloudBookings =
        activeTab === "overview" || activeTab === "patients" || activeTab === "appointments"
          ? await fetchBookingsFromSupabase()
          : null;
      loadLocalData(cloudBookings);
    } finally {
      setLoading(false);
    }
  }, [activeTab, apptFilters, loadLocalData, patientSearch, staff.role]);

  useEffect(() => {
    loadTab();
  }, [loadTab]);

  const handleStatusChange = async (appt: any, status: string) => {
    const isLocal = Boolean(getStaffToken()?.startsWith("local_cms_"));
    if (isLocal) {
      const updated = await updateBookingInSupabase(appt.id, { status });
      const existing = getLocalBookings().find((b) => b.ticketToken === appt.id || b.appointmentCode === appt.appointmentCode);
      if (existing) {
        saveLocalBooking({ ...existing, status });
      }
      onToast(
        updated
          ? `Appointment updated to ${status} (synced to cloud).`
          : `Appointment updated to ${status}.`
      );
      loadTab();
      return;
    }
    let googleMeetLink: string | undefined;
    let reason: string | undefined;

    if (status === "confirmed" && appt.consultationMode === "online" && !appt.googleMeetLink) {
      const manual = window.prompt(
        "Google Calendar/Meet API is not linked or needs a link. Leave blank to try automatic Google Calendar API, or paste a verified https://meet.google.com/... link:",
        ""
      );
      if (manual === null) return;
      if (manual.trim()) googleMeetLink = manual.trim();
    }
    if (status === "cancelled") {
      const input = window.prompt("Optional cancellation reason:", "Cancelled by clinic staff");
      if (input === null) return;
      reason = input;
    }

    try {
      const res = await clinicApi.updateAppointmentStatus(appt.id, { status, reason, googleMeetLink });
      onToast(
        res.appointment.reviewUrl
          ? `Marked completed! Review link generated.`
          : `Appointment updated to ${status}.`
      );
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Status update failed.", "error");
    }
  };

  const handleRescheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleTarget) return;
    const isLocal = Boolean(getStaffToken()?.startsWith("local_cms_"));
    if (isLocal) {
      const [h, m] = rescheduleTime.split(":").map(Number);
      const endTotal = h * 60 + m + 30;
      const endTime = `${String(Math.floor(endTotal / 60) % 24).padStart(2, "0")}:${String(endTotal % 60).padStart(2, "0")}`;
      const startLabel = formatTime12h(rescheduleTime);
      const endLabel = formatTime12h(endTime);
      const updated = await updateBookingInSupabase(rescheduleTarget.id, {
        appointmentDate: rescheduleDate,
        startTime: rescheduleTime,
        endTime,
        startLabel,
        endLabel,
      });
      const existing = getLocalBookings().find(
        (b) => b.ticketToken === rescheduleTarget.id || b.appointmentCode === rescheduleTarget.appointmentCode
      );
      if (existing) {
        saveLocalBooking({
          ...existing,
          appointmentDate: rescheduleDate,
          startTime: rescheduleTime,
          endTime,
          startLabel,
          endLabel,
        });
      }
      onToast(updated ? "Appointment rescheduled (synced to cloud)." : "Appointment rescheduled locally.");
      setRescheduleTarget(null);
      loadTab();
      return;
    }
    try {
      await clinicApi.rescheduleAppointment(rescheduleTarget.id, {
        appointmentDate: rescheduleDate,
        startTime: rescheduleTime,
      });
      onToast("Appointment rescheduled successfully.");
      setRescheduleTarget(null);
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Reschedule failed.", "error");
    }
  };

  const handleSaveSchedule = async () => {
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("Schedule editing requires a live backend server.", "error");
      return;
    }
    try {
      await clinicApi.updateSchedule(scheduleDays);
      onToast("Weekly clinic schedule saved.");
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Could not save schedule.", "error");
    }
  };

  const handleAddBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBlock.blockDate) return;
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("Blocking dates requires a live backend server.", "error");
      return;
    }
    try {
      await clinicApi.addBlockedSlot({
        blockDate: newBlock.blockDate,
        startTime: newBlock.startTime || undefined,
        endTime: newBlock.endTime || undefined,
        reason: newBlock.reason || "Holiday / Blocked",
      });
      setNewBlock({ blockDate: "", startTime: "", endTime: "", reason: "" });
      onToast("Blocked date/slot added.");
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Could not add block.", "error");
    }
  };

  const handleDeleteBlock = async (id: string) => {
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("Removing blocked slots requires a live backend server.", "error");
      return;
    }
    try {
      await clinicApi.deleteBlockedSlot(id);
      onToast("Blocked slot removed.");
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Could not remove block.", "error");
    }
  };

  const handleRetryNotif = async (id: string) => {
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("Notification retries require a live backend server.", "error");
      return;
    }
    try {
      const res = await clinicApi.retryNotification(id);
      onToast(`Retry result: ${res.status}`, res.ok ? "success" : "error");
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Retry failed.", "error");
    }
  };

  const handleRunReminders = async () => {
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("Automated reminders require a live backend server.", "error");
      return;
    }
    try {
      const res = await clinicApi.runReminders();
      onToast(`Processed ${res.processed} due reminder job(s).`);
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Could not run reminders.", "error");
    }
  };

  const handleReviewStatus = async (id: string, status: "received" | "reviewed" | "approved") => {
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("In Local CMS Mode, publish or hide reviews in the CMS Testimonials tab.", "error");
      return;
    }
    try {
      await clinicApi.updateReviewStatus(id, status);
      onToast(`Review status updated to ${status}.`);
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Could not update review.", "error");
    }
  };

  const handleRollover = async (registryType: "patients_appointments" | "reviews") => {
    if (getStaffToken()?.startsWith("local_cms_")) {
      onToast("Google Sheets rollover requires a live backend server.", "error");
      return;
    }
    try {
      const res = await clinicApi.triggerRollover(registryType);
      onToast(`Rollover result: ${res.status || "created"}`, res.ok ? "success" : "error");
      loadTab();
    } catch (err: any) {
      onToast(err.message || "Rollover failed.", "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={loadTab}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600 hover:text-primary px-3 py-1.5 rounded-full border border-gray-200 bg-white"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      {/* OVERVIEW */}
      {activeTab === "overview" && metrics && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            {[
              { label: "Total Patients", value: metrics.totalPatients, icon: Users },
              { label: "Total Appointments", value: metrics.totalAppointments, icon: CalendarDays },
              { label: "Today's Appointments", value: metrics.todaysAppointments, icon: Clock },
              { label: "Upcoming", value: metrics.upcomingAppointments, icon: Activity },
              { label: "Online Consultations", value: metrics.onlineConsultations, icon: CalendarDays },
              { label: "Offline Consultations", value: metrics.offlineConsultations, icon: CalendarDays },
              { label: "Cancelled", value: metrics.cancelledAppointments, icon: XCircle },
              { label: "Completed", value: metrics.completedAppointments, icon: CheckCircle2 },
              { label: "Pending Action", value: metrics.pendingAppointments, icon: AlertTriangle },
              { label: "Failed Notifications", value: metrics.failedNotifications, icon: Bell },
              { label: "Verified Reviews", value: metrics.totalReviews, icon: Star },
              { label: "Avg Rating", value: metrics.averageRating ?? "—", icon: Star },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.label}
                  className="bg-white rounded-2xl p-5 border border-gray-200 shadow-sm flex items-center justify-between"
                >
                  <div>
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                      {card.label}
                    </p>
                    <p className="text-2xl font-bold font-heading text-charcoal mt-1">
                      {card.value ?? 0}
                    </p>
                  </div>
                  <div className="p-2.5 rounded-xl bg-pink-50 text-primary">
                    <Icon className="h-5 w-5" />
                  </div>
                </div>
              );
            })}
          </div>

          {integrations && (
            <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm">
              <h3 className="font-heading text-lg font-bold text-charcoal mb-4">
                Live External Integration Status
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                {[
                  { title: "WhatsApp Business API", state: integrations.whatsapp },
                  { title: "Google Calendar & Meet", state: integrations.googleCalendarMeet },
                  { title: "Google Sheets & Drive", state: integrations.googleSheetsDrive },
                  { title: "Email (Gmail API)", state: integrations.email },
                ].map((item) => (
                  <div key={item.title} className="p-4 rounded-2xl border border-gray-200 bg-gray-50/70">
                    <div className="flex items-center justify-between mb-2">
                      <span className="font-semibold text-charcoal">{item.title}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full border font-bold uppercase text-[10px] ${badgeColor(
                          item.state.configured ? "created" : "not_configured"
                        )}`}
                      >
                        {item.state.configured ? "Live" : "Not Configured"}
                      </span>
                    </div>
                    {!item.state.configured && item.state.requiredEnv && (
                      <p className="text-[11px] text-gray-500">
                        Needs env: <span className="font-mono">{item.state.requiredEnv.join(", ")}</span>
                      </p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* PATIENTS */}
      {activeTab === "patients" && (
        <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-heading text-xl font-bold text-charcoal">
              Registered Patients ({patients.length})
            </h3>
            <div className="relative">
              <Search className="h-4 w-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={patientSearch}
                onChange={(e) => setPatientSearch(e.target.value)}
                placeholder="Search name, phone, email..."
                className="pl-9 pr-4 py-2 rounded-full border border-gray-200 text-xs focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-gray-200 text-gray-500 uppercase tracking-wider">
                  <th className="py-3 pr-4">Patient</th>
                  <th className="py-3 pr-4">Contact</th>
                  <th className="py-3 pr-4">Sex</th>
                  <th className="py-3 pr-4">Health Concern (Confidential)</th>
                  <th className="py-3 pr-4">Registered</th>
                  <th className="py-3">History</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {patients.map((p) => (
                  <tr key={p.id} className="align-top">
                    <td className="py-3 pr-4">
                      <p className="font-semibold text-charcoal">{p.fullName}</p>
                      <p className="font-mono text-[10px] text-gray-400">{p.patientCode}</p>
                    </td>
                    <td className="py-3 pr-4">
                      <p>{p.phoneNumber}</p>
                      <p className="text-gray-500">{p.email}</p>
                    </td>
                    <td className="py-3 pr-4">{p.sex}</td>
                    <td className="py-3 pr-4 max-w-xs text-gray-700">{p.healthConcern}</td>
                    <td className="py-3 pr-4 whitespace-nowrap text-gray-500">
                      {new Date(p.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 whitespace-nowrap">
                      {p.appointments?.length || 0} appt(s)
                    </td>
                  </tr>
                ))}
                {patients.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-gray-400">
                      No patients registered yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* APPOINTMENTS */}
      {activeTab === "appointments" && (
        <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-heading text-xl font-bold text-charcoal">
              Appointments ({appointments.length})
            </h3>
            <div className="flex flex-wrap gap-2 text-xs">
              <input
                type="text"
                placeholder="Name / ID / Phone"
                value={apptFilters.search}
                onChange={(e) => setApptFilters((f) => ({ ...f, search: e.target.value }))}
                className="px-3 py-1.5 rounded-lg border border-gray-200"
              />
              <input
                type="date"
                value={apptFilters.date}
                onChange={(e) => setApptFilters((f) => ({ ...f, date: e.target.value }))}
                className="px-3 py-1.5 rounded-lg border border-gray-200"
              />
              <select
                value={apptFilters.mode}
                onChange={(e) => setApptFilters((f) => ({ ...f, mode: e.target.value }))}
                className="px-3 py-1.5 rounded-lg border border-gray-200"
              >
                <option value="">All Modes</option>
                <option value="offline">Offline</option>
                <option value="online">Online</option>
              </select>
              <select
                value={apptFilters.status}
                onChange={(e) => setApptFilters((f) => ({ ...f, status: e.target.value }))}
                className="px-3 py-1.5 rounded-lg border border-gray-200"
              >
                <option value="">All Statuses</option>
                <option value="pending">Pending</option>
                <option value="confirmed">Confirmed</option>
                <option value="completed">Completed</option>
                <option value="cancelled">Cancelled</option>
                <option value="no_show">No Show</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-gray-200 text-gray-500 uppercase tracking-wider">
                  <th className="py-3 pr-3">ID &amp; Patient</th>
                  <th className="py-3 pr-3">Schedule</th>
                  <th className="py-3 pr-3">Mode / Link</th>
                  <th className="py-3 pr-3">Status</th>
                  <th className="py-3 pr-3">Reminder / Sheet</th>
                  <th className="py-3">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {appointments.map((a) => (
                  <tr key={a.id} className="align-top">
                    <td className="py-3 pr-3">
                      <p className="font-mono font-bold text-charcoal">{a.appointmentCode}</p>
                      <p className="font-semibold">{a.patientName}</p>
                      <p className="text-gray-500">{a.phoneNumber}</p>
                    </td>
                    <td className="py-3 pr-3 whitespace-nowrap">
                      <p className="font-semibold">{a.appointmentDate}</p>
                      <p className="text-gray-500">
                        {a.startLabel} – {a.endLabel}
                      </p>
                    </td>
                    <td className="py-3 pr-3 space-y-1">
                      <p className="capitalize font-semibold">{a.consultationMode}</p>
                      <a
                        href={a.ticketUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                      >
                        Ticket <ExternalLink className="h-3 w-3" />
                      </a>
                      {a.googleMeetLink && (
                        <div>
                          <a
                            href={a.googleMeetLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-600 hover:underline"
                          >
                            Google Meet <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      )}
                      {a.reviewUrl && (
                        <div>
                          <a
                            href={a.reviewUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-600 hover:underline"
                          >
                            {a.reviewSubmitted ? "Review Submitted" : "Review Link"}{" "}
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      )}
                    </td>
                    <td className="py-3 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-full border font-bold uppercase text-[10px] ${badgeColor(
                          a.status
                        )}`}
                      >
                        {a.status}
                      </span>
                    </td>
                    <td className="py-3 pr-3 space-y-1">
                      <div>
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] ${badgeColor(a.reminderStatus)}`}>
                          Rem: {a.reminderStatus}
                        </span>
                      </div>
                      <div>
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] ${badgeColor(a.sheetSyncStatus)}`}>
                          Sheet: {a.sheetSyncStatus}
                        </span>
                      </div>
                    </td>
                    <td className="py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {a.status === "pending" && (
                          <button
                            onClick={() => handleStatusChange(a, "confirmed")}
                            className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:bg-emerald-700"
                          >
                            Confirm
                          </button>
                        )}
                        {a.status === "confirmed" && (
                          <button
                            onClick={() => handleStatusChange(a, "completed")}
                            className="px-2.5 py-1 rounded-lg bg-blue-600 text-white font-semibold hover:bg-blue-700"
                          >
                            Complete
                          </button>
                        )}
                        {["pending", "confirmed"].includes(a.status) && (
                          <>
                            <button
                              onClick={() => {
                                setRescheduleTarget(a);
                                setRescheduleDate(a.appointmentDate);
                                setRescheduleTime(a.startTime);
                              }}
                              className="px-2.5 py-1 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50"
                            >
                              Reschedule
                            </button>
                            <button
                              onClick={() => handleStatusChange(a, "no_show")}
                              className="px-2.5 py-1 rounded-lg border border-amber-300 text-amber-700 hover:bg-amber-50"
                            >
                              No-Show
                            </button>
                            <button
                              onClick={() => handleStatusChange(a, "cancelled")}
                              className="px-2.5 py-1 rounded-lg border border-red-300 text-red-700 hover:bg-red-50"
                            >
                              Cancel
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {appointments.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-gray-400">
                      No appointments found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {rescheduleTarget && (
            <form
              onSubmit={handleRescheduleSubmit}
              className="mt-4 p-4 rounded-2xl bg-pink-50 border border-pink-200 flex flex-wrap items-end gap-3 text-xs"
            >
              <div>
                <p className="font-bold text-charcoal mb-1">
                  Reschedule {rescheduleTarget.appointmentCode} ({rescheduleTarget.patientName})
                </p>
                <input
                  type="date"
                  required
                  value={rescheduleDate}
                  onChange={(e) => setRescheduleDate(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-gray-300 bg-white"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold uppercase mb-1">Start Time (HH:MM)</label>
                <input
                  type="time"
                  required
                  value={rescheduleTime}
                  onChange={(e) => setRescheduleTime(e.target.value)}
                  className="px-3 py-2 rounded-lg border border-gray-300 bg-white"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-primary text-white font-semibold"
              >
                Save New Slot
              </button>
              <button
                type="button"
                onClick={() => setRescheduleTarget(null)}
                className="px-4 py-2 rounded-lg border border-gray-300 bg-white"
              >
                Cancel
              </button>
            </form>
          )}
        </div>
      )}

      {/* SCHEDULE */}
      {activeTab === "schedule" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-heading text-xl font-bold text-charcoal">
                Weekly Doctor Availability (Asia/Kolkata)
              </h3>
              {staff.role !== "doctor" && (
                <button
                  onClick={handleSaveSchedule}
                  className="px-5 py-2 rounded-full bg-primary text-white text-xs font-semibold hover:bg-primary-light"
                >
                  Save Schedule
                </button>
              )}
            </div>

            <div className="space-y-2">
              {scheduleDays.map((day, idx) => (
                <div
                  key={day.dayOfWeek}
                  className="grid grid-cols-2 md:grid-cols-6 gap-2 items-center p-3 rounded-xl border border-gray-200 text-xs"
                >
                  <label className="flex items-center gap-2 font-semibold">
                    <input
                      type="checkbox"
                      checked={day.isOpen}
                      onChange={(e) =>
                        setScheduleDays((prev) =>
                          prev.map((d, i) => (i === idx ? { ...d, isOpen: e.target.checked } : d))
                        )
                      }
                    />
                    {DAY_NAMES[day.dayOfWeek]}
                  </label>
                  <input
                    type="time"
                    value={day.openTime}
                    onChange={(e) =>
                      setScheduleDays((prev) =>
                        prev.map((d, i) => (i === idx ? { ...d, openTime: e.target.value } : d))
                      )
                    }
                    className="px-2 py-1.5 rounded border border-gray-200"
                  />
                  <input
                    type="time"
                    value={day.closeTime}
                    onChange={(e) =>
                      setScheduleDays((prev) =>
                        prev.map((d, i) => (i === idx ? { ...d, closeTime: e.target.value } : d))
                      )
                    }
                    className="px-2 py-1.5 rounded border border-gray-200"
                  />
                  <input
                    type="time"
                    placeholder="Break Start"
                    value={day.breakStart}
                    onChange={(e) =>
                      setScheduleDays((prev) =>
                        prev.map((d, i) => (i === idx ? { ...d, breakStart: e.target.value } : d))
                      )
                    }
                    className="px-2 py-1.5 rounded border border-gray-200"
                  />
                  <input
                    type="time"
                    placeholder="Break End"
                    value={day.breakEnd}
                    onChange={(e) =>
                      setScheduleDays((prev) =>
                        prev.map((d, i) => (i === idx ? { ...d, breakEnd: e.target.value } : d))
                      )
                    }
                    className="px-2 py-1.5 rounded border border-gray-200"
                  />
                  <select
                    value={day.slotDurationMinutes}
                    onChange={(e) =>
                      setScheduleDays((prev) =>
                        prev.map((d, i) =>
                          i === idx ? { ...d, slotDurationMinutes: Number(e.target.value) } : d
                        )
                      )
                    }
                    className="px-2 py-1.5 rounded border border-gray-200"
                  >
                    <option value={15}>15 min</option>
                    <option value={20}>20 min</option>
                    <option value={30}>30 min</option>
                    <option value={45}>45 min</option>
                    <option value={60}>60 min</option>
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
            <h3 className="font-heading text-xl font-bold text-charcoal">
              Holidays &amp; Blocked Time Slots
            </h3>
            {staff.role !== "doctor" && (
              <form onSubmit={handleAddBlock} className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
                <input
                  type="date"
                  required
                  value={newBlock.blockDate}
                  onChange={(e) => setNewBlock((b) => ({ ...b, blockDate: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-gray-200"
                />
                <input
                  type="time"
                  value={newBlock.startTime}
                  onChange={(e) => setNewBlock((b) => ({ ...b, startTime: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-gray-200"
                  title="Leave blank for full-day holiday"
                />
                <input
                  type="time"
                  value={newBlock.endTime}
                  onChange={(e) => setNewBlock((b) => ({ ...b, endTime: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-gray-200"
                  title="Leave blank for full-day holiday"
                />
                <input
                  type="text"
                  placeholder="Reason (e.g. Holiday)"
                  value={newBlock.reason}
                  onChange={(e) => setNewBlock((b) => ({ ...b, reason: e.target.value }))}
                  className="px-3 py-2 rounded-lg border border-gray-200"
                />
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-primary text-white font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" /> Block
                </button>
              </form>
            )}

            <div className="divide-y divide-gray-100 text-xs">
              {blockedSlots.map((b) => (
                <div key={b.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <span className="font-semibold text-charcoal">{b.block_date}</span>{" "}
                    <span className="text-gray-500">
                      {b.start_time && b.end_time ? `${b.start_time} – ${b.end_time}` : "Full Day"}
                    </span>{" "}
                    — <span>{b.reason}</span>
                  </div>
                  {staff.role !== "doctor" && (
                    <button
                      onClick={() => handleDeleteBlock(b.id)}
                      className="p-1.5 text-gray-400 hover:text-red-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              ))}
              {blockedSlots.length === 0 && (
                <p className="py-4 text-gray-400">No holidays or blocked time slots configured.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* NOTIFICATIONS & REMINDERS */}
      {activeTab === "notifications" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-heading text-xl font-bold text-charcoal">
                Scheduled Reminder Jobs ({reminderJobs.length})
              </h3>
              {staff.role !== "doctor" && (
                <button
                  onClick={handleRunReminders}
                  className="px-4 py-2 rounded-full bg-primary text-white text-xs font-semibold hover:bg-primary-light"
                >
                  Process Due Reminders Now
                </button>
              )}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-500 uppercase">
                    <th className="py-2 pr-3">Appointment</th>
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3">Channel</th>
                    <th className="py-2 pr-3">Scheduled For</th>
                    <th className="py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {reminderJobs.map((rj) => (
                    <tr key={rj.id}>
                      <td className="py-2 pr-3">
                        <span className="font-mono font-semibold">{rj.appointment_code}</span> · {rj.patient_name}
                      </td>
                      <td className="py-2 pr-3">{rj.reminder_type}</td>
                      <td className="py-2 pr-3 uppercase">{rj.channel}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {new Date(rj.scheduled_for).toLocaleString()}
                      </td>
                      <td className="py-2">
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${badgeColor(rj.status)}`}>
                          {rj.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {reminderJobs.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-gray-400">
                        No reminder jobs scheduled yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
            <h3 className="font-heading text-xl font-bold text-charcoal">
              Notification Delivery Log ({notifications.length})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-500 uppercase">
                    <th className="py-2 pr-3">Event</th>
                    <th className="py-2 pr-3">Channel</th>
                    <th className="py-2 pr-3">Recipient</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Error / Note</th>
                    <th className="py-2">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {notifications.map((n) => (
                    <tr key={n.id}>
                      <td className="py-2 pr-3 font-medium">{n.event_type}</td>
                      <td className="py-2 pr-3 uppercase">{n.channel}</td>
                      <td className="py-2 pr-3 font-mono">{n.recipient}</td>
                      <td className="py-2 pr-3">
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${badgeColor(n.status)}`}>
                          {n.status}
                        </span>
                      </td>
                      <td className="py-2 pr-3 max-w-xs text-gray-500">{n.error_message || "—"}</td>
                      <td className="py-2">
                        {["failed", "not_configured"].includes(n.status) && staff.role !== "doctor" && (
                          <button
                            onClick={() => handleRetryNotif(n.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-gray-300 hover:bg-gray-50"
                          >
                            <RotateCw className="h-3 w-3" /> Retry
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {notifications.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-gray-400">
                        No notifications logged yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* REVIEWS & SPREADSHEETS */}
      {activeTab === "reviews_sheets" && (
        <div className="space-y-6">
          <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
            <h3 className="font-heading text-xl font-bold text-charcoal">
              Verified Patient Reviews ({reviews.length})
            </h3>
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="border-b border-gray-200 text-gray-500 uppercase">
                    <th className="py-2 pr-3">Review / Appt</th>
                    <th className="py-2 pr-3">Patient</th>
                    <th className="py-2 pr-3">Rating</th>
                    <th className="py-2 pr-3">Feedback</th>
                    <th className="py-2 pr-3">Consent</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {reviews.map((r) => (
                    <tr key={r.id} className="align-top">
                      <td className="py-2.5 pr-3">
                        <p className="font-mono font-bold">{r.review_code}</p>
                        <p className="text-gray-400">{r.appointment_code}</p>
                      </td>
                      <td className="py-2.5 pr-3 font-semibold">{r.patient_name}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap text-gold font-bold">
                        {"★".repeat(r.rating)}{" "}
                        <span className="text-gray-500">({r.rating}/5)</span>
                      </td>
                      <td className="py-2.5 pr-3 max-w-xs">{r.written_feedback}</td>
                      <td className="py-2.5 pr-3">
                        {r.publication_consent ? "Yes" : "Private Only"}
                      </td>
                      <td className="py-2.5 pr-3">
                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${badgeColor(r.review_status)}`}>
                          {r.review_status}
                        </span>
                      </td>
                      <td className="py-2.5 space-x-1.5 whitespace-nowrap">
                        {staff.role !== "doctor" && (
                          <>
                            <button
                              onClick={() => handleReviewStatus(r.id, "reviewed")}
                              className="px-2 py-1 rounded border border-gray-300 hover:bg-gray-50"
                            >
                              Mark Reviewed
                            </button>
                            {r.publication_consent === 1 && (
                              <button
                                onClick={() => handleReviewStatus(r.id, "approved")}
                                className="px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                Approve Public
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                  {reviews.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-gray-400">
                        No post-consultation reviews submitted yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {staff.role !== "doctor" && (
            <div className="bg-white rounded-3xl p-6 border border-gray-200 shadow-sm space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="font-heading text-xl font-bold text-charcoal flex items-center gap-2">
                  <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
                  Google Spreadsheet Registry &amp; Rollover
                </h3>
                {staff.role === "admin" && (
                  <div className="flex gap-2 text-xs">
                    <button
                      onClick={() => handleRollover("patients_appointments")}
                      className="px-3 py-1.5 rounded-lg border border-gray-300 hover:bg-gray-50 font-semibold"
                    >
                      Rollover Patients Sheet
                    </button>
                    <button
                      onClick={() => handleRollover("reviews")}
                      className="px-3 py-1.5 rounded-lg border border-gray-300 hover:bg-gray-50 font-semibold"
                    >
                      Rollover Reviews Sheet
                    </button>
                  </div>
                )}
              </div>

              <p className="text-xs text-gray-500">
                Active spreadsheets automatically roll over when approaching the row threshold. Queued sync entries: <strong>{syncQueue.length}</strong>.
              </p>

              <div className="divide-y divide-gray-100 text-xs">
                {registry.map((item) => (
                  <div key={item.id} className="py-2.5 flex flex-wrap justify-between gap-2">
                    <div>
                      <span className="font-semibold text-charcoal">{item.spreadsheet_title}</span>{" "}
                      <span className="text-gray-400 font-mono">({item.spreadsheet_id})</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>{item.row_count} / {item.max_rows_threshold} rows</span>
                      <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${badgeColor(item.is_active ? "created" : "pending")}`}>
                        {item.is_active ? "Active" : "Archived"}
                      </span>
                    </div>
                  </div>
                ))}
                {registry.length === 0 && (
                  <p className="py-4 text-gray-400">
                    No Google Spreadsheets registered yet (configure Google OAuth2 &amp; Drive folder env vars to enable live sync).
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
