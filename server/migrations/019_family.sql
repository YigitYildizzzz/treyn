-- Family sharing: somebody on 777 shares the plan with up to five people.
--
-- What is shared is the plan, never the archive. Each member keeps a private archive of
-- their own; the owner sees who is in the family and nothing anybody travelled.
--
-- The allowance is one pool. The documents a month 777 includes are counted once, against
-- the owner, for everybody in the family — per person, a family of five on difficult
-- documents would lose money (docs/economics.md). `import_jobs.quota_account_id` records
-- whose allowance an import spent, so a refund goes back to the pool it came out of.

CREATE TABLE family_members (
    -- The key, because a person belongs to one family at a time.
    member_id  uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    joined_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT family_members_not_self CHECK (owner_id <> member_id)
);
CREATE INDEX family_members_owner_idx ON family_members (owner_id);

-- An invitation is single-use and short-lived, and an unanswered one holds a seat, so an
-- owner cannot hand out more codes than the family has room for.
--
-- Stored as issued rather than hashed: the owner can send the same code again from the
-- list of pending invitations, which is what people do when the first message got lost.
-- A code only admits somebody to a family its owner can see and remove them from.
CREATE TABLE family_invites (
    code        text PRIMARY KEY,
    owner_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    accepted_by uuid REFERENCES users(id) ON DELETE SET NULL,
    accepted_at timestamptz
);
CREATE INDEX family_invites_open_idx ON family_invites (owner_id) WHERE accepted_at IS NULL;

-- Whose allowance an import was charged to. Null on rows from before families existed,
-- which all charged their own user.
ALTER TABLE import_jobs ADD COLUMN quota_account_id uuid REFERENCES users(id) ON DELETE SET NULL;

-- Bulk history import: 777's first month reads more than the months after it, so a decade
-- of forwarded bookings can arrive at once. The month it applies to is fixed the first
-- time the account is seen on 777 and never moves, so cancelling and coming back does not
-- earn a second one.
ALTER TABLE users ADD COLUMN history_import_period date;
