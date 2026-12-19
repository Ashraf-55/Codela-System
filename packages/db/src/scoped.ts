import { and, eq } from 'drizzle-orm';
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core';
import type { Db } from './client';
import { customers } from './schema';
import { getOne, runQuery } from './query';

interface TenantTable extends SQLiteTable { id: SQLiteColumn; tenantId: SQLiteColumn }

/**
 * Generic repository bound to ONE tenant. tenantId is injected into every
 * read/write predicate and forced on insert, so callers cannot cross tenants.
 */
function repo<T extends TenantTable>(db: Db, table: T, tenantId: string) {
  type Row = T['$inferSelect'];
  return {
    async list(): Promise<Row[]> {
      return await db.select().from(table as SQLiteTable).where(eq(table.tenantId, tenantId)) as Row[];
    },
    async get(id: string): Promise<Row | undefined> {
      return await getOne(db.select().from(table as SQLiteTable)
        .where(and(eq(table.id, id), eq(table.tenantId, tenantId)))) as Row | undefined;
    },
    async insert(values: Omit<T['$inferInsert'], 'tenantId' | 'id'>): Promise<Row> {
      return await getOne(db.insert(table).values({ ...values, tenantId } as never).returning()) as Row;
    },
    async update(id: string, values: Partial<Omit<T['$inferInsert'], 'tenantId' | 'id'>>): Promise<number> {
      const { tenantId: _t, id: _i, ...safe } = values as Record<string, unknown>;
      return (await runQuery(db.update(table).set(safe as never)
        .where(and(eq(table.id, id), eq(table.tenantId, tenantId))))).changes;
    },
    async remove(id: string): Promise<number> {
      return (await runQuery(db.delete(table).where(and(eq(table.id, id), eq(table.tenantId, tenantId))))).changes;
    },
  };
}

export function scoped(db: Db, tenantId: string) {
  if (!tenantId) throw new Error('tenantId is required');
  return { tenantId, customers: repo(db, customers as unknown as TenantTable & typeof customers, tenantId) };
}
export type ScopedDb = ReturnType<typeof scoped>;
export { repo as tenantRepo };
