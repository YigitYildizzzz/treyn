import { Hono } from "hono";
import { queryOne } from "../db.ts";
import { planForUser } from "../auth.ts";
import { calendarEvents, renderCalendar } from "../domain/calendar.ts";

/**
 * The feed a calendar app polls.
 *
 * No session: a calendar cannot send one, so the long random token in the path is the
 * credential, as it is for every calendar subscription. It is never the account id, and
 * resetting it from the app cuts off every copy of the old link at once.
 */
export const calendar = new Hono();

calendar.get("/:file", async (c) => {
  const token = c.req.param("file").replace(/\.ics$/i, "");
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return c.text("Not found", 404);

  const user = await queryOne<{ id: string }>(
    `SELECT id FROM users WHERE calendar_token = $1 AND deleted_at IS NULL`,
    [token],
  );
  if (!user) return c.text("Not found", 404);

  // A lapsed plan empties the calendar instead of breaking the subscription: nothing the
  // person set up has to be undone, and it fills again if they come back.
  const now = new Date();
  const plan = await planForUser(user.id);
  const events = plan === "member" ? [] : await calendarEvents(user.id, now);

  return c.body(renderCalendar("TREYN", events, now), 200, {
    "content-type": "text/calendar; charset=utf-8",
    "cache-control": "private, max-age=900",
  });
});
