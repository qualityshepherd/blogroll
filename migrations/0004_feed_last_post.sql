-- when a blog last published, so a year of silence shows on the check page
-- without fetching the feed again
ALTER TABLE blogs ADD COLUMN feed_last_post TEXT;
