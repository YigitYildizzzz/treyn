-- Outbox delivery scheduling.
--
-- The initial outbox could record that an event failed but not when to try it again, so a
-- permanently failing event would be retried in a tight loop forever — burning the rate
-- limit of whatever it was calling and drowning the log.
--
-- `next_attempt_at` gives each event its own backoff, and `dead_lettered_at` takes an
-- event out of rotation once it has clearly stopped being transient. Nothing is deleted:
-- a dead-lettered event is a bug report with its payload attached.

BEGIN;

ALTER TABLE outbox
    ADD COLUMN next_attempt_at   timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN dead_lettered_at  timestamptz,
    -- Held by a worker while it is processing. Reclaimed if that worker dies mid-event.
    ADD COLUMN locked_until      timestamptz;

DROP INDEX IF EXISTS outbox_pending_idx;

-- The claim query's exact shape: pending, due, not dead-lettered, oldest first.
CREATE INDEX outbox_claimable_idx
    ON outbox (next_attempt_at)
    WHERE processed_at IS NULL AND dead_lettered_at IS NULL;

CREATE INDEX outbox_dead_letter_idx
    ON outbox (dead_lettered_at)
    WHERE dead_lettered_at IS NOT NULL;

-- Handlers are idempotent by contract, but a contract nobody can check is a wish. This
-- records what a handler has already done so a redelivery is a lookup, not a second
-- side effect.
CREATE TABLE processed_events (
    event_id     bigint NOT NULL REFERENCES outbox(id) ON DELETE CASCADE,
    handler      text NOT NULL,
    processed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (event_id, handler)
);

COMMIT;
