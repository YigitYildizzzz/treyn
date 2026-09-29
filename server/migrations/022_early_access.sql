-- People who asked for the beta on the website.
--
-- They used to be written only to the site's function log, which the host keeps for hours,
-- so the list the TestFlight invitations are sent from was being lost as it arrived. One
-- row per address: asking twice updates the row rather than adding a second.
CREATE TABLE early_access (
    email          text PRIMARY KEY,
    name           text NOT NULL,
    -- They ticked "send me updates". Without it the address is used for the invitation
    -- and nothing else.
    wants_updates  boolean NOT NULL DEFAULT false,
    youtube        text,
    instagram      text,
    tiktok         text,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    -- Set when their TestFlight invitation goes out, so nobody is invited twice.
    invited_at     timestamptz
);
CREATE INDEX early_access_created_idx ON early_access (created_at);
