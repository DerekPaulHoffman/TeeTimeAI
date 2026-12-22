import { beforeEach, expect, it, vi } from "vitest";
import { getRequiredAppUser } from "./current-user";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  event: vi.fn(),
  auth: vi.fn()
}));
vi.mock("next/server", () => ({ after: (callback: () => Promise<void>) => callback() }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: async () => ({
    primaryEmailAddress: { emailAddress: "owner@example.com" }, updatedAt: Date.now()
  })
}));
vi.mock("@/lib/users/service", () => ({ upsertClerkUser: mocks.insert }));
vi.mock("@/lib/prisma", () => ({ prisma: { websiteEvent: { create: mocks.event } } }));

function request(group = "ri-golf", traffic = "PUBLIC") {
  return new Request("https://teetimespot.com/api/favorites", { headers: {
    "x-tee-time-spot-traffic-class": traffic,
    "x-tee-time-spot-referral": "SOCIAL_FACEBOOK",
    "x-tee-time-spot-facebook-group": group
  } });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ userId: "owner" });
  mocks.insert.mockImplementation(async (_, onCreated) => {
    onCreated?.();
    return { id: "owner" };
  });
});

it("counts only the new app account and never sends account data to marketing analytics", async () => {
  await getRequiredAppUser(request());
  mocks.insert.mockResolvedValueOnce({ id: "owner" });
  await getRequiredAppUser(request());
  expect(mocks.event).toHaveBeenCalledOnce();
  expect(mocks.event).toHaveBeenCalledWith({ data: {
    name: "referral_account_created", trafficClass: "PUBLIC",
    metadata: { discoverySource: "SOCIAL_FACEBOOK", facebookGroup: "ri-golf" }
  } });
});

it("ignores automated, unauthenticated and untagged account requests", async () => {
  await getRequiredAppUser(request("ri-golf", "AUTOMATION"));
  await getRequiredAppUser();
  mocks.auth.mockResolvedValueOnce({ userId: null });
  await expect(getRequiredAppUser(request())).rejects.toThrow("Unauthorized");
  expect(mocks.event).not.toHaveBeenCalled();
});

it("keeps the channel but drops arbitrary group headers", async () => {
  await getRequiredAppUser(request("owner@example.com"));
  expect(mocks.event).toHaveBeenCalledWith({ data: {
    name: "referral_account_created", trafficClass: "PUBLIC",
    metadata: { discoverySource: "SOCIAL_FACEBOOK" }
  } });
});
