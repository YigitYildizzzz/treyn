import { Hono } from "hono";
import { requireAuth } from "../auth.ts";
import { searchPlaces, stationMode } from "../domain/places.ts";

/**
 * Place suggestions for typing a record in by hand.
 *
 * Signed-in only, although the answer is public data: an open search endpoint is one more
 * thing for somebody else's scraper to lean on.
 */
export const places = new Hono();

places.use("*", requireAuth);

places.get("/", (c) => {
  const query = (c.req.query("q") ?? "").slice(0, 80);
  const kind = c.req.query("kind") === "airport" ? "airport" : "city";
  // A train, bus or ferry: its stations and ports too.
  const mode = stationMode(c.req.query("mode"));
  return c.json({ items: searchPlaces(query, kind, mode ? 10 : 8, mode) });
});
