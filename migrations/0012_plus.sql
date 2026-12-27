-- plus: a key on the roll tag, and the blogs listed past the 42. the overflow
-- is only ever read for its owner's reader: it never counts for mentions
ALTER TABLE blogs ADD COLUMN plus_key TEXT;
ALTER TABLE blogs ADD COLUMN overflow TEXT;
-- for plus readers: each blog's newest 4 posts, words and all
CREATE TABLE IF NOT EXISTS posts (
  domain TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  date TEXT NOT NULL,
  content TEXT,
  UNIQUE(domain, url)
);
CREATE INDEX IF NOT EXISTS posts_by_date ON posts (domain, date DESC);
