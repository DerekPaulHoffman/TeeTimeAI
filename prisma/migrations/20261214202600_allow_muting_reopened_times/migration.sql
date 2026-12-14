-- Preserve current notification behavior for existing searches.
ALTER TABLE "TeeSearch" ADD COLUMN "muteReopenedTimes" BOOLEAN NOT NULL DEFAULT false;
