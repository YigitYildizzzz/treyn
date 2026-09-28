import { Hono } from "hono";
import { z } from "zod";
import { currentUser, requireAuth } from "../auth.ts";
import {
  cancelInvite,
  createInvite,
  familyView,
  joinFamily,
  leaveFamily,
  removeMember,
  type FamilyRefusal,
} from "../domain/family.ts";
import { releaseHeldImports } from "../domain/quota-service.ts";

/**
 * Family sharing's HTTP surface. The rules are in `domain/family.ts`; this maps them to
 * requests, and every refusal to a code the app can explain in a sentence.
 */
export const family = new Hono();

family.use("*", requireAuth);

const STATUS: Record<FamilyRefusal, 402 | 404 | 409 | 410> = {
  not_eligible: 402,
  family_full: 409,
  invite_not_found: 404,
  invite_used: 409,
  invite_expired: 410,
  own_invite: 409,
  family_inactive: 409,
  already_in_family: 409,
  owns_family: 409,
  has_own_777: 409,
};

family.get("/", async (c) => c.json(await familyView(currentUser(c))));

family.post("/invites", async (c) => {
  const result = await createInvite(currentUser(c));
  if (!result.ok) return c.json({ error: result.error }, STATUS[result.error]);
  return c.json({ code: result.code, expiresAt: result.expiresAt }, 201);
});

family.delete("/invites/:code", async (c) => {
  const cancelled = await cancelInvite(currentUser(c).id, c.req.param("code"));
  return cancelled ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

const Join = z.object({ code: z.string().min(1).max(32) });

family.post("/join", async (c) => {
  const user = currentUser(c);
  const body = Join.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);

  const result = await joinFamily(user, body.data.code);
  if (!result.ok) return c.json({ error: result.error }, STATUS[result.error]);

  // Bookings that were waiting for allowance can be read from the family's now. Not
  // allowed to fail the join: the next refresh of the archive does the same.
  await releaseHeldImports(user.id).catch((error: unknown) => {
    console.error(`[family] releasing held imports failed: ${(error as Error).message}`);
  });

  // Answered with the family as the new member now sees it, resolved afresh: the session
  // this request arrived on still carries the plan from before the join.
  return c.json(await familyView({ id: user.id, plan: "tier777", familyOwnerId: result.ownerId }));
});

family.post("/leave", async (c) => {
  const left = await leaveFamily(currentUser(c).id);
  return left ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});

family.delete("/members/:id", async (c) => {
  const id = c.req.param("id");
  if (!z.string().uuid().safeParse(id).success) return c.json({ error: "not_found" }, 404);
  const removed = await removeMember(currentUser(c).id, id);
  return removed ? c.json({ ok: true }) : c.json({ error: "not_found" }, 404);
});
