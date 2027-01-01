import { Link, NavLink } from "react-router-dom";
import { CalendarDays, Menu, Phone, Sparkles, X } from "lucide-react";
import { useState } from "react";

const navItems = [
  { to: "/", label: "Home" },
  { to: "/services", label: "Services" },
  { to: "/about", label: "About Us" },
  { to: "/review", label: "Reviews" },
  { to: "/contact", label: "Contact" },
];

export function Header() {
  const [open, setOpen] = useState(false);

  return (
    <header className="fixed inset-x-0 top-0 z-40 border-b border-pink-100/80 bg-white/90 backdrop-blur-md shadow-[0_2px_20px_rgba(233,30,140,0.06)]">
      <div className="mx-auto flex h-20 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        {/* Brand Lockup — Pink + Deep Plum & Warm Gold Accent */}
        <Link to="/" className="group flex shrink-0 items-center gap-3">
          <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[#E91E8C] via-[#C0267C] to-[#5B21B6] text-white shadow-md shadow-pink-500/25 ring-2 ring-pink-100 transition-transform duration-300 group-hover:scale-105">
            <span className="font-heading text-lg font-bold italic leading-none">S</span>
            <Sparkles className="absolute -right-1 -top-1 h-3.5 w-3.5 fill-amber-400 text-amber-400 drop-shadow-sm" />
          </div>

          <div className="flex flex-col leading-none">
            <span className="text-[9px] font-semibold uppercase tracking-[0.24em] text-purple-900/60 whitespace-nowrap">
              Holistic Health &amp;
            </span>
            <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap">
              <span className="font-heading text-xl font-bold tracking-tight bg-gradient-to-r from-[#E91E8C] via-[#C0267C] to-[#5B21B6] bg-clip-text text-transparent">
                Sovilo&apos;s Aesthetics
              </span>
              <span className="hidden sm:inline-flex items-center rounded-full border border-purple-200/80 bg-gradient-to-r from-pink-50 to-purple-50 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.14em] text-[#6D28D9]">
                Baner
              </span>
            </div>
            <span className="mt-0.5 text-[10px] font-medium tracking-[0.04em] text-gray-400 whitespace-nowrap">
              Laser Therapy by Doctors
            </span>
          </div>
        </Link>

        {/* Desktop Nav Links — strictly single-line with generous spacing */}
        <nav className="hidden items-center gap-5 lg:flex xl:gap-7">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                [
                  "relative whitespace-nowrap text-sm font-medium transition-colors py-1",
                  isActive
                    ? "bg-gradient-to-r from-[#E91E8C] to-[#6D28D9] bg-clip-text text-transparent font-semibold after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:rounded-full after:bg-gradient-to-r after:from-[#E91E8C] after:to-[#6D28D9]"
                    : "text-gray-700 hover:text-primary",
                ].join(" ")
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>

        {/* Desktop Action Buttons — cleanly balanced, zero wrapping */}
        <div className="hidden shrink-0 items-center gap-2.5 lg:flex">
          <a
            href="tel:8177955821"
            className="hidden xl:inline-flex whitespace-nowrap items-center gap-1.5 rounded-full border border-pink-200 bg-pink-50/50 px-3.5 py-2 text-xs font-semibold text-[#9D174D] transition-colors hover:border-primary hover:bg-pink-50"
          >
            <Phone className="h-3.5 w-3.5 text-primary" />
            8177955821
          </a>

          <Link
            to="/appointment"
            className="inline-flex whitespace-nowrap items-center gap-2 rounded-full bg-gradient-to-r from-[#E91E8C] via-[#C0267C] to-[#6D28D9] px-5 py-2 text-xs font-semibold text-white shadow-md shadow-pink-500/25 transition-all hover:opacity-95 hover:shadow-lg hover:shadow-purple-500/20"
          >
            <CalendarDays className="h-3.5 w-3.5" />
            Book Appointment
          </Link>

          <Link
            to="/admin/login"
            className="whitespace-nowrap rounded-full px-3 py-2 text-xs font-semibold text-gray-500 transition-colors hover:bg-purple-50 hover:text-[#6D28D9]"
          >
            Staff Login
          </Link>
        </div>

        {/* Mobile Toggle */}
        <button
          className="inline-flex shrink-0 items-center justify-center rounded-full border border-pink-200 bg-pink-50/50 p-2 text-charcoal lg:hidden"
          onClick={() => setOpen((v) => !v)}
          aria-label="Toggle navigation"
        >
          {open ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
        </button>
      </div>

      {/* Mobile Drawer */}
      {open && (
        <div className="border-t border-pink-100 bg-white lg:hidden shadow-lg">
          <nav className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-4 sm:px-6">
            {navItems.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  [
                    "rounded-xl px-3 py-2.5 text-sm font-medium transition-colors",
                    isActive
                      ? "bg-gradient-to-r from-pink-50 to-purple-50 font-semibold text-primary"
                      : "text-charcoal hover:bg-gray-50",
                  ].join(" ")
                }
                onClick={() => setOpen(false)}
              >
                {item.label}
              </NavLink>
            ))}

            <div className="mt-3 flex flex-col gap-2 border-t border-gray-100 pt-3">
              <a
                href="tel:8177955821"
                className="inline-flex items-center justify-center gap-2 rounded-full border border-pink-200 bg-pink-50/50 px-4 py-2.5 text-sm font-semibold text-[#9D174D]"
              >
                <Phone className="h-4 w-4 text-primary" />
                Call: 8177955821
              </a>
              <Link
                to="/appointment"
                className="inline-flex items-center justify-center gap-2 rounded-full bg-gradient-to-r from-[#E91E8C] via-[#C0267C] to-[#6D28D9] px-4 py-2.5 text-sm font-semibold text-white shadow-md"
                onClick={() => setOpen(false)}
              >
                <CalendarDays className="h-4 w-4" />
                Book Appointment
              </Link>
              <Link
                to="/admin/login"
                onClick={() => setOpen(false)}
                className="py-2 text-center text-xs font-semibold text-gray-500 hover:text-[#6D28D9]"
              >
                Staff Login
              </Link>
            </div>
          </nav>
        </div>
      )}
    </header>
  );
}
