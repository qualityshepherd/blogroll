-- the reader is gone: its stored posts and the two columns it used
DROP INDEX IF EXISTS posts_by_date;
DROP TABLE IF EXISTS posts;
ALTER TABLE blogs DROP COLUMN reader_key;
ALTER TABLE blogs DROP COLUMN overflow;
