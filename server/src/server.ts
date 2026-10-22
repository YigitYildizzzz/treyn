import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { env } from "./env.ts";
import { pool } from "./db.ts";
import { auth } from "./routes/auth.ts";
import { imports } from "./routes/imports.ts";
import { journeys } from "./routes/journeys.ts";
import { referrals } from "./routes/referrals.ts";
import { account } from "./routes/account.ts";
import { calendar } from "./routes/calendar.ts";
import { places } from "./routes/places.ts";
import { records } from "./routes/records.ts";
import { spending } from "./routes/spending.ts";
import { inbound } from "./routes/inbound.ts";
import { billing } from "./routes/billing.ts";
import { wallet } from "./routes/wallet.ts";
import { connect } from "./routes/connect.ts";
import { family } from "./routes/family.ts";
import { earlyAccess } from "./routes/early-access.ts";
import { internal } from "./routes/internal.ts";
import { flights } from "./routes/flights.ts";

const app = new Hono();

/**
 * One error shape for the whole API, and no internal detail in it.
 *
 * A stack trace or a Postgres message in a response body is a free map of the system for
 * anyone probing it. The client gets a code it can branch on; the log keeps everything else.
 */
app.onError((error, c) => {
  console.error("[error]", error);
  return c.json({ error: "internal_error" }, 500);
});

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.get("/health", async (c) => {
  try {
    await pool().query("SELECT 1");
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});

app.route("/v1/auth", auth);
app.route("/v1/imports", imports);
app.route("/v1/journeys", journeys);
app.route("/v1/referrals", referrals);
app.route("/v1/account", account);
app.route("/v1/records", records);
app.route("/v1/places", places);
app.route("/v1/calendar", calendar);
app.route("/v1/spending", spending);
app.route("/v1/inbound", inbound);
app.route("/v1/billing", billing);
app.route("/v1/wallet", wallet);
app.route("/v1/connect", connect);
app.route("/v1/family", family);
app.route("/v1/early-access", earlyAccess);
app.route("/v1/flights", flights);
// The team's figures. Unlinked, and empty without the team key.
app.route("/internal", internal);

const port = env().PORT;

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`TREYN API listening on :${info.port}`);
});

export { app };
