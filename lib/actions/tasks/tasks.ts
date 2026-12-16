"use server";

import { z } from "zod";

import { titleString } from "@/lib/content-limits";
import type { task } from "@/lib/db/schema";
import {
  deleteTask as deleteTaskService,
  moveTask as moveTaskService,
  reopenTask as reopenTaskService,
  updateTask as updateTaskService,
} from "@/lib/services/tasks/tasks";

import { defineAction } from "../framework";
import type { ActionResult } from "../result";

const updateTaskInputSchema = z
  .object({
    spaceId: z.uuid(),
    taskId: z.uuid(),
    title: titleString("Task title cannot be empty").optional(),
    dueOn: z.iso.date().nullable().optional(),
    assigneeId: z.string().min(1).nullable().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.title !== undefined ||
      input.dueOn !== undefined ||
      input.assigneeId !== undefined,
    "Task update must include a title, due date, or Assignee",
  );

const deleteTaskInputSchema = z
  .object({
    spaceId: z.uuid(),
    taskId: z.uuid(),
  })
  .strict();

const moveTaskInputSchema = z
  .object({
    spaceId: z.uuid(),
    taskId: z.uuid(),
    targetSectionId: z.uuid(),
  })
  .strict();

const reopenTaskInputSchema = z
  .object({
    spaceId: z.uuid(),
    taskId: z.uuid(),
  })
  .strict();

export type UpdateTaskInput = z.input<typeof updateTaskInputSchema>;
export type UpdateTaskResult = ActionResult<typeof task.$inferSelect>;
export type DeleteTaskInput = z.input<typeof deleteTaskInputSchema>;
export type DeleteTaskResult = ActionResult<typeof task.$inferSelect>;
export type MoveTaskInput = z.input<typeof moveTaskInputSchema>;
export type MoveTaskResult = ActionResult<typeof task.$inferSelect>;
export type ReopenTaskInput = z.input<typeof reopenTaskInputSchema>;
export type ReopenTaskResult = ActionResult<typeof task.$inferSelect>;

/**
 * Updates a Task's title, optional due date, or Assignee. Read-only Members
 * cannot edit Tasks; the owning domain service enforces that via
 * requireMembership.
 */
export const updateTask = defineAction(
  updateTaskInputSchema,
  async (parsed, { userId, db }) =>
    updateTaskService(db, {
      userId,
      spaceId: parsed.spaceId,
      taskId: parsed.taskId,
      title: parsed.title,
      dueOn: parsed.dueOn,
      assigneeId: parsed.assigneeId,
    }),
);

/**
 * Permanently deletes a Task from its current Section. Read-only Members
 * cannot delete Tasks; the owning domain service enforces that via
 * requireMembership.
 */
export const deleteTask = defineAction(
  deleteTaskInputSchema,
  async (parsed, { userId, db }) =>
    deleteTaskService(db, {
      userId,
      spaceId: parsed.spaceId,
      taskId: parsed.taskId,
    }),
);

/**
 * Moves a Task to another Daily, tasks, or mixed Section of the same Space.
 * Read-only Members cannot move Tasks; the owning domain service enforces that
 * via requireMembership and scopes the Task and target Section to the Space.
 */
export const moveTask = defineAction(
  moveTaskInputSchema,
  async (parsed, { userId, db }) =>
    moveTaskService(db, {
      userId,
      spaceId: parsed.spaceId,
      taskId: parsed.taskId,
      targetSectionId: parsed.targetSectionId,
    }),
);

/**
 * Reopens a completed Task. Explicit so Undo cannot re-complete by toggling.
 * Read-only Members cannot reopen; the domain service enforces that via
 * requireMembership.
 */
export const reopenTask = defineAction(
  reopenTaskInputSchema,
  async (parsed, { userId, db }) =>
    reopenTaskService(db, {
      userId,
      spaceId: parsed.spaceId,
      taskId: parsed.taskId,
    }),
);
