import { Hono } from "hono";
import { requireAuth, currentUser } from "../auth.ts";
import { flightNumber, lookUpAircraft, lookUpFlight } from "../domain/flight-lookup.ts";

/**
 * A flight filled in from its number, and an aircraft from its registration. See
 * `flight-lookup.ts` for where the answers come from and what each costs.
 */
export const flights = new Hono();

flights.use("*", requireAuth);

flights.get("/lookup", async (c) => {
  const number = flightNumber(c.req.query("number") ?? "");
  const day = c.req.query("date") ?? "";
  if (!number || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return c.json({ error: "invalid_request" }, 400);
  const answer = await lookUpFlight(currentUser(c).id, number, day);
  if ("error" in answer) return c.json(answer, answer.error === "limit" ? 429 : 404);
  return c.json(answer.flight);
});

flights.get("/aircraft/:registration", async (c) => {
  const registration = c.req.param("registration").slice(0, 16);
  if (!/[A-Za-z0-9]{3,}/.test(registration.replace(/[^A-Za-z0-9]/g, ""))) {
    return c.json({ error: "invalid_request" }, 400);
  }
  return c.json(await lookUpAircraft(currentUser(c).id, registration));
});
