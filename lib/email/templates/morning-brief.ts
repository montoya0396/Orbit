import { formatShortCalendarDate } from "@/lib/calendar-date";
import { requireEnv } from "@/lib/env";
import type {
  MorningBrief,
  MorningBriefGroup,
} from "@/lib/services/morning-brief/brief";
import { SPACES_DIRECTORY_PATH } from "@/lib/spaces/paths";

import { sendEmail, type EmailDelivery } from "../mailer";
import {
  EMAIL_FONT_MONO,
  EMAIL_FONT_SANS,
  EMAIL_FONT_SERIF,
  escapeHtml,
  type RenderedEmail,
} from "./layout";

const INK = "#1c1917";
const MUTED = "#78716c";
const LINE = "#e7e0d4";
const PANEL = "#fffdf9";
const BG = "#efe8da";
const ACCENT = "#c2410c";
const TEAL = "#0f766e";

const GROUP_LABEL = {
  due: "Due",
  upcoming: "Upcoming",
  completed: "Completed",
} as const;

const KIND_COLOR = {
  due: ACCENT,
  upcoming: TEAL,
  completed: MUTED,
} as const;

/** Absolute spaces directory URL from trusted BETTER_AUTH_URL only. */
function spacesDirectoryUrl(): string {
  const base = requireEnv("BETTER_AUTH_URL", "http://localhost:3000").replace(
    /\/$/,
    "",
  );
  return new URL(SPACES_DIRECTORY_PATH, `${base}/`).toString();
}

function dueToday(group: MorningBriefGroup, date: string, today: string): boolean {
  return group.kind === "due" && date === today;
}

function dateLabel(group: MorningBriefGroup, date: string, today: string): string {
  if (dueToday(group, date, today)) return "Today";
  return formatShortCalendarDate(date);
}

function spaceText(space: MorningBrief["spaces"][number]): string[] {
  const lines = [space.name];
  for (const group of space.groups) {
    group.items.forEach((item, index) => {
      const kind = GROUP_LABEL[group.kind];
      const label = dateLabel(group, item.date, space.today);
      const showKind = index === 0 || dueToday(group, item.date, space.today);
      lines.push(showKind ? `${kind}\t${item.title}\t${label}` : `\t${item.title}\t${label}`);
    });
  }
  return lines;
}

function itemRow(
  group: MorningBriefGroup,
  item: MorningBriefGroup["items"][number],
  index: number,
  today: string,
): string {
  const todayRow = dueToday(group, item.date, today);
  const showKind = index === 0 || todayRow;
  const kindColor = KIND_COLOR[group.kind];
  const dateColor = group.kind === "due" ? ACCENT : MUTED;
  const weight = todayRow ? "font-weight:600;" : "";
  const kindWeight = todayRow ? "font-weight:500;" : "";
  const kind = showKind
    ? `<td style="width:92px;padding:8px 8px 8px 16px;font-family:${EMAIL_FONT_MONO};font-size:11px;letter-spacing:0.04em;text-transform:uppercase;color:${kindColor};${kindWeight}vertical-align:top">${GROUP_LABEL[group.kind]}</td>`
    : `<td style="width:92px;padding:8px 8px 8px 16px"></td>`;
  return `<tr>
    ${kind}
    <td style="padding:7px 8px;font-size:14px;${weight}color:${INK}">${escapeHtml(item.title)}</td>
    <td style="width:58px;padding:8px 16px 8px 0;font-family:${EMAIL_FONT_MONO};font-size:12px;color:${dateColor};${kindWeight}text-align:right;vertical-align:top">${escapeHtml(dateLabel(group, item.date, today))}</td>
  </tr>`;
}

function spaceHtml(space: MorningBrief["spaces"][number], first: boolean): string {
  const rows = space.groups
    .map((group) =>
      group.items
        .map((item, index) => itemRow(group, item, index, space.today))
        .join(""),
    )
    .join("");
  const gap = first ? "" : "margin-top:8px;";
  return `<div style="${gap}padding:8px 16px;background:${INK};color:${PANEL};font-size:13px;font-weight:600">${escapeHtml(space.name)}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>`;
}

/** Morning brief email. The lists come from the brief; the message is optional. */
export function morningBriefEmail(input: {
  to: string;
  day: string;
  brief: MorningBrief;
  message: string | null;
}): RenderedEmail & { to: string } {
  const message = input.message?.trim() ?? "";
  const url = spacesDirectoryUrl();
  const footer = "You can turn the Morning brief off from Spaces.";
  const messageHtml =
    message.length > 0
      ? `<div style="padding:8px 16px 14px;font-size:14px;line-height:1.4;color:${INK}">${escapeHtml(message)}</div>`
      : "";
  const labelPadding = message.length > 0 ? "0 16px" : "0 16px 14px";
  const spaces = input.brief.spaces
    .map((space, index) => spaceHtml(space, index === 0))
    .join("");

  const html = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:0;background:${BG}">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};font-family:${EMAIL_FONT_SERIF};color:${INK}">
      <tr>
        <td style="padding:28px 22px 36px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto">
            <tr>
              <td style="padding:0 2px 16px;font-size:18px;font-weight:700;letter-spacing:-0.03em;color:${INK}">Or<span style="color:${ACCENT}">bit</span></td>
            </tr>
            <tr>
              <td style="background:${PANEL};border:1px solid ${LINE};padding:18px 0 8px">
                <div style="padding:${labelPadding};font-family:${EMAIL_FONT_MONO};font-size:15px;letter-spacing:0.06em;text-transform:uppercase;color:${MUTED}">Morning brief</div>
                ${messageHtml}
                ${spaces}
                <div style="padding:18px 16px 8px">
                  <!-- The URL arrives percent-encoded, so the href only needs HTML escaping; re-encoding it breaks Better Auth's callbackURL check. -->
                  <a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;background:${INK};color:${PANEL};font-family:${EMAIL_FONT_SANS};font-size:14px;font-weight:700;text-decoration:none">Open Orbit</a>
                  <div style="margin:12px 0 8px;font-size:12px;line-height:1.45;color:${MUTED}">${escapeHtml(footer)}</div>
                </div>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const text = [
    "Morning brief",
    "",
    ...(message.length > 0 ? [message, ""] : []),
    ...input.brief.spaces.flatMap((space) => spaceText(space)),
    "",
    `Open Orbit: ${url}`,
    "",
    footer,
  ].join("\n");

  return {
    to: input.to,
    subject: `Orbit Morning brief for ${input.day}`,
    html,
    text,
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
