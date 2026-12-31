import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  Clock,
  MapPin,
  Printer,
  Video,
  CheckCircle2,
  AlertTriangle,
  ArrowLeft,
  MessageCircle,
} from "lucide-react";
import { clinicApi } from "../services/clinicApi";
import {
  CLINIC_ADDRESS,
  CLINIC_DISPLAY_TITLE,
  CLINIC_NAME,
  CLINIC_PHONE,
  CLINIC_TIMEZONE,
  CLINIC_WHATSAPP_NUMBER,
  formatTime12h,
  getLocalTicketByToken,
} from "../utils/localBookingStore";

/**
 * Deterministic visual verification matrix generated from the booking reference string.
 * (No external QR service called, zero patient health data encoded.)
 */
function VerificationMatrix({ code }: { code: string }) {
  const cells = useMemo(() => {
    const size = 9;
    const grid: boolean[] = [];
    let seed = 0;
    for (let i = 0; i < code.length; i++) {
      seed = (seed * 31 + code.charCodeAt(i)) >>> 0;
    }
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const isCorner =
          (r < 3 && c < 3) || (r < 3 && c >= size - 3) || (r >= size - 3 && c < 3);
        if (isCorner) {
          const inner = (r === 1 && c === 1) || (r === 1 && c === size - 2) || (r === size - 2 && c === 1);
          const border =
            r === 0 || r === 2 || r === size - 1 || r === size - 3 || c === 0 || c === 2 || c === size - 1 || c === size - 3;
          grid.push(inner || border);
        } else {
          seed = (seed * 1664525 + 1013904223) >>> 0;
          grid.push((seed & 1) === 1);
        }
      }
    }
    return grid;
  }, [code]);

  return (
    <svg
      viewBox="0 0 9 9"
      className="w-24 h-24 rounded-lg border border-gray-200 bg-white p-1.5"
      aria-label={`Verification reference ${code}`}
    >
      {cells.map((filled, idx) =>
        filled ? (
          <rect
            key={idx}
            x={idx % 9}
            y={Math.floor(idx / 9)}
            width="0.92"
            height="0.92"
            rx="0.12"
            fill="#2B2B2B"
          />
        ) : null
      )}
    </svg>
  );
}

