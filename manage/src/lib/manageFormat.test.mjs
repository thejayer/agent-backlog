import { describe, expect, it } from "vitest";
import { safeExternalUrl } from "./manageFormat.mjs";

describe("safeExternalUrl", () => {
  it("accepts http and https URLs", () => {
    expect(safeExternalUrl("https://github.com/your-org/web-app/pull/101")).toBe(
      "https://github.com/your-org/web-app/pull/101",
    );
    expect(safeExternalUrl("http://127.0.0.1:5186/agent/TASK-101.md")).toBe(
      "http://127.0.0.1:5186/agent/TASK-101.md",
    );
  });

  it("returns an empty string for empty or blank values", () => {
    expect(safeExternalUrl("")).toBe("");
    expect(safeExternalUrl("   ")).toBe("");
    expect(safeExternalUrl(null)).toBe("");
    expect(safeExternalUrl(undefined)).toBe("");
  });

  it("rejects javascript, data, vbscript, and other non-http schemes", () => {
    expect(safeExternalUrl("javascript:alert(1)")).toBe("");
    expect(safeExternalUrl("JAVASCRIPT:alert(1)")).toBe("");
    expect(safeExternalUrl("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeExternalUrl("vbscript:MsgBox(1)")).toBe("");
    expect(safeExternalUrl("file:///etc/passwd")).toBe("");
  });

  it("rejects relative and malformed values so they are not rendered as hrefs", () => {
    expect(safeExternalUrl("/api/backups/export")).toBe("");
    expect(safeExternalUrl("not a url")).toBe("");
    expect(safeExternalUrl("://github.com")).toBe("");
  });
});
