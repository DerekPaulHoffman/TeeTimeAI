import { z } from "zod";
import { getRequiredAppUser } from "@/lib/auth/current-user";
import { listFavorites, removeFavorite, saveFavorite } from "@/lib/courses/favorites";
import { hasClerkConfig, hasDatabaseConfig } from "@/lib/env";

const existing = z.strictObject({ courseId: z.string().trim().min(1).max(200) });
const favorite = z.union([existing, z.strictObject({
  googlePlaceId: z.string().regex(/^[a-zA-Z0-9_-]{1,255}$/)
})]);

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function withOwner(action: (userId: string) => Promise<Response>, request?: Request) {
  const unavailable = () => json({ error: "Favorites are temporarily unavailable." }, 503);
  if (!hasClerkConfig() || !hasDatabaseConfig()) return unavailable();
  try {
    const user = await getRequiredAppUser(request);
    return await action(user.id);
  } catch (error) {
    return error instanceof Error && error.message === "Unauthorized"
      ? json({ error: "Sign in to manage favorites." }, 401)
      : unavailable();
  }
}

export function GET(request?: Request) {
  return withOwner(async userId => json({ favorites: await listFavorites(userId) }), request);
}

export function PUT(request: Request) {
  return withOwner(async userId => {
    const input = favorite.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: "Choose a course from the results." }, 400);
    const course = await saveFavorite(userId, input.data);
    return course ? json({ course }) : json({ error: "This course is no longer available." }, 404);
  });
}

export function DELETE(request: Request) {
  return withOwner(async userId => {
    const input = existing.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: "Choose a saved course." }, 400);
    await removeFavorite(userId, input.data.courseId);
    return json({ removed: true });
  });
}
