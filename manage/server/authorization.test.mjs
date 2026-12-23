import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSessionCookie } from "./auth.mjs";
import {
  authorizeManageRequest,
  managePermissions,
  manageRoutePolicies,
  permissionForRequest,
  requireBrowserWriteProtection,
  roleHasPermission,
} from "./authorization.mjs";

const ENV_KEYS = [
  "MANAGE_AUTH_SECRET",
  "MANAGE_AUTH_TOKEN",
  "MANAGE_VIEWER_TOKEN",
  "MANAGE_BASE_URL",
  "MANAGE_ALLOWED_ORIGINS",
];
let savedEnv;

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.MANAGE_AUTH_SECRET = "authorization-test-secret";
  process.env.MANAGE_AUTH_TOKEN = "agent-token";
  process.env.MANAGE_BASE_URL = "https://board.example.test";
});

afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function operatorRequest({
  method = "GET",
  origin,
  csrf,
  role = "operator",
} = {}) {
  const cookie = createSessionCookie({ login: "operator", role }).split(";")[0];
  return {
    method,
    headers: {
      cookie,
      ...(origin ? { origin } : {}),
      ...(csrf ? { "x-csrf-protection": csrf } : {}),
    },
  };
}

function agentRequest(method = "GET") {
  return {
    method,
    headers: { authorization: "Bearer agent-token" },
  };
}

function viewerRequest(method = "GET", token = "viewer-token") {
  return {
    method,
    headers: { authorization: `Bearer ${token}` },
  };
}

function expectDenied(req, pathname, method, pattern = /Permission denied|Method not allowed/) {
  expect(() => authorizeManageRequest(req, { pathname, method }), `${method} ${pathname}`).toThrow(pattern);
}

