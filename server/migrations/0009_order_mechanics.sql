ALTER TABLE orders
    ADD COLUMN control_version bigint NOT NULL DEFAULT 0,
    ADD COLUMN paused_by uuid REFERENCES accounts,
    ADD COLUMN quoted_eta integer CHECK (quoted_eta BETWEEN 1 AND 10),
    ADD COLUMN taken_over boolean NOT NULL DEFAULT false,
    ADD COLUMN personal_extra bigint NOT NULL DEFAULT 0 CHECK (personal_extra BETWEEN 0 AND amount),
    ADD COLUMN demo_scene smallint NOT NULL DEFAULT 0 CHECK (demo_scene BETWEEN 0 AND 2);

-- Keep existing pauses under the control of the participant who requested them.
UPDATE orders o SET paused_by=(
    SELECT e.actor FROM events e WHERE e.order_id=o.id AND e.code='paused' AND e.category='status'
    ORDER BY e.seq DESC LIMIT 1
) WHERE o.status='paused';

UPDATE orders o SET quoted_eta=p.eta FROM providers p
 WHERE o.provider=p.account_id AND o.status IN ('pending','accepted','live','paused');

-- Availability includes the connection window and the viewer's minute to start video.
CREATE FUNCTION fits_booking(zone text, opening integer, closing integer, moment timestamptz,
                              seconds integer, eta integer, video boolean)
RETURNS boolean LANGUAGE SQL STABLE AS $$
    SELECT fits_shift(zone, opening, closing, moment, seconds + eta * 60 + CASE WHEN video THEN 60 ELSE 0 END)
$$;

-- Use the same options for display and confirmation. The exclusion constraint
-- on reservations remains the final check when two people book concurrently.
CREATE FUNCTION extension_minutes(booking uuid)
RETURNS integer[] LANGUAGE SQL STABLE AS $$
    SELECT ARRAY(
        SELECT m FROM orders o JOIN providers p ON p.account_id=o.provider
        CROSS JOIN unnest(ARRAY[15,30,60]) m
        WHERE o.id=booking AND o.status='live' AND o.deadline>now()
          AND o.duration+m*60<=p.max_minutes*60
          AND fits_shift(p.timezone,p.from_hour,p.to_hour,now(),
                         ceil(extract(epoch FROM o.deadline-now()))::integer + m*60)
          AND NOT EXISTS (
              SELECT FROM reservations own JOIN reservations other USING(participant)
              WHERE own.order_id=booking AND other.order_id<>booking
                AND other.period && tstzrange(upper(own.period),upper(own.period)+make_interval(mins=>m),'[)')
          ) ORDER BY m
    )
$$;

-- Keep historical feedback for moderation without scoring orders that never started.
CREATE OR REPLACE VIEW scores AS
 WITH visible AS (
    SELECT r.*, r.target=o.provider AS as_provider
      FROM reviews r JOIN orders o ON o.id=r.order_id
     WHERE o.started_at IS NOT NULL AND (EXISTS (SELECT 1 FROM reviews x WHERE x.order_id=r.order_id AND x.author=r.target)
        OR r.created_at < now() - INTERVAL '24 hours')
 ), stats AS (
    SELECT target, as_provider, count(*) AS reviews,
       avg((service+coalesce(picture,0)+coalesce(connection,0))::numeric
         /(1+(picture IS NOT NULL)::int+(connection IS NOT NULL)::int)) AS stars,
       round(avg(service),2)::float8 AS service,
       round(avg(picture),2)::float8 AS picture,
       round(avg(connection),2)::float8 AS connection
      FROM visible GROUP BY target,as_provider
 ), strikes AS (
    SELECT account_id,as_provider,count(*) AS faults,
       count(*) FILTER (WHERE reason='no_show') AS no_shows,
       count(*) FILTER (WHERE reason='complaint') AS complaints
      FROM penalties GROUP BY account_id,as_provider
 )
 SELECT a.id,roles.as_provider,
    round(greatest(1,coalesce(s.stars,5.0)-least(4,coalesce(p.faults,0)*0.20)),2)::float8 AS rating,
    coalesce(s.reviews,0) AS reviews, coalesce(p.faults,0) AS faults,
    s.service,s.connection,s.picture,
    coalesce(p.no_shows,0) AS no_shows,coalesce(p.complaints,0) AS complaints
 FROM accounts a CROSS JOIN (VALUES(true),(false)) AS roles(as_provider)
 LEFT JOIN stats s ON s.target=a.id AND s.as_provider=roles.as_provider
 LEFT JOIN strikes p ON p.account_id=a.id AND p.as_provider=roles.as_provider;
