import path from "node:path";

export const MANAGE_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "frame-src 'none'",
  "form-action 'self' https://github.com",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
].join("; ");

export const MANAGE_PERMISSIONS_POLICY = "camera=(), microphone=(), geolocation=()";
export const MANAGE_STRICT_TRANSPORT_SECURITY = "max-age=31536000; includeSubDomains";

function headerValue(headers, name) {
  const raw = headers?.[name];
  if (Array.isArray(raw)) {
    return raw.join(",");
  }
  return String(raw || "");
}

export function manageRequestPathname(req) {
  return normalizeManagePathForHeaders(req).pathname;
}

function decodeManagePath(raw) {
  let current = raw;
  let suspicious = false;

  for (let i = 0; i < 5; i += 1) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) {
        if (current.includes("%")) {
          suspicious = true;
        }
        break;
      }
      current = next;
    } catch {
      suspicious = true;
      break;
    }
  }

  return { value: current, suspicious };
}

export function normalizeManagePathForHeaders(req) {
  let raw = String(req?.url || "/");
  let suspicious = false;
  const cut = raw.search(/[?#]/);
  if (cut !== -1) {
    raw = raw.slice(0, cut);
  }

  if (!raw.startsWith("/")) {
    try {
      raw = new URL(raw, "http://127.0.0.1").pathname || "/";
    } catch {
      raw = "/";
      suspicious = true;
    }
  }

  raw = raw.replace(/^\/+/, "/") || "/";
  const decoded = decodeManagePath(raw);
  suspicious = suspicious || decoded.suspicious;
  raw = decoded.value;

  raw = raw.replaceAll("\\", "/").replace(/^\/+/, "/") || "/";
  raw = path.posix.normalize(raw);
  if (!raw.startsWith("/")) {
    raw = `/${raw}`;
  }

  return {
    pathname: String(raw || "/").toLowerCase() || "/",
    suspicious,
  };
}

export function isSensitiveManagePath(pathname) {
  const value = String(pathname || "");
  return value === "/api" || value.startsWith("/api/") || value === "/agent" || value.startsWith("/agent/");
}

export function requestIsHttps(req) {
  if (req?.socket?.encrypted === true) {
    return true;
  }

  if (process.env.MANAGE_TRUST_PROXY === "true") {
    const tokens = headerValue(req?.headers, "x-forwarded-proto")
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean);
    return tokens[0] === "https" || tokens[tokens.length - 1] === "https";
  }

  return false;
}

export function applyManageSecurityHeaders(req, res) {
  const { pathname, suspicious } = normalizeManagePathForHeaders(req);

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", MANAGE_CONTENT_SECURITY_POLICY);
  res.setHeader("Permissions-Policy", MANAGE_PERMISSIONS_POLICY);
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");

  if (requestIsHttps(req)) {
    res.setHeader("Strict-Transport-Security", MANAGE_STRICT_TRANSPORT_SECURITY);
  }

  if (suspicious || isSensitiveManagePath(pathname)) {
    res.setHeader("Cache-Control", "no-store");
  }
}
