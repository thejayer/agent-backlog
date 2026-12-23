#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(currentDir, "..");
const entryRel = "manage/server.mjs";

function posixRelative(from, to) {
  return path.relative(from, to).split(path.sep).join("/");
}

function pathEscapesRepository(rel) {
  const normalized = String(rel || "").split(path.sep).join("/");
  return normalized === ".." || normalized.startsWith("../") || path.isAbsolute(rel);
}

function resolveSpecifier(fromFile, specifier) {
  const withExt = path.extname(specifier) ? specifier : `${specifier}.mjs`;
  return path.resolve(path.dirname(fromFile), withExt);
}

function isIdentChar(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

function canStartRegex(lastSignificant) {
  return lastSignificant === ""
    || /[({\[,;:?!~&|*%^<>+=-]/.test(lastSignificant)
    || [
      "return",
      "case",
      "throw",
      "typeof",
      "delete",
      "void",
      "new",
      "in",
      "of",
      "instanceof",
    ].includes(lastSignificant);
}

export function scanRelativeModuleSpecifiers(source) {
  const text = String(source || "");
  const n = text.length;
  const specifiers = [];
  let i = 0;
  let lastSignificant = "";

  function peek() {
    return text[i] || "";
  }

  function startsWith(value) {
    return text.startsWith(value, i);
  }

  function skipLineComment() {
    i += 2;
    while (i < n && text[i] !== "\n") {
      i += 1;
    }
  }

  function skipBlockComment() {
    i += 2;
    while (i + 1 < n && !(text[i] === "*" && text[i + 1] === "/")) {
      i += 1;
    }
    i = Math.min(n, i + 2);
  }

  function readQuoted(quote) {
    i += 1;
    let value = "";
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        value += ch + (text[i + 1] || "");
        i += 2;
        continue;
      }
      if (ch === quote) {
        i += 1;
        return value;
      }
      if (ch === "\n" && quote !== "`") {
        break;
      }
      value += ch;
      i += 1;
    }
    return value;
  }

  function skipTemplate() {
    i += 1;
    let depth = 0;
    let interpolated = false;
    const innerStart = i;
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "`" && depth === 0) {
        const raw = text.slice(innerStart, i);
        i += 1;
        return { interpolated, raw };
      }
      if (ch === "$" && text[i + 1] === "{") {
        interpolated = true;
        depth += 1;
        i += 2;
        continue;
      }
      if (ch === "}" && depth > 0) {
        depth -= 1;
        i += 1;
        continue;
      }
      if (depth > 0 && (ch === "'" || ch === "\"")) {
        readQuoted(ch);
        continue;
      }
      i += 1;
    }
    return { interpolated, raw: text.slice(innerStart, i) };
  }

  function skipRegex() {
    i += 1;
    let inClass = false;
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === "[") {
        inClass = true;
        i += 1;
        continue;
      }
      if (ch === "]" && inClass) {
        inClass = false;
        i += 1;
        continue;
      }
      if (ch === "/" && !inClass) {
        i += 1;
        while (i < n && /[a-z]/i.test(text[i])) {
          i += 1;
        }
        return;
      }
      if (ch === "\n") {
        return;
      }
      i += 1;
    }
  }

  function skipWsAndComments() {
    while (i < n) {
      const ch = text[i];
      if (/\s/.test(ch)) {
        i += 1;
        continue;
      }
      if (startsWith("//")) {
        skipLineComment();
        continue;
      }
      if (startsWith("/*")) {
        skipBlockComment();
        continue;
      }
      return;
    }
  }

  function readIdent() {
    const start = i;
    while (i < n && isIdentChar(text[i])) {
      i += 1;
    }
    return text.slice(start, i);
  }

  function collectSpecifier(raw, { interpolated = false } = {}) {
    const value = String(raw || "");
    if (!value.startsWith(".")) {
      return;
    }
    if (interpolated) {
      throw new Error(`Runtime graph refuses interpolated dynamic import: ${value}`);
    }
    specifiers.push(value);
  }

  function parseFromSpecifier() {
    skipWsAndComments();
    const ch = peek();
    if (ch === "'" || ch === "\"") {
      collectSpecifier(readQuoted(ch));
      return;
    }
    if (ch === "`") {
      const template = skipTemplate();
      collectSpecifier(template.raw, { interpolated: template.interpolated });
    }
  }

  function parseDynamicImportCall() {
    i += 1;
    skipWsAndComments();
    const next = peek();
    if (next === "'" || next === "\"") {
      collectSpecifier(readQuoted(next));
    } else if (next === "`") {
      const template = skipTemplate();
      collectSpecifier(template.raw, { interpolated: template.interpolated });
    }
    lastSignificant = ")";
  }

  function parseImportOrExport(kind) {
    skipWsAndComments();
    const ch = peek();

    if (kind === "import" && ch === ".") {
      lastSignificant = "import";
      return;
    }

    if (kind === "import" && ch === "(") {
      parseDynamicImportCall();
      return;
    }

    if (kind === "import" && (ch === "'" || ch === "\"")) {
      collectSpecifier(readQuoted(ch));
      lastSignificant = "string";
      return;
    }

    let depth = 0;
    while (i < n) {
      skipWsAndComments();
      if (i >= n) {
        return;
      }
      const next = peek();
      if (next === "'" || next === "\"") {
        readQuoted(next);
        lastSignificant = "string";
        continue;
      }
      if (next === "`") {
        skipTemplate();
        lastSignificant = "string";
        continue;
      }
      if (next === "/" && canStartRegex(lastSignificant)) {
        skipRegex();
        lastSignificant = "regex";
        continue;
      }
      if (next === "(" || next === "{" || next === "[") {
        depth += 1;
        lastSignificant = next;
        i += 1;
        continue;
      }
      if (next === ")" || next === "}" || next === "]") {
        depth = Math.max(0, depth - 1);
        lastSignificant = next;
        i += 1;
        continue;
      }
      if (next === ";" && depth === 0) {
        lastSignificant = ";";
        i += 1;
        return;
      }
      if (isIdentChar(next)) {
        const ident = readIdent();
        lastSignificant = ident;
        if (ident === "from" && depth === 0) {
          parseFromSpecifier();
          return;
        }
        if (ident === "import") {
          skipWsAndComments();
          if (peek() === "(") {
            parseDynamicImportCall();
          }
          continue;
        }
        continue;
      }
      lastSignificant = next;
      i += 1;
    }
  }

  while (i < n) {
    skipWsAndComments();
    if (i >= n) {
      break;
    }
    const ch = peek();
    if (ch === "'" || ch === "\"") {
      readQuoted(ch);
      lastSignificant = "string";
      continue;
    }
    if (ch === "`") {
      skipTemplate();
      lastSignificant = "string";
      continue;
    }
    if (ch === "/" && canStartRegex(lastSignificant)) {
      skipRegex();
      lastSignificant = "regex";
      continue;
    }
    if (isIdentChar(ch)) {
      const ident = readIdent();
      if (ident === "import" || ident === "export") {
        parseImportOrExport(ident);
        lastSignificant = ident;
        continue;
      }
      lastSignificant = ident;
      continue;
    }
    lastSignificant = ch;
    i += 1;
  }

  return specifiers;
}

