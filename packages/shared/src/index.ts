// Browser code imports '@codela/shared/src/money' and '@codela/shared/src/locales' directly: this index also carries the site
// templates and defaults, which would otherwise land in every page's script (page-weight budget, e2e/scripts/site-size.mjs).
export * from './locales';
export * from './money';
export * from './permissions';
export * from './subscription';
export * from './sentry';
export * from './site-defaults';
export * from './site-templates';
