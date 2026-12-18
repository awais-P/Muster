-- Backfill tasks.stage_entered_at (added in 0007): the last time each task entered its current stage, or when it was created.
UPDATE "tasks" t SET "stage_entered_at" = coalesce(
  (SELECT max(tr.created_at) FROM "task_transitions" tr WHERE tr.task_id = t.id AND tr.to_stage_id = t.current_stage_id),
  t.created_at);
