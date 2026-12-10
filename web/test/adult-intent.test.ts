// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { adultIntentAt, forgetAdultIntent, rememberAdultIntent } from "../src/lib/adult-intent";

const target = "/123/?lang=ja&mode=sandbox";
beforeEach(() => sessionStorage.clear());

it("resumes only on the same path and query, independent of the fragment", () => {
  rememberAdultIntent(target + "#opening", 1000);
  expect(adultIntentAt(target + "#details", 2000)).toBe("return");
  forgetAdultIntent();
  expect(adultIntentAt(target, 2000)).toBeNull();
});

it("keeps the intent through login and callback, then discards it after navigation elsewhere", () => {
  rememberAdultIntent(target, 1000);
  expect(adultIntentAt("/login?lang=ja", 2000, { loginReturn: target })).toBe("in-flight");
  expect(adultIntentAt("/auth/callback?code=fixture", 2001, { callback: true })).toBe("in-flight");
  expect(adultIntentAt("/124/?lang=ja", 2002)).toBeNull();
  expect(adultIntentAt(target, 2003)).toBeNull();
});

it("expires an old intent and a login for a different destination", () => {
  rememberAdultIntent(target, 1000);
  expect(adultIntentAt(target, 1000 + 15 * 60_000 + 1)).toBeNull();
  rememberAdultIntent(target, 2000);
  expect(adultIntentAt("/login", 2001, { loginReturn: "/" })).toBeNull();
  expect(adultIntentAt(target, 2002)).toBeNull();
});
