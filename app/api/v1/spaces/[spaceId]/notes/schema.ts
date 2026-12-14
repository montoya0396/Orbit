import { z } from "zod";

import { spaceIdParamsSchema } from "@/app/api/v1/schema";
import { optionalBodyString, titleString } from "@/lib/content-limits";

export const noteIdParamsSchema = spaceIdParamsSchema.extend({
  noteId: z.uuid(),
});

export const listNotesQuerySchema = z
  .object({
    sectionId: z.uuid().optional(),
  })
  .strict();

export const createNoteBodySchema = z
  .object({
    sectionId: z.uuid(),
    title: titleString("Note title cannot be empty"),
    body: optionalBodyString(),
  })
  .strict();

export const updateNoteBodySchema = z
  .object({
    title: titleString("Note title cannot be empty").optional(),
    body: optionalBodyString(),
  })
  .strict();
