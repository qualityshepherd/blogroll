-- pubs: feeds a roll marks #pub. publications, not blogs: one row a feed
-- address, holding what it puts first (its top story), not its newest
CREATE TABLE IF NOT EXISTS pubs (
  url TEXT PRIMARY KEY,
  title TEXT,
  home TEXT,
  image TEXT,
  post_title TEXT,
  post_url TEXT,
  post_date TEXT,
  error TEXT,
  checked INTEGER
);
