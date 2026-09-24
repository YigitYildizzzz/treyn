-- Record which quota period an import charged.
--
-- A unit is taken when a document is accepted and, per the rule in src/domain/quota.ts,
-- must be given back when the failure was ours. Refunding needs to know which row in
-- `quota_usage` to credit, and that was not recoverable: the two entry points disagree
-- about what a period is. An upload charges the user's billing anchor day, a forwarded
-- email charges the calendar month, so the same user's usage lands in two different rows
-- and neither can be reversed by inspection after the fact.
--
-- Storing the period the job actually charged makes the refund exact, and makes that
-- disagreement visible in the data instead of hidden in two SQL statements.

BEGIN;

ALTER TABLE import_jobs ADD COLUMN quota_period date;

-- Existing rows charged the calendar month for email and the anchor day for uploads.
-- Backfilling to the calendar month of creation is right for the former and close enough
-- for the latter; nothing in production predates this column by more than a day.
UPDATE import_jobs
   SET quota_period = date_trunc('month', created_at)::date
 WHERE quota_charged AND quota_period IS NULL;

COMMIT;
