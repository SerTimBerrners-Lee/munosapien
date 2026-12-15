-- A booking must reserve a person's time across both roles. Multiple errands
-- can still run for the same customer without tying up a second video session.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE orders ADD COLUMN slot_end timestamptz;
ALTER TABLE orders ADD COLUMN task_code text;
ALTER TABLE orders ADD COLUMN task_local jsonb NOT NULL DEFAULT '{}';

CREATE TABLE reservations (
    order_id uuid NOT NULL REFERENCES orders ON DELETE CASCADE,
    participant uuid NOT NULL REFERENCES accounts,
    period tstzrange NOT NULL,
    PRIMARY KEY (order_id, participant),
    EXCLUDE USING gist (participant WITH =, period WITH &&)
);

CREATE FUNCTION reserve_time() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    beginning timestamptz;
BEGIN
    IF NEW.status NOT IN ('accepted','live','paused') THEN
        IF OLD.slot_end IS NOT NULL THEN
            DELETE FROM reservations WHERE order_id=NEW.id;
        END IF;
        NEW.slot_end := NULL;
        RETURN NEW;
    END IF;
    IF OLD.slot_end IS NULL THEN
        beginning := greatest(NEW.scheduled_at,NEW.accepted_at);
        NEW.slot_end := greatest(NEW.deadline,beginning)
            + make_interval(secs=>NEW.duration+300);
        -- Stable UUID order avoids inverted locks on simultaneous requests.
        INSERT INTO reservations (order_id,participant,period)
            SELECT NEW.id,party,tstzrange(beginning,NEW.slot_end,'[)')
            FROM unnest(ARRAY[NEW.provider,CASE WHEN NEW.kind='video' THEN NEW.customer END]) AS party
            WHERE party IS NOT NULL ORDER BY party;
    ELSIF NEW.duration > OLD.duration THEN
        NEW.slot_end := OLD.slot_end + make_interval(secs=>NEW.duration-OLD.duration);
        UPDATE reservations SET period=tstzrange(lower(period),NEW.slot_end,'[)')
            WHERE order_id=NEW.id;
    END IF;
    -- Repeated pauses cannot delay another customer's booked start.
    NEW.deadline := least(NEW.deadline, NEW.slot_end);
    RETURN NEW;
END $$;

CREATE TRIGGER reserve_time BEFORE UPDATE OF status,duration,deadline ON orders
    FOR EACH ROW EXECUTE FUNCTION reserve_time();

UPDATE orders SET status=status WHERE status IN ('accepted','live','paused');

DROP INDEX one_active_provider;
DROP INDEX one_active_viewer;

CREATE FUNCTION fits_shift(zone text, opening integer, closing integer, moment timestamptz, seconds integer)
RETURNS boolean LANGUAGE SQL STABLE AS $$
    SELECT (working_at(zone,opening,closing,moment)
        AND working_at(zone,opening,closing,moment+make_interval(secs=>seconds-1)))
        AND NOT EXISTS (
            SELECT FROM generate_series(moment, moment+make_interval(secs=>seconds-1), interval '30 minutes') t
            WHERE NOT working_at(zone,opening,closing,t)
        )
$$;

CREATE FUNCTION free_period(person uuid, moment timestamptz, seconds integer, eta integer)
RETURNS boolean LANGUAGE SQL STABLE AS $$
    SELECT NOT EXISTS (SELECT 1 FROM reservations
        WHERE participant=person AND period && tstzrange(moment,moment+make_interval(secs=>seconds+eta*60+300),'[)'))
$$;

CREATE OR REPLACE VIEW available AS
    SELECT p.*, a.alias, a.robot, a.lang FROM providers p JOIN accounts a ON p.account_id=a.id
    WHERE a.suspended=false AND p.online=true
    AND (a.robot OR p.seen_at>now()-interval '90 seconds')
    AND working_at(p.timezone,p.from_hour,p.to_hour,now())
    AND NOT EXISTS(SELECT 1 FROM reservations r WHERE r.participant=a.id AND r.period @> now());

CREATE FUNCTION clear_ephemeral_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('paused','completed','cancelled','expired') THEN
        UPDATE events SET valid_until=now() WHERE order_id=NEW.id AND valid_until>now();
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER clear_ephemeral_events AFTER UPDATE OF status ON orders
    FOR EACH ROW EXECUTE FUNCTION clear_ephemeral_events();
