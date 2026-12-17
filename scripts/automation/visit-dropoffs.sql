-- Bind $1 to the report date (YYYY-MM-DD Eastern), $2 to the observation
-- cutoff (timestamptz). Only visits beginning on the report date are counted.
-- Keys, raw paths, labels, search terms and account records never leave SQL.
WITH bounds AS (
  SELECT $1::date::timestamp AT TIME ZONE 'America/New_York' AS midnight,
         ($1::date + 1)::timestamp AT TIME ZONE 'America/New_York' AS tomorrow,
         LEAST(now(), $2::timestamptz) AS cutoff
), events AS (
  SELECT metadata->>'visitKey' AS visit, (metadata->>'visitOrder')::integer AS seq,
         "createdAt" AT TIME ZONE 'UTC' AS observed,
         metadata->>'discoverySource' AS source, metadata->>'mode' AS mode,
         CASE
           WHEN name = 'search_step' THEN metadata->>'step'
           WHEN name = 'page_viewed' THEN CASE
             WHEN page IN ('/', '/search', '/dashboard', '/golf-simulators') THEN page
             WHEN page LIKE '/locations/%' THEN 'location page'
             ELSE 'other page' END
           WHEN name = 'course_discovery_completed' AND metadata->>'resultCount' = '0' THEN 'no results'
           WHEN name = 'course_discovery_completed' THEN 'results'
           ELSE name
         END AS step
  FROM "WebsiteEvent" CROSS JOIN bounds
  WHERE "trafficClass" = 'PUBLIC' AND metadata ? 'visitKey'
    AND "createdAt" >= (midnight - interval '4 hours') AT TIME ZONE 'UTC'
    AND "createdAt" < cutoff AT TIME ZONE 'UTC'
), visits AS (
  SELECT visit, min(observed) AS started, max(observed) AS last_seen,
         (array_agg(source ORDER BY seq, observed))[1] AS source,
         array_agg(DISTINCT mode) FILTER (WHERE mode IS NOT NULL) AS modes,
         array_agg(step ORDER BY seq, observed) AS steps,
         min(seq) > 1 OR count(DISTINCT seq) <> max(seq) AS incomplete
  FROM events GROUP BY visit
)
SELECT source, modes, steps, incomplete,
       last_seen AT TIME ZONE 'America/New_York' AS last_event_et,
       CASE WHEN 'search_submitted' = ANY(steps) THEN 'save observed'
            WHEN last_seen > cutoff - interval '30 minutes' THEN 'recent'
            WHEN incomplete THEN 'partial'
            ELSE 'likely drop-off' END AS outcome,
       steps[cardinality(steps)] AS last_step
FROM visits CROSS JOIN bounds
WHERE started >= midnight AND started < tomorrow
ORDER BY started;
