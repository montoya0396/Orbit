import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { user } from "@/lib/db/schema";
import { sendEmail } from "@/lib/email/mailer";

import { migrateTestDb, testDb, truncateAll } from "../setup/db";

vi.mock("@/lib/email/mailer", () => ({ sendEmail: vi.fn() }));

vi.mock("@/lib/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db/client")>();
  const { testDb: db } = await import("../setup/db");
  return { ...actual, getDb: () => db };
});

type Auth = (typeof import("@/lib/auth/config"))["auth"];

let auth: Auth;

const CREDENTIALS = {
  name: "Jonathan Montoya",
  email: "jon@orbit.test",
  password: "Orbit-test-password1!",
};

/** Long enough for minPasswordLength, but missing required classes. */
const WEAK_PASSWORD = "Orbitxxxx";

/** The status and message from a rejected `auth.api` call. */
async function failureOf(
  call: Promise<unknown>,
): Promise<{ status: unknown; message: unknown }> {
  try {
    await call;
  } catch (error) {
    const failure = error as {
      status?: unknown;
      message?: unknown;
      body?: { message?: unknown };
    };
    return {
      status: failure.status,
      message: failure.body?.message ?? failure.message,
    };
  }
  throw new Error("Expected the call to fail, but it resolved");
}

async function readUser(email: string) {
  const [row] = await testDb.select().from(user).where(eq(user.email, email));
  return row;
}

/** The link Better Auth handed to the mailer for the most recent send. */
function lastEmailedUrl(): string {
  const last = vi.mocked(sendEmail).mock.calls.at(-1)?.[0];
  if (!last) throw new Error("No email was sent");
  const match = last.text.match(/https?:\/\/\S+/);
  if (!match) throw new Error(`No link in email: ${last.text}`);
  return match[0];
}

async function signUpVerifiedUser(): Promise<void> {
  await auth.api.signUpEmail({ body: CREDENTIALS });
  const token = new URL(lastEmailedUrl()).searchParams.get("token");
  if (!token) throw new Error("No verification token in email");
  await auth.api.verifyEmail({ query: { token } });
  vi.mocked(sendEmail).mockClear();
}

/** Signs in and hands back the cookie a browser would carry afterwards. */
async function signInWithCookie(password: string): Promise<Headers> {
  const { headers } = await auth.api.signInEmail({
    body: { email: CREDENTIALS.email, password },
    returnHeaders: true,
  });
  const cookies = headers.getSetCookie().map((c) => c.split(";")[0]);
  if (cookies.length === 0) throw new Error("Sign-in set no session cookie");
  return new Headers({ cookie: cookies.join("; ") });
}

describe("password policy enforcement", () => {
  beforeAll(async () => {
    await migrateTestDb();
    process.env.BETTER_AUTH_SECRET ??= "orbit-test-secret-value-0123456789";
    process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
    ({ auth } = await import("@/lib/auth/config"));
  });

  beforeEach(async () => {
    await truncateAll();
    vi.mocked(sendEmail).mockClear();
  });

  it("rejects sign-up when the password is long enough but missing a required class", async () => {
    const failure = await failureOf(
      auth.api.signUpEmail({
        body: { ...CREDENTIALS, password: WEAK_PASSWORD },
      }),
    );

    expect(failure.status).toBe("BAD_REQUEST");
    expect(String(failure.message)).toMatch(/Password does not meet policy/);
    expect(await readUser(CREDENTIALS.email)).toBeUndefined();
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("accepts sign-up when the password meets the policy", async () => {
    const result = await auth.api.signUpEmail({ body: CREDENTIALS });

    expect(result.user.email).toBe(CREDENTIALS.email);
    expect(await readUser(CREDENTIALS.email)).toBeDefined();
  });

  it("rejects change-password when the new password fails composition", async () => {
    await signUpVerifiedUser();
    const headers = await signInWithCookie(CREDENTIALS.password);

    const failure = await failureOf(
      auth.api.changePassword({
        body: {
          currentPassword: CREDENTIALS.password,
          newPassword: WEAK_PASSWORD,
          revokeOtherSessions: true,
        },
        headers,
      }),
    );

    expect(failure.status).toBe("BAD_REQUEST");
    expect(String(failure.message)).toMatch(/Password does not meet policy/);

    // Old password still works.
    const stillWorks = await signInWithCookie(CREDENTIALS.password);
    expect(
      (await auth.api.getSession({ headers: stillWorks }))?.user.email,
    ).toBe(CREDENTIALS.email);
  });
});
