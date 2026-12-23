/**
 * Drop-in replacement for the Base44 SDK client.
 *
 * The React code already uses `base44.entities.<Entity>.list/filter/get/create/update/delete/bulkCreate`,
 * `base44.auth.me()`, and `base44.integrations.Core.<Integration>(...)`. This shim implements those
 * methods against the custom Bun + MongoDB backend we ship in /backend.
 *
 * Configure via Vite env: `VITE_API_URL` (default: http://localhost:4000).
 *
 *   .env.development
 *   VITE_API_URL=http://localhost:4000
 *
 * Authentication: after a successful POST /api/auth/login, the JWT is stored in
 * localStorage under "st_token". All subsequent calls include `Authorization: Bearer <token>`.
 */

import { DEMO_BASE, demoBase, inDemo, isDemoToken } from "@/lib/demo";

// Resolve the backend URL.
//   - If VITE_API_URL is set (e.g. a real deployed API), use it verbatim.
//   - Otherwise use "" (same origin). All API paths start with "/api/", and the
//     Vite dev server proxies "/api" → the backend (see vite.config.js). Going
//     same-origin means the browser only ever talks to whatever host served the
//     page, so this works identically for localhost, a LAN IP, or a public
//     tunnel URL — no per-device or per-tunnel configuration needed.
const API_URL = (import.meta.env.VITE_API_URL || "").replace(/\/$/, "");
const TOKEN_KEY = "st_token";

/** A backend path as a full address, for what the browser loads by itself (an <audio> src) rather than through api(). */
export const apiUrl = (path) => `${API_URL}${demoBase()}${path}`;
const IMPERSONATION_KEY = "impersonated_user";   // keep in sync with ImpersonationContext.jsx

function getToken() {
  try { return localStorage.getItem(TOKEN_KEY); } catch { return null; }
}
function setToken(t) {
  // Between the live portal and the demo: whoever was being viewed as is not there.
  if (t && isDemoToken(t) !== inDemo()) { try { sessionStorage.removeItem(IMPERSONATION_KEY); } catch {} }
  try { t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY); } catch {}
}

