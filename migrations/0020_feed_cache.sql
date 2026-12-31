-- how to ask a feed "changed?" next time: its address, the etag and
-- last-modified it sent, whose circles it served and when it was last read
-- whole. json. a 304 skips the download, the parse and the tag upkeep
ALTER TABLE blogs ADD COLUMN feed_cache TEXT;
