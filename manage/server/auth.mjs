import crypto from "node:crypto";

const SESSION_COOKIE = "manage_session";
const OAUTH_STATE_COOKIE = "manage_oauth_state";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 12;
const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60;
const LOCAL_AGENT_TOKEN = "manage-local-agent";
const LOCAL_OPERATOR_TOKEN = "manage-local";
const completionRoles = new Set(["admin", "operator", "agent"]);
const completionOverrideRoles = new Set(["admin", "operator"]);

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function fromBase64url(value) {
  return Buffer.from(value, "base64url").toString("utf8");
}

function isProduction() {
  return process.env.NODE_ENV === "production";
}

function getAuthSecret() {
  return process.env.MANAGE_AUTH_SECRET || (isProduction() ? "" : process.env.MANAGE_AUTH_TOKEN || process.env.MANAGE_ADMIN_TOKEN || "manage-local-dev-secret");
}

function hasConfiguredSecret() {
  return Boolean(process.env.MANAGE_AUTH_SECRET);
}

function configuredAgentToken() {
  if (process.env.MANAGE_AUTH_TOKEN) {
    return process.env.MANAGE_AUTH_TOKEN;
  }

  if (isProduction()) {
    return "";
  }

  return LOCAL_AGENT_TOKEN;
}

function configuredOperatorToken() {
  if (process.env.MANAGE_OPERATOR_TOKEN) {
    return process.env.MANAGE_OPERATOR_TOKEN;
  }

  if (isProduction()) {
    return "";
  }

  return process.env.MANAGE_ADMIN_TOKEN || LOCAL_OPERATOR_TOKEN;
}

function hasConflictingAccessTokens() {
  const agentToken = configuredAgentToken();
  const operatorToken = configuredOperatorToken();
  return Boolean(agentToken && operatorToken && agentToken === operatorToken);
}

function configuredViewerToken() {
  return process.env.MANAGE_VIEWER_TOKEN || "";
}

function effectiveOperatorTokenForConflict() {
  return process.env.MANAGE_OPERATOR_TOKEN || getOperatorAccessToken();
}

function viewerTokenConflictReasons(viewerToken = configuredViewerToken()) {
  if (!viewerToken) {
    return [];
  }

  const reasons = [];
  const accessToken = getAccessToken();
  if (accessToken && viewerToken === accessToken) {
    reasons.push("MANAGE_VIEWER_TOKEN (must differ from MANAGE_AUTH_TOKEN)");
  }

  const operatorToken = effectiveOperatorTokenForConflict();
  if (operatorToken && viewerToken === operatorToken) {
    reasons.push("MANAGE_VIEWER_TOKEN (must differ from MANAGE_OPERATOR_TOKEN)");
  }

  return reasons;
}

const loggedAuthMessages = new Set();

function logAuthMessageOnce(message) {
  if (loggedAuthMessages.has(message)) {
    return;
  }
  loggedAuthMessages.add(message);
  console.warn(message);
}

export function getMissingProductionAuthConfig() {
  if (!isProduction()) {
    return [];
  }

  const invalid = ["MANAGE_AUTH_SECRET", "MANAGE_AUTH_TOKEN"].filter((key) => !process.env[key]);

  if (hasConflictingAccessTokens()) {
    invalid.push("MANAGE_OPERATOR_TOKEN (must differ from MANAGE_AUTH_TOKEN)");
  }

  invalid.push(...viewerTokenConflictReasons());
  return invalid;
}

export function assertProductionAuthConfig() {
  const invalid = getMissingProductionAuthConfig();

  if (invalid.length > 0) {
    throw new Error(`Production auth is not configured; invalid or missing ${invalid.join(", ")}`);
  }
}

export function getAccessToken() {
  return configuredAgentToken();
}

export function getOperatorAccessToken() {
  if (hasConflictingAccessTokens()) {
    return "";
  }

  return configuredOperatorToken();
}

export function getViewerAccessToken() {
  const viewerToken = configuredViewerToken();
  if (!viewerToken) {
    return "";
  }

  const conflicts = viewerTokenConflictReasons(viewerToken);
  if (conflicts.length > 0) {
    for (const reason of conflicts) {
      logAuthMessageOnce(`Ignoring MANAGE_VIEWER_TOKEN: ${reason}`);
    }
    return "";
  }

  return viewerToken;
}

