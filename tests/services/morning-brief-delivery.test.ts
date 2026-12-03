import { vi } from "vitest";

const mocks = vi.hoisted(() => ({
  writeMorningBriefMessage: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock("@/lib/ai/morning-brief", () => ({
  writeMorningBriefMessage: mocks.writeMorningBriefMessage,
}));

vi.mock("@/lib/email/mailer", () => ({
  sendEmail: mocks.sendEmail,
}));

import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";

import { createSpaceWithSystemSections, type SeededSpace } from "@/lib/db/seed";
import { morningBriefPreference, morningBriefSend } from "@/lib/db/schema";
import {
  deliverMorningBrief,
  listEnabledMorningBriefUserIds,
} from "@/lib/services/morning-brief-delivery";
import { setMorningBriefSchedule } from "@/lib/services/morning-brief-preference";
import { createTask } from "@/lib/services/tasks";

import { migrateTestDb, testDb, truncateAll } from "../setup/db";
import { createUser } from "../setup/fixtures";

process.env.BETTER_AUTH_URL ??= "http://localhost:3000";

// 2026-03-15 17:00 UTC is 12:00 on 2026-03-15 in America/Chicago (CDT, UTC-5)
// and 06:00 on 2026-03-16 in Pacific/Auckland (NZDT, UTC+13).
const CHICAGO_NOON = new Date("2026-03-15T17:00:00.000Z");
// 2026-03-15 18:30 UTC is 07:30 on 2026-03-16 in Pacific/Auckland.
const AUCKLAND_0730 = new Date("2026-03-15T18:30:00.000Z");

const CHICAGO_DAY = "2026-03-15";
const AUCKLAND_DAY = "2026-03-16";
const MODEL_LINE = "Keep organizing.";

describe("Morning brief delivery", () => {
  beforeAll(migrateTestDb);
  beforeEach(() => {
    mocks.writeMorningBriefMessage.mockReset();
    mocks.sendEmail.mockReset();
    mocks.writeMorningBriefMessage.mockResolvedValue({
      message: MODEL_LINE,
      reason: null,
    });
    mocks.sendEmail.mockResolvedValue("sent");
    return truncateAll();
  });

  async function ownSpace(
    userId: string,
    options: { name?: string; timezone?: string } = {},
  ): Promise<SeededSpace> {
    return createSpaceWithSystemSections(testDb, {
      name: options.name ?? "Home",
      timezone: options.timezone ?? "America/Chicago",
      ownerUserId: userId,
      isPersonal: true,
    });
  }

  async function addTask(
    userId: string,
    seeded: SeededSpace,
    title: string,
    dueOn: string,
  ) {
    return createTask(testDb, {
      userId,
      spaceId: seeded.space.id,
      sectionId: seeded.sections.daily.id,
      title,
      dueOn,
    });
  }

  async function enable(userId: string, hour: number, timeZone: string) {
    await setMorningBriefSchedule(testDb, userId, {
      enabled: true,
      hour,
      timeZone,
    });
  }

  async function sendRow(userId: string, day: string) {
    const [row] = await testDb
      .select()
      .from(morningBriefSend)
      .where(
        and(
          eq(morningBriefSend.userId, userId),
          eq(morningBriefSend.day, day),
        ),
      );
    return row ?? null;
  }

  async function expectNoSend() {
    expect(mocks.writeMorningBriefMessage).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(await testDb.select().from(morningBriefSend)).toEqual([]);
  }

  function expectIdempotency(email: string, userId: string, day: string) {
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: email,
        subject: `Orbit Morning brief for ${day}`,
      }),
      { idempotencyKey: `morning-brief:${userId}:${day}` },
    );
  }

  it("does nothing before the chosen hour", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);
    await enable(person.id, 13, "America/Chicago");

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    await expectNoSend();
  });

  it("sends once for a task due that local today and does not send again", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);
    await enable(person.id, 7, "America/Chicago");

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage.mock.calls).toEqual([
      [
        {
          spaces: [
            {
              name: "Home",
              today: CHICAGO_DAY,
              groups: [
                {
                  kind: "due",
                  items: [{ title: "Pay rent", date: CHICAGO_DAY }],
                },
              ],
            },
          ],
          overdue: null,
          dueToday: true,
        },
      ],
    ]);
    expectIdempotency(person.email, person.id, CHICAGO_DAY);
    const text = String(mocks.sendEmail.mock.calls[0]?.[0].text);
    expect(text).toContain(MODEL_LINE);
    expect(text.indexOf(MODEL_LINE)).toBeLessThan(text.indexOf("Pay rent"));

    const row = await sendRow(person.id, CHICAGO_DAY);
    expect(row?.modelSkipped).toBe(false);
    expect(row?.sentAt).toEqual(CHICAGO_NOON);
    expect(row?.day).toBe(CHICAGO_DAY);
    expect(JSON.stringify(row)).not.toContain(MODEL_LINE);

    mocks.writeMorningBriefMessage.mockClear();
    mocks.sendEmail.mockClear();
    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(await sendRow(person.id, CHICAGO_DAY)).toEqual(row);
  });

  it("waits for the Auckland hour and records that local day", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id, { timezone: "Pacific/Auckland" });
    await addTask(person.id, home, "Pay rent", AUCKLAND_DAY);
    await enable(person.id, 7, "Pacific/Auckland");

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);
    await expectNoSend();

    await deliverMorningBrief(testDb, person.id, AUCKLAND_0730);

    expect(mocks.writeMorningBriefMessage).toHaveBeenCalledTimes(1);
    expect(mocks.writeMorningBriefMessage.mock.calls[0]).toEqual([
      expect.objectContaining({ dueToday: true }),
    ]);
    expectIdempotency(person.email, person.id, AUCKLAND_DAY);
    const row = await sendRow(person.id, AUCKLAND_DAY);
    expect(row?.modelSkipped).toBe(false);
    expect(row?.sentAt).toEqual(AUCKLAND_0730);
    expect(row?.day).toBe(AUCKLAND_DAY);
  });

  it("writes nothing when the Space is empty", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    await ownSpace(person.id);
    await enable(person.id, 7, "America/Chicago");

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    await expectNoSend();
  });

  it("does nothing when the preference is missing", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    await expectNoSend();
  });

  it("sets sent_at when the mailer skips", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);
    await enable(person.id, 7, "America/Chicago");
    mocks.sendEmail.mockResolvedValue("skipped");

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expectIdempotency(person.email, person.id, CHICAGO_DAY);
    const row = await sendRow(person.id, CHICAGO_DAY);
    expect(row?.modelSkipped).toBe(false);
    expect(row?.modelSkipReason).toBeNull();
    expect(row?.sentAt).toEqual(CHICAGO_NOON);

    mocks.writeMorningBriefMessage.mockClear();
    mocks.sendEmail.mockClear();
    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);
    expect(mocks.writeMorningBriefMessage).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("commits model_skipped before a null message is mailed, then does not retry the model", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);
    await enable(person.id, 7, "America/Chicago");
    mocks.writeMorningBriefMessage.mockResolvedValue({
      message: null,
      reason: "rejected:403",
    });
    mocks.sendEmail.mockImplementation(async () => {
      const row = await sendRow(person.id, CHICAGO_DAY);
      expect(row?.modelSkipped).toBe(true);
      expect(row?.modelSkipReason).toBe("rejected:403");
      expect(row?.sentAt).toBeNull();
      expect(JSON.stringify(row)).not.toContain(MODEL_LINE);
      return "sent";
    });

    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const text = String(mocks.sendEmail.mock.calls[0]?.[0].text);
    expect(text).not.toContain(MODEL_LINE);
    expect(text).toContain("Pay rent\tToday");
    expectIdempotency(person.email, person.id, CHICAGO_DAY);
    const row = await sendRow(person.id, CHICAGO_DAY);
    expect(row?.modelSkipped).toBe(true);
    expect(row?.modelSkipReason).toBe("rejected:403");
    expect(row?.sentAt).toEqual(CHICAGO_NOON);

    mocks.writeMorningBriefMessage.mockClear();
    mocks.sendEmail.mockClear();
    mocks.sendEmail.mockResolvedValue("sent");
    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("keeps model_skipped when the mailer throws and retries the mailer without the model", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);
    await enable(person.id, 7, "America/Chicago");
    mocks.writeMorningBriefMessage.mockResolvedValue({
      message: null,
      reason: "timeout",
    });
    mocks.sendEmail.mockImplementation(async () => {
      const row = await sendRow(person.id, CHICAGO_DAY);
      expect(row?.modelSkipped).toBe(true);
      expect(row?.modelSkipReason).toBe("timeout");
      expect(row?.sentAt).toBeNull();
      throw new Error("Resend rejected the email");
    });

    await expect(
      deliverMorningBrief(testDb, person.id, CHICAGO_NOON),
    ).rejects.toThrow("Resend rejected the email");

    expect(mocks.writeMorningBriefMessage).toHaveBeenCalledTimes(1);
    const failed = await sendRow(person.id, CHICAGO_DAY);
    expect(failed?.modelSkipped).toBe(true);
    expect(failed?.modelSkipReason).toBe("timeout");
    expect(failed?.sentAt).toBeNull();

    mocks.writeMorningBriefMessage.mockClear();
    mocks.sendEmail.mockReset();
    mocks.sendEmail.mockResolvedValue("sent");
    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage).not.toHaveBeenCalled();
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expectIdempotency(person.email, person.id, CHICAGO_DAY);
    const row = await sendRow(person.id, CHICAGO_DAY);
    expect(row?.modelSkipped).toBe(true);
    expect(row?.modelSkipReason).toBe("timeout");
    expect(row?.sentAt).toEqual(CHICAGO_NOON);
  });

  it("calls the model again when text was returned and the mailer threw", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const home = await ownSpace(person.id);
    await addTask(person.id, home, "Pay rent", CHICAGO_DAY);
    await enable(person.id, 7, "America/Chicago");
    mocks.sendEmail.mockRejectedValue(new Error("Resend rejected the email"));

    await expect(
      deliverMorningBrief(testDb, person.id, CHICAGO_NOON),
    ).rejects.toThrow("Resend rejected the email");

    expect(mocks.writeMorningBriefMessage).toHaveBeenCalledTimes(1);
    expect(await sendRow(person.id, CHICAGO_DAY)).toBeNull();

    mocks.writeMorningBriefMessage.mockClear();
    mocks.sendEmail.mockReset();
    mocks.sendEmail.mockResolvedValue("sent");
    await deliverMorningBrief(testDb, person.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage).toHaveBeenCalledTimes(1);
    expect(mocks.writeMorningBriefMessage.mock.calls[0]?.[0].dueToday).toBe(
      true,
    );
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const row = await sendRow(person.id, CHICAGO_DAY);
    expect(row?.modelSkipped).toBe(false);
    expect(row?.sentAt).toEqual(CHICAGO_NOON);
    expect(JSON.stringify(row)).not.toContain(MODEL_LINE);
  });

  it("leaves a disabled preference and another person's enabled preference alone", async () => {
    const disabled = await createUser({ email: "disabled@orbit.test" });
    const enabled = await createUser({ email: "enabled@orbit.test" });
    const disabledHome = await ownSpace(disabled.id, { name: "Disabled home" });
    const enabledHome = await ownSpace(enabled.id, { name: "Enabled home" });
    await addTask(disabled.id, disabledHome, "Disabled task", CHICAGO_DAY);
    await addTask(enabled.id, enabledHome, "Enabled task", CHICAGO_DAY);
    await enable(disabled.id, 7, "America/Chicago");
    await setMorningBriefSchedule(testDb, disabled.id, { enabled: false });
    await enable(enabled.id, 7, "America/Chicago");

    const before = await testDb
      .select()
      .from(morningBriefPreference)
      .orderBy(asc(morningBriefPreference.userId));

    await expect(listEnabledMorningBriefUserIds(testDb)).resolves.toEqual([
      enabled.id,
    ]);

    await deliverMorningBrief(testDb, disabled.id, CHICAGO_NOON);

    await expectNoSend();
    expect(
      await testDb
        .select()
        .from(morningBriefPreference)
        .orderBy(asc(morningBriefPreference.userId)),
    ).toEqual(before);

    await deliverMorningBrief(testDb, enabled.id, CHICAGO_NOON);

    expect(mocks.writeMorningBriefMessage).toHaveBeenCalledTimes(1);
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    expect(
      await testDb
        .select()
        .from(morningBriefPreference)
        .orderBy(asc(morningBriefPreference.userId)),
    ).toEqual(before);
    expect(await sendRow(disabled.id, CHICAGO_DAY)).toBeNull();
    const enabledRow = await sendRow(enabled.id, CHICAGO_DAY);
    expect(enabledRow?.modelSkipped).toBe(false);
    expect(enabledRow?.sentAt).toEqual(CHICAGO_NOON);
  });
});
