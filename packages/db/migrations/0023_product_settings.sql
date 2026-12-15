-- Per-system settings (plan 8.3: dispatch weights; incident deadlines): one JSON object per tenant, validated by the product's own list of settings.
ALTER TABLE `tenants` ADD `product_settings` text DEFAULT '{}' NOT NULL;