export function getPreviousAccessToken() {
  const previousToken = process.env.MANAGE_AUTH_TOKEN_PREVIOUS || "";
  if (!previousToken) {
    return "";
  }

  const viewerToken = configuredViewerToken();
  if (viewerToken && previousToken === viewerToken) {
    logAuthMessageOnce(
      "Ignoring MANAGE_AUTH_TOKEN_PREVIOUS: MANAGE_AUTH_TOKEN_PREVIOUS (must differ from MANAGE_VIEWER_TOKEN)",
    );
    return "";
  }

  if (process.env.MANAGE_OPERATOR_TOKEN && previousToken === process.env.MANAGE_OPERATOR_TOKEN) {
    logAuthMessageOnce(
      "Ignoring MANAGE_AUTH_TOKEN_PREVIOUS: MANAGE_AUTH_TOKEN_PREVIOUS (must differ from MANAGE_OPERATOR_TOKEN)",
    );
    return "";
  }

  const operatorToken = getOperatorAccessToken();
  if (operatorToken && previousToken === operatorToken) {
    logAuthMessageOnce(
      "Ignoring MANAGE_AUTH_TOKEN_PREVIOUS: MANAGE_AUTH_TOKEN_PREVIOUS (must differ from MANAGE_OPERATOR_TOKEN)",
    );
    return "";
  }

  return previousToken;
}

function sign(value) {
  return crypto.createHmac("sha256", getAuthSecret()).update(value).digest("base64url");
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const entries = [];

  for (const part of header.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }

    const index = trimmed.indexOf("=");
    const name = index === -1 ? trimmed : trimmed.slice(0, index);
    const rawValue = index === -1 ? "" : trimmed.slice(index + 1);

    try {
      entries.push([name, decodeURIComponent(rawValue)]);
    } catch {
      continue;
    }
  }

  return Object.fromEntries(entries);
}

