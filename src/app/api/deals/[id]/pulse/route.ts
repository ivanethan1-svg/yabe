import { dealPulse } from "@/lib/deals";
import { getCurrentUser } from "@/lib/session";

/**
 * The open deal page asks this every few seconds: "has anything changed?" The answer is a
 * short fingerprint, and the page only reloads its contents when the fingerprint is new.
 * That is far cheaper than rebuilding the whole deal page on every check.
 */
export async function GET(_req: Request, ctx: RouteContext<"/api/deals/[id]/pulse">) {
  const { id } = await ctx.params;
  const me = await getCurrentUser();
  const v = me ? await dealPulse(id, me.id) : null;
  if (!v) return new Response("Not found", { status: 404 });
  return Response.json({ v }, { headers: { "cache-control": "no-store" } });
}
