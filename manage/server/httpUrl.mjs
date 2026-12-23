import { safeExternalUrl } from "../src/lib/manageFormat.mjs";

export { safeExternalUrl };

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
