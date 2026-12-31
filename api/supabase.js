"use strict";

function getSupabaseConfig() {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return {
    url,
    serviceKey,
    configured: Boolean(url && serviceKey),
  };
}

function makeHeaders(serviceKey, extra = {}) {
  return {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
    ...extra,
  };
}

async function sbRequest(path, { method = "GET", body, prefer } = {}) {
  const cfg = getSupabaseConfig();
  if (!cfg.configured) {
    const err = new Error(
      "Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables."
    );
    err.statusCode = 503;
    throw err;
  }

  const headers = makeHeaders(
    cfg.serviceKey,
    prefer ? { Prefer: prefer } : {}
  );

  const resp = await fetch(`${cfg.url}/rest/v1/${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (resp.status === 204) return { data: null, count: null };

  const text = await resp.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }

  if (!resp.ok) {
    const err = new Error(
      json?.message || json?.error_description || json?.error || `Supabase error (${resp.status})`
    );
    err.statusCode = resp.status;
    err.code = json?.code || null;
    throw err;
  }

  const contentRange = resp.headers.get("content-range");
  let count = null;
  if (contentRange && contentRange.includes("/")) {
    const total = contentRange.split("/")[1];
    count = total === "*" ? null : Number(total);
  }

  return { data: json, count };
}

async function sbSelect(table, query = "") {
  const { data } = await sbRequest(`${table}${query ? `?${query}` : ""}`);
  return Array.isArray(data) ? data : [];
}

async function sbSelectOne(table, query = "") {
  const rows = await sbSelect(table, query);
  return rows[0] || null;
}

async function sbCount(table, query = "") {
  const sep = query ? "&" : "";
  const { count } = await sbRequest(`${table}?${query}${sep}select=id`, {
    method: "GET",
    prefer: "count=exact",
  });
  return Number.isFinite(count) ? count : 0;
}

async function sbInsert(table, row) {
  const { data } = await sbRequest(table, {
    method: "POST",
    body: row,
    prefer: "return=representation",
  });
  return Array.isArray(data) ? data[0] : data;
}

async function sbUpdate(table, query, patch) {
  const { data } = await sbRequest(`${table}?${query}`, {
    method: "PATCH",
    body: patch,
    prefer: "return=representation",
  });
  return Array.isArray(data) ? data : [];
}

async function sbDelete(table, query) {
  await sbRequest(`${table}?${query}`, { method: "DELETE" });
  return true;
}

module.exports = {
  getSupabaseConfig,
  sbSelect,
  sbSelectOne,
  sbCount,
  sbInsert,
  sbUpdate,
  sbDelete,
};
