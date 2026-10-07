-- The language somebody's phone was set to when they gave their name.
--
-- The card prints the name in capitals, and capitals depend on the language: Turkish
-- writes Ali as ALİ, the default rules as ALI. The letters alone cannot tell a Turkish
-- "Ali" from any other, so the app sends its language with the name and the Wallet pass
-- is cased by it, the same way the app's own card is.
ALTER TABLE users ADD COLUMN name_locale text;
