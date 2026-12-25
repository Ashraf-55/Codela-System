/**
 * Where "add a record" goes. A record type with its own guided screen is added there, from every entry (the list's
 * add button, «+ إضافة», the dashboard): one way to add it, not two. Every other type uses the generic form.
 */
export const GUIDED_NEW: Record<string, string> = { property: '/app/property-new' };
export const newRecordHref = (entity: string) => GUIDED_NEW[entity] ?? `/app/e/${entity}/new`;
