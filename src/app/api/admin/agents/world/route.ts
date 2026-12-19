import { getDb } from "@/db/client";
import { getCurrentUser, toActor } from "@/server/dal";
import { getWorld } from "@/services/agents/world";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  const headers = { "Cache-Control": "private, no-store" };
  if (!user || user.role !== "admin") return new Response(null, { status: user ? 403 : 401, headers });
  const selected = new URL(request.url).searchParams.get("agent");
  return Response.json(await getWorld(getDb(), toActor(user), selected ?? undefined), { headers });
}
