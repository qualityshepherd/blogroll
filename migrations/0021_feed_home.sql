-- where a feed says its blog lives (rss <link>), when that's on the blog's own
-- site: a blog in /blog/ links there, not to the domain's root
ALTER TABLE blogs ADD COLUMN feed_home TEXT;
