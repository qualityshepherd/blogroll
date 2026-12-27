-- plus became reader after 0012 had already run
ALTER TABLE blogs RENAME COLUMN plus_key TO reader_key;
