import path from "node:path";

export function decodeRequestPathname(pathname) {
  try {
    return decodeURIComponent(String(pathname || ""));
  } catch {
    const error = new Error("Bad Request");
    error.statusCode = 400;
    throw error;
  }
}

export function isPathInsideRoot(absolutePath, root) {
  const resolvedRoot = path.resolve(root);
  const resolvedPath = path.resolve(absolutePath);
  return resolvedPath === resolvedRoot || resolvedPath.startsWith(`${resolvedRoot}${path.sep}`);
}

export function unhandledRequestError(error, { production = process.env.NODE_ENV === "production" } = {}) {
  const message = error instanceof Error ? error.message : String(error || "Internal server error");
  return {
    status: 500,
    body: production ? "Internal server error" : message || "Internal server error",
  };
}
