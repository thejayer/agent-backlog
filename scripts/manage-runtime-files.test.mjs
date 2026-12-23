import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { listManageRuntimeFiles, scanRelativeModuleSpecifiers } from "./manage-runtime-files.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixtures = [];

function makeFixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manage-runtime-"));
  fixtures.push(dir);
  for (const [rel, contents] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, contents);
  }
  return dir;
}

afterEach(() => {
  while (fixtures.length > 0) {
    fs.rmSync(fixtures.pop(), { recursive: true, force: true });
  }
});

describe("scanRelativeModuleSpecifiers", () => {
  it("ignores comments that look like imports and collects real relative specifiers", () => {
    const source = `
      // from "./ghost.mjs"
      /* import "./ghost-block.mjs" */
      import "./side.js";
      export { x } from "./named.mjs";
      const text = 'from "./string.mjs"';
      await import(\`./dyn.mjs\`);
    `;
    expect(scanRelativeModuleSpecifiers(source)).toEqual([
      "./side.js",
      "./named.mjs",
      "./dyn.mjs",
    ]);
  });

  it("throws on interpolated relative dynamic imports", () => {
    expect(() => scanRelativeModuleSpecifiers("import(`./foo/${x}`)"))
      .toThrow(/interpolated dynamic import/);
  });

  it("finds dynamic imports inside export statements", () => {
    expect(scanRelativeModuleSpecifiers("export default function(){ return import(\"./lazy.mjs\"); }"))
      .toEqual(["./lazy.mjs"]);
    expect(scanRelativeModuleSpecifiers("export default () => import(\"./lazy2.mjs\")"))
      .toEqual(["./lazy2.mjs"]);
    expect(scanRelativeModuleSpecifiers("export const load = () => import(\"./lazy3.mjs\");"))
      .toEqual(["./lazy3.mjs"]);
  });
});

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

  it("skips comment ghosts, includes side-effect and static-template imports", () => {
    const dir = makeFixture({
      "manage/server.mjs": `
        // from "./ghost.mjs"
        import "./side.js";
        await import(\`./dyn.mjs\`);
      `,
      "manage/side.js": "export default 1;\n",
      "manage/dyn.mjs": "export default 1;\n",
    });

    expect(listManageRuntimeFiles(dir)).toEqual([
      "manage/dyn.mjs",
      "manage/server.mjs",
      "manage/side.js",
    ]);
  });

  it("throws when a relative import escapes the repository", () => {
    const dir = makeFixture({
      "manage/server.mjs": 'import "../../outside.mjs";\n',
    });

    expect(() => listManageRuntimeFiles(dir)).toThrow(/escapes the repository/);
  });

  it("allows in-repo directories whose names start with ..", () => {
    const dir = makeFixture({
      "manage/server.mjs": `
        import "./..foo/y.mjs";
        import "../..foo/z.mjs";
      `,
      "manage/..foo/y.mjs": "export default 1;\n",
      "..foo/z.mjs": "export default 1;\n",
    });

    expect(listManageRuntimeFiles(dir)).toEqual([
      "..foo/z.mjs",
      "manage/..foo/y.mjs",
      "manage/server.mjs",
    ]);
  });

  it("throws when a runtime file is a symlink", () => {
    const dir = makeFixture({
      "manage/server.mjs": 'import "./linked.mjs";\n',
      "manage/real.mjs": "export default 1;\n",
    });
    fs.symlinkSync("real.mjs", path.join(dir, "manage/linked.mjs"));

    expect(() => listManageRuntimeFiles(dir)).toThrow(/symlinks/);
  });

  it("includes files reached only via export-statement dynamic imports", () => {
    const dir = makeFixture({
      "manage/server.mjs": `
        export default function load() { return import("./lazy.mjs"); }
        export const other = () => import("./lazy2.mjs");
      `,
      "manage/lazy.mjs": "export default 1;\n",
      "manage/lazy2.mjs": "export default 1;\n",
    });

    expect(listManageRuntimeFiles(dir)).toEqual([
      "manage/lazy.mjs",
      "manage/lazy2.mjs",
      "manage/server.mjs",
    ]);
  });

  it("throws when a runtime path walks through a symlinked directory", () => {
    const dir = makeFixture({
      "manage/server.mjs": 'import "./linked/leaf.mjs";\n',
    });
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "manage-runtime-outside-"));
    fixtures.push(outside);
    fs.writeFileSync(path.join(outside, "leaf.mjs"), "export default 1;\n");
    fs.symlinkSync(outside, path.join(dir, "manage/linked"));

    expect(() => listManageRuntimeFiles(dir)).toThrow(/symlinks/);
  });
});
