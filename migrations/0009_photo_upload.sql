-- Beta: where "Upload to photo service" sends the image. Null means the
-- Worker's PHOTO_UPLOAD_URL and PHOTO_UPLOAD_KEY. The key is never sent back
-- to the browser.
ALTER TABLE users ADD COLUMN photo_upload_url TEXT;
ALTER TABLE users ADD COLUMN photo_upload_key TEXT;
