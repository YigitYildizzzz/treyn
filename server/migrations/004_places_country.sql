-- A place we could not locate has no country either.
--
-- `resolvePlace` returns a name-only record when the gazetteer does not recognise a city,
-- and NOT NULL here left the importer choosing between refusing the record and writing a
-- placeholder country that would then be counted in the user's "countries visited" total.
-- Unknown stays unknown.

BEGIN;

ALTER TABLE places ALTER COLUMN country DROP NOT NULL;

COMMIT;
