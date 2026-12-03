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
      today: "2026-03-15",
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
      today: "2026-03-15",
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
        today: "2026-03-14",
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
      await expect(pending).resolves.toEqual({
        message: "Keep organizing.",
        reason: null,
      });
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
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(generateText).toHaveBeenCalledTimes(3);
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free message=gateway down",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("type=");
      expect(logged).not.toContain("Pay rent");
      expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });

  it("logs a gateway type and message from a responseBody JSON string", async () => {
    const refused = Object.assign(new Error("prompt leaked in the body"), {
      statusCode: 403,
      requestBodyValues: { prompt: "Pay rent" },
      responseBody: JSON.stringify({
        error: {
          message: "To use free AI Gateway credit, add a credit card.",
          type: "customer_verification_required",
        },
      }),
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected:403",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected:403 model=nvidia/nemotron-3.5-lightning-free type=customer_verification_required message=To use free AI Gateway credit, add a credit card.",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("Pay rent");
      expect(logged).not.toContain("prompt leaked");
    } finally {
      error.mockRestore();
    }
  });

  it("logs a gateway type and message from data.error", async () => {
    const refused = Object.assign(new Error("wrapper"), {
      statusCode: 403,
      data: {
        error: {
          type: "customer_verification_required",
          message: "To use free AI Gateway credit, add a credit card.",
        },
      },
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected:403",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected:403 model=nvidia/nemotron-3.5-lightning-free type=customer_verification_required message=To use free AI Gateway credit, add a credit card.",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("wrapper");
      expect(logged).not.toContain("Pay rent");
    } finally {
      error.mockRestore();
    }
  });

  it("drops a gateway message that repeats a brief title", async () => {
    const refused = Object.assign(new Error("gateway down"), {
      data: {
        error: {
          type: "invalid_request_error",
          message: "Do not mention Pay rent",
        },
      },
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free type=invalid_request_error",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("Pay rent");
      expect(logged).not.toContain("message=");
      expect(logged).not.toContain("gateway down");
    } finally {
      error.mockRestore();
    }
  });

  it("drops a title that only matches after the message is one line", async () => {
    const refused = Object.assign(new Error("gateway down"), {
      responseBody: JSON.stringify({
        error: {
          type: "invalid_request_error",
          message: "See Pay\nrent today",
        },
      }),
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free type=invalid_request_error",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("Pay rent");
      expect(logged).not.toContain("gateway down");
    } finally {
      error.mockRestore();
    }
  });

  it("drops a gateway message that repeats a space name", async () => {
    const refused = Object.assign(new Error("gateway down"), {
      responseBody: JSON.stringify({
        error: {
          type: "invalid_request_error",
          message: "Welcome Home",
        },
      }),
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free type=invalid_request_error",
        ],
      ]);
      expect(String(error.mock.calls[0]?.[0])).not.toContain("Home");
      expect(String(error.mock.calls[0]?.[0])).not.toContain("gateway down");
    } finally {
      error.mockRestore();
    }
  });

  it("prefers data.error over a responseBody string", async () => {
    const refused = Object.assign(new Error("wrapper"), {
      statusCode: 403,
      data: {
        error: {
          type: "from_data",
          message: "from the data field",
        },
      },
      responseBody: JSON.stringify({
        error: {
          type: "from_body",
          message: "from the response body",
        },
      }),
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected:403",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected:403 model=nvidia/nemotron-3.5-lightning-free type=from_data message=from the data field",
        ],
      ]);
    } finally {
      error.mockRestore();
    }
  });

  it("reads a gateway refusal two causes down", async () => {
    const leaf = Object.assign(new Error("inner wrapper"), {
      statusCode: 403,
      responseBody: JSON.stringify({
        error: {
          type: "customer_verification_required",
          message: "To use free AI Gateway credit, add a credit card.",
        },
      }),
    });
    const refused = Object.assign(new Error("outer wrapper"), {
      cause: { cause: leaf },
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected:403",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected:403 model=nvidia/nemotron-3.5-lightning-free type=customer_verification_required message=To use free AI Gateway credit, add a credit card.",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("outer wrapper");
      expect(logged).not.toContain("inner wrapper");
    } finally {
      error.mockRestore();
    }
  });

  it("does not read a gateway error more than two causes down", async () => {
    const leaf = Object.assign(new Error("from the third cause"), {
      statusCode: 418,
      data: {
        error: {
          type: "too_deep",
          message: "from the third cause",
        },
      },
    });
    const refused = Object.assign(new Error("gateway down"), {
      cause: { cause: { cause: leaf } },
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free message=gateway down",
        ],
      ]);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged).not.toContain("type=");
      expect(logged).not.toContain("third");
      expect(logged).not.toContain("418");
    } finally {
      error.mockRestore();
    }
  });

  it("collapses a gateway message onto one line and truncates it to 160 characters", async () => {
    const refused = Object.assign(new Error("wrapper"), {
      responseBody: JSON.stringify({
        error: {
          type: "rate_limit",
          message: `  hello\n\nworld ${"y".repeat(180)}`,
        },
      }),
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(error).toHaveBeenCalledTimes(1);
      const logged = String(error.mock.calls[0]?.[0]);
      expect(logged.startsWith(
        "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free type=rate_limit message=",
      )).toBe(true);
      const message = logged.slice("message=".length + logged.indexOf("message="));
      expect(message).toHaveLength(160);
      expect(message.startsWith("hello world y")).toBe(true);
      expect(message.endsWith("y")).toBe(true);
      expect(message).not.toContain("\n");
      expect(logged).not.toContain("wrapper");
      expect(logged).not.toContain("  ");
    } finally {
      error.mockRestore();
    }
  });

  it("omits a gateway type that is not a short token", async () => {
    const refused = Object.assign(new Error("unused"), {
      data: {
        error: {
          type: "not a type",
          message: "gateway down",
        },
      },
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected model=nvidia/nemotron-3.5-lightning-free message=gateway down",
        ],
      ]);
    } finally {
      error.mockRestore();
    }
  });

  it("ignores a responseBody that is not JSON and logs the error message", async () => {
    const refused = Object.assign(new Error("gateway down"), {
      statusCode: 502,
      responseBody: "{",
    });
    vi.mocked(generateText).mockRejectedValue(refused);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "rejected:502",
      });
      expect(error.mock.calls).toEqual([
        [
          "Morning brief model skipped: rejected:502 model=nvidia/nemotron-3.5-lightning-free message=gateway down",
        ],
      ]);
    } finally {
      error.mockRestore();
    }
  });

  it("names a blank reply empty", async () => {
    vi.mocked(generateText).mockResolvedValue({ text: " \n\t " } as Awaited<
      ReturnType<typeof generateText>
    >);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    try {
      await expect(writeMorningBriefMessage(sampleBrief())).resolves.toEqual({
        message: null,
        reason: "empty",
      });
      expect(generateText).toHaveBeenCalledTimes(3);
      expect(error.mock.calls).toEqual([["Morning brief model skipped: empty"]]);
    } finally {
      error.mockRestore();
    }
  });

  it("names an aborted try timeout", async () => {
    vi.useFakeTimers();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(generateText).mockImplementation((options) => {
        const signal = options.abortSignal;
        return new Promise((_resolve, reject) => {
          if (!signal) return;
          const fail = () => reject(Object.assign(new Error("slow"), { statusCode: 500 }));
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        });
      });

      const pending = writeMorningBriefMessage(sampleBrief());
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await vi.advanceTimersByTimeAsync(8000);
      }
      await expect(pending).resolves.toEqual({
        message: null,
        reason: "timeout",
      });
      expect(error.mock.calls).toEqual([["Morning brief model skipped: timeout"]]);
      expect(String(error.mock.calls[0]?.[0])).not.toContain("slow");
      expect(String(error.mock.calls[0]?.[0])).not.toContain("message=");
      expect(String(error.mock.calls[0]?.[0])).not.toContain("model=");
    } finally {
      error.mockRestore();
      vi.useRealTimers();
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
    ).resolves.toEqual({ message: "Keep organizing.", reason: null });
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
    ).resolves.toEqual({ message: "Second line.", reason: null });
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
          today: "2026-03-14",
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
    expect(request?.model).toBe("nvidia/nemotron-3.5-lightning-free");
    expect(request?.maxRetries).toBe(0);
    expect(request?.providerOptions).toEqual({
      gateway: { disallowPromptTraining: true },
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
            today: "2026-03-15",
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
    const rent = text.indexOf("Pay rent\tToday");
    const school = text.indexOf("Call the school\tMar 14");
    const upcoming = text.indexOf("Upcoming");
    const milk = text.indexOf("Buy milk\tMar 17");
    const work = text.indexOf("Work");
    const completed = text.indexOf("Completed");
    const taxes = text.indexOf("File taxes\tMar 12");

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
