-- A link can hold a post split into several images: shares/<id> is the
-- first, shares/<id>/<n> the rest. bytes is their total.
ALTER TABLE shares ADD COLUMN parts INTEGER NOT NULL DEFAULT 1;
