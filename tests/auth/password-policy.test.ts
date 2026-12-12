import { describe, expect, it } from "vitest";

import {
  MIN_PASSWORD_LENGTH,
  PASSWORD_RULES,
  assertPasswordPolicy,
  evaluatePassword,
  passwordMeetsPolicy,
} from "@/lib/auth/password-policy";

const GOOD = "Orbit1!xx";

function metById(password: string): Record<string, boolean> {
  return Object.fromEntries(
    evaluatePassword(password).map((rule) => [rule.id, rule.met]),
  );
}

describe("password policy", () => {
  it("exports MIN_PASSWORD_LENGTH as 8", () => {
    expect(MIN_PASSWORD_LENGTH).toBe(8);
  });

  it("exposes stable rule ids and labels", () => {
    expect(PASSWORD_RULES.map((rule) => rule.id)).toEqual([
      "length",
      "uppercase",
      "digit",
      "special",
    ]);
    expect(PASSWORD_RULES.every((rule) => rule.label.length > 0)).toBe(true);
  });

  it("passes all rules for a good password", () => {
    expect(metById(GOOD)).toEqual({
      length: true,
      uppercase: true,
      digit: true,
      special: true,
    });
    expect(passwordMeetsPolicy(GOOD)).toBe(true);
  });

  it("fails length only", () => {
    const password = "Or1!"; // short, has upper/digit/special
    expect(metById(password)).toEqual({
      length: false,
      uppercase: true,
      digit: true,
      special: true,
    });
    expect(passwordMeetsPolicy(password)).toBe(false);
  });

  it("fails missing uppercase", () => {
    const password = "orbit1!xx";
    expect(metById(password)).toEqual({
      length: true,
      uppercase: false,
      digit: true,
      special: true,
    });
    expect(passwordMeetsPolicy(password)).toBe(false);
  });

  it("fails missing digit", () => {
    const password = "Orbit!xxx";
    expect(metById(password)).toEqual({
      length: true,
      uppercase: true,
      digit: false,
      special: true,
    });
    expect(passwordMeetsPolicy(password)).toBe(false);
  });

  it("fails missing special", () => {
    const password = "Orbit1xxx";
    expect(metById(password)).toEqual({
      length: true,
      uppercase: true,
      digit: true,
      special: false,
    });
    expect(passwordMeetsPolicy(password)).toBe(false);
  });

  it("evaluatePassword reflects each rule independently", () => {
    // Only length met
    expect(metById("abcdefghi")).toMatchObject({
      length: true,
      uppercase: false,
      digit: false,
      special: false,
    });
    // Only uppercase met (and not length)
    expect(metById("A")).toMatchObject({
      length: false,
      uppercase: true,
      digit: false,
      special: false,
    });
    // Whitespace alone does not count as special
    expect(metById("Orbit1 xx")).toMatchObject({
      length: true,
      uppercase: true,
      digit: true,
      special: false,
    });
  });

  it("assertPasswordPolicy returns void on good password", () => {
    expect(assertPasswordPolicy(GOOD)).toBeUndefined();
  });

  it("assertPasswordPolicy throws a clear message on bad password", () => {
    expect(() => assertPasswordPolicy("short")).toThrow(
      /Password does not meet policy:/,
    );
    expect(() => assertPasswordPolicy("orbitxxxx")).toThrow(
      /uppercase|digit|special/i,
    );
  });
});
