-- tag pages walk the rolls; this finds the few blogs with one without reading them all
CREATE INDEX IF NOT EXISTS blogs_with_rolls ON blogs (domain) WHERE roll_link IS NOT NULL;
