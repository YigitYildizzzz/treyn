-- Text that arrives without a file.
--
-- A forwarded email is a body, not an attachment: there is nothing to put in object
-- storage, and inventing a file to hold it would mean a retention policy and a cleanup
-- job for something that is already a row.
--
-- PDFs still go to object storage and are referenced by `document_id`. This column is for
-- the text path only.

BEGIN;

ALTER TABLE import_jobs ADD COLUMN raw_text text;

-- Where a forwarded message came from. Kept for abuse investigation: a leaked import
-- address shows up here as a burst of unfamiliar senders.
ALTER TABLE import_jobs ADD COLUMN sender_address text;

COMMIT;
