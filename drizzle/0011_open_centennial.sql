ALTER TABLE "morning_brief_preference" ADD COLUMN "hour" integer;--> statement-breakpoint
ALTER TABLE "morning_brief_preference" ADD COLUMN "timezone" text;--> statement-breakpoint
ALTER TABLE "morning_brief_preference" ADD CONSTRAINT "morning_brief_preference_schedule" CHECK ((
        ("morning_brief_preference"."hour" is null and "morning_brief_preference"."timezone" is null)
        or (
          "morning_brief_preference"."hour" between 0 and 23
          and "morning_brief_preference"."timezone" is not null
          and length("morning_brief_preference"."timezone") > 0
        )
      ) and ("morning_brief_preference"."enabled" = false or "morning_brief_preference"."hour" is not null));