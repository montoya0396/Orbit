/**
 * Shared caps for user-authored strings (titles, bodies, names).
 * Safe to import from client components (no Node-only APIs).
 */

import { z } from "zod";

export const MAX_TITLE_LENGTH = 200;
export const MAX_BODY_LENGTH = 8_000;
export const MAX_NAME_LENGTH = 80;

/** Trimmed required title, max {@link MAX_TITLE_LENGTH}. */
export function titleString(messageForEmpty: string) {
  return z
    .string()
    .trim()
    .min(1, messageForEmpty)
    .max(
      MAX_TITLE_LENGTH,
      `Title must be at most ${MAX_TITLE_LENGTH} characters`,
    );
}

/**
 * Optional body/description. Empty and absent are allowed;
 * only length is capped at {@link MAX_BODY_LENGTH}.
 */
export function optionalBodyString() {
  return z
    .string()
    .max(MAX_BODY_LENGTH, `Body must be at most ${MAX_BODY_LENGTH} characters`)
    .optional();
}

/** Trimmed required name, max {@link MAX_NAME_LENGTH}. */
export function nameString(messageForEmpty: string) {
  return z
    .string()
    .trim()
    .min(1, messageForEmpty)
    .max(
      MAX_NAME_LENGTH,
      `Name must be at most ${MAX_NAME_LENGTH} characters`,
    );
}
