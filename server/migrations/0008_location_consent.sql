-- Reject fixes queued before consent was withdrawn, even if they arrive late.
ALTER TABLE orders ADD COLUMN location_version bigint NOT NULL DEFAULT 0;
