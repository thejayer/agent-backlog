import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listManageRuntimeFiles } from "./manage-runtime-files.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("listManageRuntimeFiles", () => {
  it("walks the server import graph without tests or missing files", () => {
    const files = listManageRuntimeFiles(repoRoot);

    expect(files).toContain("manage/server.mjs");
    expect(files).toContain("manage/server/httpPath.mjs");
    expect(files.some((file) => file.endsWith(".test.mjs"))).toBe(false);
    expect(files.some((file) => file.startsWith("manage/tests/") || file.includes("/tests/"))).toBe(false);

    for (const file of files) {
      expect(fs.existsSync(path.join(repoRoot, file)), file).toBe(true);
    }
  });
});
