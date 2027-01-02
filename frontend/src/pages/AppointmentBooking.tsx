import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  CalendarDays,
  CheckCircle2,
  Clock,
  MapPin,
  Video,
  AlertTriangle,
  ShieldCheck,
  Ticket,
  ArrowRight,
  ArrowLeft,
  MessageCircle,
} from "lucide-react";
import { clinicApi, ClinicConfig, SlotItem } from "../services/clinicApi";
import {
  CLINIC_NAME,
  CLINIC_PHONE,
  CLINIC_TIMEZONE,
  LocalPatient,
  LocalTicket,
  buildClinicWhatsAppLeadUrl,
  createLocalPatient,
  createLocalTicket,
  getLocalAvailability,
} from "../utils/localBookingStore";
import { saveBookingToSupabase } from "../services/supabaseBookingStore";

function getTodayIST(): string {
  const istMs = Date.now() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

export function AppointmentBooking() {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [clinicConfig, setClinicConfig] = useState<ClinicConfig | null>(null);

  // Step 1: Patient Registration
  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [sex, setSex] = useState("Female");
  const [email, setEmail] = useState("");
  const [healthConcern, setHealthConcern] = useState("");
  const [privacyConsent, setPrivacyConsent] = useState(false);
  const [communicationConsent, setCommunicationConsent] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [regError, setRegError] = useState<string | null>(null);
  const [regLoading, setRegLoading] = useState(false);
  const [registeredPatient, setRegisteredPatient] = useState<LocalPatient | null>(null);
  const [usingBackendApi, setUsingBackendApi] = useState(false);

  // Step 2: Date, Mode & Slot
  const minDate = useMemo(() => getTodayIST(), []);
  const [mode, setMode] = useState<"offline" | "online">("offline");
  const [selectedDate, setSelectedDate] = useState<string>(minDate);
  const [onlineEmail, setOnlineEmail] = useState("");
  const [slots, setSlots] = useState<SlotItem[]>([]);
  const [isOpen, setIsOpen] = useState(true);
  const [closedReason, setClosedReason] = useState<string | null>(null);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<SlotItem | null>(null);
  const [bookError, setBookError] = useState<string | null>(null);
  const [bookLoading, setBookLoading] = useState(false);

  // Step 3: Result + WhatsApp Lead URL
  const [ticket, setTicket] = useState<LocalTicket | null>(null);
  const [whatsappLeadUrl, setWhatsappLeadUrl] = useState<string>("");

  useEffect(() => {
    clinicApi
      .getConfig()
      .then((cfg) => setClinicConfig(cfg))
      .catch(() => {
        // Non-blocking: booking works cleanly via direct WhatsApp flow even without backend
      });
  }, []);

  useEffect(() => {
    if (step !== 2 || !selectedDate) return;
    setSlotsLoading(true);
    setSelectedSlot(null);
    setBookError(null);

    clinicApi
      .getAvailability(selectedDate)
      .then((res) => {
        setIsOpen(res.isOpen);
        setClosedReason(res.closedReason || null);
        setSlots(res.slots || []);
      })
      .catch(() => {
        // Seamless client-side slot generation fallback (zero "Failed to fetch"!)
        const local = getLocalAvailability(selectedDate);
        setIsOpen(local.isOpen);
        setClosedReason(local.closedReason || null);
        setSlots(local.slots);
      })
      .finally(() => setSlotsLoading(false));
  }, [step, selectedDate]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setFieldErrors({});
    setRegError(null);

    const localErrors: Record<string, string> = {};
    if (fullName.trim().length < 2) localErrors.fullName = "Please enter your full name.";
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10 || digits.length > 15) {
      localErrors.phone = "Enter a valid 10-digit Indian mobile number or international number.";
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim())) {
      localErrors.email = "Please enter a valid email address.";
    }
    if (healthConcern.trim().length < 3) {
      localErrors.healthConcern = "Please briefly describe your health concern.";
    }
    if (!privacyConsent) {
      localErrors.privacyConsent = "Please accept the privacy notice to continue.";
    }

    if (Object.keys(localErrors).length > 0) {
      setFieldErrors(localErrors);
      const firstKey = Object.keys(localErrors)[0];
      setRegError(localErrors[firstKey]);
      const el = document.getElementById(firstKey);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.focus();
      }
      return;
    }

    setRegLoading(true);
    try {
      // Try live backend API first; if unavailable on static/Vercel host, fall back silently to local token flow
      const resp = await clinicApi.registerPatient({
        fullName: fullName.trim(),
        phone: phone.trim(),
        sex,
        email: email.trim(),
        healthConcern: healthConcern.trim(),
        privacyConsent,
        communicationConsent,
      });
      setRegisteredPatient({
        id: resp.patient.id,
        patientCode: resp.patient.patientCode,
        fullName: resp.patient.fullName,
        phoneNumber: resp.patient.phoneNumber,
        sex,
        email: resp.patient.email,
        healthConcern: healthConcern.trim(),
        communicationConsent: resp.patient.communicationConsent,
        createdAt: new Date().toISOString(),
      });
      setUsingBackendApi(true);
      setOnlineEmail(resp.patient.email);
      setStep(2);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err: any) {
      // Only stop for genuine field validation errors from the server (400)
      if (err.status === 400 && err.fields) {
        setFieldErrors(err.fields);
        setRegError(err.message || "Please check the highlighted fields.");
        setRegLoading(false);
        return;
      }
      // Backend unreachable (e.g., Vercel without env vars) -> proceed seamlessly!
      const localPatient = createLocalPatient({
        fullName,
        phone,
        sex,
        email,
        healthConcern,
        communicationConsent,
      });
      setRegisteredPatient(localPatient);
      setUsingBackendApi(false);
      setOnlineEmail(localPatient.email);
      setStep(2);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      setRegLoading(false);
    }
  };

  const handleBook = async () => {
    if (!registeredPatient || !selectedSlot) {
      setBookError("Please select an available time slot.");
      return;
    }
    if (mode === "online" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(onlineEmail.trim())) {
      setBookError("Please provide a valid email address for online consultation.");
      return;
    }

    setBookError(null);
    setBookLoading(true);

    // Always build local digital ticket so receptionist can open it from WhatsApp on any device
    let finalTicket = createLocalTicket(
      registeredPatient,
      selectedDate,
      selectedSlot,
      mode,
      mode === "online" ? onlineEmail.trim() : registeredPatient.email
    );

    if (usingBackendApi) {
      try {
        const resp = await clinicApi.bookAppointment({
          patientId: registeredPatient.id,
          appointmentDate: selectedDate,
          startTime: selectedSlot.startTime,
          consultationMode: mode,
          email: mode === "online" ? onlineEmail.trim() : registeredPatient.email,
        });
        const a = resp.appointment;
        finalTicket = {
          ...finalTicket,
          appointmentCode: a.appointmentCode,
          startLabel: a.startLabel,
          endLabel: a.endLabel,
          status: a.status,
          googleMeetLink: a.googleMeetLink,
          ticketToken: a.ticketToken,
          verificationRef: a.ticketToken.slice(0, 10).toUpperCase(),
          ticketUrl: a.ticketUrl || finalTicket.ticketUrl,
        };
      } catch {
        // Keep the seamless local digital token + direct WhatsApp redirect
      }
    }

    // Persist booking to Supabase so it appears in the Admin Dashboard across all devices
    await saveBookingToSupabase(finalTicket);

    const waUrl = buildClinicWhatsAppLeadUrl(finalTicket);
    setTicket(finalTicket);
    setWhatsappLeadUrl(waUrl);
    setStep(3);
    setBookLoading(false);
    window.scrollTo({ top: 0, behavior: "smooth" });

    // Direct handoff to clinic WhatsApp so receptionist gets the lead immediately
    window.open(waUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="bg-soft-gray py-12 min-h-[calc(100vh-5rem)]">
      <div className="container-xl max-w-4xl">
        {/* Header */}
        <div className="text-center mb-8">
          <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-pink-50 text-primary text-xs font-semibold uppercase tracking-wider mb-3">
            <CalendarDays className="h-3.5 w-3.5" />
            {clinicConfig?.name || CLINIC_NAME}
          </span>
          <h1 className="font-heading text-3xl md:text-4xl font-bold text-charcoal">
            Book Your Appointment
          </h1>
          <p className="mt-2 text-sm text-gray-600 max-w-xl mx-auto">
            Fill your details, choose a date &amp; time slot, get your instant digital token, and send it directly to our clinic WhatsApp.
          </p>
        </div>

        {/* Stepper */}
        <div className="flex items-center justify-center gap-2 sm:gap-4 mb-8 text-xs font-semibold">
          {[
            { num: 1, label: "Patient Details" },
            { num: 2, label: "Mode, Date & Slot" },
            { num: 3, label: "Digital Token & WhatsApp" },
          ].map((item, idx) => (
            <React.Fragment key={item.num}>
              <div
                className={`flex items-center gap-2 px-3 py-2 rounded-full border transition-all ${
                  step === item.num
                    ? "bg-primary text-white border-primary shadow-sm"
                    : step > item.num
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                    : "bg-white text-gray-500 border-gray-200"
                }`}
              >
                <span className="h-5 w-5 rounded-full bg-white/20 flex items-center justify-center text-[11px] font-bold">
                  {step > item.num ? "✓" : item.num}
                </span>
                <span className="hidden sm:inline">{item.label}</span>
              </div>
              {idx < 2 && <div className="h-px w-6 sm:w-10 bg-gray-300" />}
            </React.Fragment>
          ))}
        </div>

        {/* STEP 1: REGISTRATION FORM */}
        {step === 1 && (
          <div className="bg-white rounded-3xl p-6 md:p-10 shadow-card border border-gray-100">
            <h2 className="font-heading text-2xl font-bold text-charcoal mb-1">
              Patient Registration
            </h2>
            <p className="text-xs text-gray-500 mb-6">
              Enter your details below to pick your consultation slot and generate your instant digital token.
            </p>

            {regError && (
              <div className="mb-5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span>{regError}</span>
              </div>
            )}

            <form onSubmit={handleRegister} noValidate className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div>
                  <label htmlFor="fullName" className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                    Patient Name <span className="text-primary">*</span>
                  </label>
                  <input
                    id="fullName"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Enter your full name"
                    className={`w-full px-4 py-3 rounded-xl border bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                      fieldErrors.fullName ? "border-red-400" : "border-gray-200"
                    }`}
                  />
                  {fieldErrors.fullName && (
                    <p className="mt-1 text-xs text-red-600">{fieldErrors.fullName}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="phone" className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                    Contact Number (WhatsApp) <span className="text-primary">*</span>
                  </label>
                  <input
                    id="phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="e.g. 9876543210 or +91 9876543210"
                    className={`w-full px-4 py-3 rounded-xl border bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                      fieldErrors.phone ? "border-red-400" : "border-gray-200"
                    }`}
                  />
                  {fieldErrors.phone && (
                    <p className="mt-1 text-xs text-red-600">{fieldErrors.phone}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="sex" className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                    Sex <span className="text-primary">*</span>
                  </label>
                  <select
                    id="sex"
                    value={sex}
                    onChange={(e) => setSex(e.target.value)}
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="Female">Female</option>
                    <option value="Male">Male</option>
                    <option value="Other">Other</option>
                    <option value="Prefer not to say">Prefer not to say</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="email" className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                    Email Address <span className="text-primary">*</span>
                  </label>
                  <input
                    id="email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className={`w-full px-4 py-3 rounded-xl border bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary ${
                      fieldErrors.email ? "border-red-400" : "border-gray-200"
                    }`}
                  />
                  {fieldErrors.email && (
                    <p className="mt-1 text-xs text-red-600">{fieldErrors.email}</p>
                  )}
                </div>
              </div>

              <div>
                <label htmlFor="healthConcern" className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                  Health Concern <span className="text-primary">*</span>
                </label>
                <textarea
                  id="healthConcern"
                  rows={4}
                  value={healthConcern}
                  onChange={(e) => setHealthConcern(e.target.value)}
                  placeholder="Briefly describe your skin, hair, aesthetic, or holistic health concern..."
                  className={`w-full px-4 py-3 rounded-xl border bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-y ${
                    fieldErrors.healthConcern ? "border-red-400" : "border-gray-200"
                  }`}
                />
                {fieldErrors.healthConcern && (
                  <p className="mt-1 text-xs text-red-600">{fieldErrors.healthConcern}</p>
                )}
              </div>

              {/* Privacy Notice & Consents */}
              <div className="rounded-2xl bg-pink-50/50 border border-pink-100 p-4 space-y-3 text-xs text-gray-700">
                <div className="flex items-start gap-2">
                  <ShieldCheck className="h-4 w-4 text-primary flex-shrink-0 mt-0.5" />
                  <p>
                    <strong>Privacy Notice:</strong> Your details are used only to schedule your appointment and connect you with {clinicConfig?.name || CLINIC_NAME}.
                  </p>
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    id="privacyConsent"
                    type="checkbox"
                    checked={privacyConsent}
                    onChange={(e) => setPrivacyConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                  />
                  <span>
                    I consent to sharing my registration details to book my appointment.{" "}
                    <span className="text-primary">*</span>
                  </span>
                </label>
                {fieldErrors.privacyConsent && (
                  <p className="text-xs text-red-600 ml-6">{fieldErrors.privacyConsent}</p>
                )}

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={communicationConsent}
                    onChange={(e) => setCommunicationConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                  />
                  <span>
                    I agree to connect with the clinic via WhatsApp and Email for appointment confirmation and updates.
                  </span>
                </label>
              </div>

              {regError && (
                <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-start gap-2">
                  <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                  <span>{regError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={regLoading}
                className="w-full py-3.5 rounded-full bg-primary hover:bg-primary-light text-white font-semibold text-sm shadow-md transition-all disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {regLoading ? "Proceeding..." : "Continue to Date & Time Selection"}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          </div>
        )}

        {/* STEP 2: MODE, DATE & SLOT */}
        {step === 2 && registeredPatient && (
          <div className="bg-white rounded-3xl p-6 md:p-10 shadow-card border border-gray-100 space-y-6">
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-start gap-2">
              <CheckCircle2 className="h-4 w-4 mt-0.5 flex-shrink-0 text-emerald-600" />
              <div>
                <p className="font-semibold">
                  Welcome, {registeredPatient.fullName} ({registeredPatient.patientCode})
                </p>
                <p className="mt-0.5">Choose your consultation mode, date, and time slot to generate your digital token.</p>
              </div>
            </div>

            <div>
              <h2 className="font-heading text-2xl font-bold text-charcoal mb-3">
                1. Choose Consultation Mode
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <button
                  type="button"
                  onClick={() => setMode("offline")}
                  className={`p-5 rounded-2xl border-2 text-left transition-all ${
                    mode === "offline"
                      ? "border-primary bg-pink-50/40 shadow-sm"
                      : "border-gray-200 hover:border-gray-300"
                  }`}
                >
                  <div className="flex items-center gap-2 font-semibold text-charcoal">
                    <MapPin className="h-5 w-5 text-primary" />
                    Offline Consultation
                  </div>
                  <p className="mt-1.5 text-xs text-gray-600">
                    In-person visit at our Baner clinic. Instant digital token + WhatsApp confirmation.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setMode("online")}
                  className={`p-5 rounded-2xl border-2 text-left transition-all ${
                    mode === "online"
                      ? "border-primary bg-pink-50/40 shadow-sm"
                      : "border-gray-200 hover:border-gray-300"
                  }`}
                >
                  <div className="flex items-center gap-2 font-semibold text-charcoal">
                    <Video className="h-5 w-5 text-primary" />
                    Online Consultation
                  </div>
                  <p className="mt-1.5 text-xs text-gray-600">
                    Video consultation arranged directly with Dr. Suryawanshi&apos;s team via WhatsApp.
                  </p>
                </button>
              </div>

              {mode === "online" && (
                <div className="mt-4">
                  <label htmlFor="onlineEmail" className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1">
                    Email for Online Consultation Link
                  </label>
                  <input
                    id="onlineEmail"
                    type="email"
                    value={onlineEmail}
                    onChange={(e) => setOnlineEmail(e.target.value)}
                    className="w-full max-w-md px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
              )}
            </div>

            <div>
              <h2 className="font-heading text-2xl font-bold text-charcoal mb-3">
                2. Select Preferred Date ({CLINIC_TIMEZONE})
              </h2>
              <input
                type="date"
                min={minDate}
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="px-4 py-3 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              />
            </div>

            <div>
              <h2 className="font-heading text-2xl font-bold text-charcoal mb-3">
                3. Pick an Available Time Slot
              </h2>
              {slotsLoading ? (
                <p className="text-sm text-gray-500">Loading available slots...</p>
              ) : !isOpen ? (
                <div className="p-4 rounded-xl bg-gray-50 border border-gray-200 text-sm text-gray-600">
                  {closedReason || "No slots available on this date."}
                </div>
              ) : slots.length === 0 ? (
                <p className="text-sm text-gray-500">No time slots available for this date.</p>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                  {slots.map((slot) => {
                    const isSelected = selectedSlot?.startTime === slot.startTime;
                    return (
                      <button
                        key={slot.startTime}
                        type="button"
                        disabled={!slot.available}
                        onClick={() => setSelectedSlot(slot)}
                        className={`p-3 rounded-xl border text-xs font-semibold transition-all flex flex-col items-center gap-1 ${
                          !slot.available
                            ? "bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed line-through"
                            : isSelected
                            ? "bg-primary text-white border-primary shadow-md"
                            : "bg-white text-charcoal border-gray-200 hover:border-primary hover:bg-pink-50/40"
                        }`}
                      >
                        <Clock className="h-3.5 w-3.5" />
                        <span>{slot.label}</span>
                        {!slot.available && slot.reason && (
                          <span className="no-underline text-[10px] uppercase tracking-wider">
                            {slot.reason}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {bookError && (
              <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
                <span>{bookError}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-gray-100">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-full border border-gray-300 text-xs font-semibold text-gray-700 hover:bg-gray-50"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Back to Details
              </button>
              <button
                type="button"
                disabled={!selectedSlot || bookLoading}
                onClick={handleBook}
                className="inline-flex items-center gap-2 px-7 py-3 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-md disabled:opacity-50"
              >
                <MessageCircle className="h-4 w-4" />
                {bookLoading ? "Creating Digital Token..." : "Generate Token & Send to WhatsApp"}
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: DIGITAL TOKEN & DIRECT WHATSAPP HANDOFF */}
        {step === 3 && ticket && (
          <div className="bg-white rounded-3xl p-6 md:p-10 shadow-card border border-gray-100 space-y-6">
            <div className="text-center">
              <div className="mx-auto w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center mb-4">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <h2 className="font-heading text-2xl md:text-3xl font-bold text-charcoal">
                Digital Token Created!
              </h2>
              <p className="mt-2 text-sm text-gray-600 max-w-lg mx-auto">
                All your details and token have been prepared for our clinic receptionist on WhatsApp (<strong>+91 {CLINIC_PHONE}</strong>). Click the green button below if WhatsApp did not open automatically.
              </p>
            </div>

            {/* Highlighted Token Box */}
            <div className="rounded-2xl bg-pink-50/70 border border-pink-200 p-5 text-center">
              <p className="text-[11px] font-bold uppercase tracking-widest text-primary">
                Your Digital Appointment Token
              </p>
              <p className="font-mono text-2xl md:text-3xl font-bold text-charcoal mt-1">
                {ticket.appointmentCode}
              </p>
              <p className="text-xs text-gray-500 mt-1">
                Verification Ref: <span className="font-mono font-semibold">{ticket.verificationRef}</span>
              </p>
            </div>

            <div className="rounded-2xl bg-soft-gray p-5 grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-[11px] uppercase text-gray-500 font-semibold">Patient</p>
                <p className="font-semibold text-charcoal">{ticket.patientName}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-500 font-semibold">Phone / WhatsApp</p>
                <p className="font-semibold text-charcoal">{ticket.phoneNumber}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-500 font-semibold">Date</p>
                <p className="font-semibold text-charcoal">{ticket.appointmentDate}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-500 font-semibold">Time ({ticket.timezone})</p>
                <p className="font-semibold text-charcoal">
                  {ticket.startLabel} – {ticket.endLabel}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-500 font-semibold">Consultation Mode</p>
                <p className="font-semibold capitalize text-charcoal">{ticket.consultationMode}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-500 font-semibold">Status</p>
                <p className="font-semibold uppercase text-emerald-700">{ticket.status}</p>
              </div>
            </div>

            {/* Direct WhatsApp CTA */}
            <div className="flex flex-col sm:flex-row items-center justify-center gap-4 pt-2">
              <a
                href={whatsappLeadUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-8 py-4 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-lg transition-all"
              >
                <MessageCircle className="h-5 w-5" />
                Send Booking Details to Clinic WhatsApp
              </a>
              <Link
                to={ticket.ticketUrl.replace(window.location.origin, "")}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-4 rounded-full bg-primary hover:bg-primary-light text-white text-sm font-semibold shadow-md"
              >
                <Ticket className="h-4 w-4" />
                View / Print Digital Ticket
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
