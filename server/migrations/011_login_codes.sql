-- Sign-in by emailed code.
--
-- No passwords anywhere, which is the promise the website already makes. Reaching the
-- mailbox is the proof of identity, so the only thing stored here is a short-lived,
-- single-use code.
--
-- Three properties the columns exist to enforce:
--
--   * The code is stored hashed, exactly like a session token. A database dump must not
--     hand anyone a live sign-in.
--   * `attempts` is what makes six digits safe. A million combinations is nothing to a
--     script, so the row dies after a handful of wrong guesses rather than standing until
--     it expires.
--   * `consumed_at` makes it single-use. A code that has signed someone in must never
--     sign anyone in again, including the same person on a second device.

BEGIN;

CREATE TABLE login_codes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The address the code was sent to, lowercased. Not a user reference: a first-time
    -- signer-in has no user row yet, and creating one before the code is proven would let
    -- a stranger fill the table with accounts.
    email       text NOT NULL,
    code_hash   text NOT NULL,
    attempts    int NOT NULL DEFAULT 0,
    expires_at  timestamptz NOT NULL,
    consumed_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now(),
    -- Kept for abuse investigation only, and only the network, never the full address.
    request_ip  text
);

-- The lookup on verify: newest live code for an address.
CREATE INDEX login_codes_email_idx ON login_codes (email, created_at DESC);

-- For the rate limit, which counts recent requests per address.
CREATE INDEX login_codes_created_idx ON login_codes (created_at);

COMMIT;
