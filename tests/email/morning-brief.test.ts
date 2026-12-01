import { beforeEach, describe, expect, it, vi } from "vitest";

import { generateText } from "ai";

import { writeMorningBriefMessage } from "@/lib/ai/morning-brief";
import { sendEmail } from "@/lib/email/mailer";
import {
  morningBriefEmail,
  sendMorningBriefEmail,
} from "@/lib/email/templates/morning-brief";
import type { MorningBrief } from "@/lib/services/morning-brief";

vi.mock("server-only", () => ({}));
vi.mock("ai", () => ({ generateText: vi.fn() }));
vi.mock("@/lib/email/mailer", () => ({ sendEmail: vi.fn() }));

process.env.BETTER_AUTH_URL = "http://localhost:3000";

const SPACES_URL = "http://localhost:3000/spaces/all";
const PLANTED_EMAIL = "leaked-person@orbit.test";
const PLANTED_USER_ID = "user-planted-9f3c";
const PLANTED_NOTE = "NOTE_BODY_DO_NOT_SEND";
const PLANTED_ENTITY_ID = "entity-planted-9f3c";

const listed: MorningBrief = {
  spaces: [
    {
      name: "Home",
      groups: [
        {
          kind: "due",
          items: [
            { title: "Pay rent", date: "2026-03-15" },
            { title: "Call the school", date: "2026-03-14" },
          ],
        },
        {
          kind: "upcoming",
          items: [{ title: "Buy milk", date: "2026-03-17" }],
        },
      ],
    },
    {
      name: "Work",
      groups: [
        {
          kind: "completed",
          items: [{ title: "File taxes", date: "2026-03-12" }],
        },
      ],
    },
  ],
  overdue: { count: 1, oldestDays: 3 },
  dueToday: true,
};

function sampleBrief(dueToday = false): MorningBrief {
  return {
    spaces: [
      {
        name: "Home",
        groups: [
          {
            kind: "due",
            items: [{ title: "Pay rent", date: "2026-03-14" }],
          },
        ],
      },
    ],
    overdue: { count: 2, oldestDays: 4 },
    dueToday,
  };
}

