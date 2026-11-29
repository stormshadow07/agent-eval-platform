import type { DataSource, EntityManager, EntityTarget } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';

/**
 * Bulk insert. TypeORM's deep-partial insert type rejects our JSON columns (arbitrary objects, unions),
 * so rows are cast once here instead of at every call site.
 */
export function insertAll<T extends object>(m: EntityManager, target: EntityTarget<T>, rows: object[]) {
  return m.insert(target, rows as unknown as Array<QueryDeepPartialEntity<T>>);
}

/**
 * TypeORM's better-sqlite3 driver has ONE connection, so two overlapping `transaction()` calls collide
 * ("cannot start a transaction within a transaction"). All transactions go through this queue instead.
 * ponytail: queries from other requests can still run inside an open transaction (same connection). That is
 * harmless here because transactions are used only for bulk creates that validate first. Move to Postgres or a
 * connection per transaction if that stops being true.
 */
let tail: Promise<unknown> = Promise.resolve();
export function withTx<T>(ds: DataSource, fn: (m: EntityManager) => Promise<T>): Promise<T> {
  const run = tail.then(() => ds.transaction(fn));
  tail = run.catch(() => undefined);
  return run;
}
