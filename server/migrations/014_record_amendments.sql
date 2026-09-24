-- What a record said before somebody changed it.
--
-- Editing has to be possible: the parser gets things wrong, and a wrong arrival that can
-- never be corrected is worse than no record. But an archive where a place can be quietly
-- rewritten is an archive where anybody can claim to have been anywhere, and the card, the
-- country count and eventually a lounge partner all rest on that not being true.
--
-- So nothing is overwritten in secret. The record changes; what it used to say is kept
-- beside it, for ever, and the app shows it. A correction stays a correction — visible as
-- one — rather than becoming indistinguishable from what the booking actually said.
--
-- This is the audit half of the answer. The other half is in `tiers.ts`: a hand-edited
-- record is self-reported, and self-reported earns no status at all. Together they mean
-- faking a trip is both visible and pointless.

CREATE TABLE record_amendments (
    id            bigserial PRIMARY KEY,
    owner_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    entity_type   text NOT NULL,          -- 'segment' | 'stay'
    entity_id     uuid NOT NULL,
    field         text NOT NULL,
    -- Text rather than typed: these are for showing a person what changed, not for
    -- recomputing anything. A date and a city sit in the same column happily.
    previous_value text,
    new_value      text,
    changed_at    timestamptz NOT NULL DEFAULT now()
);

-- The app asks "what was amended on this record", always.
CREATE INDEX record_amendments_entity_idx
    ON record_amendments (entity_type, entity_id, changed_at DESC);