describe("writeMorningBriefMessage", () => {
  beforeEach(() => {
    vi.mocked(generateText).mockReset();
  });

  it("abandons a try that is still running after 8 seconds and uses the next reply", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(generateText).mockImplementation((options) => {
        const signal = options.abortSignal;
        const call = vi.mocked(generateText).mock.calls.length;
        if (call > 1) {
          return Promise.resolve({
            text: "Keep organizing.",
          } as Awaited<ReturnType<typeof generateText>>);
        }
        return new Promise((_resolve, reject) => {
          if (!signal) return;
          const fail = () => reject(new Error("aborted"));
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        });
      });

      const pending = writeMorningBriefMessage(sampleBrief());
      await vi.advanceTimersByTimeAsync(7999);
      expect(generateText).toHaveBeenCalledTimes(1);
      const signal = vi.mocked(generateText).mock.calls[0]?.[0].abortSignal;
      expect(signal?.aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      expect(signal?.aborted).toBe(true);
      await expect(pending).resolves.toBe("Keep organizing.");
      expect(generateText).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns null after 3 thrown model calls", async () => {
    vi.mocked(generateText).mockRejectedValue(new Error("gateway down"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(
        writeMorningBriefMessage(sampleBrief()),
      ).resolves.toBeNull();
      expect(generateText).toHaveBeenCalledTimes(3);
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("returns the second try and does not call a third time", async () => {
    vi.mocked(generateText)
      .mockRejectedValueOnce(new Error("first try"))
      .mockResolvedValueOnce({ text: "  Keep organizing. \n" } as Awaited<
        ReturnType<typeof generateText>
      >);

    await expect(
      writeMorningBriefMessage(sampleBrief(true)),
    ).resolves.toBe("Keep organizing.");
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it("counts a whitespace reply as a failed try", async () => {
    vi.mocked(generateText)
      .mockResolvedValueOnce({ text: " \n\t " } as Awaited<
        ReturnType<typeof generateText>
      >)
      .mockResolvedValueOnce({ text: "Second line." } as Awaited<
        ReturnType<typeof generateText>
      >);

    await expect(
      writeMorningBriefMessage(sampleBrief()),
    ).resolves.toBe("Second line.");
    expect(generateText).toHaveBeenCalledTimes(2);
  });

  it("sends the gateway model, training off, and titles with dates", async () => {
    vi.mocked(generateText).mockResolvedValue({
      text: "Something is due today.",
    } as Awaited<ReturnType<typeof generateText>>);

    const item = { title: "Pay rent", date: "2026-03-14" };
    const brief: MorningBrief = {
      spaces: [
        {
          name: "Home",
          groups: [{ kind: "due", items: [item] }],
        },
      ],
      overdue: { count: 2, oldestDays: 4 },
      dueToday: true,
    };
    Object.assign(item, { id: PLANTED_ENTITY_ID, note: PLANTED_NOTE });
    Object.assign(brief.spaces[0]!, { id: PLANTED_ENTITY_ID });
    Object.assign(brief.overdue!, { note: PLANTED_NOTE });
    Object.assign(brief, {
      email: PLANTED_EMAIL,
      userId: PLANTED_USER_ID,
    });

    await writeMorningBriefMessage(brief);

    expect(generateText).toHaveBeenCalledTimes(1);
    const request = vi.mocked(generateText).mock.calls[0]?.[0];
    expect(request?.model).toBe("google/gemini-3.1-flash-lite");
    expect(request?.maxRetries).toBe(0);
    expect(request?.providerOptions).toMatchObject({
      gateway: { disallowPromptTraining: true },
      google: { thinkingConfig: { thinkingLevel: "minimal" } },
    });

    const payload = JSON.parse(String(request?.prompt));
    expect(payload.dueToday).toBe(true);
    expect(payload.overdue).toEqual({ count: 2, oldestDays: 4 });
    expect(payload.spaces).toEqual([
      {
        name: "Home",
        groups: [
          {
            kind: "due",
            items: [{ title: "Pay rent", date: "2026-03-14" }],
          },
        ],
      },
    ]);

    const serialized = JSON.stringify(request);
    expect(serialized).not.toContain(PLANTED_EMAIL);
    expect(serialized).not.toContain(PLANTED_USER_ID);
    expect(serialized).not.toContain(PLANTED_NOTE);
    expect(serialized).not.toContain(PLANTED_ENTITY_ID);
  });
});

describe("morning brief email", () => {
  beforeEach(() => {
    vi.mocked(sendEmail).mockReset();
  });

  it("escapes a title that looks like markup", () => {
    const email = morningBriefEmail({
      to: "person@orbit.test",
      day: "2026-03-15",
      message: "Keep organizing.",
      brief: {
        spaces: [
          {
            name: "Home",
            groups: [
              {
                kind: "due",
                items: [{ title: "<script>", date: "2026-03-15" }],
              },
            ],
          },
        ],
        overdue: null,
        dueToday: true,
      },
    });

    expect(email.subject).toBe("Orbit Morning brief for 2026-03-15");
    expect(email.html).not.toContain("<script>");
    expect(email.html).toContain("&lt;script&gt;");
    expect(email.text.indexOf("Keep organizing.")).toBeLessThan(
      email.text.indexOf("Home"),
    );
  });

  it("points the button at the absolute spaces directory", () => {
    const email = morningBriefEmail({
      to: "person@orbit.test",
      day: "2026-03-15",
      message: null,
      brief: listed,
    });

    expect(email.html).toContain(`href="${SPACES_URL}"`);
    expect(email.text).toContain(`Open Orbit: ${SPACES_URL}`);
    expect(email.text).toContain(
      "You can turn the Morning brief off from Spaces.",
    );
  });

  it("keeps the lists when the message is null", () => {
    const email = morningBriefEmail({
      to: "person@orbit.test",
      day: "2026-03-15",
      message: null,
      brief: listed,
    });

    expect(email.text).not.toContain("Keep organizing.");
    const text = email.text;
    const home = text.indexOf("Home");
    const due = text.indexOf("Due");
    const rent = text.indexOf("Pay rent (2026-03-15)");
    const school = text.indexOf("Call the school (2026-03-14)");
    const upcoming = text.indexOf("Upcoming");
    const milk = text.indexOf("Buy milk (2026-03-17)");
    const work = text.indexOf("Work");
    const completed = text.indexOf("Completed");
    const taxes = text.indexOf("File taxes (2026-03-12)");

    expect(home).toBeGreaterThanOrEqual(0);
    expect(home).toBeLessThan(due);
    expect(due).toBeLessThan(rent);
    expect(rent).toBeLessThan(school);
    expect(school).toBeLessThan(upcoming);
    expect(upcoming).toBeLessThan(milk);
    expect(milk).toBeLessThan(work);
    expect(work).toBeLessThan(completed);
    expect(completed).toBeLessThan(taxes);
  });

  it("sends with the day idempotency key and returns the mailer result", async () => {
    vi.mocked(sendEmail).mockResolvedValue("skipped");

    const result = await sendMorningBriefEmail({
      to: "person@orbit.test",
      userId: "user-1",
      day: "2026-03-15",
      brief: listed,
      message: null,
    });

    expect(result).toBe("skipped");
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "person@orbit.test",
        subject: "Orbit Morning brief for 2026-03-15",
      }),
      { idempotencyKey: "morning-brief:user-1:2026-03-15" },
    );
    const html = vi.mocked(sendEmail).mock.calls[0]?.[0].html;
    expect(html).toContain("Pay rent");
    expect(html).not.toContain("Keep organizing.");
  });

  it("does not catch a Resend throw", async () => {
    vi.mocked(sendEmail).mockRejectedValue(
      new Error("Resend rejected the email"),
    );

    await expect(
      sendMorningBriefEmail({
        to: "person@orbit.test",
        userId: "user-1",
        day: "2026-03-15",
        brief: listed,
        message: "Keep organizing.",
      }),
    ).rejects.toThrow("Resend rejected the email");
  });
});
