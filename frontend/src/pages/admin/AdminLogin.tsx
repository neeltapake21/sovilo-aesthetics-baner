import React, { useState, useEffect } from "react";
import { useNavigate, Link } from "react-router-dom";
import { Lock, Mail, Eye, EyeOff, ShieldCheck, ArrowLeft, Sparkles } from "lucide-react";
import {
  clinicApi,
  getStaffToken,
  setStaffSession,
  StaffUser,
} from "../../services/clinicApi";

const LOCAL_ACCOUNTS: Array<{ email: string; password: string; user: StaffUser }> = [
  {
    email: "admin@sovilo.com",
    password: "Sovilo@2026",
    user: {
      id: "local-admin-1",
      staffCode: "STF-ADMIN-01",
      email: "admin@sovilo.com",
      fullName: "Clinic Administrator",
      role: "admin",
    },
  },
  {
    email: "reception@sovilo.com",
    password: "Reception@2026",
    user: {
      id: "local-recep-1",
      staffCode: "STF-RECEP-01",
      email: "reception@sovilo.com",
      fullName: "Front Desk Reception",
      role: "receptionist",
    },
  },
  {
    email: "doctor@sovilo.com",
    password: "Doctor@2026",
    user: {
      id: "local-doc-1",
      staffCode: "STF-DOC-01",
      email: "doctor@sovilo.com",
      fullName: "Dr. Suryawanshi",
      role: "doctor",
    },
  },
];

export function AdminLogin() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const token = getStaffToken();
    if (!token) return;
    if (token.startsWith("local_cms_")) {
      navigate("/admin/dashboard", { replace: true });
      return;
    }
    clinicApi
      .staffMe()
      .then(() => navigate("/admin/dashboard", { replace: true }))
      .catch(() => {
        // expired or backend unreachable, stay on login
      });
  }, [navigate]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const cleanEmail = email.trim().toLowerCase();

    try {
      const res = await clinicApi.staffLogin(cleanEmail, password);
      setStaffSession(res.token, res.user);
      navigate("/admin/dashboard");
    } catch (err: any) {
      // Real backend explicitly rejected invalid credentials
      if (err.status === 401 || err.status === 403 || err.status === 400) {
        setError(err.message || "Invalid staff email or password.");
        setLoading(false);
        return;
      }

      // Backend unreachable (e.g., Vercel static host / server stopped) -> fallback to local CMS session
      const matched = LOCAL_ACCOUNTS.find(
        (acc) => acc.email === cleanEmail && acc.password === password
      );
      if (matched) {
        setStaffSession(`local_cms_${Date.now()}`, matched.user);
        navigate("/admin/dashboard");
      } else {
        setError("Invalid staff email or password.");
      }
    } finally {
      setLoading(false);
    }
  };

  const handleFillDemo = () => {
    setEmail("admin@sovilo.com");
    setPassword("Sovilo@2026");
    setError(null);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-soft-gray via-white to-pink-50/40 flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-xs font-semibold text-gray-500 hover:text-primary transition-colors mb-6"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to Clinic Website
        </Link>

        <div className="bg-white rounded-3xl p-8 sm:p-10 shadow-card border border-gray-100">
          <div className="text-center mb-8">
            <div className="mx-auto w-14 h-14 rounded-2xl bg-primary/10 flex items-center justify-center text-primary mb-4 shadow-inner">
              <ShieldCheck className="h-7 w-7" />
            </div>
            <h1 className="font-heading text-2xl sm:text-3xl font-bold text-charcoal tracking-tight">
              Clinic Staff &amp; Admin Portal
            </h1>
            <p className="mt-2 text-xs text-gray-500">
              Sign in to manage appointments, patients, schedule, notifications, reviews &amp; CMS media
            </p>
          </div>

          {error && (
            <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-red-600 text-xs flex items-start gap-2">
              <span className="font-bold">Error:</span>
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                Staff Email / ID
              </label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@sovilo.com"
                  className="w-full pl-10 pr-4 py-3 rounded-xl border border-gray-200 bg-soft-gray text-sm text-charcoal focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wider text-charcoal mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••••••"
                  className="w-full pl-10 pr-11 py-3 rounded-xl border border-gray-200 bg-soft-gray text-sm text-charcoal focus:bg-white focus:outline-none focus:ring-2 focus:ring-primary focus:border-transparent transition-all"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-gray-400 hover:text-charcoal"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 rounded-full bg-primary hover:bg-primary-light text-white text-sm font-semibold shadow-md hover:shadow-lg transition-all disabled:opacity-70 flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <div className="h-4 w-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
                  <span>Authenticating...</span>
                </>
              ) : (
                <span>Log In to Dashboard</span>
              )}
            </button>
          </form>

          <div className="mt-8 pt-6 border-t border-gray-100 text-center">
            <div className="bg-pink-50/60 rounded-2xl p-4 border border-pink-100/80">
              <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-primary mb-2">
                <Sparkles className="h-3.5 w-3.5" />
                Bootstrap Accounts (Change in Production `.env`)
              </div>
              <p className="text-[11px] text-gray-600 font-mono leading-relaxed">
                Admin: <span className="font-semibold text-charcoal">admin@sovilo.com</span> / Sovilo@2026
                <br />
                Reception: <span className="font-semibold text-charcoal">reception@sovilo.com</span> / Reception@2026
                <br />
                Doctor: <span className="font-semibold text-charcoal">doctor@sovilo.com</span> / Doctor@2026
              </p>
              <button
                type="button"
                onClick={handleFillDemo}
                className="mt-3 text-[11px] font-semibold text-primary underline hover:text-primary-light"
              >
                Auto-fill Admin Credentials
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
