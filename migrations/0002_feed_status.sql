-- what the cron saw last time it read a blog's feed: ok, truncated, empty or
-- error. the check page reuses it instead of fetching every feed again
ALTER TABLE blogs ADD COLUMN feed_status TEXT;
