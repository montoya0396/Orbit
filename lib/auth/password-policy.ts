/**
 * Password policy shared by Better Auth and the client forms.
 *
 * Special character: any non-alphanumeric, non-whitespace character
 * (`/[^A-Za-z0-9\s]/`). Safe to import from client components (no Node-only APIs).
 */

export const MIN_PASSWORD_LENGTH = 8;

export type PasswordRuleId = "length" | "uppercase" | "digit" | "special";

export type PasswordRule = {
  id: PasswordRuleId;
  label: string;
};

export type PasswordRuleResult = PasswordRule & { met: boolean };

/** Stable rule ids and short labels for a UI checklist. */
export const PASSWORD_RULES: readonly PasswordRule[] = [
  { id: "length", label: `At least ${MIN_PASSWORD_LENGTH} characters` },
  { id: "uppercase", label: "At least 1 uppercase letter" },
  { id: "digit", label: "At least 1 digit" },
  { id: "special", label: "At least 1 special character" },
];

const UPPERCASE = /[A-Z]/;
const DIGIT = /[0-9]/
const SPECIAL = /[^A-Za-z0-9\s]/;

function ruleMet(id: PasswordRuleId, password: string): boolean {
  switch (id) {
    case "length":
      return password.length >= MIN_PASSWORD_LENGTH;
    case "uppercase":
      return UPPERCASE.test(password);
    case "digit":
      return DIGIT.test(password);
    case "special":
      return SPECIAL.test(password);
  }
}

/** Per-rule checklist results for live UI feedback. */
export function evaluatePassword(password: string): PasswordRuleResult[] {
  return PASSWORD_RULES.map((rule) => ({
    ...rule,
    met: ruleMet(rule.id, password),
  }));
}

export function passwordMeetsPolicy(password: string): boolean {
  return evaluatePassword(password).every((rule) => rule.met);
}

/**
 * Throws when any rule fails. Message lists unmet requirements
 * (stable wording for auth forms / API).
 */
export function assertPasswordPolicy(password: string): void {
  const unmet = evaluatePassword(password).filter((rule) => !rule.met);
  if (unmet.length === 0) return;

  const details = unmet.map((rule) => rule.label.toLowerCase()).join(", ");
  throw new Error(`Password does not meet policy: ${details}.`);
}
