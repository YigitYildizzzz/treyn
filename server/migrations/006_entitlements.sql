-- Keying an entitlement correctly, and ordering its events by the store's clock.
--
-- Two problems with the original table:
--
-- 1. It was unique on `transaction_id`. Every renewal of a subscription carries a NEW
--    transaction id under the same `original_transaction_id`, so each monthly renewal
--    would have inserted another row and the user would have accumulated one entitlement
--    per month instead of one that kept moving.
--
-- 2. It had nowhere to record WHEN the store said an event happened, so the only
--    available ordering was arrival order — and store webhooks are not ordered. A refund
--    that arrived before its renewal would have been overwritten by it.

BEGIN;

ALTER TABLE entitlements
    ADD COLUMN original_transaction_id text,
    ADD COLUMN last_event_at timestamptz;

UPDATE entitlements SET original_transaction_id = transaction_id
 WHERE original_transaction_id IS NULL;

ALTER TABLE entitlements ALTER COLUMN original_transaction_id SET NOT NULL;

-- The subscription's identity across its whole life.
ALTER TABLE entitlements DROP CONSTRAINT IF EXISTS entitlements_transaction_id_key;
ALTER TABLE entitlements
    ADD CONSTRAINT entitlements_subscription_key UNIQUE (store, original_transaction_id);

CREATE INDEX entitlements_expiry_idx ON entitlements (valid_until)
    WHERE state IN ('active', 'grace_period', 'billing_retry');

-- Every notification we accepted, kept whether or not it changed anything.
--
-- Two jobs: replayed webhooks become a lookup instead of a second application, and when a
-- subscription's history is disputed there is a record of exactly what the store told us
-- and when.
CREATE TABLE store_notifications (
    id           bigserial PRIMARY KEY,
    store        text NOT NULL,
    notification_uuid text NOT NULL,
    notification_type text NOT NULL,
    subtype      text,
    original_transaction_id text,
    occurred_at  timestamptz NOT NULL,
    received_at  timestamptz NOT NULL DEFAULT now(),
    applied      boolean NOT NULL DEFAULT false,
    outcome      text,
    UNIQUE (store, notification_uuid)
);

CREATE INDEX store_notifications_subscription_idx
    ON store_notifications (original_transaction_id, occurred_at);

COMMIT;
