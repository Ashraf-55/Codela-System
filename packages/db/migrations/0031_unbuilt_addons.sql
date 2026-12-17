-- Audit H-1: these add-ons are listed for sale, but no code implements what they grant (aiAssistant, kitchenDisplayPro, labIntegration).
-- Stop offering them (active = 0). Nothing is deleted: the catalogue rows and any business's existing add-on history stay; an admin can re-enable one once the feature exists.
UPDATE `add_ons` SET `active` = 0 WHERE `key` IN ('ai_assistant', 'kitchen_display_pro', 'lab_integration');
