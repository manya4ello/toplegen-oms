-- CreateTable: activity file attachments
CREATE TABLE "crm_activity_attachments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "activityId" UUID NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "storagePath" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_activity_attachments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "crm_activity_attachments_activityId_idx" ON "crm_activity_attachments"("activityId");

ALTER TABLE "crm_activity_attachments"
    ADD CONSTRAINT "crm_activity_attachments_activityId_fkey"
    FOREIGN KEY ("activityId") REFERENCES "crm_activities"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
