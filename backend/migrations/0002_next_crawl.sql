-- When each restaurant is next due: about a day after a good crawl, sooner
-- (1h, 2h, 4h ... up to a day) after a failure.
ALTER TABLE restaurants ADD COLUMN next_crawl_at TEXT;
UPDATE restaurants SET next_crawl_at = strftime('%Y-%m-%dT%H:%M:%fZ', last_crawled_at, '+20 hours')
    WHERE last_crawled_at IS NOT NULL;
DROP INDEX restaurants_crawl_order;
CREATE INDEX restaurants_crawl_order ON restaurants (active, next_crawl_at);
