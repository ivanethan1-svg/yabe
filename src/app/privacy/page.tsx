import Link from "next/link";
import { DraftNotice, LEGAL_UPDATED } from "@/components/legal-draft";

export const metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <article className="legal">
      <h1>Privacy Policy</h1>
      <p className="who">Last updated {LEGAL_UPDATED}</p>
      <DraftNotice />

      <p>
        This policy explains what information [Yabe LLC] (&ldquo;Yabe&rdquo;, &ldquo;we&rdquo;) collects when you use
        yabeshop.com, how we use it, and the choices you have. It goes with our <Link href="/terms">Terms of Service</Link>.
      </p>

      <h2>1. What we collect</h2>
      <ul>
        <li><b>Account details:</b> your name, email address, and password (stored only as a secure scrambled hash).</li>
        <li><b>What you post:</b> wanted listings, the ZIP code an item ships to, chat messages and photos in your deals.</li>
        <li>
          <b>Deal and shipping details:</b> prices, confirmations, the buyer&apos;s shipping address (collected at
          checkout), the seller&apos;s return address and phone number (needed by carriers for labels), and tracking
          information.
        </li>
        <li>
          <b>Payment details:</b> handled by Stripe. We receive a record of each payment, refund and payout, but not your
          full card number. Sellers give identity and bank details directly to Stripe to get paid; we see only whether
          payouts are ready.
        </li>
        <li>
          <b>Activity on Yabe:</b> which wanted posts you open while signed in, offers and counter-offers, and the reason
          you pick when you take a post down or back out of a deal. We use this to understand fair prices on Yabe and spot
          unrealistic posts. Staff see it only as totals and per-post records, never sold or shared.
        </li>
        <li>
          <b>Technical details:</b> your IP address and browser type when you sign in, and a sign-in cookie. We use these
          to keep you signed in and to stop abuse such as password guessing.
        </li>
      </ul>
      <p>We don&apos;t use advertising or tracking cookies, and we don&apos;t sell or rent your personal information.</p>

      <h2>2. How we use it</h2>
      <ul>
        <li>To run the marketplace: show listings, connect buyers and sellers, take payments and pay sellers.</li>
        <li>To buy shipping labels and track deliveries.</li>
        <li>To email you about your account and deals (for example, confirming your email, a new offer, a payment, a shipment or a payout).</li>
        <li>To review reported problems: Yabe staff may read a deal&apos;s chat and photos to settle a dispute or answer a card chargeback.</li>
        <li>To understand what items sell for on Yabe, so we can spot unrealistic prices and, later, suggest fair ones.</li>
        <li>To keep Yabe safe, prevent fraud, enforce our terms, and meet legal and tax duties.</li>
      </ul>

      <h2>3. Who we share it with</h2>
      <ul>
        <li><b>The other side of your deal:</b> your name, messages and photos. A seller&apos;s shipping label shows the buyer&apos;s address.</li>
        <li>
          <b>Stripe</b> for payments and seller payouts. If a buyer&apos;s bank disputes a charge, Yabe sends the deal&apos;s
          details (item, delivery address, tracking, chat) through Stripe to the bank as evidence.
        </li>
        <li><b>Shippo and the shipping carriers</b> (such as USPS and UPS) for labels and tracking.</li>
        <li><b>Service providers that run the site for us:</b> Vercel (hosting and photo storage), Neon (database) and Resend (email).</li>
        <li>
          <b>Anthropic</b>, whose AI model checks new wanted listings, photos sent in deals, and reports (with the
          reported content) for banned items and abuse. Anthropic processes this to give us its answer.
        </li>
        <li><b>Authorities</b> when the law requires it, or to protect people from harm or fraud.</li>
        <li>A buyer of our business, if Yabe is ever sold or merged, under this same policy.</li>
      </ul>
      <p>Your public seller page shows your name, when you joined and how many sales you have completed.</p>

      <h2>4. How long we keep it</h2>
      <p>
        We keep your account information while your account is open. We keep deal, payment and dispute records for
        [7] years after a deal because tax and payment rules require it. [Retention periods to be confirmed with a
        lawyer.]
      </p>

      <h2>5. Your choices and rights</h2>
      <ul>
        <li>You can ask to see, correct or delete your personal information, or close your account.</li>
        <li>Some records (like completed payments) must be kept even after you close your account.</li>
        <li>
          Depending on where you live (for example, California), you may have extra rights. We will not treat you
          differently for using them.
        </li>
        <li>To make a request, email [privacy email address]. We may need to confirm it&apos;s you first.</li>
      </ul>

      <h2>6. Security</h2>
      <p>
        We use encrypted connections, store passwords as secure hashes, keep chat photos private to the people in the
        deal (and staff reviewing a problem), and limit sign-in attempts. No system is perfectly secure, so please use a
        strong, unique password.
      </p>

      <h2>7. Children</h2>
      <p>Yabe is for adults 18 and older. We don&apos;t knowingly collect information from children.</p>

      <h2>8. Changes</h2>
      <p>If we change this policy in an important way, we will tell you by email or on the site first.</p>

      <h2>9. Contact</h2>
      <p>Privacy questions: [privacy email address].</p>
    </article>
  );
}
