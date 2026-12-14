CREATE VIRTUAL TABLE `search_fts` USING fts5(tenant_id, entity_type, keywords, content='search_index', content_rowid='rowid', tokenize='trigram');--> statement-breakpoint
CREATE TRIGGER `search_fts_ai` AFTER INSERT ON `search_index` BEGIN
  INSERT INTO search_fts(rowid, tenant_id, entity_type, keywords) VALUES (new.rowid, new.tenant_id, new.entity_type, new.keywords);
END;--> statement-breakpoint
CREATE TRIGGER `search_fts_ad` AFTER DELETE ON `search_index` BEGIN
  INSERT INTO search_fts(search_fts, rowid, tenant_id, entity_type, keywords) VALUES ('delete', old.rowid, old.tenant_id, old.entity_type, old.keywords);
END;--> statement-breakpoint
CREATE TRIGGER `search_fts_au` AFTER UPDATE ON `search_index` BEGIN
  INSERT INTO search_fts(search_fts, rowid, tenant_id, entity_type, keywords) VALUES ('delete', old.rowid, old.tenant_id, old.entity_type, old.keywords);
  INSERT INTO search_fts(rowid, tenant_id, entity_type, keywords) VALUES (new.rowid, new.tenant_id, new.entity_type, new.keywords);
END;--> statement-breakpoint
INSERT INTO search_fts(search_fts) VALUES ('rebuild');--> statement-breakpoint
CREATE TABLE `rollups` (
	`tenant_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`computed_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY (`tenant_id`, `entity_type`, `key`)
);--> statement-breakpoint
CREATE TRIGGER `rollups_invalidate_ai` AFTER INSERT ON `records` BEGIN
  DELETE FROM rollups WHERE tenant_id = new.tenant_id AND entity_type = new.entity_type;
END;--> statement-breakpoint
CREATE TRIGGER `rollups_invalidate_au` AFTER UPDATE ON `records` BEGIN
  DELETE FROM rollups WHERE tenant_id = new.tenant_id AND entity_type = new.entity_type;
END;--> statement-breakpoint
CREATE TRIGGER `rollups_invalidate_ad` AFTER DELETE ON `records` BEGIN
  DELETE FROM rollups WHERE tenant_id = old.tenant_id AND entity_type = old.entity_type;
END;
