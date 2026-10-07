-- When somebody accepted the Terms of Use and the Privacy Policy, and which version.
--
-- Asked in the app on the first screen after signing in: a tick that has to be set before
-- the app opens. The version is the date both documents were last changed, as printed at
-- the top of each; changing either is a new version, and the app asks again.
ALTER TABLE users
    ADD COLUMN terms_accepted_at timestamptz,
    ADD COLUMN terms_version     text;
