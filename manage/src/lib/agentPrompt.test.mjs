import { describe, expect, it } from "vitest";
import { buildAgentBootstrap, findNextMatchingWorkItem } from "./agentPrompt.mjs";

const CSC_LEAKAGE = /Commerce Street|csc-workspace|csc-crm|CSC-|COM-|commercestreet|Harbor|RegVault|gcloud|linear\.app\/.*COM-/i;

describe("agent bootstrap", () => {
  it("advertises packet room endpoints without CSC leakage", () => {
    const bootstrap = buildAgentBootstrap({
      baseUrl: "https://board.example.test",
    });

    expect(bootstrap.endpoints.events).toBe("https://board.example.test/api/agent/tasks/{key}/events");
    expect(bootstrap.endpoints.heartbeat).toBe("https://board.example.test/api/agent/tasks/{key}/heartbeat");
    expect(bootstrap.endpoints.githubSignals).toBe("https://board.example.test/api/packet-events/github");
    expect(JSON.stringify(bootstrap)).not.toMatch(CSC_LEAKAGE);
  });
});

describe("findNextMatchingWorkItem expired-lease pickup", () => {
  const staleLease = "2020-01-01T00:00:00.000Z";
  const ready = {
    key: "TASK-READY",
    status: "ready_for_agent",
    priority: "low",
    repo: "web-app",
    title: "Ready packet",
  };

  function packet(key, status) {
    return {
      key,
      status,
      priority: "urgent",
      repo: "web-app",
      title: `${status} packet`,
      leaseExpiresAt: staleLease,
    };
  }

  it("skips expired leases on done, needs_review, and blocked packets", () => {
    expect(findNextMatchingWorkItem([
      packet("TASK-DONE", "done"),
      packet("TASK-REVIEW", "needs_review"),
      packet("TASK-BLOCKED", "blocked"),
      ready,
    ]).key).toBe("TASK-READY");
  });

  it("still picks expired leases on claimed and in_progress packets", () => {
    expect(findNextMatchingWorkItem([
      packet("TASK-CLAIMED", "claimed"),
      ready,
    ]).key).toBe("TASK-CLAIMED");
    expect(findNextMatchingWorkItem([
      packet("TASK-PROGRESS", "in_progress"),
      ready,
    ]).key).toBe("TASK-PROGRESS");
  });

  it("does not reclaim draft packets that still have a stale lease timestamp", () => {
    expect(findNextMatchingWorkItem([
      packet("TASK-DRAFT", "draft"),
      ready,
    ]).key).toBe("TASK-READY");
  });
});
