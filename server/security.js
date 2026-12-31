"use strict";

const crypto = require("node:crypto");

const SCRYPT_KEYLEN = 64;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN).toString("hex");
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== "string") return false;
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  const original = Buffer.from(originalHex, "hex");
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function generateToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function hashToken(token) {
  return crypto.createHash("sha256").update(String(token)).digest("hex");
}

function generateId() {
  return crypto.randomUUID();
}

function generateCode(prefix) {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const rand = crypto.randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${datePart}-${rand}`;
}

function sanitizeText(value, maxLength = 2000) {
  if (typeof value !== "string") return "";
  return value.replace(/\0/g, "").trim().slice(0, maxLength);
}

function validateEmail(email) {
  if (typeof email !== "string") return false;
  const cleaned = email.trim();
  if (cleaned.length < 5 || cleaned.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleaned);
}

/**
 * Validates Indian mobile numbers (10 digits starting with 6-9, optional +91/91/0)
 * and international E.164 numbers (7 to 15 digits).
 */
function normalizeAndValidatePhone(rawPhone) {
  if (typeof rawPhone !== "string") {
    return { valid: false, normalized: "", error: "Contact number is required." };
  }
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, "");

  if (digits.length < 7 || digits.length > 15) {
    return {
      valid: false,
      normalized: "",
      error: "Please enter a valid contact number (10-digit Indian mobile or international format).",
    };
  }

  // Indian 10-digit mobile
  if (digits.length === 10) {
    if (!/^[6-9]\d{9}$/.test(digits)) {
      return {
        valid: false,
        normalized: "",
        error: "Indian mobile numbers must be 10 digits starting with 6, 7, 8, or 9.",
      };
    }
    return { valid: true, normalized: `+91${digits}`, waNumber: `91${digits}` };
  }

  // Leading 0 + 10-digit Indian mobile
  if (digits.length === 11 && digits.startsWith("0") && /^[6-9]\d{9}$/.test(digits.slice(1))) {
    const mobile = digits.slice(1);
    return { valid: true, normalized: `+91${mobile}`, waNumber: `91${mobile}` };
  }

  // 91 + 10-digit Indian mobile
  if (digits.length === 12 && digits.startsWith("91") && /^[6-9]\d{9}$/.test(digits.slice(2))) {
    return { valid: true, normalized: `+${digits}`, waNumber: digits };
  }

  // International E.164 (must start with + or have >10 digits)
  if (trimmed.startsWith("+") || digits.length >= 11) {
    return { valid: true, normalized: `+${digits}`, waNumber: digits };
  }

  return {
    valid: false,
    normalized: "",
    error: "Please enter a valid phone number (e.g., 9876543210 or +91 9876543210).",
  };
}

function createRateLimiter({ windowMs = 60_000, max = 30 } = {}) {
  const hits = new Map();

  function cleanup(now) {
    if (hits.size > 5000) {
      for (const [k, entry] of hits.entries()) {
        if (now > entry.resetAt) hits.delete(k);
      }
    }
  }

  return function check(key) {
    const now = Date.now();
    cleanup(now);
    const entry = hits.get(key);
    if (!entry || now > entry.resetAt) {
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return { allowed: true, remaining: max - 1 };
    }
    if (entry.count >= max) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.ceil((entry.resetAt - now) / 1000),
      };
    }
    entry.count += 1;
    return { allowed: true, remaining: max - entry.count };
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  hashToken,
  generateId,
  generateCode,
  sanitizeText,
  validateEmail,
  normalizeAndValidatePhone,
  createRateLimiter,
};
