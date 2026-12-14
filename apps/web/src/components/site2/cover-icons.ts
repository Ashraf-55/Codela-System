export { ICONS } from '@codela/design';
import { SITE_VISUALS } from '@codela/shared';
/** the product's own icon, used by the default cover */
export const SITE_VISUALS_ICON: Record<string, string> = Object.fromEntries(Object.entries(SITE_VISUALS).map(([k, v]) => [k, v.cover]));
