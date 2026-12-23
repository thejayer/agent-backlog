#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(currentDir, "..");
const entryRel = "manage/server.mjs";
const RELATIVE_IMPORT = /(?:from\s+|import\s*\(\s*|import\s+)["'](\.[^"']+)["']/g;

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function posixRelative(from, to) {
  return path.relative(from, to).split(path.sep).join("/");
}

function resolveSpecifier(fromFile, specifier) {
  const withExt = path.extname(specifier) ? specifier : `${specifier}.mjs`;
  return path.resolve(path.dirname(fromFile), withExt);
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

    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Runtime import escapes the repository: ${rel}`);
    }

    if (rel.endsWith(".test.mjs")) {
      throw new Error(`Runtime graph includes a test file: ${rel}`);
    }

    seen.add(rel);
    files.push(rel);

    const source = stripJsComments(fs.readFileSync(file, "utf8"));
    for (const match of source.matchAll(RELATIVE_IMPORT)) {
      const resolved = resolveSpecifier(file, match[1]);
      const resolvedRel = posixRelative(resolvedRoot, resolved);

      if (resolvedRel.startsWith("..") || path.isAbsolute(resolvedRel)) {
        throw new Error(`Runtime import escapes the repository: ${match[1]}`);
      }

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