export function AppointmentTicket() {
  const { ticketToken } = useParams<{ ticketToken: string }>();
  const [searchParams] = useSearchParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [ticket, setTicket] = useState<any>(null);

  useEffect(() => {
    if (!ticketToken) {
      setError("Missing appointment ticket token.");
      setLoading(false);
      return;
    }

    const fallbackToLocalOrQuery = () => {
      const local = getLocalTicketByToken(ticketToken);
      if (local) {
        setTicket(local);
        setError(null);
        return;
      }
      // Reconstruct non-sensitive ticket summary from URL query params (so receptionist can open it on ANY device)
      const qName = searchParams.get("n");
      const qDate = searchParams.get("d");
      const qStart = searchParams.get("st");
      const qEnd = searchParams.get("et");
      const qCode = searchParams.get("c");
      if (qName && qDate && qStart && qEnd && qCode) {
        const mode = searchParams.get("m") === "online" ? "online" : "offline";
        setTicket({
          clinicName: CLINIC_NAME,
          clinicDisplayTitle: CLINIC_DISPLAY_TITLE,
          clinicAddress: CLINIC_ADDRESS,
          clinicPhone: CLINIC_PHONE,
          appointmentCode: qCode,
          patientName: qName,
          appointmentDate: qDate,
          startTime: qStart,
          endTime: qEnd,
          startLabel: formatTime12h(qStart),
          endLabel: formatTime12h(qEnd),
          timezone: CLINIC_TIMEZONE,
          consultationMode: mode,
          status: searchParams.get("s") || "confirmed",
          googleMeetLink: null,
          verificationRef: ticketToken.slice(-10).toUpperCase(),
        });
        setError(null);
        return;
      }
      setError("Ticket not found.");
    };

    clinicApi
      .getTicket(ticketToken)
      .then((res) => setTicket(res.ticket))
      .catch(() => fallbackToLocalOrQuery())
      .finally(() => setLoading(false));
  }, [ticketToken, searchParams]);

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center text-sm text-gray-500">
        Loading digital appointment ticket...
      </div>
    );
  }

  if (error || !ticket) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center px-4">
        <div className="bg-white rounded-3xl p-8 max-w-md text-center shadow-card border border-gray-100">
          <AlertTriangle className="h-10 w-10 text-amber-500 mx-auto mb-3" />
          <h1 className="font-heading text-xl font-bold text-charcoal">Ticket Unavailable</h1>
          <p className="mt-2 text-sm text-gray-600">{error || "Could not locate this ticket."}</p>
          <Link
            to="/appointment"
            className="mt-6 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-primary text-white text-xs font-semibold"
          >
            Book New Appointment
          </Link>
        </div>
      </div>
    );
  }

  const isConfirmed = ticket.status === "confirmed";
  const statusStyles: Record<string, string> = {
    confirmed: "bg-emerald-100 text-emerald-800 border-emerald-300",
    pending: "bg-amber-100 text-amber-800 border-amber-300",
    cancelled: "bg-red-100 text-red-800 border-red-300",
    completed: "bg-blue-100 text-blue-800 border-blue-300",
    no_show: "bg-gray-200 text-gray-700 border-gray-300",
  };

  const whatsappShareUrl = `https://wa.me/${CLINIC_WHATSAPP_NUMBER}?text=${encodeURIComponent(
    `Hello ${CLINIC_NAME}, my digital appointment token is *${ticket.appointmentCode}* (${ticket.patientName}, ${ticket.appointmentDate} at ${ticket.startLabel} – ${ticket.endLabel}, ${ticket.consultationMode.toUpperCase()}). Please confirm.`
  )}`;

  return (
    <div className="bg-soft-gray py-12 px-4 min-h-[calc(100vh-5rem)]">
      <div className="max-w-xl mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-6 print:hidden">
          <Link
            to="/appointment"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-gray-600 hover:text-primary"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to Booking
          </Link>
          <div className="flex gap-2">
            <a
              href={whatsappShareUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700"
            >
              <MessageCircle className="h-3.5 w-3.5" />
              Send to WhatsApp
            </a>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-full bg-charcoal text-white text-xs font-semibold hover:bg-black"
            >
              <Printer className="h-3.5 w-3.5" />
              Print / Save PDF
            </button>
          </div>
        </div>

        {/* Ticket Card */}
        <article className="bg-white rounded-3xl overflow-hidden shadow-card border border-gray-200 print:shadow-none">
          <div className="bg-gradient-to-r from-primary to-primary-light px-6 py-6 text-white text-center">
            <p className="text-[11px] font-bold uppercase tracking-[0.2em] opacity-90">
              {ticket.clinicDisplayTitle || CLINIC_DISPLAY_TITLE}
            </p>
            <h1 className="font-heading text-2xl font-bold mt-1">
              {isConfirmed ? "Appointment Token" : `Appointment Status: ${ticket.status.toUpperCase()}`}
            </h1>
            <p className="text-xs opacity-90 mt-1">{ticket.clinicName}</p>
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-dashed border-gray-200">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-gray-400">
                  Digital Token / Appointment ID
                </p>
                <p className="font-mono text-lg font-bold text-charcoal">
                  {ticket.appointmentCode}
                </p>
              </div>
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold uppercase border ${
                  statusStyles[ticket.status] || statusStyles.pending
                }`}
              >
                {isConfirmed && <CheckCircle2 className="h-3.5 w-3.5" />}
                {ticket.status}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
              <div>
                <p className="text-[11px] uppercase text-gray-400 font-semibold">Patient Name</p>
                <p className="font-semibold text-charcoal">{ticket.patientName}</p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-400 font-semibold">Consultation Mode</p>
                <p className="font-semibold text-charcoal capitalize inline-flex items-center gap-1.5">
                  {ticket.consultationMode === "online" ? (
                    <Video className="h-4 w-4 text-primary" />
                  ) : (
                    <MapPin className="h-4 w-4 text-primary" />
                  )}
                  {ticket.consultationMode}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-400 font-semibold">Appointment Date</p>
                <p className="font-semibold text-charcoal inline-flex items-center gap-1.5">
                  <CalendarDays className="h-4 w-4 text-primary" />
                  {ticket.appointmentDate}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase text-gray-400 font-semibold">Time ({ticket.timezone})</p>
                <p className="font-semibold text-charcoal inline-flex items-center gap-1.5">
                  <Clock className="h-4 w-4 text-primary" />
                  {ticket.startLabel} – {ticket.endLabel}
                </p>
              </div>
            </div>

            {ticket.googleMeetLink && (
              <div className="p-4 rounded-2xl bg-blue-50 border border-blue-200 text-xs">
                <p className="font-bold text-blue-900">Google Meet Link</p>
                <a
                  href={ticket.googleMeetLink}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-700 underline break-all"
                >
                  {ticket.googleMeetLink}
                </a>
              </div>
            )}

            <div className="pt-4 border-t border-dashed border-gray-200 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="text-xs text-gray-600 space-y-1">
                <p className="font-bold text-charcoal">{ticket.clinicName}</p>
                <p>{ticket.clinicAddress}</p>
                <p>Phone: {ticket.clinicPhone}</p>
                <p className="font-mono text-[11px] text-gray-500 pt-1">
                  Ref: {ticket.verificationRef}
                </p>
              </div>
              <div className="flex flex-col items-center">
                <VerificationMatrix code={ticket.verificationRef} />
                <span className="text-[10px] text-gray-400 mt-1">Clinic Verification Code</span>
              </div>
            </div>
          </div>
        </article>
      </div>
    </div>
  );
}
