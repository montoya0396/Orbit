import "server-only";

import { generateText } from "ai";

import type { MorningBrief } from "@/lib/services/morning-brief";

const MODEL = "google/gemini-3.1-flash-lite";

/** One model call is one try. The SDK would otherwise retry twice on its own. */
const MAX_TRIES = 3;

/** A try still running after this is abandoned so the step stays inside the checkpoint. */
const TRY_MS = 8000;

const INSTRUCTIONS = [
  "Write one short message in plain text. No markdown. No list.",
  "Invite them to keep organizing their Tasks and Monthlies.",
  "When dueToday is true, say that something is due today. When dueToday is false, do not say that something is due today.",
  "When overdue is present, you may mention only overdue.count and overdue.oldestDays.",
  "Do not invent any other fact, a habit, or a request to log in.",
  "Do not add, drop, or rename items. Orbit writes the lists.",
].join(" ");

/**
 * Titles and dates only, plus the due-today flag and the overdue fact.
 * Email, user id, and any other field on the brief stay out of the prompt.
 */
function modelPayload(brief: MorningBrief) {
  const overdue = brief.overdue;
  return {
    dueToday: brief.dueToday,
    overdue: overdue
      ? { count: overdue.count, oldestDays: overdue.oldestDays }
      : null,
    spaces: brief.spaces.map((space) => ({
      name: space.name,
      groups: space.groups.map((group) => ({
        kind: group.kind,
        items: group.items.map((item) => ({
          title: item.title,
          date: item.date,
        })),
      })),
    })),
  };
}

/**
 * One short Morning brief line, or null when all 3 tries fail.
 * A thrown error, a try still running after 8 seconds, or an empty reply
 * is a failed try. The prompt and the reply are not logged. A missing
 * Gateway key fails the tries the same way.
 */
export async function writeMorningBriefMessage(
  brief: MorningBrief,
): Promise<string | null> {
  const prompt = JSON.stringify(modelPayload(brief));

  for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TRY_MS);
    try {
      const { text } = await generateText({
        model: MODEL,
        instructions: INSTRUCTIONS,
        prompt,
        maxRetries: 0,
        abortSignal: controller.signal,
        providerOptions: {
          gateway: {
            disallowPromptTraining: true,
          },
          google: {
            thinkingConfig: {
              thinkingLevel: "minimal",
            },
          },
        },
      });
      const message = text.trim();
      if (message.length > 0) return message;
    } catch {
      // Failed try. Do not log the prompt or the reply.
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}
