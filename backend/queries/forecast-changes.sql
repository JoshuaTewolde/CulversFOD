-- How often scheduled flavors change after first being published, and how far ahead.
SELECT
    COUNT(*) AS changes,
    COUNT(DISTINCT slug) AS restaurants,
    ROUND(AVG(julianday(date) - julianday(detected_at)), 1) AS avg_days_ahead,
    SUM(new_closed = 1 AND old_closed = 0) AS became_closures,
    SUM(new_closed = 0 AND old_closed = 1) AS reopened
FROM forecast_changes;

-- The 25 most recent changes.
SELECT substr(c.detected_at, 1, 16) AS detected, c.date, r.city || ', ' || r.state AS restaurant,
       IFNULL(c.old_flavor, 'CLOSED') AS was, IFNULL(c.new_flavor, 'CLOSED') AS now_is
FROM forecast_changes c JOIN restaurants r USING (slug)
ORDER BY c.detected_at DESC
LIMIT 25;
