"use strict";

const { config } = require("../config");

let cachedToken = null;
let cachedExpiresAt = 0;

function isGoogleOAuthConfigured() {
  return Boolean(
    config.google.clientId &&
      config.google.clientSecret &&
      config.google.refreshToken
  );
}

/**
 * Exchanges GOOGLE_REFRESH_TOKEN for a short-lived access token via Google OAuth2.
 */
async function getGoogleAccessToken() {
  if (!isGoogleOAuthConfigured()) {
    return {
      ok: false,
      status: "not_configured",
      error: "Google OAuth2 credentials (GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN) are not configured.",
    };
  }

  if (cachedToken && Date.now() < cachedExpiresAt - 60_000) {
    return { ok: true, accessToken: cachedToken };
  }

  try {
    const body = new URLSearchParams({
      client_id: config.google.clientId,
      client_secret: config.google.clientSecret,
      refresh_token: config.google.refreshToken,
      grant_type: "refresh_token",
    });

    const resp = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });

    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.access_token) {
      return {
        ok: false,
        status: "failed",
        error: data.error_description || data.error || `OAuth token refresh failed (${resp.status})`,
      };
    }

    cachedToken = data.access_token;
    cachedExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
    return { ok: true, accessToken: cachedToken };
  } catch (err) {
    return {
      ok: false,
      status: "failed",
      error: err.message || "Network error refreshing Google OAuth token",
    };
  }
}

module.exports = { isGoogleOAuthConfigured, getGoogleAccessToken };
