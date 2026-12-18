import { medical } from './defs/medical';
import { realestate } from './defs/realestate';
import { ecommerce } from './defs/ecommerce';
import { restaurant } from './defs/restaurant';
import { automotive } from './defs/automotive';
import { learning } from './defs/learning';
import { construction } from './defs/construction';
import { booking } from './defs/booking';
import { fleet } from './defs/fleet';
import { business } from './defs/business';
import type { EntityDef, FieldDef, ProductDef } from './framework';
import { ENTITY_FIELD_LABELS, ENUM_LABELS, FIELD_LABELS } from './labels';
import { withStatusNotifications } from './status-notify';
import { withCustomerPayments } from './customer-payments';
import { withAutomations } from '../automation/engine';

/** Copy Arabic/English names onto every field (and enum values) in place, so a field carries its own label (plan 4.1). Fields already labelled in their definition keep theirs. */
function labelFields(entity: string, fields: Record<string, FieldDef>) {
  for (const [key, f] of Object.entries(fields)) {
    const l = ENTITY_FIELD_LABELS[entity]?.[key] ?? FIELD_LABELS[key];
    if (l) { f.labelAr ??= l[0]; f.labelEn ??= l[1]; }
    if (f.type === 'enum' && f.values) {
      const vl: Record<string, readonly [string, string]> = { ...(f.valueLabels ?? {}) };
      for (const v of f.values) if (!vl[v] && ENUM_LABELS[v]) vl[v] = ENUM_LABELS[v];
      f.valueLabels = vl;
    }
    if (f.type === 'lines' && f.fields) labelFields(entity, f.fields);
  }
}
export function applyLabels(p: ProductDef): ProductDef { for (const e of p.entities as EntityDef[]) labelFields(e.key, e.fields); return p; }

export const PRODUCTS: Record<string, ProductDef> = Object.fromEntries(Object.entries({ medical, realestate, ecommerce, restaurant, automotive, learning, construction, booking, fleet, business }).map(([k, v]) => [k, applyLabels(withAutomations(withCustomerPayments(withStatusNotifications(v))))]));
export const getProduct = (slug: string) => PRODUCTS[slug];
