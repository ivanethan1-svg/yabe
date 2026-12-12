import { currentAdmin } from "@/lib/admin";
import { logStaffAction } from "@/lib/audit";
import { priceRows } from "@/lib/price-data";
import { priceCsv } from "@/lib/price-data-rules";

/** Staff only: one row per wanted post from the last ?days=30|90|365 days, with what happened to it. */
export async function GET(req: Request) {
  const me = await currentAdmin();
  if (!me) return new Response("Not found", { status: 404 });
  const asked = Number(new URL(req.url).searchParams.get("days"));
  const days = [30, 90, 365].includes(asked) ? asked : 90;
  const rows = await priceRows(new Date(Date.now() - days * 24 * 60 * 60 * 1000));
  await logStaffAction(me.id, `Downloaded price data (last ${days} days)`, { type: "prices", id: `${days}d` });
  const name = `yabe-price-data-last-${days}-days.csv`;
  return new Response(priceCsv(rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
