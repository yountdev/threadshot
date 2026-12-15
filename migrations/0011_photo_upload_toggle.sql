-- "Upload to photo service" is opt-in per account and off by default.
ALTER TABLE users ADD COLUMN photo_upload_enabled INTEGER NOT NULL DEFAULT 0;
