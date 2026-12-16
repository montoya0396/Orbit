import "../../setup/api-mocks";
import "../../setup/action-mocks";

import { eq } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  deleteTask,
  moveTask,
  reopenTask,
  updateTask,
} from "@/lib/actions/tasks/tasks";
import { MAX_TITLE_LENGTH } from "@/lib/content-limits";
import { createSpaceWithSystemSections } from "@/lib/db/seed";
import { section, spaceMember, task } from "@/lib/db/schema";
import { spaceLayoutPath } from "@/lib/spaces/paths";

import {
  authenticateAs,
  getRevalidatePathMock,
  getRequireVerifiedSessionMock,
} from "../../setup/action-mocks";
import { setTestDatabase } from "../../setup/api-mocks";
import { migrateTestDb, testDb, truncateAll } from "../../setup/db";
import { createUser } from "../../setup/fixtures";

interface SeededTask {
  ownerId: string;
  editorId: string;
  readOnlyId: string;
  outsiderId: string;
  spaceId: string;
  taskId: string;
}

async function seedTask(
  overrides: Partial<typeof task.$inferInsert> = {},
): Promise<SeededTask> {
  const owner = await createUser({ email: "owner@orbit.test" });
  const editor = await createUser({ email: "editor@orbit.test" });
  const readOnly = await createUser({ email: "read-only@orbit.test" });
  const outsider = await createUser({ email: "outsider@orbit.test" });
  const seeded = await createSpaceWithSystemSections(testDb, {
    name: "Home",
    ownerUserId: owner.id,
  });

  await testDb.insert(spaceMember).values([
    { spaceId: seeded.space.id, userId: editor.id, role: "editor" },
    { spaceId: seeded.space.id, userId: readOnly.id, role: "read-only" },
  ]);

  const [created] = await testDb
    .insert(task)
    .values({
      spaceId: seeded.space.id,
      sectionId: seeded.sections.daily.id,
      sectionKind: "daily",
      title: "Original title",
      dueOn: "2026-08-12",
      createdBy: owner.id,
      ...overrides,
    })
    .returning();

  return {
    ownerId: owner.id,
    editorId: editor.id,
    readOnlyId: readOnly.id,
    outsiderId: outsider.id,
    spaceId: seeded.space.id,
    taskId: created.id,
  };
}

async function seedTaskInOtherSpace(ownerId: string) {
  const other = await createSpaceWithSystemSections(testDb, {
    name: "Other",
    ownerUserId: ownerId,
  });
  const [created] = await testDb
    .insert(task)
    .values({
      spaceId: other.space.id,
      sectionId: other.sections.daily.id,
      sectionKind: "daily",
      title: "Other Space Task",
      createdBy: ownerId,
    })
    .returning();
  return created;
}

const REOPENED_FROM = new Date("2026-08-01T15:00:00.000Z");

async function markTaskCompleted(s: SeededTask) {
  await testDb
    .update(task)
    .set({ completedAt: REOPENED_FROM, completedBy: s.editorId })
    .where(eq(task.id, s.taskId));
}

