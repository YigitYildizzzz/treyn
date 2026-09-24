-- Wallet passes and the devices that hold them.
--
-- A pass carries its own authentication token, which the device presents to the update
-- web service. That makes it a credential, so only its hash is stored — a database dump
-- must not hand out the ability to impersonate somebody's device.

BEGIN;

ALTER TABLE wallet_passes
    ADD COLUMN serial_number    text,
    ADD COLUMN auth_token_hash  text,
    ADD COLUMN member_number    text,
    ADD COLUMN issued_at        timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN voided_at        timestamptz;

UPDATE wallet_passes SET serial_number = external_id WHERE serial_number IS NULL;
ALTER TABLE wallet_passes ALTER COLUMN serial_number SET NOT NULL;

CREATE UNIQUE INDEX wallet_passes_serial_idx ON wallet_passes (platform, serial_number);

-- Which devices asked to be told when a pass changes.
CREATE TABLE wallet_registrations (
    id                    bigserial PRIMARY KEY,
    pass_id               uuid NOT NULL REFERENCES wallet_passes(id) ON DELETE CASCADE,
    device_library_id     text NOT NULL,
    -- APNs token for the update push. Rotates; upserted rather than duplicated.
    push_token            text NOT NULL,
    registered_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (pass_id, device_library_id)
);

CREATE INDEX wallet_registrations_device_idx ON wallet_registrations (device_library_id);

COMMIT;
