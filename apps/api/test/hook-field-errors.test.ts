import { describe, it, expect, beforeEach } from 'vitest';
import { setup, tenantClient } from './_helpers';

// A rule checked by a record's own hook names the field it is about, so the form highlights that field (like the built-in
// "required" check) instead of saying "fix the highlighted fields" with nothing highlighted. Property: area and type.
let env: ReturnType<typeof setup>;
beforeEach(() => { env = setup(); });

describe('hook validation errors name their field', () => {
  it('a property without an area or a type: the error is on locationId / typeId, in Arabic and English', async () => {
    const a = await tenantClient(env.app, 'est-f', 'realestate');
    const type = (await a.create('propertyType', { name: 'شقة' })).body.data;
    const loc = (await a.create('location', { name: 'التجمع', governorate: 'cairo', city: 'القاهرة الجديدة' })).body.data;
    const noArea = await a.create('property', { purpose: 'sale', typeId: type.id, price: 100_000 });
    expect(noArea.status).toBe(400); expect(noArea.body.error.code).toBe('VALIDATION_ERROR');
    expect(noArea.body.error.fields).toEqual({ locationId: ['Choose the area (or a project that has one)'] });
    expect(noArea.body.error.fieldMessages).toEqual({ locationId: { ar: 'اختر المنطقة (أو مشروعًا له منطقة)', en: 'Choose the area (or a project that has one)' } });
    const noType = await a.create('property', { purpose: 'sale', locationId: loc.id, price: 100_000 });
    expect(noType.status).toBe(400);
    expect(noType.body.error.fieldMessages).toEqual({ typeId: { ar: 'اختر نوع العقار', en: 'Choose the property type' } });
    expect(noType.body.error.messageAr).toBe('اختر نوع العقار'); // the message itself is unchanged
    expect((await a.create('property', { purpose: 'sale', typeId: type.id, locationId: loc.id, price: 100_000 })).status).toBe(201);
  });
});
