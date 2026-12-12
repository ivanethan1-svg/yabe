import Link from "next/link";
import { DraftNotice, LEGAL_UPDATED } from "@/components/legal-draft";
import { formatMoney } from "@/lib/money";
import {
  AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS,
  BANNED_ITEMS,
  BUYER_PROTECTION_FIXED_CENTS,
  BUYER_PROTECTION_RATE,
  DISPUTE_WINDOW_DAYS,
  HIGH_VALUE_CENTS,
  MAX_PRICE_CENTS,
  MIN_PRICE_CENTS,
  NEW_SELLER_PAYOUT_DAYS,
  NEW_SELLER_SALES,
  PAY_WITHIN_HOURS,
  PICKUP_AUTO_CONFIRM_DAYS,
  PICKUP_ONLY_CATEGORIES,
  RETURN_INSPECTION_DAYS,
  SELLER_FAULT_FEE_MAX_CENTS,
  SELLER_FAULT_FEE_RATE,
  SELLER_FEE_MIN_CENTS,
  SELLER_FEE_RATE,
  SHIP_WITHIN_BUSINESS_DAYS,
  SIGNATURE_FEE_CENTS,
  STALE_SELLER_CHARGE_DAYS,
} from "@/lib/rules";

export const metadata = { title: "Terms of Service" };

const pct = (r: number) => `${Math.round(r * 100)}%`;

