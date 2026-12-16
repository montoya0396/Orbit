import { describe, expect, it } from "vitest";

import { dueUrgency } from "@/components/spaces/due-urgency";

describe("dueUrgency", () => {
  it("marks dates before today as overdue", () => {
    expect(dueUrgency("2026-03-12", "2026-03-16")).toBe("overdue");
  });

  it("marks today's date as today", () => {
    expect(dueUrgency("2026-03-16", "2026-03-16")).toBe("today");
  });

  it("returns null for future dates", () => {
    expect(dueUrgency("2026-03-17", "2026-03-16")).toBeNull();
  });
});
