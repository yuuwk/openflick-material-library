ALTER TABLE library_drama ADD COLUMN episode_names JSONB NOT NULL DEFAULT '{}'::jsonb;
