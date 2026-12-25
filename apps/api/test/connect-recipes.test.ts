import { describe, expect, it } from 'vitest';
import { recipesFor } from '../src/connect/recipes';

describe('connect: ready-made recipes', () => {
  it('lists only the events a business really has, and drops a recipe with none', () => {
    const catalog = [
      { entity: 'invoice', events: ['invoice.created', 'invoice.updated', 'invoice.deleted', 'invoice.status_changed'] },
      { entity: 'customer', events: ['customer.created', 'customer.updated', 'customer.deleted'] },
    ];
    const r = recipesFor(catalog);
    expect(r.map((x) => x.id)).toEqual(['accounting', 'crm']);
    expect(r[0]!.events).toEqual(['invoice.created', 'invoice.updated', 'invoice.status_changed']);
    expect(r[1]!.events).toEqual(['customer.created', 'customer.updated']);
    expect(recipesFor([])).toEqual([]);
  });
});
