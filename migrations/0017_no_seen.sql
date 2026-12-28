-- seen held post pages already read for excerpt-only feeds. that's gone:
-- only what a feed carries counts now, so nothing reads it
ALTER TABLE blogs DROP COLUMN seen;
