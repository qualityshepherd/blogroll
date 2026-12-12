-- the live roll's picture: the newest post's image, and the feed's own
ALTER TABLE blogs ADD COLUMN post_image TEXT;
ALTER TABLE blogs ADD COLUMN feed_image TEXT;
