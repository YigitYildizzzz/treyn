-- Replay protection for provider webhooks whose signature does not cover the body.
--
-- Our own scheme signs `timestamp.body`, so a captured request cannot be re-sent with
-- different contents. Mailgun's does not: it signs `timestamp + token` with the signing
-- key and nothing else. A valid triple therefore authenticates the *sender*, not the
-- message, and within the freshness window the same triple could be replayed carrying a
-- different body.
--
-- Mailgun's own guidance is to record the token and refuse a second use of it, which is
-- what this table is for. It lives in the database rather than in process memory because
-- one replica remembering a token does not help the replica that receives the replay.

BEGIN;

CREATE TABLE webhook_tokens (
    -- The provider's per-request nonce. Primary key, so the insert itself is the check.
    token      text PRIMARY KEY,
    provider   text NOT NULL,
    seen_at    timestamptz NOT NULL DEFAULT now()
);

-- Rows are only interesting for as long as a signature stays fresh; after that the
-- timestamp check rejects the request anyway. The index is for the prune, not for lookups,
-- which go through the primary key.
CREATE INDEX webhook_tokens_seen_idx ON webhook_tokens (seen_at);

COMMIT;
