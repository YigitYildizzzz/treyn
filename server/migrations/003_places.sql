-- Places we cannot locate yet.
--
-- The pipeline reads city names off documents, and plenty of them ("Milan", "Gare de
-- Lyon") do not resolve to a known station or airport. Coordinates were NOT NULL, which
-- left the importer two bad options: refuse the record, or write 0,0 — a spot in the Gulf
-- of Guinea that would land on the atlas as a real place the user had never been.
--
-- Unknown is a legitimate state, so it gets to be NULL. Anything computing a distance has
-- to handle that rather than assume a number is there.

BEGIN;

ALTER TABLE places
    ALTER COLUMN latitude  DROP NOT NULL,
    ALTER COLUMN longitude DROP NOT NULL;

-- Needed to turn a document's local wall time into a UTC instant. Also NULL until known —
-- guessing a zone silently shifts a departure by hours.
ALTER TABLE places ADD COLUMN timezone text;

-- Either both coordinates or neither. A half-located place is worse than an unlocated
-- one, because it looks usable.
ALTER TABLE places ADD CONSTRAINT places_coords_complete
    CHECK ((latitude IS NULL) = (longitude IS NULL));

ALTER TABLE places ADD CONSTRAINT places_coords_in_range
    CHECK (latitude IS NULL OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180));

-- The importer looks places up by normalised city name when there is no code, so that
-- lookup needs to be indexed rather than a sequential scan per imported record.
CREATE INDEX places_city_idx ON places (lower(city));

COMMIT;
