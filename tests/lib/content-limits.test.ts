import { describe, expect, it } from "vitest";

import {
  MAX_BODY_LENGTH,
  MAX_NAME_LENGTH,
  MAX_TITLE_LENGTH,
  nameString,
  optionalBodyString,
  titleString,
} from "@/lib/content-limits";

describe("content-limits", () => {
  it("exports the fixed length caps", () => {
    expect(MAX_TITLE_LENGTH).toBe(200);
    expect(MAX_BODY_LENGTH).toBe(8_000);
    expect(MAX_NAME_LENGTH).toBe(80);
  });

  describe("titleString", () => {
    const schema = titleString("Title cannot be empty");

    it("accepts a normal title and trims whitespace", () => {
      expect(schema.parse("  Buy milk  ")).toBe("Buy milk");
    });

    it("rejects empty and whitespace-only titles", () => {
      expect(schema.safeParse("").success).toBe(false);
      expect(schema.safeParse("   ").success).toBe(false);
    });

    it("rejects titles over the max length", () => {
      const tooLong = "a".repeat(MAX_TITLE_LENGTH + 1);
      const result = schema.safeParse(tooLong);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe(
          `Title must be at most ${MAX_TITLE_LENGTH} characters`,
        );
      }
    });

    it("accepts a title at the max length", () => {
      const atMax = "a".repeat(MAX_TITLE_LENGTH);
      expect(schema.parse(atMax)).toBe(atMax);
    });
  });

  describe("nameString", () => {
    const schema = nameString("Name cannot be empty");

    it("accepts a normal name and trims whitespace", () => {
      expect(schema.parse("  Kitchen  ")).toBe("Kitchen");
    });

    it("rejects empty and whitespace-only names", () => {
      expect(schema.safeParse("").success).toBe(false);
      expect(schema.safeParse("   ").success).toBe(false);
    });

    it("rejects names over the max length", () => {
      const tooLong = "n".repeat(MAX_NAME_LENGTH + 1);
      const result = schema.safeParse(tooLong);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe(
          `Name must be at most ${MAX_NAME_LENGTH} characters`,
        );
      }
    });

    it("accepts a name at the max length", () => {
      const atMax = "n".repeat(MAX_NAME_LENGTH);
      expect(schema.parse(atMax)).toBe(atMax);
    });
  });

  describe("optionalBodyString", () => {
    const schema = optionalBodyString();

    it("accepts undefined, empty, and short bodies", () => {
      expect(schema.parse(undefined)).toBeUndefined();
      expect(schema.parse("")).toBe("");
      expect(schema.parse("A short note.")).toBe("A short note.");
    });

    it("accepts a body at the max length", () => {
      const atMax = "b".repeat(MAX_BODY_LENGTH);
      expect(schema.parse(atMax)).toBe(atMax);
    });

    it("rejects bodies over the max length", () => {
      const tooLong = "b".repeat(MAX_BODY_LENGTH + 1);
      const result = schema.safeParse(tooLong);
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe(
          `Body must be at most ${MAX_BODY_LENGTH} characters`,
        );
      }
    });
  });
});
