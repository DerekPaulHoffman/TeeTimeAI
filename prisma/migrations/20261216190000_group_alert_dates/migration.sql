-- Legacy single-date alerts remain independent (NULL is distinct in Postgres).
ALTER TABLE "TeeSearch" ADD COLUMN "alertGroupId" TEXT;
CREATE UNIQUE INDEX "TeeSearch_userId_alertGroupId_date_key"
  ON "TeeSearch" ("userId", "alertGroupId", "date");
