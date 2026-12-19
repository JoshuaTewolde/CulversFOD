-- live (cheap, and needs fresh data)
-- Crawl coverage and failures.
SELECT
    COUNT(*) AS active_restaurants,
    SUM(last_crawled_at IS NOT NULL) AS ever_crawled,
    SUM(last_crawled_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')) AS crawled_last_24h,
    SUM(last_status = 'ok') AS ok,
    SUM(last_status = 'not_found') AS not_found,
    SUM(last_status LIKE 'wrong_restaurant%') AS wrong_restaurant,
    SUM(last_status LIKE 'error%') AS errors,
    (SELECT COUNT(*) FROM flavor_days) AS flavor_days,
    (SELECT COUNT(*) FROM flavors) AS flavors
FROM restaurants WHERE active = 1;

-- Restaurants currently failing.
SELECT slug, last_status, consecutive_failures, substr(next_crawl_at, 1, 16) AS retry_at
FROM restaurants
WHERE active = 1 AND last_status IS NOT NULL AND last_status != 'ok'
ORDER BY consecutive_failures DESC, slug;
