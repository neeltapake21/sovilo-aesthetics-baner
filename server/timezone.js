"use strict";

// Clinic timezone: Asia/Kolkata (UTC+05:30, no DST)
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function isValidDateString(dateStr) {
  if (typeof dateStr !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function isValidTimeString(timeStr) {
  if (typeof timeStr !== "string") return false;
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(timeStr);
}

function timeToMinutes(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  return h * 60 + m;
}

function minutesToTime(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Returns YYYY-MM-DD in Asia/Kolkata for a given Date (default now).
 */
function getISTDateString(date = new Date()) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Returns day of week (0 = Sunday ... 6 = Saturday) for YYYY-MM-DD in Asia/Kolkata.
 */
function getDayOfWeek(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/**
 * Converts a clinic local date (YYYY-MM-DD) and time (HH:MM) in Asia/Kolkata
 * to a UTC ISO-8601 timestamp string.
 */
function istToUtcIso(dateStr, timeStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const [h, min] = timeStr.split(":").map(Number);
  const utcMs = Date.UTC(y, m - 1, d, h, min, 0) - IST_OFFSET_MS;
  return new Date(utcMs).toISOString();
}

/**
 * Formats an IST date/time for Google Calendar RFC3339 with +05:30 offset.
 */
function toISTOffsetIso(dateStr, timeStr) {
  return `${dateStr}T${timeStr}:00+05:30`;
}

/**
 * Checks if two [start, end) ranges in minutes overlap.
 */
function rangesOverlap(startA, endA, startB, endB) {
  return startA < endB && startB < endA;
}

/**
 * Format HH:MM (24h) into readable 12h format (e.g., 02:30 PM).
 */
function formatTime12h(timeStr) {
  const [h, m] = timeStr.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const hour12 = h % 12 || 12;
  return `${String(hour12).padStart(2, "0")}:${String(m).padStart(2, "0")} ${period}`;
}

/**
 * Generate candidate slots for a given availability row.
 */
function generateSlotsForDay(availability) {
  if (!availability || !availability.is_open) return [];
  const openMin = timeToMinutes(availability.open_time);
  const closeMin = timeToMinutes(availability.close_time);
  const duration = Number(availability.slot_duration_minutes || 30);
  const hasBreak =
    availability.break_start &&
    availability.break_end &&
    isValidTimeString(availability.break_start) &&
    isValidTimeString(availability.break_end);
  const breakStartMin = hasBreak ? timeToMinutes(availability.break_start) : -1;
  const breakEndMin = hasBreak ? timeToMinutes(availability.break_end) : -1;

  const slots = [];
  for (let start = openMin; start + duration <= closeMin; start += duration) {
    const end = start + duration;
    if (hasBreak && rangesOverlap(start, end, breakStartMin, breakEndMin)) {
      continue;
    }
    slots.push({
      startTime: minutesToTime(start),
      endTime: minutesToTime(end),
      label: `${formatTime12h(minutesToTime(start))} – ${formatTime12h(minutesToTime(end))}`,
    });
  }
  return slots;
}

module.exports = {
  IST_OFFSET_MS,
  isValidDateString,
  isValidTimeString,
  timeToMinutes,
  minutesToTime,
  getISTDateString,
  getDayOfWeek,
  istToUtcIso,
  toISTOffsetIso,
  rangesOverlap,
  formatTime12h,
  generateSlotsForDay,
};
