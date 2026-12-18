ALTER TABLE library_drama ADD COLUMN episode_count INTEGER
  CHECK (episode_count BETWEEN 1 AND 500);