// When the user is impersonating, return the target id so we can ship it to
// the backend as a header. The backend honors it ONLY when the real user is
// super_admin / admin, so this header is safe to send unconditionally.
function getImpersonationId() {
  try {
    const raw = sessionStorage.getItem(IMPERSONATION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.targetUser?.id || null;
  } catch {
    return null;
  }
}

// Backend capability flag. true once we know the API accepts the new
// X-Impersonate-User-Id CORS header. Until we've confirmed support, every
// impersonated request gets a try-with-header / fall-back-without-header
// loop so the page doesn't break against a backend that hasn't been
// redeployed yet. Once we've seen a single success WITH the header, we keep
// sending it.
let impersonationHeaderConfirmedOk = false;
let warnedAboutImpersonationFallback = false;

async function rawFetch(path, headers, method, body, isForm, base = demoBase()) {
  for (let tries = base ? 20 : 0; ; tries--) {
    const res = await fetch(`${API_URL}${base}${path}`, {
      method,
      headers,
      body: isForm ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
    // The first visitor of the day waits for the demo to start.
    if (res.status !== 503 || tries <= 0 || !(await res.clone().json().catch(() => null))?.demo_starting) return res;
    await new Promise((r) => setTimeout(r, 3000));
  }
}

/** Signing in: to the live portal or the demo as named, whichever sign-in this browser still holds. */
async function signIn(path, body, demoPass) {
  const headers = { "Content-Type": "application/json", ...(demoPass ? { Authorization: `Bearer ${demoPass}` } : {}) };
  const out = await readAnswer(await rawFetch(path, headers, "POST", body, false, demoPass ? DEMO_BASE : ""));
  if (out?.token) setToken(out.token);
  return out;
}

async function api(path, { method = "GET", body, isForm = false } = {}) {
  const headers = {};
  if (!isForm) headers["Content-Type"] = "application/json";
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  // Auth endpoints (login/register/me/change-password) never run inside an
  // impersonated session — skip the header there.
  const isAuthRoute = path.startsWith("/api/auth/");
  const impId = isAuthRoute ? null : getImpersonationId();
  const willImpersonate = !!impId;
  if (willImpersonate) headers["X-Impersonate-User-Id"] = impId;

  let res;
  try {
    res = await rawFetch(path, headers, method, body, isForm);
    if (willImpersonate) impersonationHeaderConfirmedOk = true;
  } catch (err) {
    // Network / CORS-preflight failure. If we attempted impersonation and the
    // backend hasn't been redeployed to accept the new header, retry once
    // WITHOUT the header so the actions go through under the admin's token.
    if (willImpersonate && !impersonationHeaderConfirmedOk) {
      delete headers["X-Impersonate-User-Id"];
      if (!warnedAboutImpersonationFallback && typeof window !== "undefined") {
        warnedAboutImpersonationFallback = true;
        console.warn(
          "[base44] Backend doesn't accept X-Impersonate-User-Id yet — " +
          "falling back to admin-token requests. Some ownership-gated actions " +
          "(e.g. mentor-specific Approve buttons) may still fail until the " +
          "backend is redeployed."
        );
      }
      res = await rawFetch(path, headers, method, body, isForm);
    } else {
      throw err;
    }
  }

  return readAnswer(res);
}

async function readAnswer(res) {
  const ct = res.headers.get("content-type") || "";
  const payload = ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
  if (!res.ok) {
    const msg = (payload && payload.error) || res.statusText || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.payload = payload;
    err.response = { data: payload, status: res.status };
    throw err;
  }
  return payload;
}

/** A file from the backend as a Blob, signed in as api() is (a receipt the viewer reads: backend finance/receiptFile.ts).
 *  Refused: throws with `status` and the server's JSON as `payload`. */
export async function apiBlob(path) {
  const headers = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  const res = await rawFetch(path, headers, "GET");
  if (!res.ok) {
    const payload = await res.json().catch(() => null);
    const err = new Error((payload && payload.error) || `HTTP ${res.status}`);
    err.status = res.status;
    err.payload = payload;
    throw err;
  }
  return res.blob();
}

/** Wrap a JSON response in the axios shape Base44-SDK callers expect. */
async function apiWrap(path, opts) {
  const data = await api(path, opts);
  return { data, status: 200 };
}

function buildEntity(name) {
  const base = `/api/entities/${name}`;
  return {
    // The Base44 SDK list() with no limit returned every row. Match that here
    // by sending a very high default so callers like `Student.list()` get the
    // full collection instead of being silently truncated to 100.
    list: async (order, limit, skip = 0) => {
      const qs = new URLSearchParams();
      if (order) qs.set("order", order);
      qs.set("limit", String(limit ?? 100_000));
      qs.set("skip", String(skip ?? 0));
      return api(`${base}?${qs.toString()}`);
    },
    filter: async (query, order, limit, skip = 0) => {
      return api(`${base}/filter`, {
        method: "POST",
        body: { query: query || {}, order: order || null, limit: limit ?? 100_000, skip: skip ?? 0 },
      });
    },
    get: async (id) => api(`${base}/${encodeURIComponent(id)}`),
    create: async (data) => api(base, { method: "POST", body: data }),
    bulkCreate: async (items) => api(`${base}/bulk`, { method: "POST", body: items }),
    update: async (id, data) => api(`${base}/${encodeURIComponent(id)}`, { method: "PATCH", body: data }),
    delete: async (id) => api(`${base}/${encodeURIComponent(id)}`, { method: "DELETE" }),
  };
}

// Build the entity proxy lazily so any entity name the frontend references works.
const entitiesProxy = new Proxy({}, {
  get(_target, key) {
    if (typeof key !== "string") return undefined;
    return buildEntity(key);
  },
});

const auth = {
  me: () => api("/api/auth/me"),
  login: ({ email, password }) => signIn("/api/auth/login", { email, password }),
  register: (data) => signIn("/api/auth/register", data),
  // Signing in from the Root portal: trade its one-time token for a session.
  ssoLogin: (token) => signIn("/api/auth/sso", { token }),
  // …and from Root's demo: its pass opens the demo, never the live portal (lib/demo.js).
  demoLogin: (pass) => signIn("/api/auth/sso", { token: pass }, pass),
  logout: (redirectTo) => {
    setToken(null);
    // Drop any active impersonation so the next session doesn't ship
    // impersonation headers from the previous admin's tab state.
    try { sessionStorage.removeItem(IMPERSONATION_KEY); } catch {}
    if (typeof window !== "undefined" && redirectTo === true) window.location.href = "/Login";
  },
  // Aliases preserved from the Base44 SDK so legacy callers keep working.
  redirectToLogin: () => {
    if (typeof window !== "undefined") window.location.href = "/Login";
  },
  changePassword: (current_password, new_password) =>
    api("/api/auth/change-password", { method: "POST", body: { current_password, new_password } }),
};

const Core = {
  UploadFile: async (fileOrFormData) => {
    let form;
    if (fileOrFormData instanceof FormData) {
      form = fileOrFormData;
    } else if (fileOrFormData?.file instanceof File) {
      form = new FormData();
      form.append("file", fileOrFormData.file);
    } else if (fileOrFormData instanceof File) {
      form = new FormData();
      form.append("file", fileOrFormData);
    } else {
      throw new Error("UploadFile expects a File, FormData, or { file }");
    }
    return api("/api/integrations/UploadFile", { method: "POST", body: form, isForm: true });
  },
  SendEmail: (data) => api("/api/integrations/SendEmail", { method: "POST", body: data }),
  SendSMS: (data) => api("/api/integrations/SendSMS", { method: "POST", body: data }),
  InvokeLLM: (data) => api("/api/integrations/InvokeLLM", { method: "POST", body: data }),
  GenerateImage: (data) => api("/api/integrations/GenerateImage", { method: "POST", body: data }),
  ExtractDataFromUploadedFile: (data) =>
    api("/api/integrations/ExtractDataFromUploadedFile", { method: "POST", body: data }),
};

// Two forms the SDK supports — both return the axios-shaped { data, status }
// envelope so callers that read `res.data.users` keep working.
//   base44.functions.createReferralRequest(body)         → { data, status }
//   base44.functions.invoke('createReferralRequest', body) → { data, status }
//   base44.functions.invokeForm('sendWhatsAppFile', formData) → { data, status }   (a file upload)
const functions = new Proxy({}, {
  get(_t, key) {
    if (typeof key !== "string") return undefined;
    if (key === "invoke") {
      return (name, body = {}) =>
        apiWrap(`/api/functions/${encodeURIComponent(name)}`, { method: "POST", body });
    }
    if (key === "invokeForm") {
      return (name, form) =>
        apiWrap(`/api/functions/${encodeURIComponent(name)}`, { method: "POST", body: form, isForm: true });
    }
    return (body = {}) =>
      apiWrap(`/api/functions/${encodeURIComponent(key)}`, { method: "POST", body });
  },
});

// Catch-all no-op proxy for SDK surfaces we haven't implemented (e.g. `appLogs`,
// analytics, telemetry). Any property access returns an async no-op so legacy
// callers like `base44.appLogs.logUserInApp(...)` resolve to a quiet success.
const noopAsync = () => Promise.resolve();
const noopProxy = new Proxy(noopAsync, {
  get(_t, key) {
    if (key === "then") return undefined;          // not thenable
    if (typeof key === "symbol") return undefined;
    return noopProxy;                              // any.deep.chain works
  },
  apply() { return Promise.resolve(); },
});

export const base44 = {
  entities: entitiesProxy,
  auth,
  integrations: { Core },
  functions,
  // asServiceRole is a no-op proxy: our backend already enforces auth via JWT roles.
  asServiceRole: { entities: entitiesProxy, functions },
  // Quiet stubs for Base44-only SDK surfaces (logging, analytics, etc).
  appLogs: { logUserInApp: noopAsync, log: noopAsync },
  analytics: noopProxy,
  app: noopProxy,
};

export default base44;
