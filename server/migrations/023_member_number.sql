-- One member number per person, the same on the card in the app and on the Wallet pass.
--
-- The app used to show the first twelve characters of the account id while the pass
-- carried a random number, so one membership had two numbers. The random number is the
-- right one: it is opaque, so a photo of either card joins to nothing. It moves from the
-- pass onto the person, and anyone who already added a pass keeps the number it shows.
ALTER TABLE users ADD COLUMN member_number text;

UPDATE users u
   SET member_number = p.member_number
  FROM (SELECT DISTINCT ON (user_id) user_id, member_number
          FROM wallet_passes
         WHERE member_number IS NOT NULL
         ORDER BY user_id, updated_at) p
 WHERE p.user_id = u.id;

CREATE UNIQUE INDEX users_member_number_key ON users (member_number) WHERE member_number IS NOT NULL;
