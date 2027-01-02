import React, { useState, useEffect, useCallback } from "react";
import { useNavigate, Link } from "react-router-dom";
import {
  Video,
  Star,
  Plus,
  Trash2,
  Edit2,
  ExternalLink,
  LogOut,
  CheckCircle,
  Eye,
  RefreshCw,
  Film,
  MessageSquare,
  Instagram,
  Youtube,
  AlertCircle,
  Activity,
  Users,
  CalendarDays,
  Clock,
  Bell,
  FileSpreadsheet,
} from "lucide-react";
import { VideoReview, CustomerTestimonial, PlatformType } from "../../types/feedback";
import {
  getVideoReviews,
  addVideoReview,
  toggleVideoReview,
  deleteVideoReview,
  getTestimonials,
  addTestimonial,
  updateTestimonial,
  deleteTestimonial,
  toggleTestimonialFeatured,
  resetToDefaults,
  FEEDBACK_UPDATE_EVENT,
} from "../../services/feedbackStore";
import {
  clinicApi,
  clearStaffSession,
  getStaffToken,
  getStoredStaffUser,
  StaffUser,
} from "../../services/clinicApi";
import { parseMediaUrl, detectPlatform } from "../../utils/mediaParser";
import { ClinicOperationsPanel, ClinicTab } from "./ClinicOperationsPanel";

type DashboardTab = ClinicTab | "reels" | "testimonials";

