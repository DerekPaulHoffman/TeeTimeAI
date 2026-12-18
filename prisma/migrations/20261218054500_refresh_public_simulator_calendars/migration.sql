CREATE TABLE "SimulatorCalendar" (
    "offeringId" TEXT NOT NULL,
    "nextCheckAt" TIMESTAMP(3) NOT NULL,
    "leaseToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "leaseStartedAt" TIMESTAMP(3),
    "leaseSource" TEXT,
    "requestedDates" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sourceFingerprint" TEXT,
    "observedAt" TIMESTAMP(3),
    "readerVersion" TEXT,
    "days" JSONB,
    "failure" TEXT,
    CONSTRAINT "SimulatorCalendar_pkey" PRIMARY KEY ("offeringId"),
    CONSTRAINT "SimulatorCalendar_offeringId_fkey" FOREIGN KEY ("offeringId")
        REFERENCES "CourseOffering"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
