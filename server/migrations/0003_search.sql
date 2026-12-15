CREATE FUNCTION working_at(zone text,opening integer,closing integer,moment timestamptz)
RETURNS boolean LANGUAGE SQL STABLE AS $$
 SELECT CASE
 WHEN opening=closing THEN true
 WHEN opening<closing THEN hour>=opening AND hour<closing
 ELSE hour>=opening OR hour<closing END
 FROM (SELECT extract(hour FROM moment AT TIME ZONE zone) AS hour) AS t
$$;

CREATE VIEW available AS
 SELECT p.*, a.alias, a.robot, a.lang FROM providers p JOIN accounts a ON p.account_id=a.id
 WHERE a.suspended=false AND p.online=true
 AND (a.robot OR p.seen_at>now()-interval '90 seconds')
 AND working_at(p.timezone,p.from_hour,p.to_hour,now())
 AND NOT EXISTS(SELECT 1 FROM orders o WHERE (o.provider=a.id OR (o.kind='video' AND o.customer=a.id)) AND o.status IN ('accepted','live','paused'));

CREATE TABLE fx (asset text PRIMARY KEY,usd numeric(16,8) NOT NULL CHECK(usd>0),updated_at timestamptz NOT NULL DEFAULT now());

-- ILOSTAT, both sexes, current USD. Monthly figures are converted using a 40 h week.
INSERT INTO rates(iso,hourly_usd,period,source,updated_at) VALUES
 ('FR',18.646,'2025','ILOSTAT EAR_EHRA_SEX_CUR_NB_A','2026-12-14'),
 ('GB',28.530,'2025','ILOSTAT EAR_EHRA_SEX_CUR_NB_A','2026-12-14'),
 ('IT',12.091,'2020','ILOSTAT EAR_EHRA_SEX_CUR_NB_A','2026-12-14'),
 ('TH',2.861,'2025','ILOSTAT EAR_EHRA_SEX_CUR_NB_A','2026-12-14'),
 ('TR',6.106,'2025','ILOSTAT EAR_EHRA_SEX_CUR_NB_A','2026-12-14'),
 ('US',43.487,'2025','ILOSTAT EAR_EHRA_SEX_CUR_NB_A','2026-12-14'),
 ('JP',2800.801*12/2080,'2021','ILOSTAT EAR_EMTA_SEX_CUR_NB_A','2026-12-14');
