-- Somebody who objected to being counted (privacy policy, "Counting, without naming you"),
-- and the team's own and review accounts, whose trips are not anybody's travel. Their
-- records stay theirs and work as before; the internal totals leave them out.
ALTER TABLE users ADD COLUMN left_out_of_counts boolean NOT NULL DEFAULT false;
