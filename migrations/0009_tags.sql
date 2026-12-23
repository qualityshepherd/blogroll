-- what posts say they're about, for tag feeds. one row a post a tag
CREATE TABLE IF NOT EXISTS tags (
  tag TEXT NOT NULL,
  domain TEXT NOT NULL,
  post TEXT NOT NULL,
  title TEXT,
  date TEXT NOT NULL,
  UNIQUE(tag, post)
);
CREATE INDEX IF NOT EXISTS tags_by_date ON tags (tag, date DESC);
