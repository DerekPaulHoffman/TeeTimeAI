import { after, NextRequest, NextResponse } from "next/server";

import { getRequiredAppUser } from "@/lib/auth/current-user";
import { startOperatorNotificationForSearch } from "@/lib/operator-notifications/launcher";
import { startAlertSchedules } from "@/lib/searches/alert-schedules";
import { groupAlertDates } from "@/lib/searches/alert-dates";
import { hasClerkConfig, hasDatabaseConfig } from "@/lib/env";
import { queuePendingCourseProfiles } from "@/lib/course-profiles/service";
import { isReferralSource, REFERRAL_HEADER } from "@/lib/engagement/discovery-source";
import { prisma } from "@/lib/prisma";
import {
  isSyntheticWebsiteTrafficClass,
  parseSyntheticMultiCycle,
  parseWebsiteTrafficClass,
  WEBSITE_SYNTHETIC_MULTI_CYCLE_HEADER,
  WEBSITE_TRAFFIC_CLASS_HEADER
} from "@/lib/engagement/traffic-class";
import { createTeeSearchForUser, listTeeSearchesForUser } from "@/lib/searches/service";
import { SearchEmailDeliveryInProgressError } from "@/lib/users/pending-email";
import { teeSearchInputSchema } from "@/lib/validation/search";
import { isSimulatorModeEnabled } from "@/lib/simulators/config";
import { SimulatorVenueConfirmationUnavailableError } from "@/lib/places/simulator-google";

export async function GET() {
  if (!hasDatabaseConfig()) {
    return databaseSetupError();
  }

  if (!hasClerkConfig()) {
    return NextResponse.json(
      { error: "Account sign-in is not available yet. Alerts cannot be created or managed." },
      { status: 503 }
    );
  }

  try {
    const user = await getRequiredAppUser();
    const searches = await listTeeSearchesForUser(user.id);
    return NextResponse.json({ searches: groupAlertDates(searches).map(group => {
      const current = group.filter(row => row.status === "ACTIVE" || row.status === "PAUSED");
      const rows = current.length ? current : group;
      if (!rows[0].alertGroupId) return rows[0];
      return { ...rows[0], dates: rows.map(row => row.date.toISOString().slice(0, 10)), occurrences: group };
    }) });
  } catch (error) {
    return handleAppError(error);
  }
}

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  const requestId = request.headers.get("x-vercel-id");
  console.log(
    JSON.stringify({
      level: "info",
      message: "Search submission started",
      method: "POST",
      requestId,
      route: "/api/searches"
    })
  );

  if (!hasDatabaseConfig()) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "Search submission failed",
        method: "POST",
        requestId,
        route: "/api/searches",
        status: 503,
        durationMs: Date.now() - startedAt,
        error: "Database configuration unavailable"
      })
    );
    return databaseSetupError();
  }

  if (!hasClerkConfig()) {
    return accountSetupError();
  }

  try {
    const user = await getRequiredAppUser();
    const submittedInput = teeSearchInputSchema.parse(await request.json());
    if (submittedInput.mode === "SIMULATOR" && !isSimulatorModeEnabled()) {
      return NextResponse.json({ error: "Simulator alerts are not available yet." }, { status: 503 });
    }
    const input = {
      ...submittedInput,
      alertEmail: user.email
    };
    const trafficClassHeader = request.headers.get(
      WEBSITE_TRAFFIC_CLASS_HEADER
    );
    const syntheticMultiCycleHeader = request.headers.get(
      WEBSITE_SYNTHETIC_MULTI_CYCLE_HEADER
    );
    const trafficClass = parseWebsiteTrafficClass(trafficClassHeader);
    if (
      syntheticMultiCycleHeader === "true" &&
      !isSyntheticWebsiteTrafficClass(trafficClass)
    ) {
      return NextResponse.json(
        {
          error:
            "Recurring synthetic checks require an explicit TEST or AUTOMATION traffic marker."
        },
        { status: 400 }
      );
    }
    const syntheticMultiCycle = parseSyntheticMultiCycle(
      syntheticMultiCycleHeader,
      trafficClass
    );
    const search = await createTeeSearchForUser(
      user.id,
      input,
      trafficClass,
      syntheticMultiCycle
    );
    if (input.mode !== "SIMULATOR") after(() => queuePendingCourseProfiles(search.preferences.map((preference) => preference.courseId)));
    after(() => startOperatorNotificationForSearch(search.id));

    // Only the authenticated save path can emit this event. One submission
    // can cover multiple dates. Never attach the owner or the search id.
    const source = request.headers.get(REFERRAL_HEADER);
    if (trafficClass === "PUBLIC" && isReferralSource(source)) {
      after(async () => {
        try {
          await prisma.websiteEvent.create({
            data: {
              name: "referral_alert_saved",
              trafficClass,
              metadata: { discoverySource: source }
            }
          });
        } catch {
          console.warn("Could not count a saved referral alert");
        }
      });
    }
    const schedule = await startAlertSchedules(search);
    console.log(
      JSON.stringify({
        level: "info",
        message: "Search submission completed",
        method: "POST",
        requestId,
        route: "/api/searches",
        status: 201,
        durationMs: Date.now() - startedAt,
        courseCount: input.courses.length,
        workflowStarted: Boolean(schedule)
      })
    );
    return NextResponse.json({ search, schedule }, { status: 201 });
  } catch (error) {
    const response = handleAppError(error);
    console.error(
      JSON.stringify({
        level: "error",
        message: "Search submission failed",
        method: "POST",
        requestId,
        route: "/api/searches",
        status: response.status,
        durationMs: Date.now() - startedAt,
        error: getErrorMessage(error)
      })
    );
    return response;
  }
}

function databaseSetupError() {
  return NextResponse.json(
    { error: "DATABASE_URL is not configured. Add Neon Postgres before saving searches." },
    { status: 503 }
  );
}

function accountSetupError() {
  return NextResponse.json(
    { error: "Account sign-in is not available yet. Alerts cannot be created or managed." },
    { status: 503 }
  );
}

function handleAppError(error: unknown) {
  if (error instanceof SimulatorVenueConfirmationUnavailableError) {
    return NextResponse.json({ error: error.message, retryable: true }, { status: 503 });
  }
  if (error instanceof SearchEmailDeliveryInProgressError) {
    return NextResponse.json(
      { error: error.message, retryable: true },
      {
        status: 409,
        headers: error.retryAt
          ? {
              "Retry-After": String(
                Math.max(1, Math.ceil((error.retryAt.getTime() - Date.now()) / 1000))
              )
            }
          : undefined
      }
    );
  }
  const message = getErrorMessage(error);
  const status = message === "Unauthorized" ? 401 : 400;
  return NextResponse.json({ error: message }, { status });
}

function getErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Request failed";
}
