import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveAppAccess } from "@/lib/auth/access";
import { APP_PATH, VERIFY_EMAIL_PATH } from "@/lib/auth/paths";
import { section, session, space, spaceMember, user } from "@/lib/db/schema";
import { sendEmail } from "@/lib/email/mailer";
import { TIMEZONE_COOKIE } from "@/lib/timezone";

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

/** The link Better Auth handed to the mailer for the most recent send. */
function lastEmailedUrl(): string {
  const calls = vi.mocked(sendEmail).mock.calls;
  const last = calls.at(-1)?.[0];
  if (!last) throw new Error("No email was sent");
  const match = last.text.match(/https?:\/\/\S+/);
  if (!match) throw new Error(`No link in email: ${last.text}`);
  return match[0];
}

/** The button link as a mail client would request it, entities decoded. */
function lastEmailedHref(): string {
  const last = vi.mocked(sendEmail).mock.calls.at(-1)?.[0];
  if (!last) throw new Error("No email was sent");
  const match = last.html.match(/href="([^"]+)"/);
  if (!match) throw new Error("No link in email html");
  return match[1].replace(/&amp;/g, "&");
}

async function readUser(email: string) {
  const [row] = await testDb.select().from(user).where(eq(user.email, email));
  return row;
}

async function countSessions(userId: string): Promise<number> {
  const rows = await testDb
    .select()
    .from(session)
    .where(eq(session.userId, userId));
  return rows.length;
}

async function personalSpaces(userId: string) {
  return testDb
    .select()
    .from(space)
    .where(and(eq(space.createdBy, userId), eq(space.isPersonal, true)));
}

async function verificationToken(): Promise<string> {
  const token = new URL(lastEmailedUrl()).searchParams.get("token");
  if (!token) throw new Error("No verification token in email");
  return token;
}

describe("email/password sign-up", () => {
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

  it("emails a verification link and withholds the session until it is used", async () => {
    const result = await auth.api.signUpEmail({ body: CREDENTIALS });

    // No session token: the address has to be verified first (spec §3).
    expect(result.token).toBeNull();

    const created = await readUser(CREDENTIALS.email);
    expect(created.emailVerified).toBe(false);

    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendEmail).mock.calls[0][0].to).toBe(CREDENTIALS.email);
    expect(lastEmailedUrl()).toContain("/api/auth/verify-email?token=");

    // The gate keeps that user out of the app shell.
    const access = resolveAppAccess({
      session: { user: created },
    });
    expect(access).toEqual({
      allowed: false,
      redirectTo: VERIFY_EMAIL_PATH,
    });
  });

  it("resends to a known address without revealing whether an address exists", async () => {
    await auth.api.signUpEmail({ body: CREDENTIALS });
    vi.mocked(sendEmail).mockClear();

    const known = await auth.api.sendVerificationEmail({
      body: { email: CREDENTIALS.email, callbackURL: APP_PATH },
    });
    expect(sendEmail).toHaveBeenCalledTimes(1);

    vi.mocked(sendEmail).mockClear();
    const unknown = await auth.api.sendVerificationEmail({
      body: { email: "nobody@orbit.test", callbackURL: APP_PATH },
    });

    expect(unknown).toEqual(known);
    expect(unknown).toEqual({ status: true });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("creates one Personal Space when verification signs the user in", async () => {
    await auth.api.signUpEmail({ body: CREDENTIALS });
    const pending = await readUser(CREDENTIALS.email);
    expect(await personalSpaces(pending.id)).toHaveLength(0);

    await auth.api.verifyEmail({ query: { token: await verificationToken() } });

    const verified = await readUser(CREDENTIALS.email);
    expect(verified.emailVerified).toBe(true);
    expect(await countSessions(verified.id)).toBe(1);

    const access = resolveAppAccess({ session: { user: verified } });
    expect(access.allowed).toBe(true);

    const spaces = await testDb.select().from(space);
    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toMatchObject({
      name: "Personal",
      isPersonal: true,
      createdBy: verified.id,
    });

    const sections = await testDb
      .select()
      .from(section)
      .where(eq(section.spaceId, spaces[0].id))
      .orderBy(section.sortOrder);
    expect(sections.map((row) => row.kind)).toEqual(["daily", "monthlies"]);
    expect(sections.every((row) => row.isSystem)).toBe(true);

    const members = await testDb
      .select()
      .from(spaceMember)
      .where(eq(spaceMember.spaceId, spaces[0].id));
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ userId: verified.id, role: "owner" });
  });

  it("does not create a second Personal Space on another sign-in", async () => {
    await auth.api.signUpEmail({ body: CREDENTIALS });
    await auth.api.verifyEmail({ query: { token: await verificationToken() } });

    await auth.api.signInEmail({
      body: { email: CREDENTIALS.email, password: CREDENTIALS.password },
    });

    const verified = await readUser(CREDENTIALS.email);
    const spaces = await testDb.select().from(space);
    expect(spaces).toHaveLength(1);
    expect(spaces[0]).toMatchObject({
      name: "Personal",
      isPersonal: true,
      createdBy: verified.id,
    });

    const sections = await testDb.select().from(section);
    expect(sections).toHaveLength(2);

    const members = await testDb
      .select()
      .from(spaceMember)
      .where(eq(spaceMember.userId, verified.id));
    expect(members).toHaveLength(1);
    expect(members[0].role).toBe("owner");
  });

  it("stamps orbit_tz on the Personal Space and uses UTC when the cookie is missing", async () => {
    await auth.api.signUpEmail({ body: CREDENTIALS });
    await auth.api.verifyEmail({ query: { token: await verificationToken() } });

    const missingUser = await readUser(CREDENTIALS.email);
    const [missingSpace] = await personalSpaces(missingUser.id);
    expect(missingSpace.timezone).toBe("UTC");

    const zoned = { ...CREDENTIALS, email: "zoned@orbit.test" };
    await auth.api.signUpEmail({ body: zoned });
    await auth.api.verifyEmail({
      query: { token: await verificationToken() },
      headers: { cookie: `${TIMEZONE_COOKIE}=America/Chicago` },
    });

    const zonedUser = await readUser(zoned.email);
    const [zonedSpace] = await personalSpaces(zonedUser.id);
    expect(zonedSpace.timezone).toBe("America/Chicago");
  });

  it("accepts the emailed button link, callbackURL and all", async () => {
    await auth.api.signUpEmail({ body: { ...CREDENTIALS, callbackURL: "/" } });

    // Percent-encoding the href a second time made callbackURL=%252F and the
    // route answered 403 while the plain-text link still worked.
    const href = lastEmailedHref();
    expect(href).toContain("callbackURL=%2F");

    const response = await auth.handler(new Request(href, { method: "GET" }));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect((await readUser(CREDENTIALS.email)).emailVerified).toBe(true);
  });

  it("verifies nobody from a forged token, and a spent link is inert", async () => {
    await auth.api.signUpEmail({ body: CREDENTIALS });
    const token = new URL(lastEmailedUrl()).searchParams.get("token") as string;

    await expect(
      auth.api.verifyEmail({ query: { token: `${token}tampered` } }),
    ).rejects.toThrow();
    expect((await readUser(CREDENTIALS.email)).emailVerified).toBe(false);

    await auth.api.verifyEmail({ query: { token } });
    const verified = await readUser(CREDENTIALS.email);
    const signedIn = await countSessions(verified.id);

    // Replaying the same link cannot hand back another user or session.
    const replay = await auth.api.verifyEmail({ query: { token } });
    expect(replay).toEqual({ status: true, user: null });
    expect(await countSessions(verified.id)).toBe(signedIn);
  });
});
