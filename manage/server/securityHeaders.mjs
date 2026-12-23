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

export function manageRequestPathname(req) {
  try {
    return new URL(req?.url || "/", "http://127.0.0.1").pathname || "/";
  } catch {
    return "/";
  }
}

export function isSensitiveManagePath(pathname) {
  const value = String(pathname || "");
  return value === "/api" || value.startsWith("/api/") || value === "/agent" || value.startsWith("/agent/");
}

export function applyManageSecurityHeaders(req, res) {
  const pathname = manageRequestPathname(req);

  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", MANAGE_CONTENT_SECURITY_POLICY);

  if (isSensitiveManagePath(pathname)) {
    res.setHeader("Cache-Control", "no-store");
  }
}