// The numbers below come from src/lib/rules.ts, so these terms always match how the site works.
export default function TermsPage() {
  const highValue = formatMoney(HIGH_VALUE_CENTS);
  return (
    <article className="legal">
      <h1>Terms of Service</h1>
      <p className="who">Last updated {LEGAL_UPDATED}</p>
      <DraftNotice />

      <p>
        These terms are an agreement between you and [Yabe LLC, a company to be formed in STATE] (&ldquo;Yabe&rdquo;,
        &ldquo;we&rdquo;, &ldquo;us&rdquo;), which runs the Yabe marketplace at yabeshop.com. By creating an account
        or using Yabe, you agree to them and to our <Link href="/privacy">Privacy Policy</Link>.
      </p>

      <h2>1. What Yabe is</h2>
      <p>
        Yabe is a &ldquo;reverse&rdquo; marketplace. Buyers post what they want to buy and the price they will pay.
        Sellers accept a buyer&apos;s offer (or propose a different price), the two chat and swap photos, and when both
        confirm, the buyer pays through Yabe. Yabe is not the buyer or seller of any item. The sale is between the buyer
        and the seller. Yabe provides the marketplace, holds the payment until the deal is done, and helps settle
        problems.
      </p>

      <h2>2. Who can use Yabe</h2>
      <ul>
        <li>You must be at least 18 years old and able to enter a binding contract.</li>
        <li>Yabe is available in the United States only. Items ship to and from US addresses.</li>
        <li>
          You must give accurate information, confirm your email address, and keep your password secret. You are
          responsible for what happens in your account.
        </li>
        <li>Sellers must set up payouts with our payments partner, Stripe, and meet Stripe&apos;s requirements.</li>
        <li>One person, one account, unless we agree otherwise.</li>
      </ul>

      <h2>3. Wanted listings and offers</h2>
      <ul>
        <li>
          A wanted listing is an offer to buy at the stated price, plus shipping and the buyer protection fee. Prices are
          in whole US dollars, from {formatMoney(MIN_PRICE_CENTS)} up to {formatMoney(MAX_PRICE_CENTS)} per item.
        </li>
        <li>
          When a seller accepts, the listing is taken off the board while you talk. A seller may counter with a
          different price; the buyer may accept or decline it. Either side may back out until both have confirmed.
        </li>
        <li>
          Once both sides confirm, you have a binding agreement to buy and sell the item as described in the listing and
          chat.
        </li>
        <li>Describe items honestly. Photos must be of the actual item being sold.</li>
      </ul>

      <h2>4. Prohibited items</h2>
      <p>
        You may not buy or sell: {BANNED_ITEMS.join(", ")}, items that infringe someone else&apos;s rights,
        anything illegal to sell or ship, or anything else we decide is not a fit for Yabe. We may remove listings and
        cancel deals that break this rule.
      </p>
      <p>
        <b>Reports and checks.</b> Anyone can report a wanted listing, a member, or a message or photo in their deal.
        An automated checker reviews new wanted listings, photos sent in deals, and reports, and may hold a listing
        for a short staff review. Yabe staff make every decision to remove content, warn or suspend. Don&apos;t file
        false or spiteful reports: repeated false reports can lead to a warning or suspension.
      </p>

      <h2>5. Fees</h2>
      <ul>
        <li>Posting a wanted listing and accepting one is free.</li>
        <li>
          <b>Seller fee:</b> {pct(SELLER_FEE_RATE)} of the agreed item price, at least{" "}
          {formatMoney(SELLER_FEE_MIN_CENTS)}, taken from the seller&apos;s payout. Prices start at{" "}
          {formatMoney(MIN_PRICE_CENTS)}.
        </li>
        <li>
          <b>Cancellation fee:</b> if a deal falls through because of the seller (for example, the item wasn&apos;t
          shipped in time or wasn&apos;t as described), the seller owes {pct(SELLER_FAULT_FEE_RATE)} of the item price,
          at most {formatMoney(SELLER_FAULT_FEE_MAX_CENTS)}, or what the deal cost Yabe if that is more (the shipping
          labels Yabe bought and the card processing fee our payment processor keeps). Yabe takes it out of the seller&apos;s next payouts.
          If no payout covers it within {STALE_SELLER_CHARGE_DAYS} days, Yabe may take it back from the seller&apos;s earlier payouts,
          from their payout account. Yabe may waive it, for example when a carrier lost the package.
        </li>
        <li>
          <b>Buyer protection fee:</b> {pct(BUYER_PROTECTION_RATE)} of the agreed item price plus{" "}
          {formatMoney(BUYER_PROTECTION_FIXED_CENTS)}, paid by the buyer at checkout.
        </li>
        <li>
          <b>Shipping:</b> the buyer pays Yabe&apos;s shipping quote, shown before the buyer confirms. It is the
          carrier&apos;s rate for the item&apos;s category between the seller&apos;s and buyer&apos;s ZIP codes, plus a
          small cushion, and includes signature confirmation (about {formatMoney(SIGNATURE_FEE_CENTS)}) for items over{" "}
          {highValue}. Yabe ships within the United States only. Yabe provides the seller a
          prepaid label from this amount. If the seller misstates an item&apos;s weight or size and the carrier charges
          more, the seller pays the difference.
        </li>
        <li>We will show you every fee before you pay. Fees may change for future deals with notice.</li>
      </ul>

      <h2>6. Payment and how Yabe holds money</h2>
      <ul>
        <li>
          The buyer pays when both sides have confirmed, by card through Stripe, within {PAY_WITHIN_HOURS} hours. If
          they don&apos;t, the deal is cancelled. Until the buyer pays, either side may back out. Yabe does not see or
          store full card numbers.
        </li>
        <li>
          Yabe holds the payment until the deal is finished. The seller is paid the item price minus the seller fee when
          the buyer confirms the item is as described, or automatically {DISPUTE_WINDOW_DAYS} days after delivery if the
          buyer does not report a problem. A seller&apos;s first {NEW_SELLER_SALES} paid sales are paid{" "}
          {NEW_SELLER_PAYOUT_DAYS} days after delivery instead, even if the buyer confirms sooner. Stripe then moves the
          money to the seller&apos;s bank on its usual schedule.
        </li>
        <li>
          <b>Card chargebacks:</b> if a buyer&apos;s bank takes a payment back and Yabe finds the seller was at fault (for
          example, the item wasn&apos;t sent or wasn&apos;t as described), Yabe may take back what it paid the seller for
          that deal from the seller&apos;s payout account, or out of later payouts. If the seller did everything right
          (shipped with Yabe&apos;s label to the buyer&apos;s address, as described), Yabe takes the loss. Over{" "}
          {highValue}, the buyer&apos;s bank may ask the buyer to confirm the card at checkout.
        </li>
        <li>
          Deal only through Yabe. Do not ask for or make payments outside Yabe for a deal that started here. Deals paid
          outside Yabe have no protection, and asking for off-platform payment can get your account closed.
        </li>
      </ul>

      <h2>7. Shipping, pickup and delivery</h2>
      <ul>
        <li>
          The seller must ship (or hand over, for pickup items) within {SHIP_WITHIN_BUSINESS_DAYS} business days of
          payment. If they don&apos;t, the buyer may cancel and get a full refund. If nothing has shipped after{" "}
          {AUTO_REFUND_UNSHIPPED_BUSINESS_DAYS} business days, Yabe cancels the deal and refunds the buyer
          automatically.
        </li>
        <li>Sellers ship with the Yabe prepaid label so delivery can be tracked to the buyer&apos;s address.</li>
        <li>
          Items over {highValue}: the seller must send at least one photo of the actual item in the chat before
          confirming, and delivery requires a signature.
        </li>
        <li>
          {PICKUP_ONLY_CATEGORIES.join(", ")} is local pickup only for now. Buyer and seller must be in the same area
          and arrange a safe meeting place. The buyer gets a pickup code and gives it to the seller only once they have the item; the seller enters it to
          record the hand-over. Without the code, the buyer must confirm the pickup themselves. If the buyer neither confirms nor reports a problem
          within {PICKUP_AUTO_CONFIRM_DAYS} days, Yabe staff review the deal and decide who gets the money.
          Meet in public, and never share more personal information than you need to.
        </li>
      </ul>

      <h2>8. Problems, disputes and returns</h2>
      <ul>
        <li>
          The buyer has {DISPUTE_WINDOW_DAYS} days after delivery to report a problem in the deal (for example, the item
          is not as described, is damaged, or never arrived). A report that the item is not as described or is damaged
          needs a photo of the problem, sent in the deal chat. The payment stays on hold while Yabe reviews it.
        </li>
        <li>
          Yabe staff review the chat, photos, listing and tracking, and may ask either side for more information. We then
          decide to pay the seller, refund part of the price while the buyer keeps the item, have the item returned and
          then refund the buyer, or refund the buyer in full. Our decision on how the held payment is released is final for
          Yabe, though it does not limit any rights you have under law.
        </li>
        <li>
          If a return is needed, Yabe provides a prepaid return label. Once tracking shows the seller has the item
          back, the seller has {RETURN_INSPECTION_DAYS} days to check it is the item they sent, in the same condition, and the buyer
          is refunded after that (or sooner, if the seller says it came back fine). If the seller reports that what came
          back isn&apos;t what they sent, the refund waits while Yabe reviews it, and Yabe may pay the seller instead or
          refund only part. Whoever is at fault pays the return shipping: if it&apos;s the buyer, the label cost
          comes off their refund. If it&apos;s the seller, Yabe pays the label and the seller owes the cancellation fee.
        </li>
        <li>
          A refund returns what the buyer paid for the deal (item, shipping and buyer protection fee) to the original
          card, except when the deal fell through because of the buyer (for example, a return for a change of mind
          that Yabe decided was on the buyer&apos;s side). Then Yabe keeps the shipping and buyer protection fee, and
          the buyer gets the item price back, minus the return label if there was one.
        </li>
        <li>Problems reported after the {DISPUTE_WINDOW_DAYS}-day window, or after the buyer confirmed the item, are not covered.</li>
      </ul>

      <h2>9. Your content</h2>
      <p>
        You own the listings, messages and photos you post. You give Yabe a license to store, show and use them to run
        the marketplace, settle disputes, prevent fraud and meet legal duties. Don&apos;t post anything illegal,
        harassing, misleading, or that you don&apos;t have the right to share. Messages and photos in a deal can be read
        by the other side, by our automated checker (photos), and by Yabe staff when a problem or a message is reported,
        a card payment is disputed, or the checker flags something.
      </p>

      <h2>10. Conduct</h2>
      <p>
        Don&apos;t: harass anyone, misrepresent items or yourself, manipulate prices or feedback, use another
        person&apos;s account, scrape or overload the site, try to get around fees or security, or use Yabe for anything
        illegal. We may warn, limit, suspend or close accounts, remove content, cancel deals and refund buyers when we
        believe these terms were broken or someone is at risk.
      </p>

      <h2>11. Taxes</h2>
      <p>
        You are responsible for any taxes on what you buy or sell. Yabe and Stripe may need to collect tax information
        from sellers and report seller earnings to tax authorities, as the law requires. As the marketplace, Yabe
        collects sales tax from buyers where the law requires it (starting with Texas) and pays it to the state. Checkout
        shows the tax before you pay, and refunds give back the matching share of tax. [Taxability of shipping and the
        buyer protection fee to be confirmed with an accountant.]
      </p>

      <h2>12. Disclaimers and limits on liability</h2>
      <p>
        Yabe is provided &ldquo;as is.&rdquo; We don&apos;t check, own or guarantee items, and we don&apos;t guarantee
        that buyers or sellers will do what they promise, beyond the payment hold and dispute process described above. To
        the fullest extent the law allows, Yabe is not liable for indirect or consequential losses, and our total
        liability for any claim about a deal is limited to the fees Yabe received for that deal. [Lawyer to review this
        section.]
      </p>

      <h2>13. Closing your account</h2>
      <p>
        You can stop using Yabe at any time and ask us to close your account. Deals already paid for must be finished
        first. These terms keep applying to anything that happened before your account closed.
      </p>

      <h2>14. Changes to these terms</h2>
      <p>
        We may update these terms. If a change is important, we will tell you by email or on the site before it takes
        effect. Continuing to use Yabe after that means you accept the new terms.
      </p>

      <h2>15. Law and disputes with Yabe</h2>
      <p>
        These terms are governed by the laws of [STATE], USA. [Lawyer to decide: courts or arbitration, and where.]
      </p>

      <h2>16. Contact</h2>
      <p>Questions about these terms: [support email address].</p>
    </article>
  );
}
