import React, { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import {
  Star,
  CheckCircle2,
  AlertTriangle,
  ExternalLink,
  CalendarDays,
  MessageSquareHeart,
  MessageCircle,
} from "lucide-react";
import { clinicApi } from "../services/clinicApi";
import {
  CLINIC_NAME,
  CLINIC_WHATSAPP_NUMBER,
} from "../utils/localBookingStore";
import {
  getTestimonials,
  FEEDBACK_UPDATE_EVENT,
} from "../services/feedbackStore";

const RATING_LABELS: Record<number, string> = {
  1: "Poor",
  2: "Fair",
  3: "Good",
  4: "Very Good",
  5: "Excellent",
};

const SERVICE_OPTIONS = [
  "Laser Hair Removal",
  "Hydrafacial / Medi-facials",
  "PRP Hair Treatment",
  "Chemical Peel & Brightening",
  "Weight Loss & Slimming Programs",
  "PCOS & Hormonal Wellness",
  "Pain Management",
  "General Consultation",
];

export function ReviewPage() {
  const { token: routeToken } = useParams<{ token?: string }>();
  const navigate = useNavigate();

  const [manualToken, setManualToken] = useState("");
  const [verifying, setVerifying] = useState(Boolean(routeToken));
  const [tokenInfo, setTokenInfo] = useState<{
    valid: boolean;
    appointmentCode: string;
    appointmentDate: string;
    consultationMode: string;
    patientName: string;
    clinicName: string;
    googleReviewUrl: string | null;
  } | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  // Feedback form state — starts neutral (0) so user genuinely selects rating
  const [patientName, setPatientName] = useState("");
  const [serviceName, setServiceName] = useState("Hydrafacial / Medi-facials");
  const [rating, setRating] = useState<number>(0);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const [publicationConsent, setPublicationConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedMsg, setSubmittedMsg] = useState<string | null>(null);
  const [whatsappReviewUrl, setWhatsappReviewUrl] = useState<string | null>(null);
  const [googleReviewUrl, setGoogleReviewUrl] = useState<string | null>(null);

  // Public approved reviews (from API + fallback to curated CMS testimonials)
  const [publicReviews, setPublicReviews] = useState<
    Array<{
      review_code: string;
      patient_name: string;
      rating: number;
      written_feedback: string;
      created_at: string;
      consultation_mode: string;
    }>
  >([]);

  useEffect(() => {
    const loadFallbackTestimonials = () => {
      const curated = getTestimonials(true).map((t) => ({
        review_code: t.id,
        patient_name: t.client_name,
        rating: t.rating,
        written_feedback: t.review_text,
        created_at: t.created_at,
        consultation_mode: t.service_availed || "Verified Patient",
      }));
      setPublicReviews(curated);
    };

    clinicApi
      .getPublicReviews()
      .then((res) => {
        if (res.googleReviewUrl) setGoogleReviewUrl(res.googleReviewUrl);
        if (res.reviews && res.reviews.length > 0) {
          setPublicReviews(res.reviews);
        } else {
          loadFallbackTestimonials();
        }
      })
      .catch(() => loadFallbackTestimonials());

    window.addEventListener(FEEDBACK_UPDATE_EVENT, loadFallbackTestimonials);
    return () => window.removeEventListener(FEEDBACK_UPDATE_EVENT, loadFallbackTestimonials);
  }, []);

  useEffect(() => {
    if (!routeToken) {
      setTokenInfo(null);
      setTokenError(null);
      setVerifying(false);
      return;
    }
    setVerifying(true);
    setTokenError(null);
    clinicApi
      .verifyReviewToken(routeToken)
      .then((res) => {
        setTokenInfo(res);
        if (res.googleReviewUrl) setGoogleReviewUrl(res.googleReviewUrl);
      })
      .catch((err: Error) => {
        setTokenError(err.message || "This review link is invalid or unavailable.");
        setTokenInfo(null);
      })
      .finally(() => setVerifying(false));
  }, [routeToken]);

  const handleOpenManualToken = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = manualToken.trim();
    if (!cleaned) return;
    navigate(`/review/${encodeURIComponent(cleaned)}`);
  };

  // Token-based post-consultation submission (backend verified)
  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!routeToken) return;
    setSubmitError(null);

    if (rating < 1 || rating > 5) {
      setSubmitError("Please select a star rating from 1 to 5.");
      return;
    }
    if (feedback.trim().length < 5) {
      setSubmitError("Please tell us about your experience (at least 5 characters).");
      return;
    }

    setSubmitting(true);
    try {
      const resp = await clinicApi.submitReview({
        token: routeToken,
        rating,
        feedback: feedback.trim(),
        publicationConsent,
      });
      setSubmittedMsg(resp.message);
      if (resp.googleReviewUrl) setGoogleReviewUrl(resp.googleReviewUrl);
    } catch (err: any) {
      setSubmitError(err.message || "Could not submit your feedback. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  // Direct public /review submission (works seamlessly on Vercel with WhatsApp handoff!)
  const handleDirectSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (patientName.trim().length < 2) {
      setSubmitError("Please enter your name.");
      return;
    }
    if (rating < 1 || rating > 5) {
      setSubmitError("Please select a star rating from 1 to 5.");
      return;
    }
    if (feedback.trim().length < 5) {
      setSubmitError("Please tell us about your experience (at least 5 characters).");
      return;
    }

    const payload =
      `*New Patient Review - ${CLINIC_NAME}*\n` +
      `*Name:* ${patientName.trim()}\n` +
      `*Rating:* ${rating} / 5 Stars (${RATING_LABELS[rating]})\n` +
      `*Service:* ${serviceName}\n` +
      `*Publication Consent:* ${publicationConsent ? "Yes" : "Private Only"}\n` +
      `*Feedback:* "${feedback.trim()}"`;

    const waUrl = `https://wa.me/${CLINIC_WHATSAPP_NUMBER}?text=${encodeURIComponent(payload)}`;
    setWhatsappReviewUrl(waUrl);
    setSubmittedMsg(
      `Thank you for sharing your experience with ${CLINIC_NAME}. Your feedback has been prepared for our clinic team on WhatsApp.`
    );
    window.open(waUrl, "_blank", "noopener,noreferrer");
  };

  const resetForm = () => {
    setPatientName("");
    setServiceName("Hydrafacial / Medi-facials");
    setRating(0);
    setFeedback("");
    setPublicationConsent(false);
    setSubmittedMsg(null);
    setSubmitError(null);
    setWhatsappReviewUrl(null);
  };

  const activeRating = hoverRating ?? rating;

  return (
    <div className="bg-soft-gray py-12 min-h-[calc(100vh-5rem)]">
      <div className="container-xl max-w-3xl space-y-12">
        {/* Main Review Card */}
        <section className="bg-white rounded-3xl p-6 md:p-10 shadow-card border border-gray-100">
          <div className="text-center mb-8">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-pink-50 text-primary text-xs font-semibold uppercase tracking-wider mb-3">
              <MessageSquareHeart className="h-3.5 w-3.5" />
              Share Your Experience
            </span>
            <h1 className="font-heading text-3xl md:text-4xl font-bold text-charcoal">
              How Was Your Experience With Us?
            </h1>
            <p className="mt-2 text-sm text-gray-600 max-w-lg mx-auto">
              We value your feedback. Please share your genuine experience with {CLINIC_NAME}.
            </p>
          </div>

          {verifying && (
            <p className="text-center text-sm text-gray-500 py-6">Verifying your consultation link...</p>
          )}

          {!verifying && submittedMsg && (
            <div className="text-center py-6 space-y-4">
              <div className="mx-auto w-14 h-14 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <h2 className="font-heading text-2xl font-bold text-charcoal">Thank You!</h2>
              <p className="text-sm text-gray-600 max-w-md mx-auto">{submittedMsg}</p>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                {whatsappReviewUrl && (
                  <a
                    href={whatsappReviewUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-md"
                  >
                    <MessageCircle className="h-4 w-4" />
                    Send Review on WhatsApp
                  </a>
                )}
                {googleReviewUrl && (
                  <a
                    href={googleReviewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full border border-primary text-primary text-xs font-semibold hover:bg-pink-50"
                  >
                    Leave a Google Review
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>

              <div className="flex items-center justify-center gap-4 pt-2">
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs font-semibold text-primary underline"
                >
                  Submit Another Review
                </button>
                <Link
                  to="/"
                  className="text-xs font-semibold text-gray-500 underline hover:text-primary"
                >
                  Return to Homepage
                </Link>
              </div>
            </div>
          )}

          {!verifying && !submittedMsg && routeToken && tokenError && (
            <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 text-sm flex items-start gap-3">
              <AlertTriangle className="h-5 w-5 flex-shrink-0 mt-0.5 text-amber-600" />
              <div>
                <p className="font-semibold">Unable to Open Review Token</p>
                <p className="mt-1 text-xs">{tokenError}</p>
                <Link
                  to="/review"
                  className="inline-block mt-3 text-xs font-semibold text-primary underline"
                >
                  Share feedback using the standard review form
                </Link>
              </div>
            </div>
          )}

          {/* Token-verified Form */}
          {!verifying && !submittedMsg && routeToken && tokenInfo && (
            <form onSubmit={handleTokenSubmit} className="space-y-6">
              <div className="rounded-2xl bg-soft-gray p-4 text-xs text-gray-700 flex flex-wrap justify-between gap-2">
                <span>
                  Patient: <strong className="text-charcoal">{tokenInfo.patientName}</strong>
                </span>
                <span className="inline-flex items-center gap-1">
                  <CalendarDays className="h-3.5 w-3.5 text-primary" />
                  {tokenInfo.appointmentDate} · {tokenInfo.appointmentCode}
                </span>
              </div>

              {submitError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
                  {submitError}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-2 text-center">
                  Your Rating <span className="text-primary">*</span>
                </label>
                <div className="flex items-center justify-center gap-2 py-2">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setRating(star)}
                      onMouseEnter={() => setHoverRating(star)}
                      onMouseLeave={() => setHoverRating(null)}
                      className="p-1 transition-transform hover:scale-125"
                      aria-label={`${star} Star - ${RATING_LABELS[star]}`}
                    >
                      <Star
                        className={`h-9 w-9 ${
                          star <= activeRating ? "text-gold fill-gold" : "text-gray-300"
                        }`}
                      />
                    </button>
                  ))}
                </div>
                <p className="text-center text-xs font-semibold text-gray-600 h-4">
                  {activeRating > 0
                    ? `${activeRating} ${activeRating === 1 ? "Star" : "Stars"} – ${RATING_LABELS[activeRating]}`
                    : "Select a rating from 1 to 5 stars"}
                </p>
              </div>

              <div>
                <label
                  htmlFor="writtenFeedback"
                  className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5"
                >
                  Tell us about your experience. <span className="text-primary">*</span>
                </label>
                <textarea
                  id="writtenFeedback"
                  rows={5}
                  value={feedback}
                  onChange={(e) => setFeedback(e.target.value)}
                  placeholder="Describe your consultation experience, service quality, communication, and overall satisfaction..."
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                />
              </div>

              <label className="flex items-start gap-2.5 text-xs text-gray-700 cursor-pointer bg-pink-50/40 p-3.5 rounded-xl border border-pink-100">
                <input
                  type="checkbox"
                  checked={publicationConsent}
                  onChange={(e) => setPublicationConsent(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                />
                <span>
                  I grant consent for the clinic to publish my review on the website after review. (Leave unchecked to keep your feedback private.)
                </span>
              </label>

              <button
                type="submit"
                disabled={submitting}
                className="w-full py-3.5 rounded-full bg-primary hover:bg-primary-light text-white text-sm font-semibold shadow-md disabled:opacity-60"
              >
                {submitting ? "Submitting Feedback..." : "Submit Feedback"}
              </button>
            </form>
          )}

          {/* Direct Public Review Form (Works immediately on Vercel & localhost!) */}
          {!verifying && !submittedMsg && !routeToken && (
            <div className="space-y-8">
              <form onSubmit={handleDirectSubmit} className="space-y-5">
                {submitError && (
                  <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs">
                    {submitError}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="reviewPatientName"
                      className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5"
                    >
                      Your Name <span className="text-primary">*</span>
                    </label>
                    <input
                      id="reviewPatientName"
                      type="text"
                      value={patientName}
                      onChange={(e) => setPatientName(e.target.value)}
                      placeholder="Enter your full name"
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="reviewService"
                      className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5"
                    >
                      Treatment / Service
                    </label>
                    <select
                      id="reviewService"
                      value={serviceName}
                      onChange={(e) => setServiceName(e.target.value)}
                      className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      {SERVICE_OPTIONS.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-2 text-center">
                    Your Rating <span className="text-primary">*</span>
                  </label>
                  <div className="flex items-center justify-center gap-2 py-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        onMouseEnter={() => setHoverRating(star)}
                        onMouseLeave={() => setHoverRating(null)}
                        className="p-1 transition-transform hover:scale-125"
                        aria-label={`${star} Star - ${RATING_LABELS[star]}`}
                      >
                        <Star
                          className={`h-9 w-9 ${
                            star <= activeRating ? "text-gold fill-gold" : "text-gray-300"
                          }`}
                        />
                      </button>
                    ))}
                  </div>
                  <p className="text-center text-xs font-semibold text-gray-600 h-4">
                    {activeRating > 0
                      ? `${activeRating} ${activeRating === 1 ? "Star" : "Stars"} – ${RATING_LABELS[activeRating]}`
                      : "Select a rating from 1 to 5 stars"}
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="directFeedback"
                    className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5"
                  >
                    Tell us about your experience. <span className="text-primary">*</span>
                  </label>
                  <textarea
                    id="directFeedback"
                    rows={4}
                    value={feedback}
                    onChange={(e) => setFeedback(e.target.value)}
                    placeholder="Share your honest experience with Dr. Suryawanshi & our team..."
                    className="w-full px-4 py-3 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary resize-y"
                  />
                </div>

                <label className="flex items-start gap-2.5 text-xs text-gray-700 cursor-pointer bg-pink-50/40 p-3.5 rounded-xl border border-pink-100">
                  <input
                    type="checkbox"
                    checked={publicationConsent}
                    onChange={(e) => setPublicationConsent(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
                  />
                  <span>
                    I grant consent for the clinic to feature my review on the website. (Leave unchecked to keep it private.)
                  </span>
                </label>

                <button
                  type="submit"
                  className="w-full py-3.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold shadow-md flex items-center justify-center gap-2 transition-all"
                >
                  <MessageCircle className="h-5 w-5" />
                  Submit Feedback via WhatsApp
                </button>
              </form>

              {/* Optional Token Lookup */}
              <div className="pt-6 border-t border-gray-100">
                <p className="text-xs font-semibold text-gray-500 mb-2">
                  Have a post-consultation verification token?
                </p>
                <form onSubmit={handleOpenManualToken} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={manualToken}
                    onChange={(e) => setManualToken(e.target.value)}
                    placeholder="Paste your review token"
                    className="flex-1 px-4 py-2.5 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                  <button
                    type="submit"
                    className="px-5 py-2.5 rounded-full border border-primary text-primary text-xs font-semibold hover:bg-pink-50"
                  >
                    Open Token Form
                  </button>
                </form>
              </div>
            </div>
          )}
        </section>

        {/* Patient Reviews Showcase */}
        {publicReviews.length > 0 && (
          <section className="space-y-4">
            <h2 className="font-heading text-2xl font-bold text-charcoal text-center">
              What Our Patients Say
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {publicReviews.map((rev) => (
                <article
                  key={rev.review_code}
                  className="bg-white rounded-2xl p-6 shadow-sm border border-gray-100"
                >
                  <div className="flex items-center gap-1 text-gold mb-2">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Star
                        key={i}
                        className={`h-4 w-4 ${
                          i < rev.rating ? "fill-gold text-gold" : "text-gray-200"
                        }`}
                      />
                    ))}
                  </div>
                  <p className="text-sm italic text-gray-700">&quot;{rev.written_feedback}&quot;</p>
                  <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between text-xs">
                    <span className="font-semibold text-charcoal">{rev.patient_name}</span>
                    <span className="text-gray-400 capitalize">
                      {rev.consultation_mode} · {new Date(rev.created_at).toLocaleDateString()}
                    </span>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
