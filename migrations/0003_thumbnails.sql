-- Opt-in export thumbnails, stored in R2 under thumbnails/<user id>/<export id>.jpg.
ALTER TABLE users ADD COLUMN thumbnails_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE exports ADD COLUMN has_thumbnail INTEGER NOT NULL DEFAULT 0;
