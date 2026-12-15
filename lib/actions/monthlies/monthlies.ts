"use server";

import { z } from "zod";

import { optionalBodyString, titleString } from "@/lib/content-limits";
import type { monthly } from "@/lib/db/schema";
import {
  deleteMonthly as deleteMonthlyService,
  undoMonthlyCompletion as undoMonthlyCompletionService,
  updateMonthly as updateMonthlyService,
} from "@/lib/services/monthlies/monthlies";

import { defineAction } from "../framework";
import type { ActionResult } from "../result";

const dueDayOfMonthSchema = z
  .number()
  .int("Monthly due day must be an integer")
  .min(1, "Monthly due day must be between 1 and 31")
  .max(31, "Monthly due day must be between 1 and 31");

const updateMonthlyInputSchema = z
  .object({
    spaceId: z.uuid(),
    monthlyId: z.uuid(),
    title: titleString("Monthly title cannot be empty").optional(),
    body: optionalBodyString(),
    dueDayOfMonth: dueDayOfMonthSchema.optional(),
    assigneeId: z.string().min(1).nullable().optional(),
  })
  .strict()
  .refine(
    (input) =>
      input.title !== undefined ||
      input.body !== undefined ||
      input.dueDayOfMonth !== undefined ||
      input.assigneeId !== undefined,
    "Monthly update must include a title, description, due day, or Assignee",
  );

const deleteMonthlyInputSchema = z
  .object({
    spaceId: z.uuid(),
    monthlyId: z.uuid(),
  })
  .strict();

const undoMonthlyCompletionInputSchema = z
  .object({
    spaceId: z.uuid(),
    activityId: z.uuid(),
  })
  .strict();

export type UpdateMonthlyInput = z.input<typeof updateMonthlyInputSchema>;
export type UpdateMonthlyResult = ActionResult<typeof monthly.$inferSelect>;
export type DeleteMonthlyInput = z.input<typeof deleteMonthlyInputSchema>;
export type DeleteMonthlyResult = ActionResult<typeof monthly.$inferSelect>;
export type UndoMonthlyCompletionInput = z.input<
  typeof undoMonthlyCompletionInputSchema
>;
export type UndoMonthlyCompletionResult = ActionResult<
  typeof monthly.$inferSelect
>;

/**
 * Updates a Monthly's title, optional description, due day, or Assignee.
 * Read-only Members cannot edit Monthlies; the owning domain service
 * enforces that via requireMembership.
 */
export const updateMonthly = defineAction(
  updateMonthlyInputSchema,
  async (parsed, { userId, db }) =>
    updateMonthlyService(db, {
      userId,
      spaceId: parsed.spaceId,
      monthlyId: parsed.monthlyId,
      title: parsed.title,
      body: parsed.body,
      dueDayOfMonth: parsed.dueDayOfMonth,
      assigneeId: parsed.assigneeId,
    }),
);

/**
 * Permanently deletes a Monthly from the Monthlies Section. Read-only
 * Members cannot delete Monthlies; the owning domain service enforces
 * that via requireMembership.
 */
export const deleteMonthly = defineAction(
  deleteMonthlyInputSchema,
  async (parsed, { userId, db }) =>
    deleteMonthlyService(db, {
      userId,
      spaceId: parsed.spaceId,
      monthlyId: parsed.monthlyId,
    }),
);

/**
 * Undoes one Monthly completion from its Activity snapshot. Does not accept
 * dates from the client. Read-only Members cannot undo; the domain service
 * enforces that via requireMembership.
 */
export const undoMonthlyCompletion = defineAction(
  undoMonthlyCompletionInputSchema,
  async (parsed, { userId, db }) =>
    undoMonthlyCompletionService(db, {
      userId,
      spaceId: parsed.spaceId,
      activityId: parsed.activityId,
    }),
);
