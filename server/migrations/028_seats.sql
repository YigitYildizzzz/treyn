-- Where in the vehicle somebody sat: the seat as the ticket prints it, the coach of a train,
-- and where the seat is.
--
-- Printed on the boarding pass and the rail ticket and gone with them, like the cabin and
-- the fare beside it. The position is a small set because the question it answers is one —
-- "window or aisle?" — and a ferry's "cabin" and "deck" are where a person was on board.
ALTER TABLE segments
    ADD COLUMN seat text,
    ADD COLUMN coach text,
    ADD COLUMN seat_position text
        CHECK (seat_position IN ('window', 'middle', 'aisle', 'cabin', 'deck'));
