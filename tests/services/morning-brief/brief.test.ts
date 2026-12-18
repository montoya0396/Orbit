import { randomUUID } from "node:crypto";

import { and, eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createSpaceWithSystemSections, type SeededSpace } from "@/lib/db/seed";
import { activity, spaceMember } from "@/lib/db/schema";
import { recordActivity } from "@/lib/services/activity/activity";
import { buildMorningBrief } from "@/lib/services/morning-brief/brief";
import {
  completeMonthly,
  createMonthly,
  undoMonthlyCompletion,
} from "@/lib/services/monthlies/monthlies";
import { createNote } from "@/lib/services/notes/notes";
import { createCustomSection } from "@/lib/services/sections/sections";
import {
  completeTask,
  createTask,
  deleteTask,
  reopenTask,
} from "@/lib/services/tasks/tasks";

import { migrateTestDb, testDb, truncateAll } from "../../setup/db";
import { createUser } from "../../setup/fixtures";

// Noon in America/Chicago on 2026-03-15 (CDT, UTC-5).
const CHICAGO_NOW = new Date("2026-03-15T17:00:00.000Z");

describe("Morning brief", () => {
  beforeAll(migrateTestDb);
  beforeEach(truncateAll);

  async function ownSpace(
    userId: string,
    options: { name?: string; timezone?: string; isPersonal?: boolean } = {},
  ): Promise<SeededSpace> {
    return createSpaceWithSystemSections(testDb, {
      name: options.name ?? "Home",
      timezone: options.timezone ?? "America/Chicago",
      ownerUserId: userId,
      isPersonal: options.isPersonal ?? true,
    });
  }

  async function addTask(
    userId: string,
    seeded: SeededSpace,
    title: string,
    dueOn: string | null,
  ) {
    return createTask(testDb, {
      userId,
      spaceId: seeded.space.id,
      sectionId: seeded.sections.daily.id,
      title,
      dueOn,
    });
  }

  async function stampCompleted(entityId: string, createdAt: string) {
    const updated = await testDb
      .update(activity)
      .set({ createdAt: new Date(createdAt) })
      .where(
        and(eq(activity.entityId, entityId), eq(activity.action, "completed")),
      )
      .returning({ id: activity.id });
    expect(updated.length).toBeGreaterThan(0);
  }

  async function recordCompletion(
    spaceId: string,
    userId: string,
    entityType: "task" | "monthly" | "note",
    title: string,
    createdAt: string,
    entityId: string = randomUUID(),
  ) {
    await recordActivity(testDb, {
      spaceId,
      actorUserId: userId,
      entityType,
      entityId,
      action: "completed",
      details: { title },
    });
    await stampCompleted(entityId, createdAt);
  }

  it("returns null when the person has no memberships", async () => {
    const person = await createUser({ email: "person@orbit.test" });

    await expect(
      buildMorningBrief(testDb, person.id, CHICAGO_NOW),
    ).resolves.toBeNull();
  });

  it("returns null when the only Space has nothing to report", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    await ownSpace(person.id);

    await expect(
      buildMorningBrief(testDb, person.id, CHICAGO_NOW),
    ).resolves.toBeNull();
  });

  it("returns null when the only Space is empty and not Personal", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    await ownSpace(person.id, { name: "Cabin", isPersonal: false });

    await expect(
      buildMorningBrief(testDb, person.id, CHICAGO_NOW),
    ).resolves.toBeNull();
  });

  it("builds lists when the person has no Personal Space", async () => {
    const person = await createUser({ email: "person@orbit.test" });
    const cabin = await ownSpace(person.id, { name: "Cabin", isPersonal: false });
    await addTask(person.id, cabin, "Today", "2026-03-15");

    await expect(buildMorningBrief(testDb, person.id, CHICAGO_NOW)).resolves.toEqual(
      {
        spaces: [
          {
            name: "Cabin",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Today", date: "2026-03-15" }],
              },
            ],
          },
        ],
        overdue: null,
        dueToday: true,
      },
    );
  });

  it("groups Due, Upcoming, and Completed and omits empty Spaces", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id, { name: "Home" });
    await ownSpace(owner.id, { name: "Cabin", isPersonal: false });

    await addTask(owner.id, home, "Overdue", "2026-03-10");
    await addTask(owner.id, home, "Due today", "2026-03-15");
    const tomorrow = await addTask(owner.id, home, "Tomorrow", "2026-03-16");
    await addTask(owner.id, home, "In four days", "2026-03-19");
    await addTask(owner.id, home, "Undated", null);

    const alreadyDone = await addTask(owner.id, home, "Already done", "2026-03-10");
    await completeTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: alreadyDone.id,
    });
    await stampCompleted(alreadyDone.id, "2026-01-01T17:00:00.000Z");

    const paint = await addTask(owner.id, home, "Paint", "2026-04-20");
    await completeTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: paint.id,
    });
    await stampCompleted(paint.id, "2026-03-14T18:00:00.000Z");
    await deleteTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: paint.id,
    });

    const vacuum = await addTask(owner.id, home, "Vacuum", "2026-04-20");
    await completeTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: vacuum.id,
    });
    // 2026-03-15 04:30 UTC is 2026-03-14 23:30 in Chicago.
    await stampCompleted(vacuum.id, "2026-03-15T04:30:00.000Z");

    const rent = await createMonthly(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      title: "Rent",
      body: "SECRET_BODY_TEXT",
      dueDayOfMonth: 15,
      now: CHICAGO_NOW,
    });
    expect(rent.nextDueOn).toBe("2026-03-15");

    const insurance = await createMonthly(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      title: "Insurance",
      dueDayOfMonth: 18,
      now: CHICAGO_NOW,
    });
    expect(insurance.nextDueOn).toBe("2026-03-18");

    const taxes = await createMonthly(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      title: "Taxes",
      dueDayOfMonth: 19,
      now: CHICAGO_NOW,
    });
    expect(taxes.nextDueOn).toBe("2026-03-19");

    const water = await createMonthly(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      title: "Water",
      dueDayOfMonth: 16,
      now: CHICAGO_NOW,
    });
    expect(water.nextDueOn).toBe("2026-03-16");
    await recordCompletion(
      home.space.id,
      owner.id,
      "monthly",
      "Water",
      "2026-03-13T17:00:00.000Z",
      water.id,
    );

    const trash = await createMonthly(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      title: "Trash",
      dueDayOfMonth: 31,
      now: CHICAGO_NOW,
    });
    expect(trash.nextDueOn).toBe("2026-03-31");
    await recordCompletion(
      home.space.id,
      owner.id,
      "monthly",
      "Trash",
      "2026-03-14T16:00:00.000Z",
      trash.id,
    );

    await recordCompletion(
      home.space.id,
      owner.id,
      "task",
      "Window start",
      "2026-03-12T05:30:00.000Z",
    );
    await recordCompletion(
      home.space.id,
      owner.id,
      "task",
      "Just before",
      "2026-03-12T04:30:00.000Z",
    );
    await recordCompletion(
      home.space.id,
      owner.id,
      "task",
      "Done today",
      "2026-03-15T17:00:00.000Z",
    );
    await recordCompletion(
      home.space.id,
      owner.id,
      "task",
      "Too old",
      "2026-03-11T17:00:00.000Z",
    );
    await recordCompletion(
      home.space.id,
      owner.id,
      "task",
      "",
      "2026-03-14T18:00:00.000Z",
    );

    await testDb
      .update(activity)
      .set({ createdAt: new Date("2026-03-14T18:00:00.000Z") })
      .where(
        and(eq(activity.entityId, tomorrow.id), eq(activity.action, "created")),
      );

    const scratch = await createCustomSection(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      name: "Scratch",
      kind: "notes",
    });
    await createNote(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      sectionId: scratch.id,
      title: "Grocery note",
      body: "milk",
    });
    await recordCompletion(
      home.space.id,
      owner.id,
      "note",
      "Note was finished",
      "2026-03-14T18:00:00.000Z",
    );

    const brief = await buildMorningBrief(testDb, owner.id, CHICAGO_NOW);

    expect(brief).toEqual({
      spaces: [
        {
          name: "Home",
          today: "2026-03-15",
          groups: [
            {
              kind: "due",
              items: [
                { title: "Overdue", date: "2026-03-10" },
                { title: "Due today", date: "2026-03-15" },
                { title: "Rent", date: "2026-03-15" },
              ],
            },
            {
              kind: "upcoming",
              items: [
                { title: "Tomorrow", date: "2026-03-16" },
                { title: "Water", date: "2026-03-16" },
                { title: "Insurance", date: "2026-03-18" },
              ],
            },
            {
              kind: "completed",
              items: [
                { title: "Window start", date: "2026-03-12" },
                { title: "Water", date: "2026-03-13" },
                { title: "Paint", date: "2026-03-14" },
                { title: "Trash", date: "2026-03-14" },
                { title: "Vacuum", date: "2026-03-14" },
              ],
            },
          ],
        },
      ],
      overdue: { count: 1, oldestDays: 5 },
      dueToday: true,
    });
    expect(JSON.stringify(brief)).not.toContain("SECRET_BODY_TEXT");
    expect(JSON.stringify(brief)).not.toContain("Grocery note");
    expect(JSON.stringify(brief)).not.toContain("Note was finished");
  });

  it("counts two overdue items and ignores a Space that is only due today", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id, { name: "Home" });
    const cabin = await ownSpace(owner.id, { name: "Cabin", isPersonal: false });

    await addTask(owner.id, home, "Ancient", "2026-03-10");
    await addTask(owner.id, home, "Recent", "2026-03-13");
    await addTask(owner.id, home, "Today", "2026-03-15");
    await addTask(owner.id, cabin, "Cabin chore", "2026-03-15");

    const brief = await buildMorningBrief(testDb, owner.id, CHICAGO_NOW);

    expect(brief?.overdue).toEqual({ count: 2, oldestDays: 5 });
    expect(brief?.dueToday).toBe(true);
    expect(brief?.spaces).toEqual([
      {
        name: "Home",
        today: "2026-03-15",
        groups: [
          {
            kind: "due",
            items: [
              { title: "Ancient", date: "2026-03-10" },
              { title: "Recent", date: "2026-03-13" },
              { title: "Today", date: "2026-03-15" },
            ],
          },
        ],
      },
      {
        name: "Cabin",
        today: "2026-03-15",
        groups: [
          {
            kind: "due",
            items: [{ title: "Cabin chore", date: "2026-03-15" }],
          },
        ],
      },
    ]);
  });

  it("returns overdue null when every Due item is due today", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id, { name: "Home" });
    const cabin = await ownSpace(owner.id, { name: "Cabin", isPersonal: false });
    await addTask(owner.id, home, "Today", "2026-03-15");
    await addTask(owner.id, cabin, "Cabin chore", "2026-03-15");

    await expect(buildMorningBrief(testDb, owner.id, CHICAGO_NOW)).resolves.toEqual(
      {
        spaces: [
          {
            name: "Home",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Today", date: "2026-03-15" }],
              },
            ],
          },
          {
            name: "Cabin",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Cabin chore", date: "2026-03-15" }],
              },
            ],
          },
        ],
        overdue: null,
        dueToday: true,
      },
    );
  });

  it("lists the Personal Space before other Spaces", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const personal = await ownSpace(owner.id, { name: "Zoo" });
    const alpha = await ownSpace(owner.id, { name: "Alpha", isPersonal: false });
    const beta = await ownSpace(owner.id, { name: "Beta", isPersonal: false });
    await addTask(owner.id, personal, "Zoo task", "2026-03-15");
    await addTask(owner.id, alpha, "Alpha task", "2026-03-15");
    await addTask(owner.id, beta, "Beta task", "2026-03-15");

    const brief = await buildMorningBrief(testDb, owner.id, CHICAGO_NOW);

    expect(brief?.spaces.map((entry) => entry.name)).toEqual([
      "Zoo",
      "Alpha",
      "Beta",
    ]);
  });

  it("includes another Member's completion and leaves out who did it", async () => {
    const owner = await createUser({
      email: "owner@orbit.test",
      name: "Owner Name",
    });
    const editor = await createUser({
      email: "editor@orbit.test",
      name: "Editor Name",
    });
    const home = await ownSpace(owner.id, { name: "Home" });
    await testDb.insert(spaceMember).values({
      spaceId: home.space.id,
      userId: editor.id,
      role: "editor",
    });

    const dishes = await addTask(owner.id, home, "Dishes", "2026-04-20");
    await completeTask(testDb, {
      userId: editor.id,
      spaceId: home.space.id,
      taskId: dishes.id,
    });
    await stampCompleted(dishes.id, "2026-03-14T18:00:00.000Z");

    const brief = await buildMorningBrief(testDb, owner.id, CHICAGO_NOW);
    expect(brief?.spaces).toEqual([
      {
        name: "Home",
        today: "2026-03-15",
        groups: [
          {
            kind: "completed",
            items: [{ title: "Dishes", date: "2026-03-14" }],
          },
        ],
      },
    ]);
    const serialized = JSON.stringify(brief);
    expect(serialized).not.toContain("Editor Name");
    expect(serialized).not.toContain("editor@orbit.test");
    expect(serialized).not.toContain(editor.id);
  });

  it("includes a Space the person belongs to without a Personal Space of their own", async () => {
    const ada = await createUser({ email: "ada@orbit.test" });
    const bea = await createUser({ email: "bea@orbit.test" });
    const beaHome = await ownSpace(bea.id, {
      name: "Bea home",
      timezone: "Pacific/Auckland",
    });
    await testDb.insert(spaceMember).values({
      spaceId: beaHome.space.id,
      userId: ada.id,
      role: "read-only",
    });
    await addTask(bea.id, beaHome, "Ferry", "2026-03-15");

    // 2026-03-15 17:00 UTC is 2026-03-16 in Auckland (NZDT, UTC+13).
    await expect(buildMorningBrief(testDb, ada.id, CHICAGO_NOW)).resolves.toEqual(
      {
        spaces: [
          {
            name: "Bea home",
            today: "2026-03-16",
            groups: [
              {
                kind: "due",
                items: [{ title: "Ferry", date: "2026-03-15" }],
              },
            ],
          },
        ],
        overdue: { count: 1, oldestDays: 1 },
        dueToday: false,
      },
    );
    const brief = await buildMorningBrief(testDb, bea.id, CHICAGO_NOW);
    expect(brief?.spaces.map((entry) => entry.name)).toEqual(["Bea home"]);
  });

  it("leaves out a Space the person does not belong to", async () => {
    const ada = await createUser({ email: "ada@orbit.test" });
    const bea = await createUser({ email: "bea@orbit.test" });
    const adaHome = await ownSpace(ada.id, { name: "Ada home" });
    const beaHome = await ownSpace(bea.id, { name: "Bea home" });
    const shared = await ownSpace(bea.id, { name: "Shared", isPersonal: false });
    await testDb.insert(spaceMember).values({
      spaceId: shared.space.id,
      userId: ada.id,
      role: "read-only",
    });

    await addTask(ada.id, adaHome, "Mine", "2026-03-15");
    await addTask(bea.id, beaHome, "Theirs", "2026-03-15");
    await addTask(bea.id, shared, "Shared chore", "2026-03-15");

    await expect(buildMorningBrief(testDb, ada.id, CHICAGO_NOW)).resolves.toEqual(
      {
        spaces: [
          {
            name: "Ada home",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Mine", date: "2026-03-15" }],
              },
            ],
          },
          {
            name: "Shared",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Shared chore", date: "2026-03-15" }],
              },
            ],
          },
        ],
        overdue: null,
        dueToday: true,
      },
    );
    await expect(buildMorningBrief(testDb, bea.id, CHICAGO_NOW)).resolves.toEqual(
      {
        spaces: [
          {
            name: "Bea home",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Theirs", date: "2026-03-15" }],
              },
            ],
          },
          {
            name: "Shared",
            today: "2026-03-15",
            groups: [
              {
                kind: "due",
                items: [{ title: "Shared chore", date: "2026-03-15" }],
              },
            ],
          },
        ],
        overdue: null,
        dueToday: true,
      },
    );
  });

  it("omits an empty Personal Space and lists the other Space", async () => {
    // 2026-06-15 03:30 UTC is 2026-06-14 in New York and 2026-06-15 in Auckland.
    const now = new Date("2026-06-15T03:30:00.000Z");
    const owner = await createUser({ email: "owner@orbit.test" });
    await ownSpace(owner.id, {
      name: "Personal",
      timezone: "America/New_York",
    });
    const auckland = await ownSpace(owner.id, {
      name: "Auckland",
      timezone: "Pacific/Auckland",
      isPersonal: false,
    });
    await addTask(owner.id, auckland, "Ferry", "2026-06-15");

    await expect(buildMorningBrief(testDb, owner.id, now)).resolves.toEqual({
      spaces: [
        {
          name: "Auckland",
          today: "2026-06-15",
          groups: [
            {
              kind: "due",
              items: [{ title: "Ferry", date: "2026-06-15" }],
            },
          ],
        },
      ],
      overdue: null,
      dueToday: true,
    });
  });

  it("follows each Space timezone for the due window", async () => {
    // 2026-06-15 03:30 UTC is 2026-06-14 in New York (EDT, UTC-4)
    // and 2026-06-15 in Auckland (NZST, UTC+12).
    const now = new Date("2026-06-15T03:30:00.000Z");
    const owner = await createUser({ email: "owner@orbit.test" });
    const personal = await ownSpace(owner.id, {
      name: "Personal",
      timezone: "America/New_York",
    });
    const auckland = await ownSpace(owner.id, {
      name: "Auckland",
      timezone: "Pacific/Auckland",
      isPersonal: false,
    });

    await addTask(owner.id, personal, "NY today", "2026-06-14");
    await addTask(owner.id, personal, "NY shared", "2026-06-15");
    await addTask(owner.id, personal, "NY edge", "2026-06-17");
    await addTask(owner.id, personal, "NY later", "2026-06-18");
    await addTask(owner.id, auckland, "AK overdue", "2026-06-14");
    await addTask(owner.id, auckland, "AK today", "2026-06-15");
    await addTask(owner.id, auckland, "AK edge", "2026-06-18");
    await addTask(owner.id, auckland, "AK later", "2026-06-19");

    // 2026-06-14 03:00 UTC is 2026-06-13 in New York and 2026-06-14 in Auckland.
    await recordCompletion(
      personal.space.id,
      owner.id,
      "task",
      "NY done",
      "2026-06-14T03:00:00.000Z",
    );
    await recordCompletion(
      auckland.space.id,
      owner.id,
      "task",
      "AK done",
      "2026-06-14T03:00:00.000Z",
    );

    await expect(buildMorningBrief(testDb, owner.id, now)).resolves.toEqual({
      spaces: [
        {
          name: "Personal",
          today: "2026-06-14",
          groups: [
            {
              kind: "due",
              items: [{ title: "NY today", date: "2026-06-14" }],
            },
            {
              kind: "upcoming",
              items: [
                { title: "NY shared", date: "2026-06-15" },
                { title: "NY edge", date: "2026-06-17" },
              ],
            },
            {
              kind: "completed",
              items: [{ title: "NY done", date: "2026-06-13" }],
            },
          ],
        },
        {
          name: "Auckland",
          today: "2026-06-15",
          groups: [
            {
              kind: "due",
              items: [
                { title: "AK overdue", date: "2026-06-14" },
                { title: "AK today", date: "2026-06-15" },
              ],
            },
            {
              kind: "upcoming",
              items: [{ title: "AK edge", date: "2026-06-18" }],
            },
            {
              kind: "completed",
              items: [{ title: "AK done", date: "2026-06-14" }],
            },
          ],
        },
      ],
      overdue: { count: 1, oldestDays: 1 },
      dueToday: true,
    });
  });

  it("lists a Task once after repeated complete and undo", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id);
    const painted = await addTask(owner.id, home, "Paint", null);

    for (let i = 0; i < 3; i += 1) {
      await completeTask(testDb, {
        userId: owner.id,
        spaceId: home.space.id,
        taskId: painted.id,
      });
      if (i < 2) {
        await reopenTask(testDb, {
          userId: owner.id,
          spaceId: home.space.id,
          taskId: painted.id,
        });
      }
    }
    await stampCompleted(painted.id, "2026-03-14T18:00:00.000Z");

    await expect(
      buildMorningBrief(testDb, owner.id, CHICAGO_NOW),
    ).resolves.toEqual({
      spaces: [
        {
          name: "Home",
          today: "2026-03-15",
          groups: [
            {
              kind: "completed",
              items: [{ title: "Paint", date: "2026-03-14" }],
            },
          ],
        },
      ],
      overdue: null,
      dueToday: false,
    });
  });

  it("omits a Task that was completed then undone", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id);
    const painted = await addTask(owner.id, home, "Paint", null);

    await completeTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: painted.id,
    });
    await reopenTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: painted.id,
    });
    await stampCompleted(painted.id, "2026-03-14T18:00:00.000Z");

    await expect(
      buildMorningBrief(testDb, owner.id, CHICAGO_NOW),
    ).resolves.toBeNull();
  });

  it("lists a Task once after complete, reopen, then complete", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id);
    const painted = await addTask(owner.id, home, "Paint", null);

    await completeTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: painted.id,
    });
    await reopenTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: painted.id,
    });
    await completeTask(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      taskId: painted.id,
    });
    await stampCompleted(painted.id, "2026-03-14T18:00:00.000Z");

    await expect(
      buildMorningBrief(testDb, owner.id, CHICAGO_NOW),
    ).resolves.toEqual({
      spaces: [
        {
          name: "Home",
          today: "2026-03-15",
          groups: [
            {
              kind: "completed",
              items: [{ title: "Paint", date: "2026-03-14" }],
            },
          ],
        },
      ],
      overdue: null,
      dueToday: false,
    });
  });

  it("lists a Monthly once after repeated complete and undo", async () => {
    const owner = await createUser({ email: "owner@orbit.test" });
    const home = await ownSpace(owner.id);
    const water = await createMonthly(testDb, {
      userId: owner.id,
      spaceId: home.space.id,
      title: "Agua",
      dueDayOfMonth: 15,
      now: CHICAGO_NOW,
    });
    expect(water.nextDueOn).toBe("2026-03-15");

    for (let i = 0; i < 3; i += 1) {
      const { activityId } = await completeMonthly(testDb, {
        userId: owner.id,
        spaceId: home.space.id,
        monthlyId: water.id,
      });
      if (i < 2) {
        await undoMonthlyCompletion(testDb, {
          userId: owner.id,
          spaceId: home.space.id,
          activityId,
        });
      }
    }
    await stampCompleted(water.id, "2026-03-14T18:00:00.000Z");

    await expect(
      buildMorningBrief(testDb, owner.id, CHICAGO_NOW),
    ).resolves.toEqual({
      spaces: [
        {
          name: "Home",
          today: "2026-03-15",
          groups: [
            {
              kind: "completed",
              items: [{ title: "Agua", date: "2026-03-14" }],
            },
          ],
        },
      ],
      overdue: null,
      dueToday: false,
    });
  });
});
