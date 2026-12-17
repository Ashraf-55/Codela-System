-- Audit H-2: the advanced-reports add-on is sold, but which reports it unlocks is not decided yet. Pause its sale (active = 0) until it is.
-- Nothing is deleted: a business that already holds it keeps it (its grant comes from tenant_add_ons, not from this flag); an admin can re-enable it.
UPDATE `add_ons` SET `active` = 0 WHERE `key` = 'advanced_reports';
