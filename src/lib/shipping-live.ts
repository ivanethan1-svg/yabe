import "server-only";
import { isHighValue, isPickupOnly } from "./rules";
import { cushionedCents, PARCELS, shippingQuoteCents } from "./shipping-quote";
import { cheapestRateCents, shippoConfigured } from "./shippo";

/**
 * What the buyer pays for shipping, fixed when a seller accepts: the cheapest
 * live carrier rate between the two ZIP codes (with signature confirmation over
 * $500) plus Yabe's 5% cushion. If Shippo is off or doesn't answer, Yabe's
 * table estimate is used instead, so accepting never fails over a quote.
 */
export async function shippingQuote(category: string, fromZip: string, toZip: string, priceCents: number) {
  if (isPickupOnly(category)) return 0;
  if (shippoConfigured()) {
    try {
      const parcel = PARCELS[category as keyof typeof PARCELS] ?? PARCELS.Electronics;
      const rate = await cheapestRateCents({ fromZip, toZip, parcel, signature: isHighValue(priceCents) });
      return cushionedCents(rate);
    } catch (e) {
      console.error("Live shipping quote failed; using the table estimate", e);
    }
  }
  return shippingQuoteCents(category, fromZip, toZip, priceCents);
}
