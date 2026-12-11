-- the feed found from a roll's home page link, and the link it was found
-- from: one fetch per read instead of two
ALTER TABLE blogs ADD COLUMN feed_url TEXT;
ALTER TABLE blogs ADD COLUMN feed_from TEXT;
