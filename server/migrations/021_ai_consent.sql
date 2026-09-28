-- Permission to have bookings read by our AI provider.
--
-- Reading a booking means sending its text to a third party's model. The privacy policy has
-- always promised to ask first, and Apple's guidelines (5.1.2) require it: explicit
-- permission before personal data goes to a third-party AI. Nobody has been asked yet, so
-- nobody starts with it.
--
-- A booking that arrives without permission is kept and not read, and costs nothing from
-- the allowance, in its own state: 'held' already means "waiting for allowance", and a
-- job released from there is read, which is exactly what must not happen here.
ALTER TYPE import_state ADD VALUE IF NOT EXISTS 'awaiting_consent' BEFORE 'held';
ALTER TABLE users ADD COLUMN ai_consent_at timestamptz;
