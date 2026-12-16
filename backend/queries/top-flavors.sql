-- Most common flavors across every restaurant-day we know of (past and scheduled).
SELECT
    MAX(flavor) AS flavor,
    COUNT(*) AS restaurant_days,
    ROUND(100.0 * COUNT(*) / (SELECT COUNT(*) FROM flavor_days WHERE closed = 0), 1) AS pct,
    COUNT(DISTINCT slug) AS restaurants
FROM flavor_days
WHERE closed = 0
GROUP BY flavor_key
ORDER BY restaurant_days DESC;
