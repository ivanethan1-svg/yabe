import { redirect } from "next/navigation";

/** Old address from earlier emails. Staff deal pages now live under /admin/deals. */
export default async function OldDisputePage({ params }: PageProps<"/admin/disputes/[id]">) {
  const { id } = await params;
  redirect(`/admin/deals/${encodeURIComponent(id)}`);
}
