import { expect, it } from "vitest";
import { signupRedirectUrl } from "./signup-redirect";

it("sends signup verification to the production callback", () => {
  expect(signupRedirectUrl(null)).toBe(
    "https://waba.weko.pro/auth/callback?next=%2Fdashboard",
  );
});

it("preserves an invitation as a single path segment", () => {
  const url = new URL(signupRedirectUrl("abc/123&x"));
  expect(url.origin).toBe("https://waba.weko.pro");
  expect(url.searchParams.get("next")).toBe("/join/abc%2F123%26x");
});
