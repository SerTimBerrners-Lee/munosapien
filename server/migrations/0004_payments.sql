CREATE TABLE transfers(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES accounts,
 request_key uuid NOT NULL,
 direction text NOT NULL CHECK(direction IN ('deposit','withdrawal')),
 amount bigint NOT NULL CHECK(amount>=10000000),
 src text NOT NULL,
 dest text NOT NULL,
 status text NOT NULL CHECK(status IN ('pending','signing','confirmed','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 hash text UNIQUE,
 UNIQUE(account_id,request_key)
);
CREATE INDEX transfer_waiting ON transfers(created_at) WHERE status IN ('pending','signing');
