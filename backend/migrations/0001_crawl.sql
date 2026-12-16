-- Daily crawl of every Culver's restaurant's flavor calendar.
-- Times are ISO-8601 UTC strings; dates are the restaurant's own YYYY-MM-DD.

-- Every restaurant in culvers.com's sitemap. `active` = 0 once it drops out.
CREATE TABLE restaurants (
    slug                 TEXT PRIMARY KEY,
    name                 TEXT,
    full_name            TEXT,
    street               TEXT,
    city                 TEXT,
    state                TEXT,
    zip                  TEXT,
    country              TEXT,
    lat                  REAL,
    lon                  REAL,
    utc_offset           INTEGER,
    active               INTEGER NOT NULL DEFAULT 1,
    first_listed_at      TEXT NOT NULL,
    last_listed_at       TEXT NOT NULL,
    last_crawled_at      TEXT,
    last_status          TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX restaurants_crawl_order ON restaurants (active, last_crawled_at);

-- The latest known flavor for each restaurant and date. Once a date has passed,
-- its row is what was served (as far as Culver's site said).
CREATE TABLE flavor_days (
    slug          TEXT NOT NULL,
    date          TEXT NOT NULL,
    closed        INTEGER NOT NULL DEFAULT 0,
    flavor        TEXT,
    flavor_key    TEXT,           -- core flavorKey(): loose match across spellings
    note          TEXT,           -- holiday closure message
    first_seen_at TEXT NOT NULL,  -- when this date first appeared in the forecast
    updated_at    TEXT NOT NULL,  -- when the flavor last changed
    PRIMARY KEY (slug, date)
);
CREATE INDEX flavor_days_date ON flavor_days (date);
CREATE INDEX flavor_days_flavor ON flavor_days (flavor_key, date);

-- Every time a forecast changed after we first saw it.
CREATE TABLE forecast_changes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    slug        TEXT NOT NULL,
    date        TEXT NOT NULL,
    old_closed  INTEGER NOT NULL,
    old_flavor  TEXT,
    new_closed  INTEGER NOT NULL,
    new_flavor  TEXT,
    detected_at TEXT NOT NULL
);
CREATE INDEX forecast_changes_date ON forecast_changes (date);
CREATE INDEX forecast_changes_slug ON forecast_changes (slug, date);

-- Flavor catalog: names, descriptions and images as Culver's lists them.
CREATE TABLE flavors (
    flavor_key    TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    slug          TEXT,
    description   TEXT,
    image         TEXT,
    first_seen_at TEXT NOT NULL
);
