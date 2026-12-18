ALTER TABLE library_entity ALTER COLUMN applicable_episodes DROP NOT NULL;

CREATE FUNCTION limit_library_episodes(episodes text, maximum integer)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN maximum IS NULL OR episodes = '-1' THEN episodes
    ELSE (
      SELECT string_agg(episode, ',' ORDER BY position)
      FROM unnest(string_to_array(episodes, ',')) WITH ORDINALITY AS item(episode, position)
      WHERE CASE WHEN episode ~ '^[1-9][0-9]{0,5}$' THEN episode::integer <= maximum ELSE false END
    )
  END
$$;

CREATE FUNCTION enforce_library_item_episode_count()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE maximum integer;
BEGIN
  SELECT episode_count INTO maximum FROM library_drama WHERE id = NEW.drama_id;
  NEW.applicable_episodes := limit_library_episodes(NEW.applicable_episodes, maximum);
  RETURN NEW;
END
$$;

CREATE TRIGGER enforce_library_material_episode_count
BEFORE INSERT OR UPDATE OF applicable_episodes ON library_material
FOR EACH ROW EXECUTE FUNCTION enforce_library_item_episode_count();

CREATE TRIGGER enforce_library_entity_episode_count
BEFORE INSERT OR UPDATE OF applicable_episodes ON library_entity
FOR EACH ROW EXECUTE FUNCTION enforce_library_item_episode_count();

CREATE FUNCTION cleanup_library_project_episodes()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE library_material SET
    applicable_episodes = limit_library_episodes(applicable_episodes, NEW.episode_count)
    WHERE drama_id = NEW.id
      AND applicable_episodes IS DISTINCT FROM limit_library_episodes(applicable_episodes, NEW.episode_count);
  UPDATE library_entity SET
    applicable_episodes = limit_library_episodes(applicable_episodes, NEW.episode_count)
    WHERE drama_id = NEW.id
      AND applicable_episodes IS DISTINCT FROM limit_library_episodes(applicable_episodes, NEW.episode_count);
  RETURN NEW;
END
$$;

CREATE TRIGGER cleanup_library_project_episodes
AFTER UPDATE OF episode_count ON library_drama FOR EACH ROW
WHEN (NEW.episode_count IS NOT NULL AND (OLD.episode_count IS NULL OR NEW.episode_count < OLD.episode_count))
EXECUTE FUNCTION cleanup_library_project_episodes();
