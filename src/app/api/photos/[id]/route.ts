import { isAdmin, photoKeyForAdmin } from "@/lib/admin";
import { photoKeyForUser } from "@/lib/deals";
import { getCurrentUser } from "@/lib/session";
import { loadPhoto } from "@/lib/storage";

const TYPES: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** Serve a chat photo to the deal's buyer or seller only, or to Yabe staff reviewing a reported problem. */
export async function GET(_req: Request, ctx: RouteContext<"/api/photos/[id]">) {
  const { id } = await ctx.params;
  const me = await getCurrentUser();
  if (!me) return new Response("Not found", { status: 404 });
  const key = (await photoKeyForUser(id, me.id)) ?? (isAdmin(me) ? await photoKeyForAdmin(id) : null);
  const data = key ? await loadPhoto(key) : null;
  if (!key || !data) return new Response("Not found", { status: 404 });
  return new Response(data as BodyInit, {
    headers: {
      "content-type": TYPES[key.split(".").pop() ?? ""] ?? "application/octet-stream",
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
