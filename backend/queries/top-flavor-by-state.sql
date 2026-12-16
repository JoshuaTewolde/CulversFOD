-- Each state's most common flavor (ties: all shown).
WITH counts AS (
    SELECT r.state, MAX(f.flavor) AS flavor, COUNT(*) AS days
    FROM flavor_days f JOIN restaurants r USING (slug)
    WHERE f.closed = 0 AND r.state IS NOT NULL
    GROUP BY r.state, f.flavor_key
), ranked AS (
    SELECT *, RANK() OVER (PARTITION BY state ORDER BY days DESC) AS rnk,
           SUM(days) OVER (PARTITION BY state) AS state_days
    FROM counts
)
SELECT state, flavor, days, ROUND(100.0 * days / state_days, 1) AS pct
FROM ranked WHERE rnk = 1
ORDER BY state;
