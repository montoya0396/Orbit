UPDATE "activity" AS completed
SET "undone_at" = (
  SELECT reopen."created_at"
  FROM "activity" AS reopen
  WHERE reopen."space_id" = completed."space_id"
    AND reopen."entity_id" = completed."entity_id"
    AND reopen."entity_type" = 'task'
    AND reopen."action" = 'reopened'
    AND reopen."created_at" > completed."created_at"
  ORDER BY reopen."created_at" ASC
  LIMIT 1
)
WHERE completed."entity_type" = 'task'
  AND completed."action" = 'completed'
  AND completed."undone_at" IS NULL
  AND EXISTS (
    SELECT 1
    FROM "activity" AS reopen
    WHERE reopen."space_id" = completed."space_id"
      AND reopen."entity_id" = completed."entity_id"
      AND reopen."entity_type" = 'task'
      AND reopen."action" = 'reopened'
      AND reopen."created_at" > completed."created_at"
  );
