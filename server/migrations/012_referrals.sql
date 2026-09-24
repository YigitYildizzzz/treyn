-- Referrals.
--
-- The reward is deliberately attached to the hardest thing to fake. Signing up is free and
-- an email address costs nothing, so paying out on either one is paying for typing. What
-- this rewards instead is a confirmed first travel record: a real booking, forwarded from
-- a real provider, with a locator no account in the system has ever claimed before.
-- Manufacturing one of those means actually buying a ticket, which is the point.

CREATE TYPE referral_state AS ENUM ('joined', 'qualified', 'rejected');

-- The inviter's shareable code. Nullable because it is minted on first use: an account
-- that never opens the invite screen has no reason to carry one.
ALTER TABLE users ADD COLUMN invite_code text UNIQUE;

-- Gmail treats `y.igit+holiday@gmail.com` and `yigit@gmail.com` as one inbox; so should
-- referral eligibility. Stored rather than computed at read time so the uniqueness check
-- is an index lookup and not a table scan.
--
-- NOT unique, and not used by sign-in: two people who genuinely share a mail domain are
-- not fraudsters, and retro-fitting a uniqueness rule onto authentication would lock out
-- accounts that are already valid. It gates the reward, nothing else.
ALTER TABLE users ADD COLUMN email_identity text;
CREATE INDEX users_email_identity_idx ON users (email_identity);

CREATE TABLE referrals (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    inviter_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    invitee_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    state         referral_state NOT NULL DEFAULT 'joined',
    -- Why a referral was refused, kept in full. A person who was told "that did not
    -- count" deserves a reason, and a rule that silently drops rewards is indistinguishable
    -- from one that is broken.
    reject_reason text,
    qualified_at  timestamptz,
    created_at    timestamptz NOT NULL DEFAULT now(),
    -- An account is referred once, by one person, for ever. Without this the same signup
    -- could be sold to several inviters.
    UNIQUE (invitee_id),
    -- Self-referral is not a race to be checked in application code.
    CONSTRAINT referrals_not_self CHECK (inviter_id <> invitee_id)
);
CREATE INDEX referrals_inviter_idx ON referrals (inviter_id, state);

-- Booking locators that have already earned somebody a referral.
--
-- Separate from `reservations.locator_hmac` on purpose: a person may legitimately file the
-- same booking twice, or delete and re-add it, and none of that should re-open a reward.
-- This table is append-only and survives the record it came from.
CREATE TABLE referral_locators (
    locator_hmac text PRIMARY KEY,
    referral_id  uuid NOT NULL REFERENCES referrals(id) ON DELETE CASCADE,
    claimed_at   timestamptz NOT NULL DEFAULT now()
);

-- Traveller names already counted under one inviter, hashed.
--
-- The rule the rewards page states is "a different person each time". Storing the names in
-- clear to enforce it would build a list of who travels with whom, which is not ours to
-- keep; an HMAC under a server-held key compares equal without being readable.
CREATE TABLE referral_travellers (
    inviter_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name_hmac   text NOT NULL,
    referral_id uuid NOT NULL REFERENCES referrals(id) ON DELETE CASCADE,
    PRIMARY KEY (inviter_id, name_hmac)
);
