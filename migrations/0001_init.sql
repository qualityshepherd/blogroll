-- a post on one blog linking a page on another, checked against the real post.
-- rows are never deleted: who shows up is decided at read time by the
-- target's current circle, so dropping a friend hides them, re-adding brings
-- them back. no post bodies, just enough to link to it.
CREATE TABLE IF NOT EXISTS mentions (
  id INTEGER PRIMARY KEY,
  from_domain TEXT NOT NULL,
  from_post TEXT NOT NULL,
  from_title TEXT,
  from_date TEXT,
  to_domain TEXT NOT NULL,
  to_url TEXT NOT NULL,
  found_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(from_post, to_url)
);
CREATE INDEX IF NOT EXISTS mentions_to_domain ON mentions(to_domain);

-- every blog we know about, and when each of its two jobs is next due.
-- this table is the work queue. registered = someone asked for its mentions.
-- roll_link null = not on blogroll. times are epoch ms.
CREATE TABLE IF NOT EXISTS blogs (
  domain TEXT PRIMARY KEY,
  home TEXT NOT NULL,
  registered INTEGER NOT NULL DEFAULT 0,
  roll_link TEXT,
  roll TEXT,
  roll_error TEXT,
  roll_checked INTEGER,
  roll_due INTEGER NOT NULL DEFAULT 0,
  feed_error TEXT,
  feed_checked INTEGER,
  feed_due INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL
);

-- small things the cron remembers between runs, like when it last texted
CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT
);
