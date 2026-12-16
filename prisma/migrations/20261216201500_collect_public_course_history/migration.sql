-- CreateTable
CREATE TABLE "CourseAvailabilityDay" (
    "courseId" TEXT NOT NULL,
    "playDate" DATE NOT NULL,
    "providerFamily" TEXT NOT NULL,
    "sourceHash" TEXT NOT NULL,
    "lastAttemptAt" TIMESTAMP(3) NOT NULL,
    "nextCheckAt" TIMESTAMP(3) NOT NULL,
    "cooldownUntil" TIMESTAMP(3),
    "outcome" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "successfulReads" INTEGER NOT NULL DEFAULT 0,
    "observations" JSONB NOT NULL DEFAULT '[]',

    CONSTRAINT "CourseAvailabilityDay_pkey" PRIMARY KEY ("courseId","playDate")
);

-- CreateIndex
CREATE INDEX "CourseAvailabilityDay_playDate_idx" ON "CourseAvailabilityDay"("playDate");

-- CreateIndex
CREATE INDEX "CourseAvailabilityDay_cooldownUntil_idx" ON "CourseAvailabilityDay"("cooldownUntil");

-- AddForeignKey
ALTER TABLE "CourseAvailabilityDay" ADD CONSTRAINT "CourseAvailabilityDay_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;
