-- What the SQLite migrations add by hand (outside schema.ts), on PostgreSQL. CODELA 2.0 stage 3.
-- JSON columns are `json` (kept exactly as written, so API answers keep SQLite's key order); keys are read with ->> and ->.

-- A JSON value as SQLite's json_extract returns it: booleans are 1 / 0, JSON null is SQL NULL (as jsonb, so it can be compared,
-- grouped and sorted). Used for values that are selected, grouped or sorted (json.ts in @codela/db).
CREATE FUNCTION codela_val(v json) RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE json_typeof(v) WHEN 'boolean' THEN to_jsonb((v #>> '{}')::boolean::int) WHEN 'null' THEN NULL ELSE v::jsonb END
$$;--> statement-breakpoint
-- A JSON value in arithmetic, as SQLite uses it: numbers, booleans as 1 / 0, text that starts with a number as that number, other
-- text as 0; missing or null is NULL.
CREATE FUNCTION codela_num(v json) RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE json_typeof(v)
    WHEN 'number' THEN (v #>> '{}')::numeric
    WHEN 'boolean' THEN (v #>> '{}')::boolean::int
    WHEN 'string' THEN coalesce(substring(v #>> '{}' from '^\s*([+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?)')::numeric, 0)
    ELSE NULL END
$$;--> statement-breakpoint

-- Search (SQLite: FTS5 with the trigram tokenizer over search_index.keywords = substring match): pg_trgm makes ILIKE '%…%' fast.
-- This indexes a text column of the search index, not the records' JSON.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX search_index_keywords_trgm ON search_index USING gin (keywords gin_trgm_ops);--> statement-breakpoint

-- Summaries in `rollups` are dropped whenever a record of that entity changes (SQLite migration 0021), so a hit is always current.
CREATE FUNCTION rollups_invalidate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM rollups WHERE tenant_id = OLD.tenant_id AND entity_type = OLD.entity_type;
  ELSE
    DELETE FROM rollups WHERE tenant_id = NEW.tenant_id AND entity_type = NEW.entity_type;
  END IF;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER rollups_invalidate_ai AFTER INSERT ON records FOR EACH ROW EXECUTE FUNCTION rollups_invalidate();--> statement-breakpoint
CREATE TRIGGER rollups_invalidate_au AFTER UPDATE ON records FOR EACH ROW EXECUTE FUNCTION rollups_invalidate();--> statement-breakpoint
CREATE TRIGGER rollups_invalidate_ad AFTER DELETE ON records FOR EACH ROW EXECUTE FUNCTION rollups_invalidate();
