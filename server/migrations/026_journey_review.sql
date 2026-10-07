-- How a trip was, in the person's own words: three ratings and a note.
--
-- Asked the morning after a trip ends. The trip, the stay and the travel are rated apart
-- because they so often differ — a perfect city reached by a miserable night bus — and the
-- note is a diary entry, private like everything else in the archive. Each rating is
-- optional: a trip with no hotel has no stay to rate.
ALTER TABLE journeys
    ADD COLUMN rating_trip   smallint CHECK (rating_trip BETWEEN 1 AND 5),
    ADD COLUMN rating_stay   smallint CHECK (rating_stay BETWEEN 1 AND 5),
    ADD COLUMN rating_travel smallint CHECK (rating_travel BETWEEN 1 AND 5),
    ADD COLUMN reviewed_at   timestamptz;
