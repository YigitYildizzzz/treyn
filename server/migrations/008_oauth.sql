-- OAuth connections and the authorizations in flight.
--
-- Tokens are stored encrypted (AES-256-GCM, see src/lib/secrets.ts). A refresh token is a
-- standing grant to read somebody's mailbox until they revoke it, so a database dump must
-- not be enough to use one.

BEGIN;

ALTER TABLE source_connections
    ADD COLUMN access_token_encrypted  text,
    ADD COLUMN refresh_token_encrypted text,
    ADD COLUMN access_token_expires_at timestamptz,
    -- What the provider ACTUALLY granted, which is not always what we asked for: Google's
    -- consent screen lets a user untick individual scopes.
    ADD COLUMN granted_scopes text[] NOT NULL DEFAULT '{}',
    ADD COLUMN connected_at timestamptz,
    ADD COLUMN revoked_at   timestamptz,
    ADD COLUMN last_error   text;

-- An authorization that has been started but not yet completed.
--
-- Rows are deleted on use, so a replayed callback finds nothing. `state` is the lookup
-- key and is a CSRF token, so it is unguessable rather than merely unique.
CREATE TABLE pending_authorizations (
    state         text PRIMARY KEY,
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider      text NOT NULL,
    -- PKCE verifier. Never leaves the server; without it an intercepted code is useless.
    code_verifier text NOT NULL,
    redirect_uri  text NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX pending_authorizations_created_idx ON pending_authorizations (created_at);

COMMIT;
