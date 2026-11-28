"use server";

import { z } from "zod";

import { setMorningBriefEnabled as setMorningBriefEnabledService } from "@/lib/services/morning-brief-preference";

import { defineAction } from "./framework";

const setMorningBriefEnabledSchema = z
  .object({ enabled: z.boolean() })
  .strict();

export type SetMorningBriefEnabledInput = z.input<
  typeof setMorningBriefEnabledSchema
>;

/** Saves whether the signed-in person wants the Morning brief. */
export const setMorningBriefEnabled = defineAction(
  setMorningBriefEnabledSchema,
  async (parsed, { userId, db }) =>
    setMorningBriefEnabledService(db, userId, parsed.enabled),
);
