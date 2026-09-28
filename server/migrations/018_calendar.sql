-- The secret address of each person's calendar feed.
--
-- A calendar app polls a URL and cannot send a session token, so the URL itself is the
-- credential: long, random, never the account id, and revocable — resetting it cuts off
-- every old subscription at once, which is the answer to a link shared by mistake.
-- Created only when somebody asks for it.
ALTER TABLE users ADD COLUMN calendar_token text UNIQUE;