describe("permission matrix", () => {
  it("registers unique policies for every protected route family", () => {
    expect(manageRoutePolicies.map((policy) => policy.id)).toHaveLength(
      new Set(manageRoutePolicies.map((policy) => policy.id)).size,
    );
    expect(manageRoutePolicies.map((policy) => policy.id)).toEqual(expect.arrayContaining([
      "system-status",
      "backups",
      "backup-restore",
      "github-sync",
      "github-reconciliation",
      "work-items",
      "initiatives",
      "initiative",
      "saved-views",
      "saved-view",
      "reset",
      "agent-bootstrap",
      "agent-next-key",
      "agent-task-create",
      "agent-next-claim",
      "agent-task-status",
      "agent-task-recovery",
      "agent-task-events",
      "agent-task-heartbeat",
      "agent-task-notes",
      "packet-events-github",
      "agent-instructions",
    ]));
    expect(manageRoutePolicies.map((policy) => policy.id)).not.toEqual(expect.arrayContaining([
      "audit-events",
    ]));
    expect(permissionForRequest("/api/saved-views", "GET").permission).toBe(managePermissions.manageSavedViews);
    expect(permissionForRequest("/api/saved-views", "POST").permission).toBe(managePermissions.manageSavedViews);
    expect(permissionForRequest("/api/saved-views/saved-view-1", "PATCH").permission).toBe(
      managePermissions.manageSavedViews,
    );
    expect(permissionForRequest("/api/saved-views/saved-view-1", "DELETE").permission).toBe(
      managePermissions.manageSavedViews,
    );
    expect(permissionForRequest("/api/initiatives", "GET").permission).toBe(managePermissions.viewWorkspace);
    expect(permissionForRequest("/api/initiatives", "POST").permission).toBe(managePermissions.updateWorkspace);
    expect(permissionForRequest("/api/initiatives/initiative-1", "PATCH").permission).toBe(
      managePermissions.updateWorkspace,
    );
  });

  it("grants operators all permissions and keeps viewers read-only", () => {
    for (const permission of Object.values(managePermissions)) {
      expect(roleHasPermission("operator", permission), permission).toBe(true);
      expect(roleHasPermission("admin", permission), permission).toBe(true);
    }

    expect(roleHasPermission("viewer", managePermissions.viewWorkspace)).toBe(true);
    expect(roleHasPermission("viewer", managePermissions.updateWorkspace)).toBe(false);
    expect(roleHasPermission("viewer", managePermissions.viewAgentContext)).toBe(false);
    expect(roleHasPermission("viewer", managePermissions.manageSavedViews)).toBe(false);
  });

  it("limits agents to lifecycle and agent-context routes", () => {
    expect(permissionForRequest("/api/agent/bootstrap", "GET").permission).toBe(managePermissions.viewAgentContext);
    expect(permissionForRequest("/api/agent/next-key", "GET").permission).toBe(managePermissions.viewAgentContext);
    expect(permissionForRequest("/api/agent/tasks", "POST").permission).toBe(managePermissions.runAgentLifecycle);
    expect(permissionForRequest("/api/agent/tasks/TASK-101/status", "POST").permission).toBe(
      managePermissions.runAgentLifecycle,
    );
    expect(permissionForRequest("/api/agent/tasks/TASK-101/events", "GET").permission).toBe(
      managePermissions.viewAgentContext,
    );
    expect(permissionForRequest("/api/agent/tasks/TASK-101/heartbeat", "POST").permission).toBe(
      managePermissions.runAgentLifecycle,
    );
    expect(permissionForRequest("/api/agent/tasks/TASK-101/notes", "POST").permission).toBe(
      managePermissions.updateWorkspace,
    );
    expect(permissionForRequest("/api/packet-events/github", "POST").permission).toBe(
      managePermissions.runAgentLifecycle,
    );
    expect(() => authorizeManageRequest(agentRequest("GET"), {
      pathname: "/api/agent/bootstrap",
      method: "GET",
    })).not.toThrow();
    expect(() => authorizeManageRequest(agentRequest("POST"), {
      pathname: "/api/agent/tasks",
      method: "POST",
    })).not.toThrow();
    expect(() => authorizeManageRequest(agentRequest("POST"), {
      pathname: "/api/agent/tasks/TASK-101/status",
      method: "POST",
    })).not.toThrow();
    expect(() => authorizeManageRequest(agentRequest("GET"), {
      pathname: "/api/agent/tasks/TASK-101/events",
      method: "GET",
    })).not.toThrow();
    expect(() => authorizeManageRequest(agentRequest("POST"), {
      pathname: "/api/agent/tasks/TASK-101/heartbeat",
      method: "POST",
    })).not.toThrow();
    expect(() => authorizeManageRequest(agentRequest("POST"), {
      pathname: "/api/packet-events/github",
      method: "POST",
    })).not.toThrow();

    for (const [method, pathname] of [
      ["POST", "/api/agent/reset"],
      ["POST", "/api/backups"],
      ["POST", "/api/backups/snapshot-1/restore"],
      ["POST", "/api/github/sync"],
      ["GET", "/api/github/reconciliation"],
      ["POST", "/api/github/reconciliation"],
      ["POST", "/api/agent/tasks/TASK-101/recovery"],
      ["POST", "/api/agent/tasks/TASK-101/notes"],
      ["GET", "/api/work-items"],
      ["GET", "/api/initiatives"],
      ["POST", "/api/initiatives"],
      ["PATCH", "/api/initiatives/initiative-1"],
      ["GET", "/api/saved-views"],
      ["POST", "/api/saved-views"],
      ["PATCH", "/api/saved-views/saved-view-1"],
      ["DELETE", "/api/saved-views/saved-view-1"],
    ]) {
      expect(
        () => authorizeManageRequest(agentRequest(method), { pathname, method }),
        `${method} ${pathname}`,
      ).toThrow(/Permission denied|legacy operator endpoint/);
    }
  });

  it.each([
    ["POST", "/api/work-items"],
    ["POST", "/api/work-items/TASK-101/github-issue"],
    ["POST", "/api/work-items/TASK-101/link-github"],
    ["PATCH", "/api/work-items/TASK-101"],
  ])("identifies a stale agent client that calls legacy %s %s", (method, pathname) => {
    let error;

    try {
      authorizeManageRequest(agentRequest(method), {
        pathname,
        method,
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toMatchObject({
      statusCode: 403,
      code: "MANAGE_AGENT_CLIENT_OUTDATED",
      details: {
        legacyEndpoint: pathname,
        replacementEndpoint: method === "POST" && pathname === "/api/work-items"
          ? "/api/agent/tasks"
          : "/api/agent",
      },
    });
    expect(error.message).toMatch(/agent authenticated.*legacy operator endpoint.*\/api\/agent/is);
    expect(error.message).not.toMatch(/commercestreet|csc-workspace|origin\/master/i);
  });

  it("fails closed when a protected route has no registered policy", () => {
    expect(() => authorizeManageRequest(agentRequest(), {
      pathname: "/api/future-unregistered-route",
      method: "GET",
    })).toThrow(/No permission policy/);
  });

  it("fails closed when a known path receives an unregistered method", () => {
    expect(() => authorizeManageRequest(operatorRequest({ method: "DELETE", csrf: "1" }), {
      pathname: "/api/work-items",
      method: "DELETE",
    })).toThrow(/Method not allowed by the permission matrix/);
  });
});

describe("browser write protection", () => {
  it("requires the canonical header or an allowed exact Origin for cookie writes", () => {
    expect(() => requireBrowserWriteProtection(operatorRequest({ method: "POST" }), {
      baseUrl: "https://board.example.test",
    })).toThrow(/Browser write rejected/);
    expect(() => requireBrowserWriteProtection(operatorRequest({
      method: "POST",
      origin: "https://evil.example",
    }), {
      baseUrl: "https://board.example.test",
    })).toThrow(/Browser write rejected/);

    expect(() => requireBrowserWriteProtection(operatorRequest({
      method: "POST",
      csrf: "1",
    }), {
      baseUrl: "https://board.example.test",
    })).not.toThrow();
    expect(() => requireBrowserWriteProtection(operatorRequest({
      method: "PATCH",
      origin: "https://board.example.test",
    }), {
      baseUrl: "https://board.example.test",
    })).not.toThrow();
  });

  it("does not apply browser CSRF controls to bearer automation or safe reads", () => {
    expect(() => requireBrowserWriteProtection(agentRequest("POST"))).not.toThrow();
    expect(() => requireBrowserWriteProtection(operatorRequest({ method: "GET" }))).not.toThrow();
  });
});

describe("viewer bearer authorization", () => {
  beforeEach(() => {
    process.env.MANAGE_VIEWER_TOKEN = "viewer-token";
  });

  it("allows viewer reads of the workspace GET routes", () => {
    for (const pathname of [
      "/api/initiatives",
      "/api/work-items",
      "/api/github/sync",
      "/api/github/reconciliation",
    ]) {
      expect(
        () => authorizeManageRequest(viewerRequest("GET"), { pathname, method: "GET" }),
        pathname,
      ).not.toThrow();
    }
  });

  it("denies viewer writes", () => {
    for (const [method, pathname] of [
      ["POST", "/api/work-items"],
      ["PATCH", "/api/work-items/TASK-101"],
      ["POST", "/api/initiatives"],
      ["PATCH", "/api/initiatives/initiative-1"],
      ["POST", "/api/github/sync"],
      ["POST", "/api/github/reconciliation"],
      ["POST", "/api/github/link"],
      ["POST", "/api/github/issues/import"],
      ["POST", "/api/work-items/TASK-101/github-issue"],
      ["POST", "/api/work-items/TASK-101/link-github"],
      ["POST", "/api/agent/tasks/TASK-101/recovery"],
      ["POST", "/api/agent/tasks/TASK-101/notes"],
    ]) {
      expectDenied(viewerRequest(method), pathname, method, /Permission denied/);
    }
  });

  it("denies viewer access to agent routes for GET and POST", () => {
    for (const pathname of [
      "/api/agent/bootstrap",
      "/api/agent/next-key",
      "/api/agent/next",
      "/api/agent/tasks",
      "/api/agent/next/claim",
      "/api/agent/tasks/TASK-101",
      "/api/agent/tasks/TASK-101/status",
      "/api/agent/tasks/TASK-101/claim",
      "/api/agent/tasks/TASK-101/events",
      "/api/agent/tasks/TASK-101/heartbeat",
      "/api/agent/reset",
      "/agent/instructions.md",
      "/agent/TASK-101.md",
    ]) {
      expectDenied(viewerRequest("GET"), pathname, "GET");
      expectDenied(viewerRequest("POST"), pathname, "POST");
    }
  });

  it("denies viewer access to backups, system status, and saved views", () => {
    for (const [method, pathname] of [
      ["GET", "/api/system/status"],
      ["GET", "/api/backups"],
      ["POST", "/api/backups"],
      ["GET", "/api/backups/export"],
      ["POST", "/api/backups/snapshot-1/restore"],
      ["GET", "/api/saved-views"],
      ["POST", "/api/saved-views"],
      ["PATCH", "/api/saved-views/saved-view-1"],
      ["DELETE", "/api/saved-views/saved-view-1"],
    ]) {
      expectDenied(viewerRequest(method), pathname, method);
    }
  });

  it("does not apply CSRF checks to the viewer bearer", () => {
    expect(() => requireBrowserWriteProtection(viewerRequest("POST"))).not.toThrow();
  });
});

describe("unauthenticated bearer", () => {
  it("rejects a random bearer when the viewer token is unset", () => {
    delete process.env.MANAGE_VIEWER_TOKEN;
    expect(() => authorizeManageRequest(
      { method: "GET", headers: { authorization: "Bearer random-token" } },
      { pathname: "/api/work-items", method: "GET" },
    )).toThrow(/Authentication required/);
  });
});
