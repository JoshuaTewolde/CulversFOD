-- Flavor alert subscribers. A row is deleted outright on unsubscribe.
CREATE TABLE IF NOT EXISTS subscribers (
    id                TEXT PRIMARY KEY,           -- random, used in links instead of the email
    email             TEXT NOT NULL UNIQUE,
    status            TEXT NOT NULL DEFAULT 'pending',  -- 'pending' until the first confirm, then 'active'
    locations         TEXT,                       -- JSON [{slug, name}], live preferences
    flavors           TEXT,                       -- JSON ["Turtle", ...], live preferences
    pending_locations TEXT,                       -- preferences waiting for email confirmation
    pending_flavors   TEXT,
    pending_nonce     TEXT,                       -- ties a confirm link to one request
    confirm_sent_at   INTEGER,                    -- ms epoch, for the resend cooldown
    created_at        INTEGER NOT NULL,
    confirmed_at      INTEGER
);
CREATE INDEX IF NOT EXISTS subscribers_status ON subscribers(status);

-- Cached flavor calendar per restaurant, refreshed once a day.
CREATE TABLE IF NOT EXISTS calendars (
    slug       TEXT PRIMARY KEY,
    fetched_on TEXT NOT NULL,                     -- YYYY-MM-DD (America/Chicago)
    data       TEXT NOT NULL,                     -- JSON [{date, name}]
    error      TEXT
);

-- Each flavor date is alerted at most once per subscriber.
CREATE TABLE IF NOT EXISTS alerts_sent (
    subscriber_id TEXT NOT NULL,
    slug          TEXT NOT NULL,
    date          TEXT NOT NULL,                  -- flavor date
    flavor_key    TEXT NOT NULL,
    sent_on       TEXT NOT NULL,                  -- date the email went out
    PRIMARY KEY (subscriber_id, slug, date, flavor_key)
);
CREATE INDEX IF NOT EXISTS alerts_sent_date ON alerts_sent(date);

-- Emails sent per day, to stay under the email provider's daily limit.
CREATE TABLE IF NOT EXISTS send_log (
    day   TEXT PRIMARY KEY,
    count INTEGER NOT NULL
);
