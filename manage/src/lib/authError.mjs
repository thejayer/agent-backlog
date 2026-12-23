export function authErrorFromSearch(search = "") {
  return new URLSearchParams(search).get("auth_error") || "";
}
