import { safeExternalUrl } from "../src/lib/manageFormat.mjs";

export { safeExternalUrl };

const githubLinkUrlKeys = /^(url|html_url|bestPrUrl|evidenceUrl)$/i;

export function requireSafeHttpUrl(value, fieldName = "url") {
  const trimmed = String(value ?? "").trim();

  if (!trimmed) {
    return "";
  }

  if (!safeExternalUrl(trimmed)) {
    throw Object.assign(new Error(`${fieldName} must be an http or https URL`), { statusCode: 400 });
  }

  return trimmed;
}

export function requireSafeGithubLinks(links, fieldName = "githubLinks") {
  if (links == null || links === "") {
    return null;
  }

  if (typeof links !== "object") {
    throw Object.assign(new Error(`${fieldName} must be an object`), { statusCode: 400 });
  }

  return sanitizeGithubLinkUrlFields(links, fieldName);
}

function sanitizeGithubLinkUrlFields(value, path) {
  if (Array.isArray(value)) {
    return value.map((entry, index) => sanitizeGithubLinkUrlFields(entry, `${path}[${index}]`));
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const next = { ...value };

  for (const [key, child] of Object.entries(next)) {
    const childPath = `${path}.${key}`;

    if (githubLinkUrlKeys.test(key)) {
      next[key] = requireSafeHttpUrl(child, childPath);
      continue;
    }

    if (child && typeof child === "object") {
      next[key] = sanitizeGithubLinkUrlFields(child, childPath);
    }
  }

  return next;
}
