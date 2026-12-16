-- Today's flavors across the chain (US Central date), most common first.
SELECT MAX(flavor) AS flavor, COUNT(*) AS restaurants
FROM flavor_days
WHERE date = date('now', '-6 hours') AND closed = 0
GROUP BY flavor_key
ORDER BY restaurants DESC;
