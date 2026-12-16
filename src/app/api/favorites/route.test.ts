import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET, PUT } from "./route";

const mocks = vi.hoisted(() => ({
  getRequiredAppUser: vi.fn(), hasClerkConfig: vi.fn(), hasDatabaseConfig: vi.fn(),
  saveFavorite: vi.fn(), removeFavorite: vi.fn(), listFavorites: vi.fn()
}));
vi.mock("@/lib/auth/current-user", () => ({ getRequiredAppUser: mocks.getRequiredAppUser }));
vi.mock("@/lib/env", () => ({ hasClerkConfig: mocks.hasClerkConfig, hasDatabaseConfig: mocks.hasDatabaseConfig }));
vi.mock("@/lib/courses/favorites", () => mocks);

function request(body: unknown) {
  return new Request("http://localhost/api/favorites", { method: "PUT", body: JSON.stringify(body) });
}

describe("account favorites", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.hasClerkConfig.mockReturnValue(true);
    mocks.hasDatabaseConfig.mockReturnValue(true);
    mocks.getRequiredAppUser.mockResolvedValue({ id: "owner" });
  });

  it.each(["clerk", "database", "signed-out"])("protects all operations when %s is unavailable", async missing => {
    if (missing === "clerk") mocks.hasClerkConfig.mockReturnValue(false);
    if (missing === "database") mocks.hasDatabaseConfig.mockReturnValue(false);
    if (missing === "signed-out") mocks.getRequiredAppUser.mockRejectedValue(new Error("Unauthorized"));
    for (const response of [await GET(), await PUT(request({ courseId: "a" })), await DELETE(request({ courseId: "a" }))]) {
      expect(response.status).toBe(missing === "signed-out" ? 401 : 503);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(mocks.listFavorites).not.toHaveBeenCalled();
    expect(mocks.saveFavorite).not.toHaveBeenCalled();
    expect(mocks.removeFavorite).not.toHaveBeenCalled();
  });

  it("uses only the signed-in owner and accepts one identity per course", async () => {
    mocks.listFavorites.mockResolvedValue([]);
    mocks.saveFavorite.mockResolvedValue({ courseId: "a" });
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.listFavorites).toHaveBeenCalledWith("owner");
    expect((await PUT(request({ googlePlaceId: "place-1" }))).status).toBe(200);
    expect(mocks.saveFavorite).toHaveBeenCalledWith("owner", { googlePlaceId: "place-1" });
    expect((await DELETE(request({ courseId: "a" }))).status).toBe(200);
    expect(mocks.removeFavorite).toHaveBeenCalledWith("owner", "a");
  });

  it("rejects injected owners, public status, mixed identities and malformed input", async () => {
    for (const body of [{ userId: "other", courseId: "a" }, { courseId: "a", googlePlaceId: "x" },
      { courseId: "a", isPublic: true }, { googlePlaceId: "../abc" }, { courseId: "" }, {}]) {
      expect((await PUT(request(body))).status).toBe(400);
      expect((await DELETE(request(body))).status).toBe(400);
    }
    expect(mocks.saveFavorite).not.toHaveBeenCalled();
    expect(mocks.removeFavorite).not.toHaveBeenCalled();
  });

  it("distinguishes unavailable courses from storage failures without exposing error details", async () => {
    mocks.saveFavorite.mockResolvedValue(null);
    expect((await PUT(request({ courseId: "a" }))).status).toBe(404);
    mocks.listFavorites.mockRejectedValue(new Error("private database error"));
    const response = await GET();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private database error");
  });
});