function safeEqual(left, right) {
  const supplied = Buffer.from(String(left || ""));
  const expected = Buffer.from(String(right || ""));

  if (supplied.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(supplied, expected);
}

export function hasValidLoginToken(token) {
  const expected = getOperatorAccessToken();

  return Boolean(expected) && safeEqual(token, expected);
}

function signedPayload(payload) {
  return `${payload}.${sign(payload)}`;
}

function parseSignedPayload(token) {
  const [payload, signature] = String(token || "").split(".");

  if (!payload || !signature || !safeEqual(signature, sign(payload))) {
    return null;
  }

  try {
    return JSON.parse(fromBase64url(payload));
  } catch {
    return null;
  }
}

function secureCookieAttribute() {
  if (process.env.MANAGE_COOKIE_SECURE) {
    return process.env.MANAGE_COOKIE_SECURE === "true" ? "; Secure" : "";
  }

  return String(process.env.MANAGE_BASE_URL || "").startsWith("https://") ? "; Secure" : "";
}

export function createSessionCookie(user = {}) {
  const expiresAt = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  const role = String(user.role || "operator").trim() || "operator";
  const payload = base64url(
    JSON.stringify({
      sub: "operator",
      provider: "token",
      ...user,
      role,
      expiresAt,
    }),
  );
  const token = signedPayload(payload);
  const secure = secureCookieAttribute();

  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`;
}

export function clearSessionCookie() {
  const secure = secureCookieAttribute();
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

export function normalizeManageReturnTo(value) {
  const candidate = String(value || "").trim();

  if (!candidate) {
    return "/";
  }

  if (
    candidate.length > 2_048
    || !candidate.startsWith("/")
    || /^\/[\\/]/.test(candidate)
    || /[\\\u0000-\u001f\u007f]/.test(candidate)
  ) {
    return "/";
  }

  try {
    const base = new URL("https://manage.invalid");
    const parsed = new URL(candidate, base);

    if (parsed.origin !== base.origin || parsed.username || parsed.password) {
      return "/";
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

export function createOAuthStateCookie(state, returnTo = "/") {
  const expiresAt = Date.now() + OAUTH_STATE_MAX_AGE_SECONDS * 1000;
  const payload = base64url(JSON.stringify({ state, returnTo: normalizeManageReturnTo(returnTo), expiresAt }));
  const token = signedPayload(payload);
  const secure = secureCookieAttribute();

  return `${OAUTH_STATE_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/api/auth/github; Max-Age=${OAUTH_STATE_MAX_AGE_SECONDS}${secure}`;
}

export function clearOAuthStateCookie() {
  const secure = secureCookieAttribute();
  return `${OAUTH_STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/api/auth/github; Max-Age=0${secure}`;
}

export function hasValidOAuthState(req, state) {
  return Boolean(readOAuthState(req, state));
}

export function readOAuthState(req, state) {
  const cookies = parseCookies(req);
  const parsed = parseSignedPayload(cookies[OAUTH_STATE_COOKIE]);

  if (!parsed || parsed.state !== state || Number(parsed.expiresAt) <= Date.now()) {
    return null;
  }

  return {
    returnTo: normalizeManageReturnTo(parsed.returnTo),
  };
}

export function getCookieSession(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];

  if (!token) {
    return null;
  }

  const parsed = parseSignedPayload(token);

  if (!parsed || Number(parsed.expiresAt) <= Date.now()) {
    return null;
  }

  return {
    mode: parsed.provider === "github" ? "github" : "cookie",
    user: {
      sub: parsed.sub || "operator",
      login: parsed.login || "operator",
      name: parsed.name || "",
      avatarUrl: parsed.avatarUrl || "",
      provider: parsed.provider || "token",
      role: parsed.role || "operator",
    },
  };
}

export function bearerTokenFromRequest(req) {
  const auth = req?.headers?.authorization || "";
  const match = String(auth).match(/^Bearer\s+(.+)$/i);
  return match ? match[1] : "";
}

const previousAgentTokenNotices = new WeakSet();

function noticePreviousAgentToken(req) {
  if (!req || previousAgentTokenNotices.has(req)) {
    return;
  }
  previousAgentTokenNotices.add(req);
  console.warn(
    "Manage agent request authenticated with MANAGE_AUTH_TOKEN_PREVIOUS; update the caller to the current token.",
  );
}

export function hasValidBearer(req) {
  const supplied = bearerTokenFromRequest(req);
  if (!supplied) {
    return false;
  }

  const configuredViewer = configuredViewerToken();
  if (configuredViewer && safeEqual(supplied, configuredViewer)) {
    return false;
  }

  const accessToken = getAccessToken();
  const previousToken = getPreviousAccessToken();
  const matchesCurrent = Boolean(accessToken) && safeEqual(supplied, accessToken);
  const matchesPrevious = Boolean(previousToken) && safeEqual(supplied, previousToken);

  if (matchesPrevious && !matchesCurrent) {
    noticePreviousAgentToken(req);
  }

  return matchesCurrent || matchesPrevious;
}

export function hasValidViewerBearer(req) {
  const supplied = bearerTokenFromRequest(req);
  const expected = getViewerAccessToken();
  return Boolean(supplied) && Boolean(expected) && safeEqual(supplied, expected);
}

export function getSession(req) {
  const cookieSession = getCookieSession(req);

  if (cookieSession) {
    return cookieSession;
  }

  if (hasValidViewerBearer(req)) {
    return {
      mode: "token",
      user: {
        sub: "manage-viewer",
        login: "manage-viewer",
        name: "",
        avatarUrl: "",
        provider: "token",
        role: "viewer",
      },
    };
  }

  if (hasValidBearer(req)) {
    return {
      mode: getAccessToken() === LOCAL_AGENT_TOKEN ? "local" : "token",
      user: {
        sub: "bearer-token",
        login: "Bearer token",
        name: "",
        avatarUrl: "",
        provider: "token",
        role: "agent",
      },
    };
  }

  return null;
}

export function isAuthenticated(req) {
  return Boolean(getSession(req));
}

export function authorizeWorkItemCompletion(session, { override = false } = {}) {
  if (!session?.user) {
    throw Object.assign(new Error("Authentication required"), { statusCode: 401 });
  }

  const role = String(session.user.role || "").trim().toLowerCase();
  const allowedRoles = override ? completionOverrideRoles : completionRoles;

  if (!allowedRoles.has(role)) {
    throw Object.assign(
      new Error(override ? "Operator role required for completion override" : "Completion role required"),
      { statusCode: 403 },
    );
  }

  return session.user;
}

function parseList(value) {
  return String(value || "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

export function getGithubOAuthStatus() {
  const missing = [];
  const allowedLogins = parseList(process.env.MANAGE_ALLOWED_GITHUB_LOGINS);

  if (!process.env.GITHUB_CLIENT_ID) {
    missing.push("GITHUB_CLIENT_ID");
  }

  if (!process.env.GITHUB_CLIENT_SECRET) {
    missing.push("GITHUB_CLIENT_SECRET");
  }

  if (!hasConfiguredSecret()) {
    missing.push("MANAGE_AUTH_SECRET");
  }

  if (allowedLogins.length === 0) {
    missing.push("MANAGE_ALLOWED_GITHUB_LOGINS");
  }

  return {
    available: missing.length === 0,
    missing,
    allowedLogins,
  };
}

export function isPublicRoute(pathname) {
  return (
    pathname === "/api/health" ||
    pathname === "/api/auth/session" ||
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/logout" ||
    pathname === "/api/auth/github/start" ||
    pathname === "/api/auth/github/callback"
  );
}
