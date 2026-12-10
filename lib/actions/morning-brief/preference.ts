"use server";

import { z } from "zod";

import { setMorningBriefSchedule as setMorningBriefScheduleService } from "@/lib/services/morning-brief/preference";

import { defineAction } from "../framework";

const setMorningBriefScheduleSchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }).strict(),
  z
    .object({
      enabled: z.literal(true),
      hour: z.number().int().min(0).max(23),
      timeZone: z.string().trim().min(1),
    })
    .strict(),
]);

export type SetMorningBriefScheduleInput = z.input<
  typeof setMorningBriefScheduleSchema
>;

/** Saves the signed-in person's Morning brief hour and timezone. */
export const setMorningBriefSchedule = defineAction(
  setMorningBriefScheduleSchema,
  async (parsed, { userId, db }) =>
    setMorningBriefScheduleService(db, userId, parsed),
);
