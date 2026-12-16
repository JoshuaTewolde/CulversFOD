-- Least common flavors, and where they're showing up.
SELECT MAX(f.flavor) AS flavor, COUNT(*) AS restaurant_days,
       COUNT(DISTINCT f.slug) AS restaurants,
       GROUP_CONCAT(DISTINCT r.state) AS states,
       MIN(f.date) AS first_date, MAX(f.date) AS last_date
FROM flavor_days f JOIN restaurants r USING (slug)
WHERE f.closed = 0
GROUP BY f.flavor_key
ORDER BY restaurant_days ASC
LIMIT 15;
