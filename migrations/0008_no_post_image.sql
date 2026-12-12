-- a roll shows people: the feed's own image, never a post's
ALTER TABLE blogs DROP COLUMN post_image;
