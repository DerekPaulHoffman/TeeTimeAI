import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { loadReferralReport } from "@/lib/operator/referrals";
import { getOperatorDateRange } from "@/lib/operator/time";
import { ReferralReport } from "./referral-report";

const findMany = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { websiteEvent: { findMany } } }));

afterEach(cleanup);

it("keeps similarly named Connecticut and New England groups separate", async () => {
  const codes = ["ct-golf", "golf-ct", "new-england", "ne-golfers"];
  findMany.mockResolvedValue(codes.map(facebookGroup => ({
    name: "referral_opened",
    metadata: { discoverySource: "SOCIAL_FACEBOOK", facebookGroup }
  })));
  const report = await loadReferralReport(getOperatorDateRange(7));
  expect(report.groups.map(({ label, opens }) => [label, opens])).toEqual([
    ["All Things Golf in Connecticut", 1],
    ["GOLF CT", 1],
    ["Golf New England and Beyond", 1],
    ["Golfers of New England", 1]
  ]);
});

it.each([7, 30] as const)("shows public referral counts for %i days without personal details", async days => {
  const range = getOperatorDateRange(days, new Date("2026-12-16T19:30:00Z"));
  const friend = { discoverySource: "REFERRAL_FRIEND" };
  const facebook = { discoverySource: "SOCIAL_FACEBOOK" };
  findMany.mockResolvedValue([
    { name: "referral_shared" }, { name: "referral_link_copied" },
    { name: "referral_opened", metadata: friend },
    { name: "referral_opened", metadata: { ...facebook, facebookGroup: "ri-golf" } },
    { name: "course_discovery_completed", metadata: { ...facebook, facebookGroup: "ri-golf" } },
    { name: "course_selection_started", metadata: { ...facebook, facebookGroup: "ri-golf" } },
    { name: "referral_account_created", metadata: { ...facebook, facebookGroup: "ri-golf" } },
    { name: "referral_alert_saved", metadata: { ...facebook, facebookGroup: "ri-golf" } },
    { name: "referral_opened", metadata: facebook },
    { name: "course_selection_started", metadata: friend },
    { name: "referral_alert_saved", metadata: friend },
    { name: "referral_alert_saved", metadata: null },
    { name: "referral_alert_saved", metadata: { discoverySource: "private" } },
    { name: "course_selection_started", metadata: { discoverySource: "DIRECT" } }
  ]);
  const report = await loadReferralReport(range);
  expect(findMany).toHaveBeenCalledWith({
    where: {
      trafficClass: "PUBLIC", createdAt: { gte: range.start, lt: range.end },
      name: { in: expect.arrayContaining(["referral_alert_saved", "referral_opened", "referral_shared",
        "referral_link_copied", "course_selection_started"]) }
    },
    select: { name: true, metadata: true }
  });
  expect(report).toMatchObject({ shares: 1, copies: 1 });
  render(<ReferralReport report={report} />);
  const table = within(screen.getByRole("table", { name: "Public referral activity" }));
  expect(table.getByRole("row", { name: "Friend links 1 0 1 0 1" })).toBeTruthy();
  expect(table.getByRole("row", { name: "Facebook 2 1 1 1 1" })).toBeTruthy();
  expect(table.getByRole("row", { name: /All Things Golf in Rhode Island 1 1 1 1 1/ })).toBeTruthy();
  expect(table.getByRole("row", { name: /No group tag 1 0 0 0 0/ })).toBeTruthy();
  expect(document.body.textContent).not.toContain("private");
});
