CREATE INDEX auth_challenges_expiry ON auth_challenges(expires_at);
CREATE INDEX shares_status_removed ON shares(status, removed_at);
CREATE INDEX shares_user_status ON shares(user_id, status, expires_at);
CREATE INDEX shares_status_created ON shares(status, created_at);
ALTER TABLE shares ADD COLUMN quarantined INTEGER NOT NULL DEFAULT 0;
ALTER TABLE shares ADD COLUMN preserve_claim TEXT;
ALTER TABLE shares ADD COLUMN preserve_claim_at INTEGER;
ALTER TABLE shares ADD COLUMN preserved_prefix TEXT;
