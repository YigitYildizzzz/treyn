-- A forwarded booking that arrived after the month's allowance was used up.
--
-- Kept, not read. Reading it is the cost the allowance exists to bound, and dropping it
-- would lose somebody's booking — they forwarded it once and will not think to again. So
-- it waits, visibly, and is read in arrival order as allowance becomes available: at the
-- reset, or the moment the plan changes.
--
-- The worker only ever picks up 'received', so a held job cannot be read by accident.
ALTER TYPE import_state ADD VALUE IF NOT EXISTS 'held' BEFORE 'received';
