-- Claim each outgoing testnet payment before opening the signing wallet.
ALTER TABLE transfers ADD COLUMN signing_by uuid REFERENCES accounts;
ALTER TABLE transfers ADD COLUMN signing_at timestamptz;
ALTER TABLE transfers ADD COLUMN checked_until bigint;
CREATE INDEX transfers_active ON transfers(dest,created_at)
    WHERE status='signing' OR (status='pending' AND direction='deposit');