describe("updateTask action", () => {
  beforeAll(async () => {
    setTestDatabase(testDb);
    await migrateTestDb();
  });

  beforeEach(async () => {
    await truncateAll();
    getRequireVerifiedSessionMock().mockReset();
    getRevalidatePathMock().mockReset();
  });

  it("updates a Task's title and due date and revalidates the Space layout", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      title: "  Renamed  ",
      dueOn: "2026-09-01",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the update to succeed");
    expect(result.data.title).toBe("Renamed");
    expect(result.data.dueOn).toBe("2026-09-01");

    const [row] = await testDb.select().from(task);
    expect(row.title).toBe("Renamed");
    expect(row.dueOn).toBe("2026-09-01");
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
    expect(getRevalidatePathMock()).toHaveBeenCalledWith(
      spaceLayoutPath(s.spaceId),
      "layout",
    );
  });

  it("clears the due date with null, leaving the title untouched", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      dueOn: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the update to succeed");
    expect(result.data.title).toBe("Original title");
    expect(result.data.dueOn).toBeNull();
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
  });

  it("sets a Read-only Member as Assignee via an Assignee-only patch", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      assigneeId: s.readOnlyId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the update to succeed");
    expect(result.data.assigneeId).toBe(s.readOnlyId);
    expect(result.data.title).toBe("Original title");
    expect(result.data.dueOn).toBe("2026-08-12");
    const [row] = await testDb.select().from(task);
    expect(row.assigneeId).toBe(s.readOnlyId);
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
  });

  it("clears the Assignee with null, leaving the title untouched", async () => {
    const s = await seedTask();
    await testDb
      .update(task)
      .set({ assigneeId: s.readOnlyId })
      .where(eq(task.id, s.taskId));
    authenticateAs(s.editorId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      assigneeId: null,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the update to succeed");
    expect(result.data.assigneeId).toBeNull();
    expect(result.data.title).toBe("Original title");
    const [row] = await testDb.select().from(task);
    expect(row.assigneeId).toBeNull();
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
  });

  it("rejects a non-string or empty Assignee as a validation error", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const numberResult = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      assigneeId: 1 as never,
    });
    const emptyResult = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      assigneeId: "",
    });

    expect(numberResult.ok).toBe(false);
    if (!numberResult.ok) {
      expect(numberResult.error.code).toBe("VALIDATION_ERROR");
    }
    expect(emptyResult.ok).toBe(false);
    if (!emptyResult.ok) {
      expect(emptyResult.error.code).toBe("VALIDATION_ERROR");
    }
    const [row] = await testDb.select().from(task);
    expect(row.assigneeId).toBeNull();
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks read-only Members from setting an Assignee", async () => {
    const s = await seedTask();
    authenticateAs(s.readOnlyId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      assigneeId: s.editorId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INSUFFICIENT_ROLE");
    }
    const [row] = await testDb.select().from(task);
    expect(row.assigneeId).toBeNull();
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks outsiders from setting an Assignee", async () => {
    const s = await seedTask();
    authenticateAs(s.outsiderId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      assigneeId: s.readOnlyId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_MEMBER");
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects setting an Assignee on a Task from another Space", async () => {
    const s = await seedTask();
    const otherTask = await seedTaskInOtherSpace(s.ownerId);
    authenticateAs(s.editorId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: otherTask.id,
      assigneeId: s.readOnlyId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a whitespace-only title as a validation error", async () => {
    const s = await seedTask();
    authenticateAs(s.ownerId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      title: "   ",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.issues?.[0]?.path).toEqual(["title"]);
    }
    const [row] = await testDb.select().from(task);
    expect(row.title).toBe("Original title");
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a title over the length limit as a validation error", async () => {
    const s = await seedTask();
    authenticateAs(s.ownerId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      title: "t".repeat(MAX_TITLE_LENGTH + 1),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.issues?.[0]?.path).toEqual(["title"]);
    }
    const [row] = await testDb.select().from(task);
    expect(row.title).toBe("Original title");
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects an invalid due date as a validation error", async () => {
    const s = await seedTask();
    authenticateAs(s.ownerId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      dueOn: "2026-02-30",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.issues?.[0]?.path).toEqual(["dueOn"]);
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects an update with neither title nor due date", async () => {
    const s = await seedTask();
    authenticateAs(s.ownerId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects unknown task ids with TASK_NOT_FOUND", async () => {
    const s = await seedTask();
    authenticateAs(s.ownerId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: crypto.randomUUID(),
      title: "Ghost",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks read-only Members from editing Tasks", async () => {
    const s = await seedTask();
    authenticateAs(s.readOnlyId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      title: "Read-only attempt",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INSUFFICIENT_ROLE");
    }
    const [row] = await testDb.select().from(task);
    expect(row.title).toBe("Original title");
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks users who are not Members of the Space", async () => {
    const s = await seedTask();
    authenticateAs(s.outsiderId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      title: "Outsider attempt",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_MEMBER");
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a Task that does not belong to the given Space", async () => {
    const s = await seedTask();
    const otherTask = await seedTaskInOtherSpace(s.ownerId);
    authenticateAs(s.ownerId);

    const result = await updateTask({
      spaceId: s.spaceId,
      taskId: otherTask.id,
      title: "Stolen",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });
});

describe("deleteTask action", () => {
  beforeAll(async () => {
    setTestDatabase(testDb);
    await migrateTestDb();
  });

  beforeEach(async () => {
    await truncateAll();
    getRequireVerifiedSessionMock().mockReset();
    getRevalidatePathMock().mockReset();
  });

  it("deletes a Task and revalidates the Space layout", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const result = await deleteTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the delete to succeed");
    expect(result.data.id).toBe(s.taskId);
    expect(await testDb.select().from(task)).toHaveLength(0);
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
    expect(getRevalidatePathMock()).toHaveBeenCalledWith(
      spaceLayoutPath(s.spaceId),
      "layout",
    );
  });

  it("deletes a completed Task", async () => {
    const s = await seedTask({
      completedAt: new Date(),
    });
    authenticateAs(s.editorId);

    const result = await deleteTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(true);
    expect(await testDb.select().from(task)).toHaveLength(0);
  });

  it("rejects unknown task ids with TASK_NOT_FOUND", async () => {
    const s = await seedTask();
    authenticateAs(s.ownerId);

    const result = await deleteTask({
      spaceId: s.spaceId,
      taskId: crypto.randomUUID(),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    expect(await testDb.select().from(task)).toHaveLength(1);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks read-only Members from deleting Tasks", async () => {
    const s = await seedTask();
    authenticateAs(s.readOnlyId);

    const result = await deleteTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INSUFFICIENT_ROLE");
    }
    expect(await testDb.select().from(task)).toHaveLength(1);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks users who are not Members of the Space", async () => {
    const s = await seedTask();
    authenticateAs(s.outsiderId);

    const result = await deleteTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_MEMBER");
    }
    expect(await testDb.select().from(task)).toHaveLength(1);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a Task that does not belong to the given Space", async () => {
    const s = await seedTask();
    const otherTask = await seedTaskInOtherSpace(s.ownerId);
    authenticateAs(s.ownerId);

    const result = await deleteTask({
      spaceId: s.spaceId,
      taskId: otherTask.id,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    expect(await testDb.select().from(task)).toHaveLength(2);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });
});

async function seedTasksSection(spaceId: string) {
  const [created] = await testDb
    .insert(section)
    .values({ spaceId, name: "Errands", kind: "tasks", sortOrder: 2 })
    .returning();
  return created;
}

async function expectTaskUnchanged(s: SeededTask) {
  const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
  expect(row.sectionKind).toBe("daily");
  const [home] = await testDb
    .select()
    .from(section)
    .where(eq(section.id, row.sectionId));
  expect(home.kind).toBe("daily");
  expect(home.spaceId).toBe(s.spaceId);
}

describe("moveTask action", () => {
  beforeAll(async () => {
    setTestDatabase(testDb);
    await migrateTestDb();
  });

  beforeEach(async () => {
    await truncateAll();
    getRequireVerifiedSessionMock().mockReset();
    getRevalidatePathMock().mockReset();
  });

  it("moves a Daily Task to a custom tasks Section and revalidates the Space layout", async () => {
    const s = await seedTask();
    const target = await seedTasksSection(s.spaceId);
    authenticateAs(s.editorId);

    const result = await moveTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      targetSectionId: target.id,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the move to succeed");
    expect(result.data.id).toBe(s.taskId);
    expect(result.data.sectionId).toBe(target.id);
    expect(result.data.sectionKind).toBe("tasks");

    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.sectionId).toBe(target.id);
    expect(row.sectionKind).toBe("tasks");
    expect(row.title).toBe("Original title");
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
    expect(getRevalidatePathMock()).toHaveBeenCalledWith(
      spaceLayoutPath(s.spaceId),
      "layout",
    );
  });

  it("blocks read-only Members from moving Tasks", async () => {
    const s = await seedTask();
    const target = await seedTasksSection(s.spaceId);
    authenticateAs(s.readOnlyId);

    const result = await moveTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      targetSectionId: target.id,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INSUFFICIENT_ROLE");
    }
    await expectTaskUnchanged(s);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks users who are not Members of the Space", async () => {
    const s = await seedTask();
    const target = await seedTasksSection(s.spaceId);
    authenticateAs(s.outsiderId);

    const result = await moveTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      targetSectionId: target.id,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_MEMBER");
    }
    await expectTaskUnchanged(s);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a Task that belongs to another Space", async () => {
    const s = await seedTask();
    const target = await seedTasksSection(s.spaceId);
    const otherTask = await seedTaskInOtherSpace(s.ownerId);
    authenticateAs(s.editorId);

    const result = await moveTask({
      spaceId: s.spaceId,
      taskId: otherTask.id,
      targetSectionId: target.id,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    await expectTaskUnchanged(s);
    const [row] = await testDb
      .select()
      .from(task)
      .where(eq(task.id, otherTask.id));
    expect(row.sectionId).toBe(otherTask.sectionId);
    expect(row.sectionKind).toBe("daily");
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a target Section that belongs to another Space", async () => {
    const s = await seedTask();
    const otherTask = await seedTaskInOtherSpace(s.ownerId);
    authenticateAs(s.editorId);

    const result = await moveTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      targetSectionId: otherTask.sectionId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_SECTION");
    }
    await expectTaskUnchanged(s);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects unknown keys as a validation error", async () => {
    const s = await seedTask();
    const target = await seedTasksSection(s.spaceId);
    authenticateAs(s.editorId);

    const result = await moveTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
      targetSectionId: target.id,
      sectionKind: "tasks",
    } as never);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
    }
    await expectTaskUnchanged(s);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });
});

