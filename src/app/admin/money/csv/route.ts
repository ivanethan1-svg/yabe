import { currentAdmin, staffCan } from "@/lib/admin";
import { logStaffAction } from "@/lib/audit";
import { dailyJournals, detailCsv, entriesIn, journalCsv, parseRange } from "@/lib/money-report";

/**
 * Staff only: the daily journal for Business Central (?kind=journal) or the
 * event-by-event backup (?kind=detail) for a range of Texas days.
 */
export async function GET(req: Request) {
  const me = await currentAdmin();
  if (!me || !staffCan(me, "money")) return new Response("Not found", { status: 404 });
  const url = new URL(req.url);
  const range = parseRange(url.searchParams.get("from"), url.searchParams.get("to"));
  const kind = url.searchParams.get("kind") === "detail" ? "detail" : "journal";
  const entries = await entriesIn(range);
  const body = kind === "detail" ? detailCsv(entries) : journalCsv(dailyJournals(entries));
  await logStaffAction(me.id, `Downloaded the ${kind === "detail" ? "money detail" : "Business Central journal"}`, { type: "money", id: `${range.from}..${range.to}` });
  const name = `yabe-${kind}-${range.from}${range.to !== range.from ? `-to-${range.to}` : ""}.csv`;
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    },
  });
}
