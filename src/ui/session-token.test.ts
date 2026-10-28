import { describe, expect, test } from "vitest";

import { isTokenShaped, tokenFromHash } from "@/ui/session-token";

const TOKEN = "a".repeat(64);

describe("tokenFromHash", () => {
  test("reads the token from a fragment with or without the leading #", () => {
    expect(tokenFromHash(`#token=${TOKEN}`)).toBe(TOKEN);
    expect(tokenFromHash(`token=${TOKEN}&x=1`)).toBe(TOKEN);
  });

  test.each(["", "#", "#token=", "#token=abc", `#token=${"A".repeat(64)}`, `#t=${TOKEN}`])(
    "returns null for %j",
    (hash) => {
      expect(tokenFromHash(hash)).toBeNull();
    },
  );
});

describe("isTokenShaped", () => {
  test("accepts 64 lowercase hex characters only", () => {
    expect(isTokenShaped(TOKEN)).toBe(true);
    expect(isTokenShaped(` ${TOKEN}`)).toBe(false);
    expect(isTokenShaped("g".repeat(64))).toBe(false);
  });
});
