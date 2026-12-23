import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireSafeHttpUrl } from "./httpUrl.mjs";
import { createWorkItem, patchWorkItem, resetWorkItems, updateTaskStatus } from "./workStore.mjs";

describe("requireSafeHttpUrl", () => {
  it("accepts empty strings and http(s) URLs", () => {
    expect(requireSafeHttpUrl("")).toBe("");
    expect(requireSafeHttpUrl("   ")).toBe("");
    expect(requireSafeHttpUrl("https://github.com/your-org/web-app/pull/101", "githubPrUrl"))
      .toBe("https://github.com/your-org/web-app/pull/101");
    expect(requireSafeHttpUrl("http://example.test/issue/1", "githubIssueUrl"))
      .toBe("http://example.test/issue/1");
  });

  it("rejects javascript, data, and vbscript URLs with a 400", () => {
    for (const value of ["javascript:alert(1)", "data:text/html,hi", "vbscript:MsgBox(1)"]) {
      expect(() => requireSafeHttpUrl(value, "githubPrUrl")).toThrow(expect.objectContaining({
        message: "githubPrUrl must be an http or https URL",
        statusCode: 400,
      }));
    }
  });
});

describe("workStore URL write paths", () => {
  let dataDir;

  beforeEach(async () => {
    dataDir = mkdtempSync(path.join(os.tmpdir(), "agent-backlog-urls-"));
    process.env.MANAGE_DATA_DIR = dataDir;
    process.env.MANAGE_AUTO_SNAPSHOTS = "false";
    await resetWorkItems();
  });

  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("creates packets with valid or empty GitHub URLs", async () => {
    const empty = await createWorkItem({ title: "Empty urls", repo: "web-app", githubPrUrl: "", githubIssueUrl: "" });
    expect(empty.workItem.githubPrUrl).toBe("");
    expect(empty.workItem.githubIssueUrl).toBe("");

    const created = await createWorkItem({
      title: "Safe urls",
      repo: "web-app",
      githubPrUrl: "https://github.com/your-org/web-app/pull/101",
      githubIssueUrl: "https://github.com/your-org/web-app/issues/9",
    });
    expect(created.workItem.githubPrUrl).toBe("https://github.com/your-org/web-app/pull/101");
    expect(created.workItem.githubIssueUrl).toBe("https://github.com/your-org/web-app/issues/9");
  });

  it("rejects stored javascript, data, and vbscript URLs on create, patch, and status", async () => {
    await expect(createWorkItem({
      title: "XSS create",
      repo: "web-app",
      githubPrUrl: "javascript:alert(1)",
    })).rejects.toMatchObject({ statusCode: 400 });

    await expect(createWorkItem({
      title: "XSS issue",
      repo: "web-app",
      githubIssueUrl: "data:text/html,<script>alert(1)</script>",
    })).rejects.toMatchObject({ statusCode: 400 });

    await expect(patchWorkItem("TASK-101", {
      githubPrUrl: "vbscript:MsgBox(1)",
    })).rejects.toMatchObject({ statusCode: 400 });

    await expect(updateTaskStatus("TASK-101", {
      status: "in_progress",
      githubPrUrl: "javascript:alert(1)",
    })).rejects.toMatchObject({ statusCode: 400 });
  });

  it("accepts a valid https PR URL on the status write path", async () => {
    const result = await updateTaskStatus("TASK-101", {
      status: "in_progress",
      githubPrUrl: "https://github.com/your-org/web-app/pull/101",
    });
    expect(result.workItem.githubPrUrl).toBe("https://github.com/your-org/web-app/pull/101");
  });
});
