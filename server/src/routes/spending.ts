import { Hono } from "hono";
import { currentUser, requireAuth } from "../auth.ts";
import { isCurrencyCode } from "../domain/money.ts";
import { spendForYear } from "../domain/spending.ts";

/**
 * A year of travel, added up — the analysis Plus is for.
 *
 * The line between free and paid is drawn here and nowhere else. Recording a price,
 * converting it and seeing what a single trip cost are free, because they are the person's
 * own data handed back to them. Adding a year together, splitting it by country and
 * pricing it per kilometre is analysis, which is what the plan pays for.
 */
export const spending = new Hono();

spending.use("*", requireAuth);

spending.get("/:year", async (c) => {
  const user = currentUser(c);

  // Refused with its own code rather than a bare 403, so the app can offer the plan
  // instead of reporting an error. Nothing about a free account asking this is wrong.
  if (user.plan === "member") {
    return c.json({ error: "plus_required" }, 402);
  }

  const year = Number(c.req.param("year"));
  // A year somebody could plausibly have travelled in. The ECB publishes from 1999, so an
  // earlier year could never be priced anyway.
  if (!Number.isInteger(year) || year < 1999 || year > new Date().getUTCFullYear() + 1) {
    return c.json({ error: "invalid_year" }, 400);
  }

  const currency = (c.req.query("currency") ?? "EUR").toUpperCase();
  if (!isCurrencyCode(currency)) return c.json({ error: "invalid_currency" }, 400);

  return c.json(await spendForYear(user.id, year, currency));
});
