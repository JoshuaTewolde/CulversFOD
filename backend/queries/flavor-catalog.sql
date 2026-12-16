-- Every flavor seen, newest first (new flavors and limited runs show up at the top).
SELECT name, substr(first_seen_at, 1, 10) AS first_seen,
       (SELECT COUNT(*) FROM flavor_days d WHERE d.flavor_key = f.flavor_key) AS restaurant_days,
       description
FROM flavors f
ORDER BY first_seen_at DESC, name;
