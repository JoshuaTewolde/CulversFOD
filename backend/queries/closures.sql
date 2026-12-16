-- Upcoming closures (holidays and other closed days) across the chain.
SELECT f.date, COUNT(*) AS restaurants_closed, MAX(f.note) AS example_note
FROM flavor_days f
WHERE f.closed = 1 AND f.date >= date('now', '-6 hours')
GROUP BY f.date
ORDER BY f.date;
