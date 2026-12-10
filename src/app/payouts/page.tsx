import { refreshPayoutsAction, setUpPayoutsAction } from "@/app/actions";
import { db } from "@/db";
import { user } from "@/db/schema";
import { formatMoney, SELLER_FEE_LABEL } from "@/lib/money";
import { refreshPayoutStatus, sellerOwes } from "@/lib/payments";
import { requireUser } from "@/lib/session";
import { stripeConfigured } from "@/lib/stripe";
import { eq } from "drizzle-orm";

export const metadata = { title: "Payouts" };

export default async function PayoutsPage({ searchParams }: PageProps<"/payouts">) {
  const me = await requireUser("/payouts");
  const { back } = await searchParams;
  const [u] = await db.select().from(user).where(eq(user.id, me.id));
  // Coming back from Stripe's onboarding: re-check right away instead of waiting for the webhook.
  const ready = back && u.stripeAccountId && stripeConfigured() ? await refreshPayoutStatus(me.id) : u.payoutsEnabled;
  const owed = await sellerOwes(me.id);

  return (
    <div style={{ maxWidth: 620 }}>
      <h1>Payouts</h1>
      <p className="sub">
        When you sell on Yabe, the buyer&apos;s money is held until they have the item. Then Yabe sends your share
        (the price minus the {SELLER_FEE_LABEL} Yabe fee) to your bank through Stripe, our payments partner.
      </p>
      {owed > 0 && (
        <p className="note" style={{ marginTop: 22 }}>
          You owe Yabe {formatMoney(owed)} for shipping labels and card fees on sales that were refunded because of
          your side (not shipped in time, or not as described). It comes out of your next payout.
        </p>
      )}
      <div className="panel" style={{ marginTop: 22 }}>
        {!stripeConfigured() ? (
          <p className="note">Payments aren&apos;t switched on for this site yet.</p>
        ) : ready ? (
          <>
            <p className="banner" style={{ margin: 0 }}>Payouts are set up. You can confirm deals as a seller.</p>
            <form action={setUpPayoutsAction}>
              <button className="btn ghost wide">Update bank or details on Stripe</button>
            </form>
          </>
        ) : (
          <>
            <p className="note">
              {u.stripeAccountId
                ? "Stripe still needs a few details before it can pay you."
                : "Set up payouts once, before you confirm your first sale. It takes about 5 minutes on Stripe."}
            </p>
            <form action={setUpPayoutsAction}>
              <button className="btn wide">{u.stripeAccountId ? "Finish on Stripe" : "Set up payouts"}</button>
            </form>
            {u.stripeAccountId && (
              <form action={refreshPayoutsAction}>
                <button className="btn ghost wide">I finished, check again</button>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
