-- the http code behind each feed read, so the check page can show it without
-- fetching again. seen: post urls already read from their pages, for feeds
-- that only carry excerpts, so each post page is fetched once
ALTER TABLE blogs ADD COLUMN feed_code INTEGER;
ALTER TABLE blogs ADD COLUMN seen TEXT;