function assertNotSymlink(absPath, label) {
  let stat;
  try {
    stat = fs.lstatSync(absPath);
  } catch (error) {
    if (error && error.code === "ENOENT") {
      throw error;
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    throw new Error(`Runtime graph refuses symlinks: ${label}`);
  }
}

function assertNoSymlinksAlongPath(absPath, root) {
  const resolvedRoot = path.resolve(root);
  const resolvedFile = path.resolve(absPath);
  const rel = path.relative(resolvedRoot, resolvedFile);
  if (pathEscapesRepository(rel)) {
    throw new Error(`Runtime import escapes the repository: ${rel}`);
  }

  let current = resolvedRoot;
  const parts = rel.split(path.sep).filter(Boolean);
  for (const part of parts) {
    current = path.join(current, part);
    assertNotSymlink(current, posixRelative(resolvedRoot, current));
  }
}

export function listManageRuntimeFiles(root = defaultRoot) {
  const resolvedRoot = path.resolve(root);
  const files = [];
  const seen = new Set();
  const queue = [path.resolve(resolvedRoot, entryRel)];

  while (queue.length > 0) {
    const file = queue.shift();
    const rel = posixRelative(resolvedRoot, file);

    if (seen.has(rel)) {
      continue;
    }

    if (pathEscapesRepository(rel)) {
      throw new Error(`Runtime import escapes the repository: ${rel}`);
    }

    if (rel.endsWith(".test.mjs")) {
      throw new Error(`Runtime graph includes a test file: ${rel}`);
    }

    assertNoSymlinksAlongPath(file, resolvedRoot);
    seen.add(rel);
    files.push(rel);

    const source = fs.readFileSync(file, "utf8");
    for (const specifier of scanRelativeModuleSpecifiers(source)) {
      const resolved = resolveSpecifier(file, specifier);
      const resolvedRel = posixRelative(resolvedRoot, resolved);

      if (pathEscapesRepository(resolvedRel)) {
        throw new Error(`Runtime import escapes the repository: ${specifier}`);
      }

      assertNoSymlinksAlongPath(resolved, resolvedRoot);

      if (!seen.has(resolvedRel)) {
        queue.push(resolved);
      }
    }
  }

  return files.sort();
}

export function copyManageRuntimeFiles(dest, root = defaultRoot) {
  const resolvedDest = path.resolve(dest);
  const files = listManageRuntimeFiles(root);

  for (const rel of files) {
    const destPath = path.join(resolvedDest, rel);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(path.join(root, rel), destPath);
  }

  return files;
}

function invokedDirectly() {
  const entry = process.argv[1];
  return Boolean(entry) && pathToFileURL(path.resolve(entry)).href === import.meta.url;
}

if (invokedDirectly()) {
  const copyIndex = process.argv.indexOf("--copy");
  if (copyIndex !== -1) {
    const dest = process.argv[copyIndex + 1];
    if (!dest) {
      throw new Error("manage-runtime-files: --copy requires a destination directory");
    }
    const files = copyManageRuntimeFiles(dest);
    console.log(`Copied ${files.length} manage runtime files to ${path.resolve(dest)}`);
  } else {
    console.log(listManageRuntimeFiles().join("\n"));
  }
}