export function AdminDashboard() {
  const navigate = useNavigate();
  const [staff, setStaff] = useState<StaffUser | null>(getStoredStaffUser());
  const [authChecking, setAuthChecking] = useState(true);
  const [isLocalMode, setIsLocalMode] = useState(false);

  const [activeTab, setActiveTab] = useState<DashboardTab>("overview");

  useEffect(() => {
    const token = getStaffToken();
    if (!token) {
      navigate("/admin/login", { replace: true });
      return;
    }
    if (token.startsWith("local_cms_")) {
      const stored = getStoredStaffUser();
      if (!stored) {
        clearStaffSession();
        navigate("/admin/login", { replace: true });
        return;
      }
      setStaff(stored);
      setIsLocalMode(true);
      setActiveTab("reels");
      setAuthChecking(false);
      return;
    }
    clinicApi
      .staffMe()
      .then((res) => {
        setStaff(res.user);
      })
      .catch(() => {
        clearStaffSession();
        navigate("/admin/login", { replace: true });
      })
      .finally(() => setAuthChecking(false));
  }, [navigate]);
  const [reels, setReels] = useState<VideoReview[]>([]);
  const [testimonials, setTestimonials] = useState<CustomerTestimonial[]>([]);
  const [notification, setNotification] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // CMS Form State: Reels
  const [reelTitle, setReelTitle] = useState("");
  const [reelUrl, setReelUrl] = useState("");
  const [reelPlatform, setReelPlatform] = useState<PlatformType>("instagram");
  const [reelPreview, setReelPreview] = useState<string | null>(null);

  // CMS Form State: Testimonials
  const [editingTestimonialId, setEditingTestimonialId] = useState<string | null>(null);
  const [clientName, setClientName] = useState("");
  const [serviceAvailed, setServiceAvailed] = useState("");
  const [rating, setRating] = useState(5);
  const [reviewText, setReviewText] = useState("");
  const [isFeatured, setIsFeatured] = useState(true);

  const reloadData = () => {
    setReels(getVideoReviews(false));
    setTestimonials(getTestimonials(false));
  };

  useEffect(() => {
    reloadData();
    const handleUpdate = () => reloadData();
    window.addEventListener(FEEDBACK_UPDATE_EVENT, handleUpdate);
    return () => window.removeEventListener(FEEDBACK_UPDATE_EVENT, handleUpdate);
  }, []);

  const showToast = useCallback((text: string, type: "success" | "error" = "success") => {
    setNotification({ text, type });
    setTimeout(() => setNotification(null), 4000);
  }, []);

  const handleLogout = async () => {
    try {
      await clinicApi.staffLogout();
    } catch {
      // always clear local session
    }
    clearStaffSession();
    navigate("/admin/login");
  };

  const handleReelUrlChange = (url: string) => {
    setReelUrl(url);
    if (url.trim()) {
      const detected = detectPlatform(url);
      setReelPlatform(detected);
      const parsed = parseMediaUrl(url, detected);
      setReelPreview(parsed.isValid ? parsed.embedUrl : null);
    } else {
      setReelPreview(null);
    }
  };

  const handleAddReel = (e: React.FormEvent) => {
    e.preventDefault();
    if (!reelTitle.trim() || !reelUrl.trim()) {
      showToast("Please fill in both video title and URL.", "error");
      return;
    }
    const parsed = parseMediaUrl(reelUrl, reelPlatform);
    if (!parsed.isValid) {
      showToast("Could not recognize video URL. Use a valid YouTube Shorts or Instagram Reel link.", "error");
      return;
    }
    addVideoReview({
      title: reelTitle.trim(),
      platform: parsed.platform,
      media_url: reelUrl.trim(),
      is_active: true,
    });
    setReelTitle("");
    setReelUrl("");
    setReelPreview(null);
    showToast("New Video Reel added successfully!");
  };

  const handleSaveTestimonial = (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientName.trim() || !reviewText.trim()) {
      showToast("Please provide client name and review text.", "error");
      return;
    }
    if (editingTestimonialId) {
      updateTestimonial(editingTestimonialId, {
        client_name: clientName.trim(),
        service_availed: serviceAvailed.trim() || undefined,
        rating,
        review_text: reviewText.trim(),
        is_featured: isFeatured,
      });
      setEditingTestimonialId(null);
      showToast("Testimonial updated successfully!");
    } else {
      addTestimonial({
        client_name: clientName.trim(),
        service_availed: serviceAvailed.trim() || undefined,
        rating,
        review_text: reviewText.trim(),
        is_featured: isFeatured,
      });
      showToast("New Testimonial added to showcase!");
    }
    setClientName("");
    setServiceAvailed("");
    setRating(5);
    setReviewText("");
    setIsFeatured(true);
  };

  const handleStartEditTestimonial = (item: CustomerTestimonial) => {
    setEditingTestimonialId(item.id);
    setClientName(item.client_name);
    setServiceAvailed(item.service_availed || "");
    setRating(item.rating);
    setReviewText(item.review_text);
    setIsFeatured(item.is_featured);
    window.scrollTo({ top: 200, behavior: "smooth" });
  };

  const handleCancelEdit = () => {
    setEditingTestimonialId(null);
    setClientName("");
    setServiceAvailed("");
    setRating(5);
    setReviewText("");
    setIsFeatured(true);
  };

  const handleResetData = () => {
    if (window.confirm("Reset all CMS reels and sample testimonials to default data?")) {
      resetToDefaults();
      showToast("CMS store reset to initial defaults!");
    }
  };

  if (authChecking || !staff) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F8F9FA] text-sm text-gray-500">
        Verifying clinic staff session...
      </div>
    );
  }

  const tabs: Array<{ id: DashboardTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "appointments", label: "Appointments", icon: CalendarDays },
    { id: "patients", label: "Patients", icon: Users },
    { id: "schedule", label: "Schedule", icon: Clock },
    { id: "notifications", label: "Notifications", icon: Bell },
    { id: "reviews_sheets", label: "Reviews & Sheets", icon: FileSpreadsheet },
    { id: "reels", label: `CMS Reels (${reels.length})`, icon: Video },
    { id: "testimonials", label: `CMS Testimonials (${testimonials.length})`, icon: Star },
  ];

  const isClinicTab = ["overview", "patients", "appointments", "schedule", "notifications", "reviews_sheets"].includes(
    activeTab
  );

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-charcoal pb-20">
      <header className="sticky top-0 z-30 bg-white border-b border-gray-200 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <Link to="/" className="flex flex-col">
            <span className="font-heading italic text-xl font-bold tracking-tight text-primary">
              Holistic Health and Sovilo&apos;s Aesthetics Baner
            </span>
            <span className="text-[10px] font-semibold text-gray-400 uppercase tracking-widest">
              Clinic Operations &amp; CMS Portal
            </span>
          </Link>

          <div className="flex items-center gap-3">
            <Link
              to="/appointment"
              target="_blank"
              rel="noreferrer"
              className="hidden sm:inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-gray-200 text-xs font-semibold text-gray-700 hover:text-primary hover:border-primary transition-all"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Booking Page
            </Link>

            <div className="h-4 w-px bg-gray-200 hidden sm:block" />

            <div className="text-right hidden md:block">
              <div className="text-xs font-semibold text-charcoal">{staff.fullName}</div>
              <div className="text-[10px] text-primary font-bold uppercase tracking-wider">
                {staff.role} · {staff.email}
              </div>
            </div>

            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gray-100 hover:bg-red-50 text-gray-600 hover:text-red-600 text-xs font-semibold transition-colors"
            >
              <LogOut className="h-3.5 w-3.5" />
              Logout
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6">
        {isLocalMode && (
          <div className="mb-5 p-3.5 rounded-2xl bg-pink-50/70 border border-pink-200 text-xs text-charcoal flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-primary flex-shrink-0" />
            <span>
              Signed in via <strong>Local CMS Mode</strong> — <strong>CMS Reels</strong> and <strong>CMS Testimonials</strong> are fully working right now. Connect your live backend / Supabase env vars to enable server-side database tabs.
            </span>
          </div>
        )}
        {notification && (
          <div
            className={`mb-6 p-4 rounded-2xl flex items-center justify-between border shadow-sm ${
              notification.type === "success"
                ? "bg-green-50 border-green-200 text-green-800"
                : "bg-red-50 border-red-200 text-red-800"
            }`}
          >
            <div className="flex items-center gap-2 text-sm font-medium">
              {notification.type === "success" ? (
                <CheckCircle className="h-5 w-5 text-green-600" />
              ) : (
                <AlertCircle className="h-5 w-5 text-red-600" />
              )}
              <span>{notification.text}</span>
            </div>
            <button
              onClick={() => setNotification(null)}
              className="text-xs font-bold opacity-60 hover:opacity-100 px-2"
            >
              ✕
            </button>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-200 pb-4 mb-6">
          <div className="flex flex-wrap gap-2">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold transition-all ${
                    isActive
                      ? "bg-primary text-white shadow-md"
                      : "bg-white text-gray-600 border border-gray-200 hover:bg-gray-50"
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {!isClinicTab && (
            <button
              onClick={handleResetData}
              className="inline-flex items-center gap-1.5 text-xs text-gray-500 hover:text-charcoal px-3 py-1.5 rounded-lg border border-dashed border-gray-300"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Restore Sample Data
            </button>
          )}
        </div>

        {/* Clinic Backend Operations Tabs */}
        {isClinicTab && (
          <ClinicOperationsPanel
            activeTab={activeTab as ClinicTab}
            staff={staff}
            onToast={showToast}
          />
        )}

        {/* Existing CMS TAB: MANAGE REELS */}
        {activeTab === "reels" && (
          <div className="space-y-8">
            <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-200 shadow-sm">
              <div className="flex items-center gap-2 mb-6">
                <div className="p-2 rounded-xl bg-pink-50 text-primary">
                  <Plus className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-heading text-xl font-bold text-charcoal">Add Video Review Reel</h2>
                  <p className="text-xs text-gray-500">
                    Supports Instagram Reels (`instagram.com/reel/...`) and YouTube Shorts (`youtube.com/shorts/...`)
                  </p>
                </div>
              </div>

              <form onSubmit={handleAddReel} className="space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                      Video Caption / Title <span className="text-primary">*</span>
                    </label>
                    <input
                      type="text"
                      required
                      value={reelTitle}
                      onChange={(e) => setReelTitle(e.target.value)}
                      placeholder="e.g. Laser Hair Removal - 3 Session Results"
                      className="w-full px-4 py-2.5 rounded-xl border border-gray-200 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                      Platform
                    </label>
                    <div className="flex gap-3">
                      <button
                        type="button"
                        onClick={() => setReelPlatform("instagram")}
                        className={`flex-1 py-2.5 px-4 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 ${
                          reelPlatform === "instagram"
                            ? "border-pink-500 bg-pink-50 text-pink-700"
                            : "border-gray-200 bg-gray-50 text-gray-600"
                        }`}
                      >
                        <Instagram className="h-4 w-4 text-pink-600" /> Instagram Reel
                      </button>
                      <button
                        type="button"
                        onClick={() => setReelPlatform("youtube")}
                        className={`flex-1 py-2.5 px-4 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 ${
                          reelPlatform === "youtube"
                            ? "border-red-500 bg-red-50 text-red-700"
                            : "border-gray-200 bg-gray-50 text-gray-600"
                        }`}
                      >
                        <Youtube className="h-4 w-4 text-red-600" /> YouTube Shorts
                      </button>
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                    Reel / Short URL <span className="text-primary">*</span>
                  </label>
                  <input
                    type="url"
                    required
                    value={reelUrl}
                    onChange={(e) => handleReelUrlChange(e.target.value)}
                    placeholder="https://www.instagram.com/reel/... or https://www.youtube.com/shorts/..."
                    className="w-full px-4 py-2.5 rounded-xl border border-gray-200 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>

                {reelPreview && (
                  <div className="p-4 rounded-2xl bg-gray-50 border border-gray-200">
                    <p className="text-xs font-semibold text-gray-500 mb-2 flex items-center gap-1.5">
                      <Eye className="h-3.5 w-3.5 text-primary" /> Live Embed Preview:
                    </p>
                    <div className="w-48 aspect-[9/16] rounded-xl overflow-hidden bg-black mx-auto shadow-md">
                      <iframe src={reelPreview} title="Reel Preview" className="w-full h-full border-0" allowFullScreen />
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-primary hover:bg-primary-light text-white text-sm font-semibold shadow-md"
                  >
                    <Plus className="h-4 w-4" /> Add Reel to Showcase
                  </button>
                </div>
              </form>
            </div>

            <div>
              <h3 className="font-heading text-lg font-bold text-charcoal mb-4">
                Current Video Reels ({reels.length})
              </h3>
              {reels.length === 0 ? (
                <div className="bg-white rounded-3xl p-12 text-center border border-gray-200">
                  <Film className="h-10 w-10 text-gray-300 mx-auto mb-3" />
                  <p className="text-sm font-semibold text-gray-600">No video reels added yet.</p>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                  {reels.map((reel) => {
                    const parsed = parseMediaUrl(reel.media_url, reel.platform);
                    return (
                      <div
                        key={reel.id}
                        className={`bg-white rounded-3xl overflow-hidden border flex flex-col shadow-sm ${
                          reel.is_active ? "border-gray-200" : "border-gray-200 opacity-60"
                        }`}
                      >
                        <div className="relative aspect-[9/16] bg-black w-full overflow-hidden">
                          <iframe src={parsed.embedUrl} title={reel.title} className="w-full h-full border-0" loading="lazy" allowFullScreen />
                        </div>
                        <div className="p-4 flex-1 flex flex-col justify-between">
                          <h4 className="font-semibold text-sm text-charcoal line-clamp-2">{reel.title}</h4>
                          <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between">
                            <button
                              onClick={() => toggleVideoReview(reel.id)}
                              className="text-xs font-semibold px-3 py-1.5 rounded-xl border border-gray-200 hover:bg-gray-50"
                            >
                              {reel.is_active ? "Hide Reel" : "Show Reel"}
                            </button>
                            <button
                              onClick={() => {
                                if (window.confirm(`Delete reel "${reel.title}"?`)) {
                                  deleteVideoReview(reel.id);
                                  showToast("Reel deleted.");
                                }
                              }}
                              className="p-2 rounded-xl text-gray-400 hover:text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Existing CMS TAB: MANAGE TESTIMONIALS */}
        {activeTab === "testimonials" && (
          <div className="space-y-8">
            <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-200 shadow-sm">
              <div className="flex items-center justify-between mb-6">
                <h2 className="font-heading text-xl font-bold text-charcoal">
                  {editingTestimonialId ? "Edit CMS Testimonial" : "Add CMS Testimonial"}
                </h2>
                {editingTestimonialId && (
                  <button onClick={handleCancelEdit} className="text-xs text-gray-500 border border-gray-200 px-3 py-1.5 rounded-lg">
                    Cancel Edit
                  </button>
                )}
              </div>

              <form onSubmit={handleSaveTestimonial} className="space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                  <input
                    type="text"
                    required
                    value={clientName}
                    onChange={(e) => setClientName(e.target.value)}
                    placeholder="Client Name *"
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm"
                  />
                  <input
                    type="text"
                    value={serviceAvailed}
                    onChange={(e) => setServiceAvailed(e.target.value)}
                    placeholder="Treatment / Service"
                    className="px-4 py-2.5 rounded-xl border border-gray-200 text-sm"
                  />
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button key={star} type="button" onClick={() => setRating(star)}>
                        <Star className={`h-6 w-6 ${star <= rating ? "text-amber-400 fill-amber-400" : "text-gray-200"}`} />
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={3}
                  required
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  placeholder="Review text *"
                  className="w-full px-4 py-3 rounded-xl border border-gray-200 text-sm"
                />
                <div className="flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-xs font-semibold">
                    <input
                      type="checkbox"
                      checked={isFeatured}
                      onChange={(e) => setIsFeatured(e.target.checked)}
                    />
                    Feature on Homepage
                  </label>
                  <button
                    type="submit"
                    className="px-6 py-2.5 rounded-full bg-primary text-white text-sm font-semibold shadow-md"
                  >
                    {editingTestimonialId ? "Save Changes" : "Add Testimonial"}
                  </button>
                </div>
              </form>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {testimonials.map((item) => (
                <div key={item.id} className="bg-white rounded-3xl p-6 border border-gray-200 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-amber-400">{"★".repeat(item.rating)}</span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-pink-50 text-primary">
                        {item.is_featured ? "Featured" : "Hidden"}
                      </span>
                    </div>
                    <p className="text-sm italic text-gray-700">&quot;{item.review_text}&quot;</p>
                  </div>
                  <div className="mt-4 pt-3 border-t border-gray-100 flex items-center justify-between text-xs">
                    <span className="font-bold">{item.client_name}</span>
                    <div className="flex gap-1">
                      <button onClick={() => toggleTestimonialFeatured(item.id)} className="px-2 py-1 border rounded">
                        Toggle
                      </button>
                      <button onClick={() => handleStartEditTestimonial(item)} className="p-1 text-gray-400 hover:text-primary">
                        <Edit2 className="h-4 w-4" />
                      </button>
                      <button
                        onClick={() => {
                          if (window.confirm(`Delete review from "${item.client_name}"?`)) {
                            deleteTestimonial(item.id);
                            showToast("Review deleted.");
                          }
                        }}
                        className="p-1 text-gray-400 hover:text-red-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
              {testimonials.length === 0 && (
                <div className="bg-white rounded-3xl p-12 text-center border border-gray-200 col-span-full">
                  <MessageSquare className="h-10 w-10 text-gray-300 mx-auto mb-3" />
                  <p className="text-sm text-gray-500">No CMS testimonials found.</p>
                </div>
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
