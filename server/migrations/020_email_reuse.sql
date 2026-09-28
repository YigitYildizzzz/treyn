-- An address belongs to one live account, not to every account it ever had.
--
-- Deleting an account is a soft delete: the row stays, marked, for the window in which a
-- mistaken deletion can still be helped. But the address kept its unique constraint, so
-- the next sign-in with it — somebody coming back, or App Review testing deletion and then
-- signing in again — tried to create an account the constraint refused, and got an
-- internal error. Unique among live accounts is the rule that was meant.
ALTER TABLE users DROP CONSTRAINT users_email_key;
CREATE UNIQUE INDEX users_email_live_key ON users (email) WHERE deleted_at IS NULL;
