ALTER TABLE "tasks" ADD COLUMN "correctiveActionJson" JSONB;

ALTER TABLE "tasks" ADD CONSTRAINT "tasks_corrective_action_control" CHECK (
  "correctiveActionJson" IS NULL OR (
    "sourceType" = 'manual' AND "sourceId" IS NULL AND "controlVersion" >= 1
    AND "assigneeId" IS NOT NULL AND "processKey" IS NOT DISTINCT FROM 'corrective_action'
    AND CASE "correctiveActionJson"->>'phase'
      WHEN 'assessment' THEN "status" IN ('open', 'in_progress', 'waiting')
      WHEN 'planned' THEN "status" IN ('open', 'in_progress', 'waiting') AND "dueDate" IS NOT NULL
      WHEN 'rework' THEN "status" IN ('open', 'in_progress', 'waiting') AND "dueDate" IS NOT NULL
      WHEN 'closed' THEN "status" = 'done'
      ELSE FALSE END
  )
);
