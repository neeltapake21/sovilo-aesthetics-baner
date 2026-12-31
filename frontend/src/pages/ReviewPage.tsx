import React, { useEffect, useState } from "react";
import { useNavigate, useParams, Link } from "react-router-dom";
import { Star, CheckCircle2, AlertTriangle, ExternalLink, CalendarDays, MessageSquareHeart } from "lucide-react";
import { clinicApi } from "../services/clinicApi";

const RATING_LABELS: Record<number, string> = {
  1: "Poor",
  2: "Fair",
  3: "Good",
  4: "Very Good",
  5: "Excellent",
};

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
  const [rating, setRating] = useState<number>(0);
  const [hoverRating, setHoverRating] = useState<number | null>(null);
  const [feedback, setFeedback] = useState("");
  const [publicationConsent, setPublicationConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedMsg, setSubmittedMsg] = useState<string | null>(null);
  const [googleReviewUrl, setGoogleReviewUrl] = useState<string | null>(null);

  // Public approved reviews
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
    clinicApi
      .getPublicReviews()
      .then((res) => {
        setPublicReviews(res.reviews || []);
        if (res.googleReviewUrl) setGoogleReviewUrl(res.googleReviewUrl);
      })
      .catch(() => {});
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

  const handleSubmit = async (e: React.FormEvent) => {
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
              We value your feedback. Please share your genuine experience with our clinic.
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
              <h2 className="font-heading text-2xl font-bold text-charcoal">Feedback Received</h2>
              <p className="text-sm text-gray-600 max-w-md mx-auto">{submittedMsg}</p>
              {googleReviewUrl && (
                <a
                  href={googleReviewUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full border border-primary text-primary text-xs font-semibold hover:bg-pink-50"
                >
                  Optional: Leave a Public Google Review
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
              <div>
                <Link
                  to="/"
                  className="inline-block mt-2 text-xs font-semibold text-gray-500 underline hover:text-primary"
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
                <p className="font-semibold">Unable to Open Review Form</p>
                <p className="mt-1 text-xs">{tokenError}</p>
                <Link
                  to="/review"
                  className="inline-block mt-3 text-xs font-semibold text-primary underline"
                >
                  Enter a different review token
                </Link>
              </div>
            </div>
          )}

          {!verifying && !submittedMsg && routeToken && tokenInfo && (
            <form onSubmit={handleSubmit} className="space-y-6">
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
                          star <= activeRating
                            ? "text-gold fill-gold"
                            : "text-gray-300"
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
                  I grant consent for the clinic to publish my review on the website after review. (Leave unchecked to keep your feedback strictly private.)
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

          {!verifying && !routeToken && (
            <div className="space-y-6">
              <div className="rounded-2xl bg-pink-50/50 border border-pink-100 p-5 text-sm text-gray-700">
                <p className="font-semibold text-charcoal mb-1">Verified Post-Consultation Reviews</p>
                <p className="text-xs leading-relaxed">
                  To ensure authentic patient feedback and prevent spam, review invitations with a unique secure link are sent automatically after a consultation is marked completed by our clinic team.
                </p>
              </div>

              <form onSubmit={handleOpenManualToken} className="flex flex-col sm:flex-row gap-3">
                <input
                  type="text"
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="Have a review token? Paste it here"
                  className="flex-1 px-4 py-3 rounded-xl border border-gray-200 bg-soft-gray focus:bg-white text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <button
                  type="submit"
                  className="px-6 py-3 rounded-full bg-primary hover:bg-primary-light text-white text-sm font-semibold shadow-sm"
                >
                  Open Review Form
                </button>
              </form>

              {googleReviewUrl && (
                <div className="text-center pt-2">
                  <a
                    href={googleReviewUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
                  >
                    Visit our official Google Review page
                    <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Approved Public Reviews */}
        {publicReviews.length > 0 && (
          <section className="space-y-4">
            <h2 className="font-heading text-2xl font-bold text-charcoal text-center">
              Verified Patient Feedback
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
