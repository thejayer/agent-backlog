import { describe, expect, it } from "vitest";
import { authErrorFromSearch } from "./authError.mjs";

describe("authErrorFromSearch", () => {
  it("returns the already-decoded query value without a second decodeURIComponent", () => {
    expect(authErrorFromSearch("?auth_error=%25")).toBe("%");
    expect(authErrorFromSearch("?auth_error=login+failed")).toBe("login failed");
    expect(authErrorFromSearch("")).toBe("");
  });

  it("does not throw on malformed percent-encoding", () => {
    expect(() => authErrorFromSearch("?auth_error=%E0%A4%A")).not.toThrow();
    expect(typeof authErrorFromSearch("?auth_error=%E0%A4%A")).toBe("string");
  });
});
