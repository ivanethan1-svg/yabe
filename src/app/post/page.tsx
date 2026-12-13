import { BUYER_PROTECTION_LABEL } from "@/lib/money";
import { BANNED_ITEMS } from "@/lib/rules";
import { requireUser } from "@/lib/session";
import { PostForm } from "./post-form";

export const metadata = { title: "Post what you want" };

export default async function PostPage() {
  await requireUser("/post");
  return (
    <>
      <div className="head">
        <div>
          <h1>What are you hunting for?</h1>
          <p className="sub">
            Describe the item and the price you will pay for it. Shipping is separate: Yabe estimates it from the
            seller&apos;s location and the item, and adds it with a {BUYER_PROTECTION_LABEL} buyer protection fee at checkout.
          </p>
        </div>
      </div>
      <div className="withside">
        <PostForm />
        <aside className="side">
          <h2>What happens next</h2>
          <ol className="steps-howto">
            <li>Your post goes on the wanted board for sellers to see.</li>
            <li>A seller who has it accepts (or bids), and a chat opens to swap photos.</li>
            <li>When you both confirm, you pay. Yabe holds the money until the item reaches you.</li>
          </ol>
          <h2>Good to know</h2>
          <ul>
            <li>Furniture is local pickup only for now.</li>
            <li>Over $500, sellers must send photos first and delivery needs a signature.</li>
            <li>Not allowed on Yabe: {BANNED_ITEMS.join(", ")}.</li>
          </ul>
        </aside>
      </div>
    </>
  );
}
