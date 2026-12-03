import "server-only";

import { generateText } from "ai";

import type { MorningBrief } from "@/lib/services/morning-brief";

const MODEL = "nvidia/nemotron-3.5-lightning-free";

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
 * One short Morning brief line, or a skip reason when all 3 tries fail.
 * A thrown error, a try still running after 8 seconds, or an empty reply
 * is a failed try. The prompt and the reply are not stored or logged.
 * For a rejected call, the log is the reason, the model, a gateway type,
 * and a short message that passed the prompt check. The raw error is not logged.
 * A missing Gateway key fails the tries the same way.
 */
export async function writeMorningBriefMessage(
  brief: MorningBrief,
): Promise<MorningBriefModelResult> {
  const prompt = JSON.stringify(modelPayload(brief));
  let reason = "rejected";
  let failure: unknown;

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
        },
      });
      const message = text.trim();
      if (message.length > 0) return { message, reason: null };
      reason = "empty";
      failure = undefined;
    } catch (error) {
      failure = error;
      reason = controller.signal.aborted ? "timeout" : rejectReason(error);
    } finally {
      clearTimeout(timer);
    }
  }

  console.error(skipLog(reason, failure, brief, prompt));
  return { message: null, reason };
}

export interface MorningBriefModelResult {
  message: string | null;
  /** timeout, empty, rejected, or rejected plus an HTTP status. Null when a message was written. */
  reason: string | null;
}

/** Stored reason is the status only. The text can repeat the prompt, so it stays out of the reason. */
function rejectReason(error: unknown): string {
  const status = readStatus(error);
  return status === null ? "rejected" : `rejected:${status}`;
}

function readStatus(error: unknown, depth = 0): number | null {
  if (depth > 2 || !error || typeof error !== "object") return null;
  const record = error as {
    statusCode?: unknown;
    status?: unknown;
    cause?: unknown;
  };
  for (const value of [record.statusCode, record.status]) {
    if (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 100 &&
      value <= 599
    ) {
      return value;
    }
  }
  return readStatus(record.cause, depth + 1);
}

/** Gateway type tokens only. Anything else could break the one-line log. */
const GATEWAY_TYPE = /^[A-Za-z0-9_-]{1,64}$/;

type GatewayFields = { type: string | null; message: string | null };

function skipLog(
  reason: string,
  error: unknown,
  brief: MorningBrief,
  prompt: string,
): string {
  const line = `Morning brief model skipped: ${reason}`;
  if (reason === "timeout" || reason === "empty") return line;

  const gateway = gatewayFields(error);
  const parts = [line, `model=${MODEL}`];
  if (gateway.type && GATEWAY_TYPE.test(gateway.type)) {
    parts.push(`type=${gateway.type}`);
  }
  const message = logMessage(gateway.message, brief, prompt);
  if (message) parts.push(`message=${message}`);
  return parts.join(" ");
}

/**
 * Collapse whitespace first, then drop anything that repeats the prompt,
 * a space name, or an item title. Keep at most 160 characters.
 */
function logMessage(
  candidate: string | null,
  brief: MorningBrief,
  prompt: string,
): string | null {
  if (!candidate) return null;
  const line = candidate.replace(/\s+/g, " ").trim();
  if (!line || (prompt && line.includes(prompt)) || mentionsBrief(line, brief)) {
    return null;
  }
  return line.slice(0, 160);
}

function mentionsBrief(line: string, brief: MorningBrief): boolean {
  for (const space of brief.spaces) {
    if (space.name && line.includes(space.name)) return true;
    for (const group of space.groups) {
      for (const item of group.items) {
        if (item.title && line.includes(item.title)) return true;
      }
    }
  }
  return false;
}

function gatewayFields(error: unknown): GatewayFields {
  const parsed = parsedGateway(error, 0);
  const parsedMessage = parsed?.message?.replace(/\s+/g, " ").trim();
  if (parsedMessage) {
    return { type: parsed?.type ?? null, message: parsed?.message ?? null };
  }
  return { type: parsed?.type ?? null, message: errorMessage(error, 0) };
}

function parsedGateway(error: unknown, depth: number): GatewayFields | null {
  if (depth > 2 || !error || typeof error !== "object") return null;
  const record = error as {
    data?: unknown;
    responseBody?: unknown;
    cause?: unknown;
  };
  const fromData = gatewayBody(record.data);
  if (fromData) return fromData;
  if (typeof record.responseBody === "string") {
    const fromBody = gatewayBody(parseJson(record.responseBody));
    if (fromBody) return fromBody;
  }
  return parsedGateway(record.cause, depth + 1);
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function gatewayBody(value: unknown): GatewayFields | null {
  if (!value || typeof value !== "object") return null;
  const inner = (value as { error?: unknown }).error;
  if (!inner || typeof inner !== "object") return null;
  const type = (inner as { type?: unknown }).type;
  const message = (inner as { message?: unknown }).message;
  const typeText = typeof type === "string" ? type : null;
  const messageText = typeof message === "string" ? message : null;
  if (typeText === null && messageText === null) return null;
  return { type: typeText, message: messageText };
}

function errorMessage(error: unknown, depth: number): string | null {
  if (depth > 2 || !error || typeof error !== "object") return null;
  const record = error as { message?: unknown; cause?: unknown };
  if (
    typeof record.message === "string" &&
    record.message.replace(/\s+/g, " ").trim()
  ) {
    return record.message;
  }
  return errorMessage(record.cause, depth + 1);
}
