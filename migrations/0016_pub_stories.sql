-- a pub's stories as its feed orders them, for its page on blogroll: its
-- top 20, each a title, the article's address and a date, as json
ALTER TABLE pubs ADD COLUMN stories TEXT;
