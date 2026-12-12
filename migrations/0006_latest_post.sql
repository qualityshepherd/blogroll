-- for the live roll: what a feed calls itself, and its newest post. kept
-- when a read fails, so a broken feed still shows what it last said
ALTER TABLE blogs ADD COLUMN feed_title TEXT;
ALTER TABLE blogs ADD COLUMN post_title TEXT;
ALTER TABLE blogs ADD COLUMN post_url TEXT;
ALTER TABLE blogs ADD COLUMN post_date TEXT;
