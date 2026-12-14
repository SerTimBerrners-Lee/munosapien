CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    alias text NOT NULL CHECK (char_length(alias) BETWEEN 2 AND 40),
    lang text NOT NULL DEFAULT 'ru',
    admin boolean NOT NULL DEFAULT false,
    robot boolean NOT NULL DEFAULT false,
    suspended boolean NOT NULL DEFAULT false,
    balance bigint NOT NULL DEFAULT 0 CHECK (balance >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    digest text PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_expiry ON sessions(expires_at);

CREATE TABLE cities (
    slug text PRIMARY KEY,
    name text NOT NULL,
    country text NOT NULL,
    iso text NOT NULL,
    district text NOT NULL,
    zone text NOT NULL,
    lat float8 NOT NULL,
    lon float8 NOT NULL,
    weight int NOT NULL
);
INSERT INTO cities VALUES
 ('tokyo','Токио','Япония','JP','Сибуя','Asia/Tokyo',35.65948,139.70050,1),
 ('paris','Париж','Франция','FR','Марсово поле','Europe/Paris',48.85718,2.29544,2),
 ('istanbul','Стамбул','Турция','TR','Галата','Europe/Istanbul',41.02562,28.97414,3),
 ('new-york','Нью-Йорк','США','US','Манхэттен','America/New_York',40.7581,-73.98552,4),
 ('london','Лондон','Великобритания','GB','Вестминстер','Europe/London',51.5007,-0.1246,5),
 ('rome','Рим','Италия','IT','Монти','Europe/Rome',41.89072,12.49304,6),
 ('bangkok','Бангкок','Таиланд','TH','Банг Рак','Asia/Bangkok',13.72807,100.5238,7),
 ('dubai','Дубай','ОАЭ','AE','Даунтаун','Asia/Dubai',25.1972,55.2744,8);

CREATE TABLE rates (
    iso text PRIMARY KEY,
    hourly_usd numeric(12,4) NOT NULL CHECK (hourly_usd>0),
    period text NOT NULL,
    source text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE providers (
    account_id uuid PRIMARY KEY REFERENCES accounts ON DELETE CASCADE,
    city text NOT NULL REFERENCES cities,
    position geography(Point,4326) NOT NULL,
    timezone text NOT NULL,
    hourly bigint NOT NULL CHECK(hourly BETWEEN 10000000 AND 1000000000000),
    eta int NOT NULL CHECK(eta BETWEEN 1 AND 10),
    max_minutes int NOT NULL CHECK(max_minutes IN (15,30,60,120)),
    from_hour int NOT NULL CHECK(from_hour BETWEEN 0 AND 23),
    to_hour int NOT NULL CHECK(to_hour BETWEEN 1 AND 24),
    device text NOT NULL CHECK(device IN ('phone','glasses','external','stream','360')),
    movement text NOT NULL CHECK(movement IN ('walk','bike','ride','other')),
    equipment jsonb,
    quality int NOT NULL DEFAULT 0 CHECK (quality IN (0,10,20,30,40)),
    verified_handsfree boolean NOT NULL DEFAULT false,
    verified_360 boolean NOT NULL DEFAULT false,
    online boolean NOT NULL DEFAULT false,
    seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX providers_gis ON providers USING gist(position);
CREATE INDEX providers_status ON providers(online,seen_at);

CREATE TABLE orders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer uuid NOT NULL REFERENCES accounts,
    provider uuid REFERENCES accounts,
    request_key uuid NOT NULL,
    city text NOT NULL REFERENCES cities,
    label text NOT NULL,
    target geography(Point,4326) NOT NULL,
    task text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('video','errand')),
    status text NOT NULL CHECK(status IN ('open','pending','accepted','live','paused','completed','cancelled','expired','disputed','settled')),
    duration int NOT NULL CHECK(duration BETWEEN 60 AND 14400),
    amount bigint NOT NULL CHECK(amount > 0),
    original_amount bigint NOT NULL,
    rate bigint,
    elapsed int NOT NULL DEFAULT 0,
    final_cost bigint NOT NULL DEFAULT 0,
    fee bigint NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    scheduled_at timestamptz NOT NULL DEFAULT now(),
    deadline timestamptz NOT NULL,
    accepted_at timestamptz,
    ready_at timestamptz,
    started_at timestamptz,
    timer_start timestamptz,
    ended_at timestamptz,
    reason text,
    customer_seen timestamptz,
    provider_seen timestamptz,
    progress jsonb,
    demo boolean NOT NULL DEFAULT false,
    agent_id uuid,
    UNIQUE (customer,request_key),
    CHECK(customer <> provider),
    CHECK(final_cost BETWEEN 0 AND amount),
    CHECK(elapsed BETWEEN 0 AND duration),
    CHECK(fee BETWEEN 0 AND final_cost),
    CHECK((status = 'live') = (timer_start IS NOT NULL))
);
CREATE INDEX orders_customer ON orders(customer,created_at DESC);
CREATE INDEX orders_provider ON orders(provider,created_at DESC);
CREATE INDEX orders_timeout ON orders(deadline) WHERE status IN ('open','pending','accepted','live','paused','completed');
CREATE INDEX orders_geo ON orders USING gist(target) WHERE status='open';
CREATE UNIQUE INDEX one_active_provider ON orders(provider) WHERE status IN ('accepted','live','paused');
CREATE UNIQUE INDEX one_active_viewer ON orders(customer) WHERE status IN ('accepted','live','paused') AND kind='video';

-- Amounts are integer nanoGRAM. Two subaccounts per user: spendable and escrow.
CREATE TABLE ledger (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id uuid REFERENCES accounts,
    order_id uuid REFERENCES orders,
    entry text NOT NULL CHECK(entry IN ('sandbox','hold','refund','payout','fee','deposit','withdrawal','extension','release')),
    delta bigint NOT NULL,
    held_delta bigint NOT NULL DEFAULT 0,
    reference text UNIQUE NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_account ON ledger(account_id,created_at DESC);

CREATE TABLE actions (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
    actor uuid NOT NULL REFERENCES accounts,
    request_key uuid NOT NULL,
    result jsonb NOT NULL DEFAULT '{}',
    UNIQUE (order_id,actor,request_key)
);

CREATE TABLE events (
    seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
    actor uuid REFERENCES accounts,
    category text NOT NULL,
    code text NOT NULL,
    body text NOT NULL DEFAULT '',
    body_local text NOT NULL DEFAULT '',
    details jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    valid_until timestamptz
);
CREATE INDEX events_history ON events(order_id,seq);

CREATE TABLE reviews (
    order_id uuid NOT NULL REFERENCES orders,
    author uuid NOT NULL REFERENCES accounts,
    target uuid NOT NULL REFERENCES accounts,
    service smallint NOT NULL CHECK(service BETWEEN 1 AND 5),
    connection smallint CHECK(connection BETWEEN 1 AND 5),
    picture smallint CHECK(picture BETWEEN 1 AND 5),
    note text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (order_id,author)
);

CREATE TABLE cases (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id uuid NOT NULL REFERENCES orders,
    author uuid NOT NULL REFERENCES accounts,
    target uuid NOT NULL REFERENCES accounts,
    category text NOT NULL CHECK(category IN ('unsafe','unavailable','abuse','payment','quality','other')),
    reason text NOT NULL,
    outcome text CHECK(outcome IN ('dismissed','upheld')),
    resolution text,
    reviewer uuid REFERENCES accounts,
    created_at timestamptz NOT NULL DEFAULT now(),
    reviewed_at timestamptz,
    UNIQUE(order_id,author)
);
CREATE TABLE penalties (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts,
    order_id uuid NOT NULL REFERENCES orders,
    reason text NOT NULL,
    as_provider boolean NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(order_id,account_id,reason)
);

CREATE VIEW scores AS
 WITH visible AS (
    SELECT r.*, r.target=o.provider AS as_provider
    FROM reviews r JOIN orders o ON o.id=r.order_id
    WHERE EXISTS (SELECT 1 FROM reviews x WHERE x.order_id=r.order_id AND x.author=r.target)
       OR r.created_at < now() - INTERVAL '24 hours'
 ), stats AS (
    SELECT target, as_provider, count(*) AS reviews,
       avg((service+coalesce(picture,service)+coalesce(connection,service))/3.0) AS stars
    FROM visible GROUP BY target,as_provider
 ), strikes AS (
    SELECT account_id,as_provider,count(*) AS faults FROM penalties GROUP BY account_id,as_provider
 )
 SELECT a.id,roles.as_provider,
    round(greatest(1,coalesce(s.stars,5.0)-least(4,coalesce(p.faults,0)*0.20)),2)::float8 AS rating,
    coalesce(s.reviews,0) AS reviews, coalesce(p.faults,0) AS faults
 FROM accounts a CROSS JOIN (VALUES(true),(false)) AS roles(as_provider)
 LEFT JOIN stats s ON s.target=a.id AND s.as_provider=roles.as_provider
 LEFT JOIN strikes p ON p.account_id=a.id AND p.as_provider=roles.as_provider;

CREATE TABLE grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES accounts,
    name text NOT NULL,
    digest text UNIQUE NOT NULL,
    scopes text[] NOT NULL,
    budget bigint NOT NULL CHECK(budget>=0),
    used bigint NOT NULL DEFAULT 0 CHECK(used>=0 AND used<=budget),
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked boolean NOT NULL DEFAULT false
);
ALTER TABLE orders ADD FOREIGN KEY (agent_id) REFERENCES grants;
CREATE TABLE clients (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    redirects text[] NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE auth_codes (
    digest text PRIMARY KEY,
    account_id uuid NOT NULL REFERENCES accounts,
    client_id uuid NOT NULL REFERENCES clients,
    challenge text NOT NULL,
    redirect text NOT NULL,
    scopes text[] NOT NULL,
    budget bigint NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '2 minutes'
);
