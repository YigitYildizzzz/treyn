/**
 * Family sharing: 777, shared with up to five people.
 *
 * The plan is shared and nothing else. Every member keeps a private archive; the owner
 * sees who is in the family, never where anybody went. Members get 777's features, and
 * the allowance is one pool, charged to the owner (see `quotaPeriodFor`).
 *
 * Benefits that cost money to give — a partner's lounge visit, anything printed and
 * posted — stay with the person paying for 777. That rule is what keeps a family plan
 * from being five people's benefits bought for the price of one (docs/economics.md).
 *
 * Joining is by a code the owner sends: eight characters, single-use, expiring after a
 * week, and holding a seat while it waits. About 40 bits, and at most five open at a time
 * across the whole of somebody's family, so guessing one is not a strategy.
 */
import { randomBytes } from "node:crypto";
import { resolvePlan, type PlanHolder } from "../auth.ts";
import { query, queryOne, transaction, type Tx } from "../db.ts";
import { formatInviteCode, normaliseInviteCode } from "./referrals.ts";

/** People who can join one owner's 777: six in all, like the App Store's own families. */
export const FAMILY_SEATS = 5;
export const INVITE_DAYS = 7;

export interface FamilyPerson {
  id: string;
  name: string | null;
  email: string;
  joinedAt: string;
}

export interface FamilyView {
  /** Whether this person shares their 777, is in somebody's family, or neither. */
  role: "owner" | "member" | "none";
  /** True while the family's 777 is live: an owner whose plan lapsed shares nothing. */
  active: boolean;
  /** Only an owner with 777 of their own, who is nobody else's member, can invite. */
  canInvite: boolean;
  seats: number;
  seatsLeft: number;
  /** For a member: whose family this is. */
  owner: { name: string | null; email: string } | null;
  /** For an owner. */
  members: FamilyPerson[];
  invites: Array<{ code: string; expiresAt: string }>;
}

export type FamilyRefusal =
  | "not_eligible" // inviting needs 777 of your own
  | "family_full"
  | "invite_not_found"
  | "invite_used"
  | "invite_expired"
  | "own_invite"
  | "family_inactive" // the owner's 777 has ended
  | "already_in_family"
  | "owns_family" // somebody sharing their own 777 cannot join another family
  | "has_own_777";

/** 777 of this person's own — not a family's. */
function ownsTier777(user: PlanHolder): boolean {
  return user.plan === "tier777" && user.familyOwnerId === null;
}

async function memberRow(userId: string): Promise<{ owner_id: string } | null> {
  return queryOne<{ owner_id: string }>(
    `SELECT fm.owner_id FROM family_members fm
       JOIN users o ON o.id = fm.owner_id AND o.deleted_at IS NULL
      WHERE fm.member_id = $1`,
    [userId],
  );
}

/** Whether this person shares their allowance with anybody right now. */
export async function hasFamily(ownerId: string): Promise<boolean> {
  const row = await queryOne(
    `SELECT 1 FROM family_members fm
       JOIN users u ON u.id = fm.member_id AND u.deleted_at IS NULL
      WHERE fm.owner_id = $1 LIMIT 1`,
    [ownerId],
  );
  return row !== null;
}

export async function familyView(user: PlanHolder): Promise<FamilyView> {
  const membership = await memberRow(user.id);
  if (membership) {
    const owner = await queryOne<{ name: string | null; email: string }>(
      `SELECT display_name AS name, email FROM users WHERE id = $1`,
      [membership.owner_id],
    );
    return {
      role: "member",
      active: user.familyOwnerId === membership.owner_id,
      canInvite: false,
      seats: FAMILY_SEATS,
      seatsLeft: 0,
      owner,
      members: [],
      invites: [],
    };
  }

  const members = await query<FamilyPerson>(
    `SELECT u.id, u.display_name AS name, u.email, fm.joined_at AS "joinedAt"
       FROM family_members fm
       JOIN users u ON u.id = fm.member_id AND u.deleted_at IS NULL
      WHERE fm.owner_id = $1
      ORDER BY fm.joined_at`,
    [user.id],
  );
  const invites = await query<{ code: string; expiresAt: string }>(
    `SELECT code, expires_at AS "expiresAt" FROM family_invites
      WHERE owner_id = $1 AND accepted_at IS NULL AND expires_at > now()
      ORDER BY created_at`,
    [user.id],
  );
  const owning = members.length > 0 || invites.length > 0;
  return {
    role: owning ? "owner" : "none",
    active: ownsTier777(user),
    canInvite: ownsTier777(user),
    seats: FAMILY_SEATS,
    seatsLeft: Math.max(0, FAMILY_SEATS - members.length - invites.length),
    owner: null,
    members: members.map((m) => ({ ...m, joinedAt: new Date(m.joinedAt).toISOString() })),
    invites: invites.map((i) => ({ ...i, expiresAt: new Date(i.expiresAt).toISOString() })),
  };
}

