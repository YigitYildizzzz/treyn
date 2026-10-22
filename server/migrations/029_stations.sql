-- The station or port a leg left from or arrived at: "Shin-Osaka", "Roma Termini",
-- "Dover Eastern Docks". The place's city stays the town it serves, so a trip through
-- Shin-Osaka is still a trip to Osaka on the map and in every count.
ALTER TABLE places ADD COLUMN station text;
