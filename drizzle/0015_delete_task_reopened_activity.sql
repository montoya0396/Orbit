-- After 0014 backfill, Task `reopened` rows are unused. Completions already
-- carry `undone_at`. Drop the legacy History lines; keep the enum value.
DELETE FROM "activity"
WHERE "entity_type" = 'task'
  AND "action" = 'reopened';
