-- every feed read clears each post's dropped tags, by post. with only the
-- (tag, ...) indexes, each clear read the whole table: billions of rows a day
CREATE INDEX IF NOT EXISTS tags_by_post ON tags (post);
