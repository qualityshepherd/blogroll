-- where the tag sat in the post's own list: the writer's order is signal
ALTER TABLE tags ADD COLUMN pos INTEGER NOT NULL DEFAULT 0;
