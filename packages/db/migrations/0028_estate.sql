-- Estate (plan 7.5): one inventory, own leads. Nothing is deleted; real estate businesses only.
-- 1) Units become properties in their project (same id, code and data): links from viewings, deals, maintenance and files keep pointing at them.
UPDATE `search_index` SET `entity_type` = 'property', `permission_key` = 'properties.read' WHERE `entity_type` = 'unit' AND `tenant_id` IN (SELECT `id` FROM `tenants` WHERE `product_slug` = 'realestate');--> statement-breakpoint
UPDATE `files` SET `entity_type` = 'property' WHERE `entity_type` = 'unit' AND `tenant_id` IN (SELECT `id` FROM `tenants` WHERE `product_slug` = 'realestate');--> statement-breakpoint
UPDATE `records` SET `entity_type` = 'property', `data` = json_set(`data`, '$.purpose', 'sale', '$.inProject', json('true'),
  '$.title', coalesce(json_extract(`data`, '$.title'), (SELECT json_extract(p.`data`, '$.name') FROM `records` p WHERE p.`id` = json_extract(`records`.`data`, '$.projectId')) || ' — ' || json_extract(`data`, '$.unitNumber')),
  '$.locationId', coalesce(json_extract(`data`, '$.locationId'), (SELECT json_extract(p.`data`, '$.locationId') FROM `records` p WHERE p.`id` = json_extract(`records`.`data`, '$.projectId'))),
  '$.price', coalesce(json_extract(`data`, '$.price'), 0))
  WHERE `entity_type` = 'unit' AND `tenant_id` IN (SELECT `id` FROM `tenants` WHERE `product_slug` = 'realestate');--> statement-breakpoint
UPDATE `records` SET `data` = json_remove(json_set(`data`, '$.propertyId', json_extract(`data`, '$.unitId')), '$.unitId')
  WHERE `entity_type` IN ('viewing', 'saleDeal', 'maintenanceRequest') AND json_extract(`data`, '$.unitId') IS NOT NULL AND json_extract(`data`, '$.propertyId') IS NULL AND `tenant_id` IN (SELECT `id` FROM `tenants` WHERE `product_slug` = 'realestate');--> statement-breakpoint
-- Resale properties and project units are told apart by the project.
UPDATE `records` SET `data` = json_set(`data`, '$.inProject', json(CASE WHEN json_extract(`data`, '$.projectId') IS NULL THEN 'false' ELSE 'true' END))
  WHERE `entity_type` = 'property' AND json_extract(`data`, '$.inProject') IS NULL AND `tenant_id` IN (SELECT `id` FROM `tenants` WHERE `product_slug` = 'realestate');--> statement-breakpoint
-- 2) Follow-ups belong to whoever works the lead, so a salesperson sees their own.
UPDATE `records` SET `data` = json_set(`data`, '$.brokerId', (SELECT json_extract(l.`data`, '$.brokerId') FROM `records` l WHERE l.`id` = json_extract(`records`.`data`, '$.leadId')))
  WHERE `entity_type` = 'followUp' AND json_extract(`data`, '$.brokerId') IS NULL AND `tenant_id` IN (SELECT `id` FROM `tenants` WHERE `product_slug` = 'realestate');
