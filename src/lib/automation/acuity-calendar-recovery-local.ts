import { deriveAcuityOfficialContact } from "@/lib/course-discovery/acuity-official-contact";
import { readNativeOfficialIdentityPage, type NativeOfficialPageReader } from "@/lib/course-discovery/native-official-page-reader";
import { deriveCourseTrustedContext } from "@/lib/course-discovery/trusted-context";
import { assertAcuityCalendarRecoverySource, acuityCalendarRecoveryContactSchema, type AcuityRecoveryInput } from "./acuity-calendar-recovery";

/** Local native capability only; never import this entry point into an HTTP route. */
export async function verifyAcuityCalendarRecoveryContact(input: AcuityRecoveryInput & { deadlineAt: Date }, deps: {
  readNativeOfficialPage?: NativeOfficialPageReader;
  nativeDependencies?: Parameters<typeof readNativeOfficialIdentityPage>[3]; now?: () => Date;
} = {}) {
  const before = assertAcuityCalendarRecoverySource(input), now = deps.now ?? (() => new Date()), started = now();
  if (!Number.isFinite(+input.deadlineAt) || +input.deadlineAt <= +started) throw Error("ACUITY_CALENDAR_RECOVERY_DEADLINE");
  const trustedContext = deriveCourseTrustedContext(input.offering.course), deadline = new Date(Math.min(+input.deadlineAt, +started + 30_000));
  if (!trustedContext.canonicalCoursePhone) throw Error("ACUITY_CALENDAR_RECOVERY_CONTACT_CHANGED");
  if (!deps.readNativeOfficialPage && !deps.nativeDependencies?.requestLease) throw Error("ACUITY_CALENDAR_RECOVERY_PROVIDER_LEASE_REQUIRED");
  const reader = deps.readNativeOfficialPage ?? ((source, url, end) => readNativeOfficialIdentityPage(source, url, end,
    { ...deps.nativeDependencies, trustedContext }));
  const page = await reader(before.recipe.source, before.recipe.source.officialUrl, deadline);
  const proof = deriveAcuityOfficialContact(before.recipe.source, page, before.contact.providerName, trustedContext.canonicalCoursePhone);
  const after = assertAcuityCalendarRecoverySource(input), completed = now();
  if (+completed > +deadline || +completed < +started || JSON.stringify(after.binding) !== JSON.stringify(before.binding) ||
      proof.witnessSha256 !== before.contact.witnessSha256) throw Error("ACUITY_CALENDAR_RECOVERY_CONTACT_CHANGED");
  return acuityCalendarRecoveryContactSchema.parse({ ...before.binding, contactWitnessSha256: proof.witnessSha256, observedAt: completed.toISOString() });
}
