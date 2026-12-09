import { redirect } from "next/navigation";
import { labelLinkForSeller } from "@/lib/payments";
import { getCurrentUser } from "@/lib/session";

/** Sends the seller to a fresh download link for their prepaid label. */
export async function GET(_req: Request, ctx: RouteContext<"/api/deals/[id]/label">) {
  const { id } = await ctx.params;
  const me = await getCurrentUser();
  if (!me) return new Response("Not found", { status: 404 });
  const url = await labelLinkForSeller(id, me.id);
  if (!url) return new Response("Not found", { status: 404 });
  redirect(url);
}
