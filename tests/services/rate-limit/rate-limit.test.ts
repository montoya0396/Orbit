import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { rateLimit } from "@/lib/db/schema";
import {
  consumeRateLimit,
  RateLimitError,
} from "@/lib/services/rate-limit/rate-limit";

import { migrateTestDb, testDb, truncateAll } from "../../setup/db";

describe("consumeRateLimit", () => {
  beforeAll(migrateTestDb);
  beforeEach(truncateAll);

  const key = "test:bucket";
  const limit = { key, windowMs: 60_000, max: 3 };
  const t0 = 1_800_000_000_000;

  async function bucket(bucketKey = key) {
    const [row] = await testDb
      .select()
      .from(rateLimit)
      .where(eq(rateLimit.key, bucketKey));
    return row;
  }

  it("allows hits up to max and records them", async () => {
    for (let i = 0; i < 3; i += 1) {
      await consumeRateLimit(testDb, { ...limit, now: t0 + i });
    }

    expect(await bucket()).toMatchObject({ count: 3, lastRequest: t0 });
  });

  it("rejects at max with RATE_LIMITED and leaves the bucket untouched", async () => {
    for (let i = 0; i < 3; i += 1) {
      await consumeRateLimit(testDb, { ...limit, now: t0 });
    }

    const rejected = consumeRateLimit(testDb, { ...limit, now: t0 + 1_000 });
    await expect(rejected).rejects.toBeInstanceOf(RateLimitError);
    await expect(rejected).rejects.toMatchObject({ code: "RATE_LIMITED" });
    expect(await bucket()).toMatchObject({ count: 3, lastRequest: t0 });
  });

  it("reports when the window reopens on rejection", async () => {
    for (let i = 0; i < 3; i += 1) {
      await consumeRateLimit(testDb, { ...limit, now: t0 });
    }

    const rejected = consumeRateLimit(testDb, { ...limit, now: t0 + 1_000 });
    await expect(rejected).rejects.toMatchObject({
      retryAfterMs: 59_000,
      retryAfterSeconds: 59,
    });
  });

  it("rounds retryAfterSeconds up to whole seconds", async () => {
    for (let i = 0; i < 3; i += 1) {
      await consumeRateLimit(testDb, { ...limit, now: t0 });
    }

    await expect(
      consumeRateLimit(testDb, { ...limit, now: t0 + 1_500 }),
    ).rejects.toMatchObject({ retryAfterMs: 58_500, retryAfterSeconds: 59 });
    await expect(
      consumeRateLimit(testDb, { ...limit, now: t0 + 59_999 }),
    ).rejects.toMatchObject({ retryAfterMs: 1, retryAfterSeconds: 1 });
  });

  it("resets once the window has passed", async () => {
    for (let i = 0; i < 3; i += 1) {
      await consumeRateLimit(testDb, { ...limit, now: t0 });
    }
    await expect(
      consumeRateLimit(testDb, { ...limit, now: t0 + 59_999 }),
    ).rejects.toMatchObject({ code: "RATE_LIMITED" });

    const reopened = t0 + 60_000;
    await consumeRateLimit(testDb, { ...limit, now: reopened });

    expect(await bucket()).toMatchObject({ count: 1, lastRequest: reopened });
  });

  it("keeps separate buckets per key", async () => {
    for (let i = 0; i < 3; i += 1) {
      await consumeRateLimit(testDb, { ...limit, now: t0 });
    }

    await consumeRateLimit(testDb, { ...limit, key: "test:other", now: t0 });

    expect((await bucket("test:other"))?.count).toBe(1);
  });

  it("never lets concurrent callers exceed max", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () =>
        consumeRateLimit(testDb, { ...limit, now: t0 }),
      ),
    );

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(
      results.filter(
        (r) =>
          r.status === "rejected" && r.reason instanceof RateLimitError,
      ),
    ).toHaveLength(5);
    expect((await bucket())?.count).toBe(3);
  });

  it("works inside a transaction and rolls back with it", async () => {
    await expect(
      testDb.transaction(async (tx) => {
        await consumeRateLimit(tx, { ...limit, now: t0 });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");

    expect(await bucket()).toBeUndefined();
  });
});
