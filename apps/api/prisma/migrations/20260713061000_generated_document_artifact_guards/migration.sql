CREATE OR REPLACE FUNCTION enforce_generated_document_artifact_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."pdfContent" IS NULL THEN
    IF NEW."renderSnapshotJson" IS NOT NULL
      OR NEW."artifactSha256" IS NOT NULL
      OR NEW."artifactSize" IS NOT NULL
      OR NEW."sourceRevisionId" IS NOT NULL
      OR NEW."sourceRevisionNo" IS NOT NULL
    THEN
      RAISE EXCEPTION 'Generated document artifact fields must be all null or complete';
    END IF;
  ELSE
    IF NEW."renderSnapshotJson" IS NULL
      OR NEW."renderSnapshotJson" = 'null'::jsonb
      OR jsonb_typeof(NEW."renderSnapshotJson") <> 'object'
      OR NEW."artifactSha256" IS NULL
      OR NEW."artifactSize" IS NULL
    THEN
      RAISE EXCEPTION 'Generated PDF artifact requires snapshot, hash, and size';
    END IF;

    IF NEW."artifactSize" <> octet_length(NEW."pdfContent") THEN
      RAISE EXCEPTION 'Generated PDF artifact size does not match stored bytes';
    END IF;

    IF NEW."artifactSha256" <> encode(digest(NEW."pdfContent", 'sha256'), 'hex') THEN
      RAISE EXCEPTION 'Generated PDF artifact hash does not match stored bytes';
    END IF;

    IF NEW."entityType" = 'quotation'
      AND (NEW."sourceRevisionId" IS NULL OR NEW."sourceRevisionNo" IS NULL)
    THEN
      RAISE EXCEPTION 'Quotation PDF artifact requires an exact source revision';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD."pdfContent" IS NOT NULL THEN
    IF NEW."tenantId" IS DISTINCT FROM OLD."tenantId"
      OR NEW."entityType" IS DISTINCT FROM OLD."entityType"
      OR NEW."entityId" IS DISTINCT FROM OLD."entityId"
      OR NEW."documentType" IS DISTINCT FROM OLD."documentType"
      OR NEW."language" IS DISTINCT FROM OLD."language"
      OR NEW."version" IS DISTINCT FROM OLD."version"
      OR NEW."title" IS DISTINCT FROM OLD."title"
      OR NEW."htmlContent" IS DISTINCT FROM OLD."htmlContent"
      OR NEW."createdByLogin" IS DISTINCT FROM OLD."createdByLogin"
      OR NEW."documentLanguageSource" IS DISTINCT FROM OLD."documentLanguageSource"
      OR NEW."legalSnapshotJson" IS DISTINCT FROM OLD."legalSnapshotJson"
      OR NEW."sourceRevisionId" IS DISTINCT FROM OLD."sourceRevisionId"
      OR NEW."sourceRevisionNo" IS DISTINCT FROM OLD."sourceRevisionNo"
      OR NEW."renderSnapshotJson" IS DISTINCT FROM OLD."renderSnapshotJson"
      OR NEW."pdfContent" IS DISTINCT FROM OLD."pdfContent"
      OR NEW."artifactSha256" IS DISTINCT FROM OLD."artifactSha256"
      OR NEW."artifactSize" IS DISTINCT FROM OLD."artifactSize"
      OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    THEN
      RAISE EXCEPTION 'Generated document artifact is immutable after creation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_generated_document_artifact_guard
ON "doc_generated_documents";

CREATE TRIGGER trg_generated_document_artifact_guard
BEFORE INSERT OR UPDATE ON "doc_generated_documents"
FOR EACH ROW
EXECUTE FUNCTION enforce_generated_document_artifact_guard();
