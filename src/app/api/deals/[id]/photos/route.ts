import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { canChat } from "@/lib/deal-rules";
import { DealError, getDealForUser, sendMessage } from "@/lib/deals";
import { flushEmailsSoon } from "@/lib/email";
import { screenPhoto } from "@/lib/moderation";
import { allowAttempt } from "@/lib/rate-limit";
import { getCurrentUser } from "@/lib/session";
import { MAX_PHOTO_BYTES, savePhoto, sniffImageType } from "@/lib/storage";

const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;

/** Upload a photo into a deal's chat. Only the buyer and seller can. */
export async function POST(req: Request, ctx: RouteContext<"/api/deals/[id]/photos">) {
  const { id } = await ctx.params;
  const me = await getCurrentUser();
  if (!me) return Response.json({ error: "Sign in first." }, { status: 401 });
  const d = await getDealForUser(id, me.id);
  if (!d) return Response.json({ error: "Deal not found." }, { status: 404 });
  if (!(await allowAttempt(`photo:user:${me.id}`, 30, 60 * 60))) {
    return Response.json({ error: "That's a lot of photos for one hour. Try again later." }, { status: 429 });
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("photo");
  if (!(file instanceof File)) return Response.json({ error: "Choose a photo." }, { status: 400 });
  if (file.size > MAX_PHOTO_BYTES) return Response.json({ error: "That photo is too large (4 MB max)." }, { status: 413 });

  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = sniffImageType(bytes);
  if (!type) return Response.json({ error: "Photos must be JPEG, PNG or WebP." }, { status: 415 });

  const open = canChat(d.stage);
  if (!open.ok) return Response.json({ error: open.reason }, { status: 409 });

  const key = `deals/${d.id}/${randomUUID()}.${EXT[type]}`;
  await savePhoto(key, bytes, type);
  let messageId: string;
  try {
    messageId = await sendMessage(d.id, me.id, { photoKey: key });
  } catch (e) {
    if (e instanceof DealError) return Response.json({ error: e.message }, { status: 409 });
    throw e;
  }
  revalidatePath(`/deals/${d.id}`);
  flushEmailsSoon();
  // The AI checker looks at the photo after the response goes out. Anything it flags goes to staff.
  after(() => screenPhoto(messageId).then(flushEmailsSoon).catch((e) => console.error("Photo check failed", e)));
  return Response.json({ ok: true });
}
