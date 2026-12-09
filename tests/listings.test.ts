import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import { user } from "@/db/schema";
import { closeListing, createListing, getListing, listBoard, listByBuyer } from "@/lib/listings";

const base = {
  title: "Pokemon Charizard base set",
  category: "Trading cards" as const,
  price: 250,
  condition: "Used, excellent" as const,
  size: null,
  details: null,
  shipToZip: "10001",
};

beforeEach(async () => {
  await db.execute(sql`truncate table "dispute", "payment", "message", "deal", "listing", "user" cascade`);
  await db.insert(user).values([
    { id: "maya", name: "Maya", email: "maya@example.com" },
    { id: "jordan", name: "Jordan", email: "jordan@example.com" },
  ]);
});

describe("listings", () => {
  it("creates a listing in cents and shows it on the board", async () => {
    const id = await createListing("maya", base);
    const l = await getListing(id);
    expect(l?.priceCents).toBe(250_00);
    expect(l?.buyerName).toBe("Maya");
    expect(l?.status).toBe("open");
    expect((await listBoard({})).map((x) => x.id)).toEqual([id]);
  });

  it("filters the board by category", async () => {
    await createListing("maya", base);
    const sneaker = await createListing("maya", { ...base, category: "Sneakers" });
    expect((await listBoard({ category: "Sneakers" })).map((x) => x.id)).toEqual([sneaker]);
  });

  it("only lets the buyer take down their own open listing", async () => {
    const id = await createListing("maya", base);
    expect(await closeListing(id, "jordan")).toBe(false);
    expect(await closeListing(id, "maya")).toBe(true);
    expect(await closeListing(id, "maya")).toBe(false);
    expect(await listBoard({})).toHaveLength(0);
    expect((await listByBuyer("maya"))[0].status).toBe("closed");
  });

  it("returns null for unknown or malformed ids", async () => {
    expect(await getListing("not-a-uuid")).toBeNull();
    expect(await getListing("00000000-0000-0000-0000-000000000000")).toBeNull();
  });
});
