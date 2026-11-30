import { requireEnv } from "@/lib/env";
import type { MorningBrief } from "@/lib/services/morning-brief";
import { SPACES_DIRECTORY_PATH } from "@/lib/spaces/paths";

import { sendEmail, type EmailDelivery } from "../mailer";
import { renderEmail, type RenderedEmail } from "./layout";

const GROUP_LABEL = {
  due: "Due",
  upcoming: "Upcoming",
  completed: "Completed",
} as const;

/** Absolute spaces directory URL from trusted BETTER_AUTH_URL only. */
function spacesDirectoryUrl(): string {
  const base = requireEnv("BETTER_AUTH_URL", "http://localhost:3000").replace(
    /\/$/,
    "",
  );
  return new URL(SPACES_DIRECTORY_PATH, `${base}/`).toString();
}

function spaceLines(space: MorningBrief["spaces"][number]): string[] {
  const lines = [space.name];
  for (const group of space.groups) {
    lines.push(GROUP_LABEL[group.kind]);
    for (const item of group.items) {
      lines.push(`${item.title} (${item.date})`);
    }
  }
  return lines;
}

/** Morning brief email. The lists come from the brief; the message is optional. */
export function morningBriefEmail(input: {
  to: string;
  day: string;
  brief: MorningBrief;
  message: string | null;
}): RenderedEmail & { to: string } {
  const paragraphs: string[] = [];
  const message = input.message?.trim() ?? "";
  if (message.length > 0) paragraphs.push(message);
  for (const space of input.brief.spaces) {
    paragraphs.push(...spaceLines(space));
  }

  return {
    to: input.to,
    ...renderEmail(`Orbit Morning brief for ${input.day}`, {
      heading: "Morning brief",
      paragraphs,
      action: { label: "Open Orbit", url: spacesDirectoryUrl() },
      footer: "You can turn the Morning brief off from Spaces.",
    }),
  };
}

/** Sends one Morning brief. Does not catch a Resend throw or write the database. */
export async function sendMorningBriefEmail(input: {
  to: string;
  userId: string;
  day: string;
  brief: MorningBrief;
  message: string | null;
}): Promise<EmailDelivery> {
  return sendEmail(morningBriefEmail(input), {
    idempotencyKey: `morning-brief:${input.userId}:${input.day}`,
  });
}
