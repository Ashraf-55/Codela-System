/**
 * One definition of the entities several products share: customer, supplier and branch.
 *
 * Each product still lists the fields it actually uses (a clinic branch has a map embed,
 * a garage customer has a tax id), but the entity's identity (key, labels, title, code
 * prefix) and every common field's rules live here once, so a change to "what a phone
 * field is on a customer" is made in one place. The definitions these builders produce
 * are proved equal to the old per-product ones by test/entity-defs-equivalence.test.ts.
 */
import type { EntityDef, FieldDef } from '../framework';

/** The common fields, each returned as a fresh object so no product can change another's. */
export const field = {
  name: (o: Partial<FieldDef> = {}): FieldDef => ({ type: 'string', required: true, ...o }),
  phone: (o: Partial<FieldDef> = {}): FieldDef => ({ type: 'phone', ...o }),
  email: (): FieldDef => ({ type: 'email' }),
  address: (o: Partial<FieldDef> = {}): FieldDef => ({ type: 'string', ...o }),
  company: (): FieldDef => ({ type: 'string' }),
  taxId: (): FieldDef => ({ type: 'string', max: 30 }),
  notes: (o: Partial<FieldDef> = {}): FieldDef => ({ type: 'text', ...o }),
  hours: (): FieldDef => ({ type: 'string' }),
  url: (): FieldDef => ({ type: 'url' }),
  active: (): FieldDef => ({ type: 'bool', default: true }),
};

type Extra = Omit<EntityDef, 'key' | 'module' | 'labelEn' | 'labelAr' | 'fields'>;

/** A customer: coded CU-, titled by name (each product keeps its own module so permissions are unchanged). */
export const customerEntity = (module: string, fields: Record<string, FieldDef>, extra: Partial<Extra> = {}): EntityDef =>
  ({ key: 'customer', module, labelEn: 'Customer', labelAr: 'عميل', titleField: 'name', subtitleField: '$code', autoCode: 'CU-', searchFields: ['name', 'phone', 'email'], ...extra, fields });

/** A supplier, titled by name. */
export const supplierEntity = (module: string, fields: Record<string, FieldDef>, extra: Partial<Extra> = {}): EntityDef =>
  ({ key: 'supplier', module, labelEn: 'Supplier', labelAr: 'مورد', titleField: 'name', searchFields: ['name', 'phone'], ...extra, fields });

/** A branch, titled by name and searched by name and address. */
export const branchEntity = (fields: Record<string, FieldDef>, extra: Partial<Extra> = {}): EntityDef =>
  ({ key: 'branch', module: 'branches', labelEn: 'Branch', labelAr: 'فرع', titleField: 'name', searchFields: ['name', 'address'], ...extra, fields });
