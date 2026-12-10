import { BUYER_PROTECTION_LABEL } from "@/lib/money";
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
      <PostForm />
    </>
  );
}