/** A new invitation, holding a seat until it is used or runs out. */
export async function createInvite(
  user: PlanHolder,
): Promise<{ ok: true; code: string; expiresAt: string } | { ok: false; error: FamilyRefusal }> {
  if (!ownsTier777(user) || (await memberRow(user.id))) return { ok: false, error: "not_eligible" };

  return transaction(async (tx) => {
    // Two invitations made at the same moment must not both take the last seat, so seats
    // are counted under a lock on the owner.
    await tx.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [user.id]);
    const taken = await tx.queryOne<{ seats: number }>(
      `SELECT (SELECT count(*) FROM family_members fm
                 JOIN users u ON u.id = fm.member_id AND u.deleted_at IS NULL
                WHERE fm.owner_id = $1)
            + (SELECT count(*) FROM family_invites
                WHERE owner_id = $1 AND accepted_at IS NULL AND expires_at > now())
              AS seats`,
      [user.id],
    );
    if ((taken?.seats ?? 0) >= FAMILY_SEATS) return { ok: false as const, error: "family_full" as const };

    // Retried on the vanishingly unlikely collision rather than failing the person.
    for (let attempt = 0; attempt < 5; attempt++) {
      const row = await tx.queryOne<{ code: string; expires_at: Date }>(
        `INSERT INTO family_invites (code, owner_id, expires_at)
         VALUES ($1, $2, now() + make_interval(days => $3))
         ON CONFLICT (code) DO NOTHING
         RETURNING code, expires_at`,
        [formatInviteCode(randomBytes(8)), user.id, INVITE_DAYS],
      );
      if (row) return { ok: true as const, code: row.code, expiresAt: row.expires_at.toISOString() };
    }
    throw new Error("could not allocate a family invite code");
  });
}

/** Withdraw an invitation nobody has used yet, freeing its seat. */
export async function cancelInvite(ownerId: string, code: string): Promise<boolean> {
  const row = await queryOne(
    `DELETE FROM family_invites
      WHERE code = $1 AND owner_id = $2 AND accepted_at IS NULL
      RETURNING code`,
    [normaliseInviteCode(code), ownerId],
  );
  return row !== null;
}

/** Join the family an invitation belongs to. */
export async function joinFamily(
  user: PlanHolder,
  typed: string,
): Promise<{ ok: true; ownerId: string } | { ok: false; error: FamilyRefusal }> {
  const code = normaliseInviteCode(typed);
  if (!/^[A-Z2-9]{8}$/.test(code)) return { ok: false, error: "invite_not_found" };

  return transaction(async (tx) => {
    const invite = await tx.queryOne<{ owner_id: string; expired: boolean; accepted: boolean }>(
      `SELECT owner_id, expires_at <= now() AS expired, accepted_at IS NOT NULL AS accepted
         FROM family_invites WHERE code = $1
          FOR UPDATE`,
      [code],
    );
    if (!invite) return refuse("invite_not_found");
    if (invite.accepted) return refuse("invite_used");
    if (invite.expired) return refuse("invite_expired");
    if (invite.owner_id === user.id) return refuse("own_invite");
    // Somebody on 777 already would be taking a seat for nothing, and would keep spending
    // their own allowance: nothing about joining would change for them.
    if (ownsTier777(user)) return refuse("has_own_777");

    const already = await tx.queryOne(`SELECT 1 FROM family_members WHERE member_id = $1`, [user.id]);
    if (already) return refuse("already_in_family");

    const owning = await tx.queryOne(
      `SELECT 1 WHERE EXISTS (SELECT 1 FROM family_members WHERE owner_id = $1)
                   OR EXISTS (SELECT 1 FROM family_invites
                               WHERE owner_id = $1 AND accepted_at IS NULL AND expires_at > now())`,
      [user.id],
    );
    if (owning) return refuse("owns_family");

    // The owner's plan now, not when they sent the code: an invitation into a family whose
    // 777 has ended would admit somebody to nothing.
    const owner = await resolvePlan(invite.owner_id);
    const ownerLive = await tx.queryOne(
      `SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL`,
      [invite.owner_id],
    );
    if (!ownerLive || !ownsTier777(owner)) return refuse("family_inactive");

    await tx.query(
      `INSERT INTO family_members (member_id, owner_id) VALUES ($1, $2)`,
      [user.id, invite.owner_id],
    );
    await tx.query(
      `UPDATE family_invites SET accepted_by = $2, accepted_at = now() WHERE code = $1`,
      [code, user.id],
    );
    return { ok: true as const, ownerId: invite.owner_id };
  });
}

function refuse(error: FamilyRefusal): { ok: false; error: FamilyRefusal } {
  return { ok: false, error };
}

/** Leave the family you are in. Your archive was always yours and stays as it is. */
export async function leaveFamily(memberId: string): Promise<boolean> {
  const row = await queryOne(
    `DELETE FROM family_members WHERE member_id = $1 RETURNING member_id`,
    [memberId],
  );
  return row !== null;
}

/** Take somebody out of your family. Their archive is theirs and is not touched. */
export async function removeMember(ownerId: string, memberId: string): Promise<boolean> {
  const row = await queryOne(
    `DELETE FROM family_members WHERE owner_id = $1 AND member_id = $2 RETURNING member_id`,
    [ownerId, memberId],
  );
  return row !== null;
}

/**
 * An account being deleted leaves its family, and an owner's family dissolves with it.
 * Run inside the deletion's own transaction, so the seat is free the moment it is gone.
 */
export async function leaveAllFamilies(tx: Tx, userId: string): Promise<void> {
  await tx.query(`DELETE FROM family_members WHERE member_id = $1 OR owner_id = $1`, [userId]);
  await tx.query(`DELETE FROM family_invites WHERE owner_id = $1 AND accepted_at IS NULL`, [userId]);
}