describe("reopenTask action", () => {
  beforeAll(async () => {
    setTestDatabase(testDb);
    await migrateTestDb();
  });

  beforeEach(async () => {
    await truncateAll();
    getRequireVerifiedSessionMock().mockReset();
    getRevalidatePathMock().mockReset();
  });

  it("reopens a completed Task and revalidates the Space layout", async () => {
    const s = await seedTask();
    await markTaskCompleted(s);
    authenticateAs(s.editorId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the reopen to succeed");
    expect(result.data.id).toBe(s.taskId);
    expect(result.data.title).toBe("Original title");
    expect(result.data.completedAt).toBeNull();
    expect(result.data.completedBy).toBeNull();
    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.completedAt).toBeNull();
    expect(row.completedBy).toBeNull();
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
    expect(getRevalidatePathMock()).toHaveBeenCalledWith(
      spaceLayoutPath(s.spaceId),
      "layout",
    );
  });

  it("leaves an open Task open instead of completing it", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected the reopen to succeed");
    expect(result.data.completedAt).toBeNull();
    expect(result.data.completedBy).toBeNull();
    expect(result.data.dueOn).toBe("2026-08-12");
    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.completedAt).toBeNull();
    expect(row.title).toBe("Original title");
    expect(getRevalidatePathMock()).toHaveBeenCalledTimes(1);
  });

  it("rejects unknown task ids with TASK_NOT_FOUND", async () => {
    const s = await seedTask();
    await markTaskCompleted(s);
    authenticateAs(s.ownerId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: crypto.randomUUID(),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.completedAt?.toISOString()).toBe(REOPENED_FROM.toISOString());
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks read-only Members from reopening Tasks", async () => {
    const s = await seedTask();
    await markTaskCompleted(s);
    authenticateAs(s.readOnlyId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INSUFFICIENT_ROLE");
    }
    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.completedAt?.toISOString()).toBe(REOPENED_FROM.toISOString());
    expect(row.completedBy).toBe(s.editorId);
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("blocks users who are not Members of the Space", async () => {
    const s = await seedTask();
    await markTaskCompleted(s);
    authenticateAs(s.outsiderId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: s.taskId,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_MEMBER");
    }
    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.completedAt?.toISOString()).toBe(REOPENED_FROM.toISOString());
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a Task that does not belong to the given Space", async () => {
    const s = await seedTask();
    await markTaskCompleted(s);
    const otherTask = await seedTaskInOtherSpace(s.ownerId);
    authenticateAs(s.ownerId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: otherTask.id,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("TASK_NOT_FOUND");
    }
    const [home] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(home.completedAt?.toISOString()).toBe(REOPENED_FROM.toISOString());
    const [other] = await testDb
      .select()
      .from(task)
      .where(eq(task.id, otherTask.id));
    expect(other.completedAt).toBeNull();
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });

  it("rejects a task id that is not a uuid", async () => {
    const s = await seedTask();
    authenticateAs(s.editorId);

    const result = await reopenTask({
      spaceId: s.spaceId,
      taskId: "not-a-uuid",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
    }
    const [row] = await testDb.select().from(task).where(eq(task.id, s.taskId));
    expect(row.completedAt).toBeNull();
    expect(getRevalidatePathMock()).not.toHaveBeenCalled();
  });
});
