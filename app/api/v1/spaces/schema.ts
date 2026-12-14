import { z } from "zod";

import { nameString } from "@/lib/content-limits";

export const createSpaceBodySchema = z
  .object({
    name: nameString("Space name cannot be empty"),
    timezone: z.string().trim().min(1).optional(),
  })
  .strict();

export const updateSpaceBodySchema = z
  .object({
    timezone: z.string().trim().min(1),
  })
  .strict();
