import { randomUUID } from "node:crypto";

import { eq, sql } from "drizzle-orm";

import type { OrbitExecutor } from "@/lib/db/client";
import { rateLimit } from "@/lib/db/schema";
import { DomainError } from "@/lib/domain-error";

export type RateLimitErrorCode = "RATE_LIMITED";

export class RateLimitError extends DomainError<RateLimitErrorCode> {
  readonly name = "RateLimitError";

  /** Milliseconds until the bucket's window reopens. */
  readonly retryAfterMs: number;

  constructor(
    message = "Too many requests. Try again later.",
    retryAfterMs = 0,
  ) {
    super("RATE_LIMITED", message);
    this.retryAfterMs = retryAfterMs;
  }

  /** Whole seconds for the HTTP `Retry-After` header (rounded up). */
  get retryAfterSeconds(): number {
    return Math.ceil(this.retryAfterMs / 1000);
  }
}

export interface RateLimit {
  windowMs: number;
  max: number;
}

/** Invite emails (create and resend) one user may trigger per window. */
export const INVITE_EMAIL_RATE_LIMIT: RateLimit = {
  windowMs: 3_600_000,
  max: 10,
};

export interface ConsumeRateLimitInput extends RateLimit {
  /** Caller-owned bucket key, e.g. `invite-email:user:${userId}`. */
  key: string;
  now?: number;
}

/**
 * Takes one hit from the `rate_limit` bucket for `key`, or throws
 * `RateLimitError` when the bucket already holds `max` hits.
 *
 * The window is fixed: `lastRequest` is when it opened, and it resets once
 * `windowMs` has passed. Rejected calls leave the bucket untouched. One
 * upsert does the check and the write, so concurrent callers serialize on the
 * row lock and cannot both take the last hit. Safe on a pool client or inside
 * a transaction; a rollback also returns the hit.
 */
export async function consumeRateLimit(
  db: OrbitExecutor,
  { key, windowMs, max, now = Date.now() }: ConsumeRateLimitInput,
): Promise<void> {
  const expired = sql`${rateLimit.lastRequest} + ${windowMs}::bigint <= ${now}::bigint`;

  const taken = await db
    .insert(rateLimit)
    .values({ id: randomUUID(), key, count: 1, lastRequest: now })
    .onConflictDoUpdate({
      target: rateLimit.key,
      set: {
        count: sql`case when ${expired} then 1 else ${rateLimit.count} + 1 end`,
        lastRequest: sql`case when ${expired} then ${now}::bigint else ${rateLimit.lastRequest} end`,
      },
      setWhere: sql`${expired} or ${rateLimit.count} < ${max}`,
    })
    .returning({ count: rateLimit.count });

  // The conflict branch is skipped when the bucket is full: no row comes back.
  if (taken.length > 0) return;

  const [bucket] = await db
    .select({ lastRequest: rateLimit.lastRequest })
    .from(rateLimit)
    .where(eq(rateLimit.key, key));
  const retryAfterMs = bucket
    ? Math.max(0, bucket.lastRequest + windowMs - now)
    : windowMs;
  throw new RateLimitError(undefined, retryAfterMs);
}
